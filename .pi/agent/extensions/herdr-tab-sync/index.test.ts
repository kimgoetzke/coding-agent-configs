import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import extension from './index.ts';

function desktop(t: TestContext, original = 'Review') {
  const terminal = 't17';
  const previous = process.env;
  process.env = { ...previous, HC_TERMINAL_ID: terminal, HC_TERMINAL_SOCKET: 'test', HERDR_ENV: '' };
  t.after(() => { process.env = previous; });
  const own = { address: terminal, state: 'live', pid: 101, foreground: { pid: process.pid } };
  const tab = { id: 'ours', name: original, terminals: [{ terminal, app: 'pi' }] };
  const focused = { id: 'focused', name: 'Other', active: true, terminals: [{ terminal: 't2', app: 'pi' }] };
  const spaces = [{ machine: null as string | null, tabs: [focused, tab] }];
  const names: string[] = [];
  const warnings: string[] = [];
  let calls = 0;

  async function exec(command: string, args: string[]) {
    calls++;
    const ok = (value: unknown) => ({ code: 0, stdout: JSON.stringify(value) });
    if (command === 'hc') {
      assert.deepEqual(args, ['get', terminal, '--json']);
      return ok(own);
    }
    assert.equal(command, 'herdr-app');
    if (args[0] === 'ls') return ok({ spaces });
    assert.deepEqual(args.slice(0, 2), ['do', 'tab.rename']);
    const { id, name } = JSON.parse(args[2]);
    assert.equal(id, tab.id);
    names.push(name);
    tab.name = name || '2';
    return ok({});
  }

  function load(name?: string, mode = 'tui', run = exec) {
    type Handler = (event: object, ctx: object) => Promise<void>;
    const handlers = new Map<string, Handler>();
    const pi = {
      on: (event: string, handler: Handler) => handlers.set(event, handler),
      getSessionName: () => name,
      exec: run,
    };
    extension(pi as unknown as ExtensionAPI);
    const ctx = { mode, ui: { notify: (message: string) => warnings.push(message) } };
    const emit = (event: string, data: object) => handlers.get(event)?.(data, ctx);
    return {
      start: (reason = 'startup') => emit('session_start', { reason }),
      rename: (name?: string) => emit('session_info_changed', { name }),
      end: (reason = 'quit') => emit('session_shutdown', { reason }),
    };
  }
  return { load, exec, own, tab, spaces, names, warnings, calls: () => calls };
}

test('startup and /name update the actual tab by ID, not the focused tab', async (t) => {
  const f = desktop(t);
  const pi = f.load('fix login');
  await pi.start();
  await pi.rename('fix login');
  await pi.rename('--review "changes" ✓');
  assert.deepEqual(f.names, ['fix login', '--review "changes" ✓']);
  assert.deepEqual(f.warnings, []);
  await pi.end();
});

test('resume and reload replace the extension instance without losing the original name', async (t) => {
  const f = desktop(t);
  let pi = f.load('first');
  await pi.start();
  await pi.end('resume');
  pi = f.load('second');
  await pi.start('resume');
  await pi.end('reload');
  pi = f.load('second');
  await pi.start('reload');
  await pi.end('new');
  pi = f.load();
  await pi.start('new');
  assert.deepEqual(f.names, ['first', 'second', 'Review']);
  await pi.end();
});

test('clearing a name or quitting restores automatic numbering, not a pinned number', async (t) => {
  const f = desktop(t, '2');
  const pi = f.load();
  await pi.start();
  assert.equal(f.calls(), 0);
  await pi.rename('named');
  await pi.rename();
  await pi.rename('new name');
  await pi.end();
  assert.deepEqual(f.names, ['named', '', 'new name', '']);
});

test('never rename on a stale, remote, ambiguous or non-leading terminal', async (t) => {
  const f = desktop(t);
  const pi = f.load('session');
  f.own.foreground.pid = -1;
  await pi.start();
  f.own.foreground.pid = process.pid;
  f.own.state = 'finished';
  await pi.start();
  f.own.state = 'live';
  f.spaces[0].machine = 'remote';
  await pi.start();
  f.spaces[0].machine = null;
  f.spaces.push(f.spaces[0]);
  await pi.start();
  f.spaces.pop();
  f.tab.terminals.unshift({ terminal: 't9', app: 'pi' });
  await pi.start();
  f.tab.terminals.shift();
  f.tab.id = '';
  await pi.start();
  assert.deepEqual(f.names, []);
  f.tab.id = 'moved';
  f.tab.terminals.unshift({ terminal: 't9', app: '' });
  await pi.start();
  assert.deepEqual(f.names, ['session']);
  await pi.end();
});

test('rapid /name events finish in order before a session switch', async (t) => {
  const f = desktop(t);
  const pi = f.load(undefined, 'tui', async (command, args) => {
    if (args[1] === 'tab.rename' && JSON.parse(args[2]).name === 'first') {
      await new Promise(resolve => setImmediate(resolve));
    }
    return f.exec(command, args);
  });
  await pi.start();
  const first = pi.rename('first');
  const second = pi.rename('second');
  await pi.end('resume');
  assert.deepEqual(f.names, ['first', 'second']);
  await Promise.all([first, second]);
  const resumed = f.load();
  await resumed.start('resume');
  assert.equal(f.tab.name, 'Review');
});

test('a Desktop failure does not break Pi or block a later /name', async (t) => {
  const f = desktop(t);
  let fail = true;
  const pi = f.load('start', 'tui', async (command, args) => {
    if (fail && args[1] === 'tab.rename') {
      fail = false;
      return { code: 1, stdout: '' };
    }
    return f.exec(command, args);
  });
  await pi.start();
  assert.equal(f.warnings.length, 1);
  await pi.rename('recover');
  await pi.end();
  assert.deepEqual(f.names, ['recover', 'Review']);
});

test('manual tab renames survive a switch to an unnamed session', async (t) => {
  const f = desktop(t);
  const pi = f.load('session');
  await pi.start();
  f.tab.name = 'Manual';
  await pi.end('resume');
  await f.load().start('resume');
  assert.equal(f.tab.name, 'Manual');
  assert.deepEqual(f.names, ['session']);
});

test('inactive outside interactive Pi in an unambiguous Desktop terminal', async (t) => {
  const f = desktop(t);
  for (const mode of ['print', 'json', 'rpc']) await f.load('session', mode).start();
  process.env.HERDR_ENV = '1';
  await f.load('session').start();
  delete process.env.HERDR_ENV;
  delete process.env.HC_TERMINAL_SOCKET;
  await f.load('session').start();
  delete process.env.HC_TERMINAL_ID;
  await f.load('session').start();
  assert.equal(f.calls(), 0);
});
