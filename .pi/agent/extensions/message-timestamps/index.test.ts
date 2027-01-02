import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Pi supplies the TUI module at load time.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@earendil-works/pi-tui") {
      const stub = 'export class Text { constructor(text) { this.render = () => text.split("\\n"); } }';
      return { url: `data:text/javascript,${encodeURIComponent(stub)}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const { default: timestamps } = await import("./index.ts");

function session() {
  const handlers = new Map<string, Function>();
  const renderers = new Map<string, Function>();
  const entries: { customType: string; data: unknown }[] = [];
  const on = (event: string, handler: Function) => handlers.set(event, handler);
  timestamps({
    on,
    events: { on },
    registerMessageRenderer() {},
    registerEntryRenderer: (key: string, renderer: Function) => renderers.set(key, renderer),
    appendEntry: (customType: string, data: unknown) => entries.push({ customType, data }),
  } as unknown as ExtensionAPI);
  return {
    entries,
    emit: (event: string, data: unknown, mode = "tui") => handlers.get(event)?.(data, { mode, hasUI: true }),
    render(saved = entries) {
      const theme = { fg: (_colour: string, text: string) => text };
      return saved.flatMap(entry => renderers.get(entry.customType)!(entry, {}, theme).render(80));
    },
  };
}

const start = new Date(2027, 0, 2, 10, 15, 14);
const reply = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done" }] };

test("submission stays unchanged and its original time survives delayed delivery and resume", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const chat = session();
  const input = { source: "interactive", text: "Test this" };
  const result = await chat.emit("input", input);
  assert.equal(result?.action ?? "continue", "continue");
  assert.equal(input.text, "Test this");
  t.mock.timers.tick(5000);
  const message = { role: "user", content: input.text, timestamp: Date.now() };
  chat.emit("message_start", { message });
  chat.emit("message_end", { message });
  // Pi persists the prompt only after the message_end handlers return.
  assert.deepEqual(chat.render(), []);
  assert.equal(chat.emit("context", { messages: [message] }), undefined);
  chat.emit("message_start", { message: reply });
  const expected = ["Sent · 02 Jan 2027 · 10:15:14"];
  assert.deepEqual(chat.render(), expected);
  assert.deepEqual(session().render(JSON.parse(JSON.stringify(chat.entries))), expected);
});

test("only the final settled answer gets a receipt, timed from submission", t => {
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const chat = session();
  chat.emit("input", { source: "interactive", text: "Test" });
  chat.emit("message_start", { message: { role: "user", timestamp: Date.now() } });
  chat.emit("agent_end", { messages: [reply] });
  assert.equal(chat.entries.length, 1);
  t.mock.timers.tick(75000);
  chat.emit("agent_end", { messages: [reply] });
  chat.emit("agent_settled", { aborted: false });
  assert.deepEqual(chat.render(), [
    "Sent · 02 Jan 2027 · 10:15:14",
    "Received · 02 Jan 2027 · 10:16:29 · Took 1m 15s",
  ]);
});

test("aborted, failed and tool-only endings never reuse an earlier answer", () => {
  const chat = session();
  for (const last of [{ ...reply, stopReason: "error" }, { role: "toolResult" },
    { ...reply, content: [{ type: "thinking" }] }, reply]) {
    chat.emit("agent_end", { messages: [reply, last] });
    chat.emit("agent_settled", { aborted: last === reply });
  }
  assert.deepEqual(chat.render(), []);
});

test("steering and follow-ups keep their submission times when delivered out of order", t => {
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const chat = session();
  const queue = (text: string, streamingBehavior: string, source = "interactive") => {
    chat.emit("input", { source, text, streamingBehavior });
    return { role: "user", content: [{ type: "text", text }], timestamp: Date.now() };
  };
  const followUp = queue("Then test", "followUp");
  t.mock.timers.tick(2000);
  const steer = queue("Fix this first", "steer");
  t.mock.timers.tick(1000);
  const injected = queue("Extension", "followUp", "extension");
  assert.deepEqual(chat.render(), []);
  chat.emit("message_start", { message: steer });
  assert.deepEqual(chat.render(), []);
  chat.emit("message_start", { message: followUp });
  assert.deepEqual(chat.render(), ["Sent · 02 Jan 2027 · 10:15:16"]);
  chat.emit("message_start", { message: injected });
  chat.emit("context", { messages: [steer, followUp, injected] });
  assert.deepEqual(chat.render(), [
    "Sent · 02 Jan 2027 · 10:15:16",
    "Sent · 02 Jan 2027 · 10:15:14",
  ]);
});

test("completed dialogues keep both times, the actual decision and the wait", t => {
  t.mock.timers.enable({ apis: ["Date"], now: start });
  t.mock.timers.tick(40000);
  for (const [outcome, request, decision] of [
    ["answered", "Question asked", "Answered"],
    ["chat", "Question asked", "Switched to chat"],
    ["approve", "Approval requested", "Approved"],
    ["deny", "Approval requested", "Denied"],
    ["explain", "Approval requested", "Explanation requested"],
  ]) {
    const chat = session();
    chat.emit("message-timestamps:dialog", { startedAt: start.getTime(), outcome });
    assert.deepEqual(chat.render(), [
      `${request} · 02 Jan 2027 · 10:15:14`,
      `${decision} · 02 Jan 2027 · 10:15:54 · Waited 40s`,
    ]);
  }
});
