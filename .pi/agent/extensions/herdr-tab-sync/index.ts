import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';

interface Tab {
  id: string;
  name: string;
  named?: boolean;
  terminals: { terminal: string; app?: string | null }[];
}

interface Layout {
  spaces: { machine: string | null; tabs: Tab[] }[];
}

// Pi replaces extension instances on /resume and /reload. The original
// name belongs to this terminal process, not either session's transcript.
const key = Symbol.for('pi.herdr-tab-sync');
const runtime = globalThis as typeof globalThis & {
  [key]?: { terminal: string; original: string; applied: string };
};

export default function herdrTabSync(pi: ExtensionAPI) {
  const { HC_TERMINAL_ID: terminal, HC_TERMINAL_SOCKET, HERDR_ENV } = process.env;
  if (!terminal || !HC_TERMINAL_SOCKET || HERDR_ENV === '1') return;

  async function run(command: string, args: string[]) {
    const result = await pi.exec(command, args, { timeout: 2000, maxBuffer: 1024 * 1024 });
    if (result.code !== 0) throw new Error(`${command} failed (exit ${result.code})`);
    return result.stdout;
  }

  const sync = async (name: string | undefined, ctx: ExtensionContext) => {
    if (ctx.mode !== 'tui') return;
    const saved = runtime[key];
    if (!name && !saved) return;
    const own = JSON.parse(await run('hc', ['get', terminal, '--json']));
    if (own.address !== terminal || own.state !== 'live') return;
    if (own.foreground?.pid !== process.pid && own.pid !== process.pid) return;

    const layout: Layout = JSON.parse(await run('herdr-app', ['ls']));
    const matches = layout.spaces
      .filter(s => s.machine === null)
      .flatMap(s => s.tabs.map((tab, i) => ({ tab, position: i + 1 })))
      .filter(({ tab }) => tab.terminals.some(p => p.terminal === terminal));
    if (matches.length !== 1) return;
    const { tab, position } = matches[0];
    if (typeof tab.id !== 'string' || !tab.id.trim() || typeof tab.name !== 'string') return;
    // Match Unified Tabs: first agent in pane order, otherwise first pane.
    const lead = tab.terminals.find(p => p.app) ?? tab.terminals[0];
    if (lead.terminal !== terminal) return;

    const ours = saved?.terminal === terminal && tab.name === saved.applied;
    if (!ours) delete runtime[key];
    if (!name && !ours) return;
    // Desktop ls currently reports an unnamed tab as its one-based position.
    const named = tab.named ?? tab.name !== String(position);
    const original = ours ? saved.original : named ? tab.name : '';
    const target = name || original;
    if (target !== tab.name) {
      await run('herdr-app', ['do', 'tab.rename', JSON.stringify({ id: tab.id, name: target })]);
    }
    if (name && name !== original) runtime[key] = { terminal, original, applied: name };
    else delete runtime[key];
  };

  // Pi does not await session_info_changed. Drain pending writes before
  // another extension instance takes over on /resume, /new or /reload.
  let pending = Promise.resolve();
  function enqueue(name: string | undefined, ctx: ExtensionContext) {
    pending = pending.then(() => sync(name, ctx)).catch(error => {
      ctx.ui.notify(`Herdr tab sync failed: ${String(error).slice(0, 160)}`, 'warning');
    });
    return pending;
  }

  pi.on('session_start', (_event, ctx) => enqueue(pi.getSessionName(), ctx));
  pi.on('session_info_changed', (event, ctx) => enqueue(event.name, ctx));
  pi.on('session_shutdown', (event, ctx) => event.reason === 'quit' ? enqueue(undefined, ctx) : pending);
}
