import { strict as assert } from 'node:assert';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { Monitor, type Notice, type Watch } from './monitor.ts';
import { createHerdr, type Agent, type Herdr, type Status } from './herdr.ts';

function fixture() {
  const agent: Agent = {
    pane_id: 'w1:p2', name: 'worker', agent: 'pi', agent_status: 'idle',
    agent_session: { value: 'worker-session', kind: 'path' },
  };
  let read: string | undefined;
  let changed = new AbortController();
  const move = (status: Status, seq: number, text?: string) => {
    agent.agent_status = status;
    agent.state_change_seq = seq;
    if (status === 'done' || status === 'idle') agent.completion_seq = seq;
    read = text;
    changed.abort();
    changed = new AbortController();
  };
  const snapshot = () => ({ ...agent });
  const sent: string[] = [];
  const herdr: Herdr = {
    get: async () => snapshot(),
    list: async () => [snapshot()],
    wait: async (_target, states, signal) => {
      while (!states.includes(agent.agent_status)) {
        try { await delay(60_000, undefined, { signal: AbortSignal.any([signal, changed.signal]) }); }
        catch { signal.throwIfAborted(); }
      }
      return snapshot();
    },
    prompt: async (_target, message, signal) => {
      sent.push(message);
      move('working', 2);
      return herdr.wait(agent.pane_id, ['idle', 'done', 'blocked'], signal);
    },
    reply: async () => read === undefined ? undefined : { id: `reply-${agent.completion_seq}`, text: read },
  };
  const records: Watch[] = [];
  const cards: Notice[] = [];
  const controller = () => new Monitor(herdr, 'w1:p1', {
    save: (watch) => records.push(structuredClone(watch)),
    show: (card) => cards.push(card),
  });
  return { agent, move, sent, records, cards, controller, herdr };
}

async function until(predicate: () => boolean, timeout = 500) {
  const deadline = Date.now() + timeout;
  while (!predicate() && Date.now() < deadline) await delay(10);
  assert.ok(predicate(), 'expected background update');
}

test('an explicitly watched existing worker reports a new result without receiving a prompt', async (t) => {
  const f = fixture();
  f.move('idle', 1, 'RESULT: old task');
  const monitor = f.controller();
  t.after(() => monitor.dispose());
  await monitor.watch('worker');
  f.move('working', 2);
  await delay(0);
  f.move('idle', 3, 'Notes\n\nRESULT: New result');
  await until(() => f.cards.length === 1);
  assert.deepEqual(f.cards.map((card) => card.text), ['New result']);
  assert.deepEqual(f.sent, []);
});

test('a watched prompt reports a block, then the result after the user handles it', async (t) => {
  const f = fixture();
  const monitor = f.controller();
  t.after(() => monitor.dispose());
  await monitor.watch('worker', 'Implement the task');
  assert.deepEqual(f.sent, ['Implement the task']);
  assert.match((await monitor.status())[0], /: working/);
  f.move('blocked', 3);
  await until(() => f.cards[0]?.kind === 'blocked');
  f.move('working', 4);
  await delay(0);
  f.move('done', 5, 'QUESTION: Which output format?');
  await until(() => f.cards[1]?.kind === 'question');
  assert.equal(f.cards[1]?.text, 'Which output format?');
});

test('reload catches up with a result missed while offline and does not repeat it', async (t) => {
  const f = fixture();
  const first = f.controller();
  await first.watch('worker');
  first.dispose();
  f.move('done', 4, 'RESULT: Finished while offline');
  const second = f.controller();
  await second.restore(f.records);
  await until(() => f.cards.length === 1);
  second.dispose();
  const third = f.controller();
  t.after(() => third.dispose());
  await third.restore(f.records);
  await delay(10);
  assert.deepEqual(f.cards.map((card) => card.text), ['Finished while offline']);
});

test('unwatch stops monitoring without touching the worker', async (t) => {
  const f = fixture();
  const monitor = f.controller();
  t.after(() => monitor.dispose());
  await monitor.watch('worker');
  assert.equal(monitor.unwatch('worker'), true);
  f.move('working', 2);
  await delay(0);
  f.move('idle', 3, 'RESULT: not watched');
  await delay(10);
  assert.deepEqual(f.cards, []);
  assert.deepEqual(f.sent, []);
  assert.deepEqual(await monitor.status(), []);
});

test('quiet idle periods re-arm without reporting old results', async (t) => {
  const f = fixture();
  const monitor = f.controller();
  t.after(() => monitor.dispose());
  await monitor.watch('worker');
  f.move('working', 2);
  await delay(0);
  f.move('idle', 3, 'Waiting for the background job');
  await delay(10);
  assert.deepEqual(f.cards, []);
  f.move('working', 4);
  await delay(0);
  f.move('done', 5, '**RESULT:** Background job finished');
  await until(() => f.cards.length === 1);
  assert.equal(f.cards[0]?.text, 'Background job finished');
});

