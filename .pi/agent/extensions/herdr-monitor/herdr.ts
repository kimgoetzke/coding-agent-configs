import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

export type Status = 'idle' | 'working' | 'blocked' | 'done' | 'error' | 'unknown';

export interface Agent {
  agent: string;
  agent_session?: { kind: string; value: string };
  agent_status: Status;
  piSession?: { id: string; file?: string };
  completion_seq?: number;
  name?: string;
  pane_id: string;
  state_change_seq?: number;
}

export interface Reply {
  id: string;
  text: string;
}

export interface Herdr {
  get(target: string, signal: AbortSignal): Promise<Agent>;
  list(signal: AbortSignal, sessions: string[]): Promise<Agent[]>;
  wait(agent: Agent, statuses: Status[], signal: AbortSignal): Promise<Agent>;
  prompt(agent: Agent, prompt: string, signal: AbortSignal): Promise<Agent>;
  reply(agent: Agent): Promise<Reply | undefined>;
}

export type Exec = (args: string[], options: { signal: AbortSignal; timeout?: number; maxBuffer: number }) =>
  Promise<{ code: number; stdout: string; stderr: string }>;

export class HerdrError extends Error {
  code?: string;
}

export function compactText(text: string): string {
  return stripVTControlCharacters(text).replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 360);
}

export function createHerdr(exec: Exec): Herdr {
  async function run<T>(args: string[], signal: AbortSignal, timeout?: number): Promise<T> {
    const result = await exec(args, { signal, timeout, maxBuffer: 1024 * 1024 });
    signal.throwIfAborted();
    if (result.code === 0) return (JSON.parse(result.stdout) as { result: T }).result;
    let error: { code?: string; message?: string } | undefined;
    try { error = JSON.parse(result.stderr).error; } catch { /* non-JSON CLI error */ }
    const failure = new HerdrError(compactText(error?.message || result.stderr || `Herdr exited with code ${result.code}`));
    failure.code = error?.code;
    throw failure;
  }

  return {
    get: async (target, signal) => (await run<{ agent: Agent }>(['agent', 'get', target], signal, 5000)).agent,
    list: async (signal) => (await run<{ agents: Agent[] }>(['agent', 'list'], signal, 5000)).agents,
    // A timed wait also lets us reconcile short turns and moved panes between transitions.
    wait: async ({ pane_id: target }, statuses, signal) => (await run<{ agent: Agent }>(
      ['agent', 'wait', target, '--timeout', '60000', ...statuses.flatMap((state) => ['--until', state])], signal, 65000,
    )).agent,
    prompt: async ({ pane_id: target }, prompt, signal) => (await run<{ agent: Agent }>(
      ['agent', 'prompt', target, prompt.startsWith('--') ? ` ${prompt}` : prompt, '--wait'], signal,
    )).agent,
    reply: readPiReply,
  };
}

/** Read the newest assistant message, not the prompt or tool output echoed in the terminal. */
export async function readPiReply(agent: Agent): Promise<Reply | undefined> {
  const ref = agent.agent_session;
  if (agent.agent !== 'pi') return;
  const path = agent.piSession ? agent.piSession.file : ref?.kind === 'path' ? ref.value : undefined;
  if (!path || !isAbsolute(path) || !path.endsWith('.jsonl')) {
    throw new Error('No local Pi transcript.');
  }
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error('Not a Pi session file.');
    if (agent.piSession) {
      // The Desktop label is supplied by the worker. Never read a different session's reply.
      const header = Buffer.alloc(Math.min(info.size, 16384));
      await file.read(header, 0, header.length, 0);
      const entry = JSON.parse(header.toString('utf8').split('\n', 1)[0]);
      if (entry.type !== 'session' || entry.id !== agent.piSession.id) throw new Error('Pi session changed.');
    }
    const size = Math.min(info.size, 1024 * 1024);
    const start = info.size - size;
    const bytes = Buffer.alloc(size);
    const { bytesRead } = await file.read(bytes, 0, size, start);
    const lines = bytes.toString('utf8', 0, bytesRead).split('\n');
    if (start > 0) lines.shift();
    for (const line of lines.reverse()) {
      if (!line) continue;
      const entry = JSON.parse(line);
      if (entry.type !== 'message') continue;
      const message = entry.message;
      if (message.role !== 'assistant' || typeof entry.id !== 'string') break;
      if (['error', 'aborted', 'length'].includes(message.stopReason)) {
        return { id: entry.id, text: `ERROR: Worker stopped (${message.stopReason}). Inspect its pane for details.` };
      }
      if (message.stopReason !== 'stop') break;
      const text = message.content.filter((part: { type: string }) => part.type === 'text')
        .map((part: { text: string }) => part.text).join('\n');
      return { id: entry.id, text };
    }
    throw new Error('Final assistant reply not yet available.');
  } finally {
    await file.close();
  }
}
