import { setTimeout as delay } from 'node:timers/promises';
import { compactText, HerdrError, type Agent, type Herdr, type Status } from './herdr.ts';

export interface Notice {
  worker: string;
  kind: 'result' | 'question' | 'blocked' | 'error' | 'settled' | 'warning';
  text: string;
}

export interface Watch {
  session: string;
  address?: string;
  label: string;
  enabled: boolean;
  reportUnmarked?: boolean;
  completed?: number;
  replyId?: string;
  blocked?: number;
  latest?: Notice;
}

interface LiveWatch {
  record: Watch;
  pane?: string;
  controller?: AbortController;
}

interface Sink {
  save(record: Watch): void;
  show(notice: Notice): void;
}

const settled: Status[] = ['idle', 'done', 'blocked'];

function isSettled(status: Status): boolean {
  return status === 'idle' || status === 'done';
}

function nextStates(status: Status): Status[] {
  switch (status) {
    case 'working': return settled;
    case 'idle': case 'done': case 'error': return ['working', 'blocked'];
    case 'blocked': return ['working', 'idle', 'done'];
    case 'unknown': return ['working', ...settled];
  }
}

function replyNotice(reply: string | undefined): Pick<Notice, 'kind' | 'text'> | undefined {
  const last = reply?.trim().split('\n').at(-1) ?? '';
  const match = last.match(/^\s*(?:\*\*)?(RESULT|QUESTION|ERROR)(?:\*\*)?:(?:\*\*)?\s*(\S.*)$/);
  if (!match) return;
  const text = compactText(match[2]);
  const kind = match[1] === 'RESULT' ? 'result' : match[1] === 'QUESTION' ? 'question' : 'error';
  if (text) return { kind, text };
}

export class Monitor {
  private readonly lifetime = new AbortController();
  private readonly watches = new Map<string, LiveWatch>();
  private readonly herdr: Herdr;
  private readonly self: string;
  private readonly sink: Sink;

  constructor(herdr: Herdr, self: string, sink: Sink) {
    this.herdr = herdr;
    this.self = self;
    this.sink = sink;
  }

  async restore(records: Watch[]): Promise<void> {
    for (const record of records) {
      if (record.enabled) this.watches.set(record.session, { record: { ...record }, pane: record.address });
      else this.watches.delete(record.session);
    }
    if (this.watches.size === 0) return;
    const agents = await this.herdr.list(this.lifetime.signal, [...this.watches.keys()]);
    for (const [session, watch] of this.watches) {
      const agent = this.find(agents, session);
      if (agent && !watch.controller) this.start(watch, agent);
    }
  }

  async watch(target: string, prompt?: string, reportUnmarked = false, sessionId?: string): Promise<string> {
    if (!/^(?:[a-z][a-z0-9_-]{0,31}|w[0-9A-Za-z]+:p[0-9A-Za-z]+)$/.test(target)) {
      throw new Error('Use a Herdr name, pane ID or Desktop terminal address.');
    }
    const agent = await this.herdr.get(target, this.lifetime.signal);
    this.lifetime.signal.throwIfAborted();
    const session = agent.agent_session?.value;
    if (!session || agent.pane_id === this.self) throw new Error('Select another agent with a reported session ID.');
    const address = agent.agent_session?.kind === 'desktop' ? agent.pane_id : undefined;
    if (address && [...this.watches.values()].some(({ record }) => record.address === address && record.session !== session)) {
      throw new Error('Desktop session changed. Check the worker and unwatch the previous session first.');
    }
    if (sessionId && agent.piSession?.id !== sessionId) throw new Error('Pi session changed. Check the worker before continuing.');
    if (prompt !== undefined && !isSettled(agent.agent_status)) throw new Error('Only prompt an idle or done worker.');

    const label = compactText(agent.name ?? agent.pane_id);
    let watch = this.watches.get(session);
    if (!watch) {
      watch = { record: { session, address, label, enabled: true, reportUnmarked } };
      // Opt in from now, not from the worker's last completed turn.
      if (isSettled(agent.agent_status)) watch.record.completed = agent.completion_seq ?? agent.state_change_seq;
      if (agent.completion_seq !== undefined && agent.agent_status !== 'working') {
        const previous = await this.herdr.reply(agent).catch(() => undefined);
        this.lifetime.signal.throwIfAborted();
        watch.record.replyId = previous?.id;
      }
      this.watches.set(session, watch);
      this.sink.save({ ...watch.record });
    } else if (reportUnmarked && !watch.record.reportUnmarked) {
      watch.record.reportUnmarked = true;
      this.sink.save({ ...watch.record });
    }
    if (!watch.controller || prompt !== undefined) this.start(watch, agent, prompt);
    return label;
  }

  unwatch(target: string): boolean {
    const watch = [...this.watches.values()].find(({ record, pane }) => record.label === target || pane === target);
    if (!watch) return false;
    watch.controller?.abort();
    this.watches.delete(watch.record.session);
    this.sink.save({ ...watch.record, enabled: false });
    return true;
  }

