// node --test packages/git-panel/mods/git-panel/commit-key.test.mjs
// Cmd+Enter in the commit message commits the text as it was typed. Herdr's own field answers the
// key with a line break first, so the panel binds it before the field gets it.
import test from "node:test";
import assert from "node:assert/strict";
// Modified for this fork: use the local Herdr test harness.
import { view, events, functionsFrom } from "./tests/mod-view.mjs";
import { Rows } from "./rows.js";

const main = new URL("./main.js", import.meta.url);
const controls = new URL("./controls.js", import.meta.url);

// A text field that knows its handlers, and answers Cmd+Enter as Herdr 0.1.21's does.
function field() {
  const on = {};
  let text = "";
  const say = (name, e) => (on[name] ?? []).forEach(f => f(e, { notify() {}, timer: { after() {} } }));
  return {
    on(name, f) { (on[name] ??= []).push(f); }, value: () => text, set_value(v) { text = v; }, set_auto_grow() {}, say,
    type(v) { text = v; say("change"); },
    ownCmdEnter(at) { text = `${text.slice(0, at)}\n${text.slice(at)}`; say("change"); say("submit", { secondary: true, shift: false }); },
  };
}

// The panel as it starts, on `platform`. `bound` is what it bound, `press()` a command that arrives.
async function start(platform = "macos") {
  const { cx } = events(), bound = [], asked = [];
  const app = { keymap: [{ section: "global", keys: "cmd-t", action: "tab.new" }] };
  let arrive;
  const input = field();
  const panel = view(main, {
    props: () => null, checking: () => false, keys: () => app.keymap, app: () => ({ platform }), C: functionsFrom(controls, { window: () => null }, ["hasKeyboard"]),
    localStorage: { getItem: () => null, setItem() {} }, nextCommand: () => new Promise(done => { arrive = done; }),
    Rows, ScrollHandle: { new: () => ({}) }, VirtualListScrollHandle: { new: () => ({}) }, TextareaState: { new: () => input }, InputState: { new: field },
    git: { parseStatus: () => ({ staged: [], unstaged: [] }) }, write: { kept: () => ({}), available: async () => { throw new Error("no writer"); } },
  });
  Object.assign(cx, { focus_handle: () => ({}), bind_keys(list) { bound.push(...list.map(b => ({ ...b }))); } });
  cx.timer.every = () => {};
  panel.init({}, cx);
  Object.assign(panel, { draftKey: "here", status: { staged: [1], unstaged: [], branch: "main" }, ask: request => { asked.push(request.message); } });
  const press = async command => { arrive(command); await new Promise(done => setTimeout(done, 0)); };
  return { panel, input, bound, asked, press, app, cx };
}

test("Cmd+Enter is bound as deep as the message field, and Ctrl+Enter elsewhere", async () => {
  const context = "mod == git-panel > GitCommitMessage > Input";
  assert.deepEqual((await start()).bound, [{ keystroke: "cmd-enter", action: "git-panel.commit", context }]);
  assert.deepEqual((await start("windows")).bound, [{ keystroke: "ctrl-enter", action: "git-panel.commit", context }]);
  assert.deepEqual((await start("linux")).bound.map(b => b.keystroke), ["ctrl-enter"]);
});

test("the Commit button's tooltip names the key of the platform", () => {
  for (const [platform, key] of [["macos", "Cmd"], ["windows", "Ctrl"], ["linux", "Ctrl"]]) {
    const tips = new Map();
    const element = () => {
      const el = new Proxy({}, { get: (_, method) => (...args) => {
        if (method === "when" && args[0]) args[1](el);
        return el;
      } });
      return el;
    };
    const C = new Proxy({}, { get: (_, kind) => (_t, id, _label, _action, o) => {
      if (kind === "button") tips.set(id, o.tip);
      return element();
    } });
    const panel = view(main, { C, app: () => ({ platform }), div: element, h_flex: element, v_flex: element, svg: element,
      focused: () => null, Scrollbar: { vertical: element }, Textarea: { new: element } });
    Object.assign(panel, { status: { staged: [], unstaged: [], branch: "main" }, message: "", drafts: new Map(),
      lists: { work: new Rows({ is_focused: () => false }, { scroll_to_item() {} }) }, draws: 1, pressed: 0,
      pushTarget: () => null, current: () => null, writerButton: element });
    panel.work({});
    assert.equal(tips.get("git-commit"), `Commit (${key}+Enter in the message)`);
  }
});

test("the key commits the message as typed, only while the field has the keyboard", async () => {
  const { input, asked, press } = await start();
  input.type("fix: the bug");
  await press("commit");
  assert.deepEqual(asked, [], "the keyboard is elsewhere");
  input.say("focus");
  await press("commit");
  assert.deepEqual(asked, ["fix: the bug"]);
  input.say("blur");
  await press("commit");
  assert.equal(asked.length, 1);
});

test("a field that gets the key itself adds its line break, and nothing is committed", async () => {
  const { input, asked } = await start();
  input.say("focus");
  input.type("fix: the bug");
  input.ownCmdEnter(8);
  assert.deepEqual([input.value(), asked], ["fix: the\n bug", []]);
});
