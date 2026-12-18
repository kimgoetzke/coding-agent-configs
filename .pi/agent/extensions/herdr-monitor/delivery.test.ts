import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { deliver, bridgeDialogs } from './delivery.ts';

for (const kind of ['result', 'question', 'error', 'blocked'] as const) {
  test(`${kind} wakes idle Pi or queues a follow-up without steering a running task`, () => {
    const calls: unknown[][] = [];
    deliver((...args) => calls.push(args), { worker: 'tester', kind, text: 'Some detail.' });
    assert.equal(calls.length, 1);
    const [message, options] = calls[0];
    assert.deepEqual(options, { triggerTurn: true, deliverAs: 'followUp' });
    assert.match(JSON.stringify(message), /tester/);
    assert.match(JSON.stringify(message), new RegExp(kind));
  });
}

test('ordinary settled turns do not invoke the model', () => {
  deliver(() => assert.fail('unexpected turn'), { worker: 'tester', kind: 'settled', text: 'Idle' });
});

test('interactive permission dialogs signal both blocked and released to Herdr', () => {
  const updates: unknown[] = [];
  const handlers = new Map<string, Function>();
  bridgeDialogs({
    on: (event: string, handler: Function) => handlers.set(event, handler),
    events: { emit: (event: string, data: unknown) => updates.push([event, data]) },
  } as unknown as Parameters<typeof bridgeDialogs>[0]);
  for (const mode of ['rpc', 'tui']) {
    handlers.get('ui_prompt_start')!({ kind: 'confirm', title: 'Allow?' }, { mode });
    handlers.get('ui_prompt_end')!({}, { mode });
  }
  assert.deepEqual(updates, [
    ['herdr:blocked', { active: true, label: 'Allow?' }],
    ['herdr:blocked', { active: false }],
  ]);
});
