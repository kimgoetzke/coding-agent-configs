import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Modified for this fork: use the local Herdr test harness.
import { view } from "./tests/mod-view.mjs";
import { writeModule } from "./tests/writers.mjs";
import { Rows } from "./rows.js";

const source = name => new URL(`./${name}.js`, import.meta.url);
const turn = () => new Promise(resolve => setImmediate(resolve));

test("the local probe only finds executables and never runs them", { skip: process.platform === "win32" }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "writer path "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const name of ["claude", "codex", "copilot.cmd", "copilot.exe"]) {
    await writeFile(join(dir, name), "#!/bin/sh\necho ran > marker\n", { mode: name === "claude" ? 0o644 : 0o755 });
  }
  for (const windows of [false, true]) {
    const sh = args => ({ code: 0, stdout: execFileSync("/bin/sh", args, { cwd: dir, env: { PATH: dir }, encoding: "utf8" }) });
    const api = writeModule({ sh, home: () => dir, needsGit: () => windows }, ["available"]);
    assert.deepEqual([...await api.available()], [windows ? "copilot" : "codex"]);
  }
  assert.ok(!(await readdir(dir)).includes("marker"));
});

// Exercise the real nextCommand loop and the rendered sparkle against a remote worktree.
function setup(installed, saved = null, failure = null, { lists = null, ask = async () => ({}) } = {}) {
  const asked = [], calls = [], probes = [], labels = [];
  let command, click, field = "";
  const write = writeModule({
    needsGit: () => false, home: () => "/local",
    sh: async (args, opts) => {
      probes.push({ args, opts });
      return { code: 0, stdout: (await installed).join("\r\n") };
    },
  }, ["WRITERS", "available", "writer", "kept", "choices"]);
  write.ask = async tools => { asked.push([...tools]); return ask(tools); };
  write.gather = async ({ root, on }) => { calls.push([root, on]); return {}; };
  write.prompt = () => "project data";
  write.write = async who => { calls.push(who.id); return failure ? { error: failure } : { message: "Generated" }; };
  const make = () => {
    const el = new Proxy({}, { get: (_, method) => (...args) => {
      if (method === "when" && args[0]) args[1](el);
      if (method === "child" && typeof args[0] === "string") labels.push(args[0]);
      return el;
    } });
    return el;
  };
  // The sparkle, which takes no click while it is off or waits.
  const tool = (_t, id, _label, action, o) => {
    if (id === "git-write") click = o.off || o.still ? () => {} : (e, cx) => action(cx, e);
    return make();
  };
  const state = { new: () => ({ value: () => field, set_value: text => { field = text; }, set_auto_grow() {}, on() {} }) };
  const panel = view(source("main"), {
    write, nextCommand: () => new Promise(resolve => { command = resolve; }),
    localStorage: { getItem: key => key === "writer" ? saved : key === "writerModels" ? lists : null },
    props: () => ({}), checking: () => false, keys: () => [], app: () => null, git: { parseStatus: () => ({}) },
    TextareaState: state, InputState: state, Rows, ScrollHandle: { new() {} }, VirtualListScrollHandle: { new() {} },
    div: make, h_flex: make, svg: make, C: { tool, icon: make },
  });
  const cx = { spawn: fn => fn(cx), timer: { every() {} }, focus_handle() {}, stop_propagation() {}, notify() {}, bind_keys() {} };
  panel.init({}, cx);
  Object.assign(panel, { root: "/repo", on: "remote", sel: { kind: "work" }, status: { staged: [1], unstaged: [] } });
  panel.showDraft(JSON.stringify([panel.on, panel.root]));
  panel.setDraft(panel.draftKey, "Draft");
  const label = () => { labels.length = 0; panel.writerButton({}, 1); return labels[0]; };
  const run = async action => {
    if (action === "sparkle") { label(); click({}, cx); }
    else command(action);
    await turn();
  };
  return { panel, calls, probes, label, run, cx, asked };
}

