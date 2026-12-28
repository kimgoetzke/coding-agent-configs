import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { compactText, HerdrError, readPiReply, type Agent, type Exec, type Herdr, type Status } from './herdr.ts';

export function selectBackend(env: NodeJS.ProcessEnv) {
  if (env.HERDR_ENV === '1') {
    if (!env.HERDR_PANE_ID || env.HC_TERMINAL_ID) return;
    return { kind: 'tui' as const, self: env.HERDR_PANE_ID };
  }
  if (env.HC_TERMINAL_ID && env.HC_TERMINAL_SOCKET) {
    return { kind: 'desktop' as const, self: env.HC_TERMINAL_ID, socket: env.HC_TERMINAL_SOCKET };
  }
}

interface Terminal {
  address: string;
  created_ms: number;
  state: string;
  name?: string;
  pid?: number;
  foreground?: { pid: number };
  status?: { app?: string; state: Status };
  status_ms?: number;
  turn: number;
  labels?: Record<string, string>;
}

interface Event {
  terminals?: Terminal[];
  params?: { type: string; terminal: string };
}

// hc events is a JSONL stream. pi.exec buffers until exit, so use a cancellable child here.
async function* events(target: string, signal: AbortSignal): AsyncGenerator<Event> {
  signal.throwIfAborted();
  const child = spawn('hc', ['events', '--terminal', target, '--json'], { stdio: ['ignore', 'pipe', 'ignore'] });
  child.on('error', (error) => child.stdout.destroy(error));
  const stop = () => { child.kill(); };
  signal.addEventListener('abort', stop, { once: true });
  try {
    for await (const line of createInterface({ input: child.stdout })) yield JSON.parse(line);
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}

export function createDesktop(socket: string, exec: Exec, subscribe: (target: string, signal: AbortSignal) => AsyncIterable<Event> = events) {
  async function run<T>(args: string[], signal: AbortSignal): Promise<T> {
    signal.throwIfAborted();
    const result = await exec(args, { signal, timeout: args[0] === 'send' ? 75000 : 5000, maxBuffer: 1024 * 1024 });
    signal.throwIfAborted();
    if (result.code === 0) return JSON.parse(result.stdout) as T;
    let error: { kind?: string; message?: string } | undefined;
    try { error = JSON.parse(result.stderr).error; } catch { /* missing CLI or transport error */ }
    const failure = new HerdrError(compactText(error?.message || result.stderr || `hc exited with code ${result.code}`));
    failure.code = error?.kind;
    throw failure;
  }

  const terminal = (target: string, signal: AbortSignal) => run<Terminal>(['get', target, '--json'], signal);

  // Publish the session on the worker, not by typing /session into an observed terminal.
  async function publish(self: string, id: string, file?: string) {
    const signal = new AbortController().signal;
    const own = await terminal(self, signal);
    if (own.address !== self || own.state !== 'live') throw new Error('Desktop caller is not live.');
    // On direct launches the foreground report can lag behind the root process.
    if (own.pid !== process.pid && own.foreground?.pid !== process.pid) {
      throw new Error('Pi is not the reported foreground process. Run /reload after startup.');
    }
    const label = JSON.stringify({ pid: process.pid, id, file });
    await run(['label', self, `pi.monitor=${label}`], signal);
    return async () => {
      // Invalidate the old ID before /new, /resume or a fork can accept input.
      const current = await terminal(self, signal);
      if (current.labels?.['pi.monitor'] === label) await run(['label', self, 'pi.monitor='], signal);
    };
  }

  function agent(t: Terminal): Agent | undefined {
    const pid = t.foreground?.pid;
    const app = t.status?.app;
    if (t.state !== 'live' || !pid || !app || !t.status || !t.created_ms) return;
    let piSession: Agent['piSession'];
    if (app === 'pi') {
      const label = t.labels?.['pi.monitor'];
      if (!label) return;
      let ref: { pid: number; id: string; file?: string };
      try { ref = JSON.parse(label); } catch { return; }
      if (ref?.pid !== pid || typeof ref.id !== 'string' || !ref.id) return;
      piSession = { id: ref.id, file: ref.file };
    }
    const key = JSON.stringify([socket, t.address, t.created_ms, pid, app, piSession?.id]);
    return {
      pane_id: t.address, agent: app, name: t.name || t.address, agent_status: t.status.state,
      agent_session: { kind: 'desktop', value: key }, piSession,
      completion_seq: t.turn, state_change_seq: t.status_ms,
    };
  }

  async function get(target: string, signal: AbortSignal) {
    const current = agent(await terminal(target, signal));
    if (!current) throw new Error(`No verified agent in ${target}. For Pi, install herdr-monitor and /reload the worker.`);
    return current;
  }

  const backend: Herdr = {
    get,
    async list(signal, sessions) {
      // Only inspect watched terminals. Addresses are local to a particular core.
      const targets = new Set<string>();
      for (const key of sessions) {
        const [core, target] = JSON.parse(key);
        if (core === socket && /^t[a-z0-9]+$/.test(target)) targets.add(target);
      }
      const live = await Promise.all([...targets].map(async (target) => {
        try { return agent(await terminal(target, signal)); }
        catch (error) { if (!(error instanceof HerdrError && error.code === 'not_found')) throw error; }
      }));
      return live.filter((item): item is Agent => !!item);
    },
    async prompt(previous, prompt, signal) {
      const target = previous.pane_id;
      const live = await get(target, signal);
      if (live.agent_session?.value !== previous.agent_session?.value || !['idle', 'done'].includes(live.agent_status)) {
        throw new Error('Worker changed or is no longer ready.');
      }
      // hc --if only supports idle and working, not done. Never force or retry a send.
      const guard = live.agent_status === 'idle' ? ['--if', 'idle'] : [];
      const result = await run<{ started?: boolean }>(['send', ...guard, target, prompt.startsWith('-') ? ` ${prompt}` : prompt], signal);
      if (result.started === false) throw new Error('Turn not confirmed. Check delivery.');
      return get(target, signal);
    },
    async wait(previous, _states, signal) {
      const target = previous.pane_id;
      // The initial snapshot closes the gap between the last observation and subscribing.
      for await (const event of subscribe(target, signal)) {
        signal.throwIfAborted();
        const snapshot = event.terminals?.find((t) => t.address === target);
        if (event.terminals && !snapshot) throw new Error(`Missing Desktop terminal ${target}.`);
        if (!snapshot && event.params?.terminal !== target) continue;
        const live = snapshot ? agent(snapshot) : await get(target, signal);
        if (!live) throw new Error(`Lost worker in ${target}.`);
        if (live.agent_session?.value !== previous.agent_session?.value || live.agent_status !== previous.agent_status ||
            live.completion_seq !== previous.completion_seq || live.state_change_seq !== previous.state_change_seq) return live;
      }
      throw new Error(`Desktop event stream for ${target} ended.`);
    },
    reply: async (worker) => worker.piSession?.file ? readPiReply(worker) : undefined,
  };
  return { ...backend, publish };
}
