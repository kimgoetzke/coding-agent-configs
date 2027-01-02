import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

const ENTRY = "message-timestamps";
const dialogLabels = {
  answered: ["Question asked", "Answered"],
  chat: ["Question asked", "Switched to chat"],
  approve: ["Approval requested", "Approved"],
  deny: ["Approval requested", "Denied"],
  explain: ["Approval requested", "Explanation requested"],
} as const;

type Dialog = { startedAt: number; outcome: keyof typeof dialogLabels };
type Stamp =
  | { label: "Sent" | "Received"; at: number; startedAt?: number }
  | (Dialog & { at: number });

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function formatDuration(startedAt: number, endedAt: number): string {
  const totalSeconds = Math.max(0, Math.round((endedAt - startedAt) / 1000));
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const remainingSeconds = totalSeconds % 60;
  return remainingSeconds === 0 ? `${minutes}m` : `${minutes}m ${remainingSeconds}s`;
}

function formatTimestamp(date: Date): string {
  const day = String(date.getDate()).padStart(2, "0");
  const month = MONTHS[date.getMonth()];
  const year = date.getFullYear();
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const seconds = String(date.getSeconds()).padStart(2, "0");
  return `${day} ${month} ${year} · ${hours}:${minutes}:${seconds}`;
}

export default function messageTimestampsExtension(pi: ExtensionAPI) {
  let pendingAt: number | undefined;
  const queued: { text: string; interactive: boolean }[] = [];
  let submittedAt: number | undefined;
  let sentPending = false;
  let hasReply = false;

  // Older sessions stored custom messages rather than display-only entries.
  pi.registerMessageRenderer("submit-timestamp", (message, _options, theme) =>
    new Text(theme.fg("accent", String(message.content)), 1, 0, line => theme.bg("userMessageBg", line)),
  );
  pi.registerMessageRenderer("agent-response-timestamp", (message, _options, theme) =>
    new Text(theme.fg("accent", String(message.content)), 0, 0),
  );

  pi.registerEntryRenderer<Stamp>(ENTRY, ({ data }, _options, theme) => {
    if (!data) return;
    const at = formatTimestamp(new Date(data.at));
    if ("outcome" in data) {
      const [request, decision] = dialogLabels[data.outcome];
      const asked = `${request} · ${formatTimestamp(new Date(data.startedAt))}`;
      const answered = `${decision} · ${at} · Waited ${formatDuration(data.startedAt, data.at)}`;
      return new Text(theme.fg("accent", asked) + "\n" + theme.fg("accent", answered), 1, 0);
    }
    const took = data.startedAt === undefined ? "" : ` · Took ${formatDuration(data.startedAt, data.at)}`;
    return new Text(theme.fg("accent", `${data.label} · ${at}${took}`), 1, 0);
  });

  // Keep the two times together even when multiple tool calls overlap.
  pi.events.on("message-timestamps:dialog", (data) => {
    const { startedAt, outcome } = data as Dialog;
    if (!Number.isFinite(startedAt) || !Object.hasOwn(dialogLabels, outcome)) return;
    pi.appendEntry<Stamp>(ENTRY, { startedAt, outcome, at: Date.now() });
  });

  // Capture submission before preflight/compaction, but only stamp delivered messages.
  pi.on("input", (event, ctx) => {
    if (ctx.mode !== "tui") return;
    const interactive = event.source === "interactive";
    if (event.streamingBehavior) {
      queued.push({ text: event.text, interactive });
    } else {
      pendingAt = interactive ? Date.now() : undefined;
    }
  });

  // Pi saves the prompt after message_end. Append its timestamp before the
  // next message in a batch, or before the model request for the last prompt.
  function flushSent() {
    if (!sentPending || submittedAt === undefined) return;
    sentPending = false;
    pi.appendEntry<Stamp>(ENTRY, { label: "Sent", at: submittedAt });
  }

  pi.on("context", flushSent);
  pi.on("message_start", ({ message }) => {
    flushSent();
    if (message.role !== "user") return;
    if (pendingAt !== undefined) {
      submittedAt = pendingAt;
      pendingAt = undefined;
    } else {
      // Steering can overtake follow-ups. Pi timestamps each message at enqueue.
      // Fall back to queue order for expanded templates and skills.
      if (!queued.length) return;
      const text = typeof message.content === "string"
        ? message.content
        : message.content.find(block => block.type === "text")?.text;
      const index = queued.findIndex(input => input.text === text);
      const [input] = queued.splice(index < 0 ? 0 : index, 1);
      if (!input.interactive) return;
      submittedAt = message.timestamp;
    }
    sentPending = true;
  });

  // Retries and queued follow-ups can produce several agent_end events before idle.
  pi.on("agent_end", ({ messages }) => {
    flushSent(); // A run can end before the model request.
    const last = messages.at(-1);
    hasReply = last?.role === "assistant" && last.stopReason === "stop" &&
      last.content.some(block => block.type === "text" && block.text.trim());
  });

  pi.on("agent_settled", ({ aborted }, ctx) => {
    if (ctx.mode === "tui" && !aborted && hasReply) {
      pi.appendEntry<Stamp>(ENTRY, { label: "Received", at: Date.now(), startedAt: submittedAt });
    }
    queued.length = 0;
    pendingAt = undefined;
    submittedAt = undefined;
    hasReply = false;
  });
}
