import { strict as assert } from 'node:assert';
import { on } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createDesktop, selectBackend } from './desktop.ts';
import type { Status } from './herdr.ts';
import { Monitor, type Notice, type Watch } from './monitor.ts';

const env = { HC_TERMINAL_ID: 't1', HC_TERMINAL_SOCKET: '/run/test.sock' };

test('select only an unambiguous inherited Herdr backend', () => {
  const tui = { HERDR_ENV: '1', HERDR_PANE_ID: 'w1:p1' };
  assert.equal(selectBackend(env)?.kind, 'desktop');
  assert.equal(selectBackend(tui)?.kind, 'tui');
  for (const invalid of [{}, { HERDR_ENV: '1' }, { ...env, ...tui }]) assert.equal(selectBackend(invalid), undefined);
});

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'desktop-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'worker.jsonl');
  const worker = {
    address: 't2', created_ms: 100, state: 'live', foreground: { pid: 123 },
    status: { app: 'pi', state: 'idle' as Status }, turn: 0, status_ms: 10,
    labels: { 'pi.monitor': JSON.stringify({ pid: 123, id: 'first', file }) },
  };
  const sent: string[][] = [];
  const cards: Notice[] = [];
  const records: Watch[] = [];
  const wake = new EventTarget();
  const api = createDesktop(env.HC_TERMINAL_SOCKET, async (args) => {
    if (args[0] === 'send') {
      sent.push(args);
      worker.status.state = 'working';
      return { code: 0, stdout: '{"started":true}', stderr: '' };
    }
    assert.equal(args[0], 'get');
    return { code: 0, stdout: JSON.stringify(worker), stderr: '' };
  }, async function* (_target, signal) {
    const updates = on(wake, 'change', { signal });
    yield { terminals: [structuredClone(worker)] };
    for await (const _ of updates) yield { params: { type: 'status', terminal: 't2' } };
  });
  const create = () => {
    const monitor = new Monitor(api, 't1', {
      save: (watch) => records.push(structuredClone(watch)), show: (notice) => cards.push(notice),
    });
    t.after(() => monitor.dispose());
    return monitor;
  };
  const change = (state: Status) => {
    if (worker.status.state === 'working') worker.turn++;
    worker.status.state = state;
    worker.status_ms++;
    wake.dispatchEvent(new Event('change'));
  };
  const reply = async (id: string, text: string) => {
    const header = { type: 'session', id: 'first' };
    const msg = { type: 'message', id, message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }] } };
    await writeFile(file, JSON.stringify(header) + '\n' + JSON.stringify(msg) + '\n');
  };
  return { api, create, worker, sent, cards, records, change, reply };
}

test('Desktop prompts once, reports a block then a transcript result, and restores without replay', async (t) => {
  const f = await fixture(t);
  const m = f.create();
  await m.watch('t2', 'Run tests', false, 'first');
  await t.waitFor(() => assert.equal(f.sent.length, 1));
  f.change('blocked');
  await t.waitFor(() => assert.equal(f.cards[0]?.kind, 'blocked'));
  f.change('working');
  await f.reply('a', 'RESULT: tests passed');
  f.change('done');
  await t.waitFor(() => assert.equal(f.cards[1]?.kind, 'result'));
  assert.equal(f.cards[1].text, 'tests passed');
  assert.deepEqual(f.sent, [['send', '--if', 'idle', 't2', 'Run tests']]);
  m.dispose();
  const restored = f.create();
  await restored.restore(f.records);
  assert.match((await restored.status())[0], /done/);
  assert.equal(restored.unwatch('t2'), true);
  assert.equal(f.cards.length, 2);
});

test('a Pi /new in the same terminal pauses the watch and cannot receive a stale prompt', async (t) => {
  const f = await fixture(t);
  const monitor = f.create();
  await monitor.watch('t2');
  f.worker.labels['pi.monitor'] = JSON.stringify({ pid: 123, id: 'second' });
  f.change('idle');
  await t.waitFor(() => assert.equal(f.cards[0]?.kind, 'warning'));
  await assert.rejects(monitor.watch('t2', 'old assignment', false, 'first'), /session changed/);
  await assert.rejects(monitor.watch('t2', 'old assignment'), /session changed/);
  assert.deepEqual(f.sent, []);
  assert.match((await monitor.status())[0], /missing.*paused/);
  assert.equal(monitor.unwatch('t2'), true);
});

test('watching is passive, skips previous turns and notices fast turns and errors', async (t) => {
  const f = await fixture(t);
  await f.reply('a', 'RESULT: previous');
  const monitor = f.create();
  await monitor.watch('checkpi');
  await f.reply('b', 'QUESTION: Ready?');
  f.change('working');
  f.change('idle');
  await t.waitFor(() => assert.equal(f.cards[0]?.text, 'Ready?'));
  f.change('working');
  f.change('error');
  await t.waitFor(() => assert.equal(f.cards[1]?.kind, 'error'));
  assert.deepEqual(f.sent, []);
});

test('a switch between selecting and sending to a worker stops delivery', async (t) => {
  const f = await fixture(t);
  const signal = new AbortController().signal;
  const previous = await f.api.get('t2', signal);
  f.worker.labels['pi.monitor'] = JSON.stringify({ pid: 123, id: 'replacement' });
  await assert.rejects(f.api.prompt(previous, 'original request', signal), /changed/);
  assert.deepEqual(f.sent, []);
});

test('a transcript from another Pi conversation is never reported', async (t) => {
  const f = await fixture(t);
  await f.reply('a', 'RESULT: not this session');
  const label = JSON.parse(f.worker.labels['pi.monitor']);
  f.worker.labels['pi.monitor'] = JSON.stringify({ ...label, id: 'other' });
  const live = await f.api.get('t2', new AbortController().signal);
  await assert.rejects(f.api.reply(live), /session changed/);
});

test('a missing or stale Desktop label cannot identify a Pi worker', async (t) => {
  const f = await fixture(t);
  const monitor = f.create();
  f.worker.foreground.pid++;
  await assert.rejects(monitor.watch('t2', 'Run tests'), /reload/);
  f.worker.labels['pi.monitor'] = '';
  await assert.rejects(monitor.watch('t2'), /reload/);
  assert.deepEqual(f.sent, []);
});