for (const action of ["sparkle", "write"]) {
  for (const [installed, id, label] of [
    [["claude"], "claude:haiku", "Claude · Haiku"],
    [["codex"], "codex:gpt-6-luna", "Codex · GPT-6 Luna"],
    [["copilot"], "copilot:auto", "Copilot · Auto"],
    [["copilot", "codex"], "codex:gpt-6-luna", "Codex · GPT-6 Luna"],
    [["copilot", "codex", "claude"], "claude:haiku", "Claude · Haiku"],
  ]) {
    test(`${action} shows and uses ${id} with ${installed}`, async () => {
      const { panel, calls, probes, label: shown, run } = setup(installed);
      await turn();
      assert.equal(shown(), label);
      assert.equal(probes.length, 1);
      assert.equal(probes[0].opts.cwd, "/local");
      assert.equal(probes[0].opts.on, undefined);
      assert.deepEqual(Array.from(probes[0].args.slice(4)), ["claude", "codex", "copilot"]);
      assert.deepEqual(calls, []);
      await run(action);
      assert.deepEqual(calls, [["/repo", "remote"], id]);
      assert.equal(panel.message, "Generated");
      assert.equal(panel.pending.writer, undefined);
    });
  }

  test(`${action} with no CLI offers setup and leaves manual commit available`, async () => {
    const { panel, calls, run, cx, label } = setup([]);
    await turn();
    assert.match(label(), /Set up/);
    await run(action);
    assert.match(panel.note.error, /Install.*Git: Refresh/);
    assert.deepEqual(calls, []);
    let request;
    panel.ask = r => { request = r; };
    panel.commit(cx);
    assert.equal(request.message, "Draft");
  });

  for (const missing of [true, false]) {
    test(`${action} keeps a ${missing ? "missing" : "failing"} saved writer and offers the picker`, async () => {
      const { panel, calls, run, label, cx } = setup(missing ? ["claude"] : ["claude", "codex"], "codex:gpt-6.1-terra", "Login required");
      await turn();
      assert.equal(label(), "Codex · GPT-6.1 Terra");
      await run(action);
      assert.deepEqual(calls, missing ? [] : [["/repo", "remote"], "codex:gpt-6.1-terra"]);
      assert.equal(panel.message, "Draft");
      assert.equal(panel.note.writer, true);
      assert.match(panel.note.error, missing ? /unavailable/ : /Login required/);
      let menu;
      panel.menu = m => { menu = m; };
      panel.chooseWriter(cx);
      await turn();
      assert.equal(menu.writer, "codex:gpt-6.1-terra");
      assert.equal(panel.pending.writer, undefined);
    });
  }
}

test("a pending probe never queues generation or replaces a picker choice", async () => {
  let finish;
  const { panel, calls, label, run, cx } = setup(new Promise(resolve => { finish = resolve; }));
  assert.match(label(), /Checking/);
  await run("sparkle");
  await run("write");
  await panel.act({ op: "writer", id: "claude:sonnet" }, cx);
  finish(["claude", "codex"]);
  await turn();
  assert.equal(panel.pending.writer, "claude:sonnet");
  assert.equal(label(), "Claude · Sonnet");
  assert.deepEqual(calls, []);
});

test("the palette reveals a hidden recipient before sending the diff", async () => {
  const { panel, calls, run, label } = setup(["copilot"]);
  await turn();
  panel.view = "refs";
  panel.sel = null;
  await run("write");
  assert.deepEqual(calls, []);
  assert.equal(panel.view, "graph");
  assert.equal(panel.sel.kind, "work");
  assert.equal(label(), "Copilot · Auto");
  await run("write");
  assert.equal(calls[1], "copilot:auto");
});

test("refresh cannot send to a newly detected provider before it is shown", async () => {
  const tools = ["codex"];
  const { panel, calls, run, label } = setup(tools);
  panel.refresh = () => {};
  await turn();
  assert.equal(label(), "Codex · GPT-6 Luna");
  tools.push("claude");
  await run("refresh");
  await run("write");
  assert.deepEqual(calls, []);
  assert.equal(label(), "Claude · Haiku");
  await run("write");
  assert.equal(calls[1], "claude:haiku");
});