test('a user-started worker can report a settled turn without the marker convention', async (t) => {
  const f = fixture();
  const monitor = f.controller();
  t.after(() => monitor.dispose());
  await monitor.watch('worker', undefined, true);
  f.move('working', 2);
  await delay(0);
  f.move('done', 3, 'Finished without a marker');
  await until(() => f.cards[0]?.kind === 'settled');
  assert.deepEqual(f.sent, []);
});

test('a transient read failure retries the same completion, then reports its error once', async (t) => {
  const f = fixture();
  let attempts = 0;
  f.herdr.reply = async () => {
    if (++attempts === 1) throw new Error('Session write in progress');
    return { id: 'failed', text: 'ERROR: Tests failed' };
  };
  const monitor = f.controller();
  t.after(() => monitor.dispose());
  await monitor.watch('worker', 'Run tests');
  f.move('done', 3);
  await until(() => f.cards.length > 0);
  assert.deepEqual(f.cards, [{ worker: 'worker', kind: 'error', text: 'Tests failed' }]);
  assert.deepEqual(f.sent, ['Run tests']);
});

test('an existing reply from before opt-in cannot be delivered when a dialog closes', async (t) => {
  const f = fixture();
  f.move('done', 3);
  f.herdr.reply = async () => ({ id: 'earlier', text: 'RESULT: Previous task' });
  const monitor = f.controller();
  t.after(() => monitor.dispose());
  await monitor.watch('worker');
  f.move('blocked', 4);
  await until(() => f.cards.length === 1);
  f.move('idle', 5);
  await until(() => f.records.at(-1)?.completed === 5);
  assert.deepEqual(f.cards.map((notice) => notice.kind), ['blocked']);
});

test('unreadable replies warn once without acknowledging the missed completion', async (t) => {
  const f = fixture();
  f.herdr.reply = async () => { throw new Error('Unreadable'); };
  const monitor = f.controller();
  t.after(() => monitor.dispose());
  await monitor.watch('worker', 'Build');
  f.move('done', 3);
  await until(() => f.cards.length > 0, 2500);
  assert.equal(f.cards[0].kind, 'warning');
  assert.notEqual(f.records.at(-1)?.completed, 3);
  f.herdr.reply = async () => ({ id: 'recovered', text: 'RESULT: Recovered' });
  await monitor.watch('worker');
  await until(() => f.cards.length === 2);
  assert.equal(f.cards[1].kind, 'result');
  assert.deepEqual(f.sent, ['Build']);
});

test('releasing a dialog cannot replay a previous answer as a fresh result', async (t) => {
  const f = fixture();
  const monitor = f.controller();
  t.after(() => monitor.dispose());
  await monitor.watch('worker', 'Run tests');
  f.move('done', 3, 'RESULT: Tests passed');
  await until(() => f.cards.length === 1);
  f.move('blocked', 4);
  await until(() => f.cards.length === 2);
  f.herdr.reply = async () => ({ id: 'reply-3', text: 'RESULT: Tests passed' });
  f.move('idle', 5, 'RESULT: Tests passed');
  await until(() => f.records.at(-1)?.completed === 5);
  assert.deepEqual(f.cards.map((notice) => notice.kind), ['result', 'blocked']);
  f.herdr.reply = async () => ({ id: 'reply-2', text: 'RESULT: Tests passed' });
  f.move('working', 6);
  await delay(0);
  f.move('idle', 7);
  await until(() => f.cards.length === 3);
});

test('worker reply reading ignores markers in prompts and tool outputs', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'herdr-monitor-test-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const path = join(dir, 'worker.jsonl');
  const herdr = createHerdr(async () => { throw new Error('No CLI required to read a local Pi reply'); });
  const agent: Agent = {
    pane_id: 'w1:p2', agent: 'pi', agent_status: 'done', agent_session: { kind: 'path', value: path },
  };
  const message = (role: string, text: string) => ({
    type: 'message', id: 'ab12cd34', message: { role, stopReason: 'stop', content: [{ type: 'text', text }] },
  });
  const entries = [message('assistant', 'RESULT: earlier task'), message('user', 'RESULT: echo'), message('toolResult', 'RESULT: tool echo')];
  await writeFile(path, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  await assert.rejects(herdr.reply(agent), /not yet available/);
  entries.push(message('assistant', 'RESULT: real reply'));
  await writeFile(path, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  assert.deepEqual(await herdr.reply(agent), { id: 'ab12cd34', text: 'RESULT: real reply' });
  for (const reason of ['error', 'aborted', 'length']) {
    const failure = message('assistant', 'RESULT: not complete');
    failure.message.stopReason = reason;
    await writeFile(path, JSON.stringify(failure));
    assert.match((await herdr.reply(agent))!.text, /^ERROR: /);
  }
  await writeFile(path, '{');
  await assert.rejects(herdr.reply(agent));
});