  async status(): Promise<string[]> {
    if (this.watches.size === 0) return [];
    // A prompt wait only returns when work stops, so the initial snapshot can be hours old.
    const agents = await this.herdr.list(this.lifetime.signal, [...this.watches.keys()]);
    return [...this.watches.values()].map(({ record, controller }) => {
      const agent = this.find(agents, record.session);
      const pane = agent?.pane_id;
      const location = pane && pane !== record.label ? ` (${pane})` : '';
      const latest = record.latest ? ` — last ${record.latest.kind}: ${record.latest.text}` : '';
      const paused = controller ? '' : ' (watch paused)';
      return `${record.label}${location}: ${agent?.agent_status ?? 'missing'}${paused}${latest}`;
    });
  }

  dispose(): void {
    this.lifetime.abort();
    for (const watch of this.watches.values()) watch.controller?.abort();
  }

  private find(agents: Agent[], session: string): Agent | undefined {
    return agents.find((agent) => agent.agent_session?.value === session && agent.pane_id !== this.self);
  }

  private start(watch: LiveWatch, agent: Agent, prompt?: string): void {
    watch.controller?.abort();
    const controller = new AbortController();
    watch.controller = controller;
    watch.pane = agent.pane_id;
    void this.track(watch, agent, controller.signal, prompt).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      const hint = watch.record.address ? 'Check the session before re-arming.' : 'Use /herdr-watch to retry.';
      this.publish(watch, { kind: 'warning', text: `${compactText(String(error))} ${hint}` });
    }).finally(() => {
      if (watch.controller === controller) watch.controller = undefined;
    });
  }

  private async track(watch: LiveWatch, agent: Agent, signal: AbortSignal, prompt?: string): Promise<void> {
    if (prompt !== undefined) {
      try {
        agent = await this.herdr.prompt(agent, prompt, signal);
      } catch (error) {
        signal.throwIfAborted();
        this.publish(watch, { kind: 'warning', text: `Prompt wait failed: ${compactText(String(error))}. Not resent.` });
        agent = await this.resolve(watch, signal);
      }
    }
    while (!signal.aborted) {
      if (agent.agent_session?.value !== watch.record.session) agent = await this.resolve(watch, signal);
      signal.throwIfAborted();
      watch.pane = agent.pane_id;
      await this.observe(watch, agent, signal);
      signal.throwIfAborted();
      try {
        agent = await this.herdr.wait(agent, nextStates(agent.agent_status), signal);
      } catch (error) {
        signal.throwIfAborted();
        const live = await this.resolve(watch, signal);
        if (live.pane_id === agent.pane_id && !(error instanceof HerdrError && error.code === 'timeout')) throw error;
        agent = live;
      }
    }
  }

  private async resolve(watch: LiveWatch, signal: AbortSignal): Promise<Agent> {
    const agent = this.find(await this.herdr.list(signal, [watch.record.session]), watch.record.session);
    if (!agent) throw new Error('Worker session changed or is no longer present in Herdr.');
    return agent;
  }

  /** Herdr can announce completion before Pi finishes writing the final JSONL record. */
  private async readReply(agent: Agent, signal: AbortSignal) {
    for (const ms of [0, 100, 300, 900]) {
      if (ms) await delay(ms, undefined, { signal });
      try {
        return await this.herdr.reply(agent);
      } catch {
        signal.throwIfAborted();
      }
    }
    throw new Error(`Could not read the latest reply in ${agent.pane_id}.`);
  }

  private async observe(watch: LiveWatch, agent: Agent, signal: AbortSignal): Promise<void> {
    if (agent.agent_status === 'error') {
      const completed = agent.completion_seq ?? agent.state_change_seq;
      if (completed === watch.record.completed) return;
      watch.record.completed = completed;
      this.publish(watch, { kind: 'error', text: `Worker reported an error. Inspect ${agent.pane_id}.` });
    } else if (agent.agent_status === 'blocked') {
      const blocked = agent.state_change_seq ?? 0;
      if (blocked === watch.record.blocked) return;
      watch.record.blocked = blocked;
      this.publish(watch, { kind: 'blocked', text: `Needs your input in ${agent.pane_id}. Open that pane to see the prompt.` });
    } else if (isSettled(agent.agent_status)) {
      const completed = agent.completion_seq ?? agent.state_change_seq;
      if (completed === undefined || completed === watch.record.completed) return;
      const reply = await this.readReply(agent, signal);
      signal.throwIfAborted();
      watch.record.completed = completed;
      // Closing a dialog can advance Herdr's completion counter without a new Pi reply.
      if (reply && watch.record.replyId === reply.id) {
        this.sink.save({ ...watch.record });
        return;
      }
      watch.record.replyId = reply?.id;
      const notice = replyNotice(reply?.text);
      if (notice) this.publish(watch, notice);
      else if ((watch.record.reportUnmarked || agent.agent !== 'pi' || (agent.piSession && !agent.piSession.file)) && agent.completion_seq !== undefined) {
        this.publish(watch, { kind: 'settled', text: `Turn settled. Open ${agent.pane_id} for the reply.` });
      } else this.sink.save({ ...watch.record });
    }
  }

  private publish(watch: LiveWatch, update: Pick<Notice, 'kind' | 'text'>): void {
    const notice = { worker: watch.record.label, ...update };
    watch.record.latest = notice;
    this.sink.save({ ...watch.record });
    this.sink.show(notice);
  }
}