test("a failed check leaves the draft and does not guess a writer", async () => {
  const installed = Promise.reject(new Error("PATH unavailable"));
  const { panel, calls, run } = setup(installed);
  await turn();
  await run("write");
  assert.match(panel.note.error, /PATH unavailable/);
  assert.deepEqual(calls, []);
  assert.equal(panel.message, "Draft");
});

const LISTS = { claude: [["haiku", "Haiku 5.5"], ["opus", "Opus 5.6"]] };

test("opening the panel and writing start no program for its models", async () => {
  const { asked, run, label } = setup(["claude", "codex"]);
  await turn();
  label();
  await run("write");
  assert.deepEqual(asked, []);
});

test("Git: Refresh asks the installed programs, also when a check is already running", async () => {
  let finish;
  const { panel, asked, run } = setup(new Promise(resolve => { finish = resolve; }), null, null, { ask: async () => LISTS });
  panel.refresh = () => {};
  await run("refresh");
  assert.deepEqual(asked, [], "not before it is known what is installed");
  finish(["claude"]);
  await turn();
  assert.deepEqual(asked, [["claude"]]);
  assert.deepEqual(JSON.parse(panel.pending.writerModels), LISTS);
});

test("the first picker waits for the lists, and the next ones open at once", async () => {
  let answer;
  const { panel, asked, cx } = setup(["claude", "codex"], null, null, { ask: () => new Promise(resolve => { answer = resolve; }) });
  const menus = [];
  panel.menu = m => menus.push(m);
  await turn();
  panel.chooseWriter(cx);
  panel.chooseWriter(cx);
  await turn();
  assert.equal(menus.length, 0);
  // Codex didn't say: its built-in models are offered.
  answer(LISTS);
  await turn();
  assert.equal(menus.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(menus[0].groups)), [
    { name: "Claude", missing: false, writers: [{ id: "claude:haiku", title: "Haiku 5.5" }, { id: "claude:opus", title: "Opus 5.6" }] },
    { name: "Codex", missing: false, writers: [{ id: "codex:gpt-6-luna", title: "GPT-6 Luna" }, { id: "codex:gpt-6.1-terra", title: "GPT-6.1 Terra" }] },
  ]);
  panel.chooseWriter(cx);
  assert.equal(menus.length, 2);
  assert.equal(asked.length, 1);
});

test("a kept list opens the picker at once, and is asked for again behind it", async () => {
  const { panel, asked, cx } = setup(["claude"], null, null, { lists: JSON.stringify(LISTS), ask: async () => ({ claude: [["opus", "Opus 6"]] }) });
  let menu;
  panel.menu = m => { menu = m; };
  await turn();
  panel.chooseWriter(cx);
  assert.equal(menu.groups[0].writers[1].title, "Opus 5.6");
  await turn();
  assert.equal(asked.length, 1);
  panel.chooseWriter(cx);
  // The writer in use stays among them, though the program no longer lists it.
  assert.deepEqual(Array.from(menu.groups[0].writers, w => w.id), ["claude:opus", "claude:haiku"]);
});

test("a live list never changes the default writer", async () => {
  const { panel, label } = setup(["claude"], null, null, { lists: JSON.stringify({ claude: [["opus", "Opus 5.6"], ["haiku", "Haiku 5.5"]] }) });
  await turn();
  assert.equal(panel.chosenWriter.id, "claude:haiku");
  assert.match(label(), /Haiku/);
});

test("a saved model that no list has is still used", async () => {
  const { panel, calls, run, label } = setup(["claude"], "claude:claude-opus-5-5", null, { lists: JSON.stringify(LISTS) });
  await turn();
  assert.equal(label(), "Claude · claude-opus-5-5");
  await run("write");
  assert.equal(calls[1], "claude:claude-opus-5-5");
  assert.equal(panel.message, "Generated");
});
