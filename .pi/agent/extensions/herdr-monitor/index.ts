import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Text } from '@earendil-works/pi-tui';
import { Type } from 'typebox';
import { bridgeDialogs, deliver } from './delivery.ts';
import { compactText, createHerdr } from './herdr.ts';
import { Monitor, type Notice, type Watch } from './monitor.ts';

const STATE = 'herdr-monitor-watch';
const CARD = 'herdr-monitor-card';

interface SavedWatch {
  owner: string;
  record: Watch;
}

function noticeText(notice: Notice): string {
  return `${notice.worker} · ${notice.kind}: ${notice.text}`;
}

export default function herdrMonitor(pi: ExtensionAPI) {
  const self = process.env.HERDR_PANE_ID;
  if (process.env.HERDR_ENV !== '1' || !self) return;
  bridgeDialogs(pi);
  const herdr = createHerdr((args, options) => pi.exec('herdr', args, options));
  let monitor: Monitor | undefined;

  pi.registerEntryRenderer<Notice>(CARD, (entry, _options, theme) => {
    if (!entry.data) return undefined;
    return new Text(`${theme.fg('accent', 'Herdr')} ${noticeText(entry.data)}`, 0, 0);
  });

  pi.on('session_start', async (_event, ctx) => {
    if (!ctx.hasUI) return;
    const owner = ctx.sessionManager.getSessionId();
    const current = new Monitor(herdr, self, {
      save: (record) => pi.appendEntry<SavedWatch>(STATE, { owner, record }),
      show: (notice) => {
        pi.appendEntry<Notice>(CARD, notice);
        ctx.ui.notify(noticeText(notice), ['result', 'settled'].includes(notice.kind) ? 'info' : 'warning');
        deliver(pi.sendMessage, notice);
      },
    });
    monitor = current;
    // Watch ownership follows the Pi session, not the active conversation branch.
    const records = ctx.sessionManager.getEntries().flatMap((entry) => {
      if (entry.type !== 'custom' || entry.customType !== STATE) return [];
      const saved = entry.data as SavedWatch | undefined;
      return saved?.owner === owner ? [saved.record] : [];
    });
    try { await current.restore(records); }
    catch (error) {
      if (monitor === current) ctx.ui.notify(`Herdr watch recovery failed: ${compactText(String(error))}`, 'warning');
    }
  });

  pi.on('session_shutdown', () => {
    monitor?.dispose();
    monitor = undefined;
  });

  const requireMonitor = () => {
    if (!monitor) throw new Error('Herdr monitoring requires an interactive or RPC Pi session in Herdr.');
    return monitor;
  };
  const status = async () => (await requireMonitor().status()).join('\n') || 'No Herdr workers watched.';
  const unwatch = (target: string) => requireMonitor().unwatch(target) ? `Stopped watching ${target}.` : 'No matching watch.';
  const display = async (ctx: ExtensionContext, operation: () => string | Promise<string>) => {
    try { ctx.ui.notify(await operation(), 'info'); }
    catch (error) { ctx.ui.notify(compactText(String(error)), 'warning'); }
  };

  pi.registerCommand('herdr-watch', {
    description: 'Watch an existing Herdr worker by name or pane ID without prompting it',
    handler: async (args, ctx) => display(ctx, async () => `Watching ${await requireMonitor().watch(args.trim(), undefined, true)}.`),
  });
  pi.registerCommand('herdr-unwatch', {
    description: 'Stop watching a Herdr worker without closing it',
    handler: async (args, ctx) => display(ctx, () => unwatch(args.trim())),
  });
  pi.registerCommand('herdr-status', {
    description: 'Show watched Herdr workers and their latest updates',
    handler: async (_args, ctx) => display(ctx, status),
  });

  pi.registerTool({
    name: 'herdr_monitor',
    label: 'Herdr monitor',
    description: 'Watch or unwatch a Herdr worker, submit an authorised watched prompt, or show status. Results, questions, blocks and errors wake Pi.',
    parameters: Type.Object({
      action: Type.Union([Type.Literal('watch'), Type.Literal('prompt'), Type.Literal('unwatch'), Type.Literal('status')]),
      target: Type.Optional(Type.String({ description: 'Herdr agent name or pane ID' })),
      prompt: Type.Optional(Type.String({ description: 'Task to send for action prompt only' })),
      reportUnmarked: Type.Optional(Type.Boolean({ description: 'Report unmarked turn completions for an existing worker, such as an adopted Pi session' })),
    }),
    executionMode: 'sequential',
    async execute(_id, { action, target, prompt, reportUnmarked }) {
      if (action !== 'status' && !target?.trim()) throw new Error('Provide a Herdr agent name or pane ID.');
      if (action === 'prompt' && !prompt?.trim()) throw new Error('Provide the authorised worker prompt.');
      const worker = target?.trim() ?? '';
      let text: string;
      switch (action) {
        case 'status': text = await status(); break;
        case 'unwatch': text = unwatch(worker); break;
        case 'watch': text = `Watching ${await requireMonitor().watch(worker, undefined, reportUnmarked)}.`; break;
        case 'prompt': {
          const label = await requireMonitor().watch(worker, prompt);
          text = `Prompt submission started for ${label}. Herdr will report any failure; do not resubmit automatically.`;
        }
      }
      return { content: [{ type: 'text', text }], details: undefined };
    },
  });
}
