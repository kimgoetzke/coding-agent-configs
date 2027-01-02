import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Modified for this fork: use the local Herdr test harness.
import { events, functionsFrom, view } from "./tests/mod-view.mjs";
import * as git from "./git.js";
import { layout as lanes } from "./lanes.js";

const source = name => new URL(`./${name}.js`, import.meta.url);

function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "git-panel-probe-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  let root = join(base, "main"), chosen = join(root, ".worktrees", "topic's checkout");
  // Without Git's own variables. A hook in a linked worktree gets GIT_DIR, and with it these
  // commands would run against the checkout the tests are in, not the folder made for them.
  const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  const env = { ...own, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", CDPATH: base };
  mkdirSync(join(base, ".git")); // A relative cd to .git must ignore CDPATH.
  mkdirSync(root);
  const exec = (command, args, { cwd, on }) => {
    assert.equal(on, "test-machine");
    const result = spawnSync(command, args, { cwd, env, encoding: "utf8" });
    if (result.error) throw result.error;
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  const run = (...args) => {
    const r = exec("git", args, { cwd: root, on: "test-machine" });
    assert.equal(r.code, 0, r.stderr);
  };
  run("init", "-qb", "main");
  run("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Initial", "--allow-empty");
  run("worktree", "add", "-qb", "topic", chosen);
  // The folders as Git names them. On Windows those are not the paths they were made under
  // (forward slashes, no short names), and the panel shows and watches Git's: the shell's own
  // name for the common folder there (/c/Users/...) is one Herdr can't watch.
  const said = (command, args, cwd) => {
    const r = exec(command, args, { cwd, on: "test-machine" });
    assert.equal(r.code, 0, r.stderr);
    return r.stdout.trim();
  };
  chosen = said("git", ["rev-parse", "--show-toplevel"], chosen);
  root = said("git", ["rev-parse", "--show-toplevel"], root);
  const common = `${root}/.git`;
  return { root, chosen, common, run, exec };
}

function selected(root, chosen, exec) {
  // sh.js's `sh`, as git-guard imports it.
  const ops = functionsFrom(source("git-guard"), { exec, sh: (args, options) => exec("sh", args, options) }, ["probe", "guard"]);
  const panel = view(source("main"), { ops, git, exec, lanes, VirtualListScrollHandle: { new: () => ({}) } });
  Object.assign(panel, {
    pin: { cwd: root, on: "test-machine" }, input: { value: () => "" }, find: { value: () => "", set_value() {} }, drafts: new Map(),
    pending: {}, bad: new Set(), choice: {}, watch() {}, survey() {}, load() {},
  });
  const folder = panel.folder();
  panel.choice[folder] = chosen;
  const { cx, settle } = events();
  const refresh = async () => { panel.refresh(cx); await settle(); };
  return { panel, folder, refresh, guard: ops.guard };
}

test("branch deletion errors offer checkout navigation or a refresh without retrying", async t => {
  const { root, chosen, exec, run } = fixture(t);
  const on = "test-machine", sh = (args, options) => exec("sh", args, options);
  const { guard, probe } = functionsFrom(source("git-guard"), { exec, sh }, ["guard", "probe"]);
  const ops = functionsFrom(source("ops"), { exec, sh, guard, probe, READ: git.READ }, ["probe", "perform"]);
  const checkout = functionsFrom(source("checkout"), {
    sh, spaces: () => [{ id: "s1", machine: on, tabs: [{ id: "t1" }] }],
    panes: () => [{ tab: "t1", terminal: "term", pane: "p1", cwd: chosen }],
  }, ["find"]);
  const actions = [], clicks = new Map();
  const element = () => {
    const el = new Proxy({}, { get: (_, method) => (...args) => {
      if (method === "when" && args[0]) args[1](el);
      return el;
    } });
    return el;
  };
  // A control of controls.js, with what a click on it runs.
  const C = new Proxy({}, { get: () => (_t, id, ...args) => {
    const action = args.find(arg => typeof arg === "function");
    if (action) clicks.set(id, (e, cx) => action(cx, e));
    return element();
  } });
  const panel = view(source("main"), {
    ops, checkout, git, exec, lanes, C, focused: () => ({ tab: "original" }),
    run: (command, args) => actions.push([command, { ...args }]),
    div: element, v_flex: element, h_flex: element, svg: element,
  });
  Object.assign(panel, {
    pin: { cwd: root, on }, input: { value: () => "" }, find: { value: () => "" }, drafts: new Map(),
    surveys: new Map(), pending: {}, choice: {}, watch() {}, survey() {}, load() {},
  });
  const { cx, settle } = events();
  cx.stop_propagation = () => {};
  panel.refresh(cx);
  await settle();
  assert.equal(panel.error, null);
  const tip = panel.status.oid;
  const remove = async (name, force = false) => {
    await panel.act({ op: "branch-delete", root, on, name, force, expect: { branch: "main", refs: [[`refs/heads/${name}`, tip]] } }, cx);
    await settle();
    clicks.clear();
    panel.head({});
  };
  for (const force of [false, true]) {
    await remove("topic", force);
    assert.ok(!clicks.has("git-note-refresh"));
    clicks.get("git-note-checkout")({}, cx);
    await settle();
    assert.deepEqual(actions.splice(0), [["tab.select", { id: "t1" }], ["pane.focus", { pane: "p1" }]]);
    assert.equal(panel.note, null);
  }
  await remove("gone");
  assert.ok(!clicks.has("git-note-checkout"));
  run("branch", "gone");
  clicks.get("git-note-refresh")({}, cx);
  await settle();
  assert.equal(panel.note, null);
  assert.ok(panel.heads.some(h => h.name === "gone"));
  assert.ok(panel.heads.some(h => h.name === "topic"));
  assert.equal(panel.status.branch, "main");
});

test("removing the selected worktree clears its saved choice and reloads the pane's checkout", async t => {
  const { root, chosen, common, exec, run } = fixture(t);
  const { panel, folder, refresh, guard } = selected(root, chosen, exec);
  await refresh();
  assert.equal(panel.root, chosen);
  assert.equal(panel.common, common);
  run("worktree", "remove", chosen);
  await refresh();
  assert.equal(panel.error, null);
  assert.equal(panel.choice[folder], undefined);
  assert.equal(panel.pending.choice, "{}");
  assert.match(await guard(chosen, "test-machine", assert.fail, { branch: "topic" }), /no longer the same Git checkout/);
  await refresh();
  assert.equal(panel.root, root);
  assert.equal(panel.common, common);
  assert.equal(panel.error, null);
});

test("a connection failure keeps the selected worktree until a refresh succeeds", async t => {
  const { root, chosen, exec } = fixture(t);
  let online = false;
  const { panel, folder, refresh } = selected(root, chosen, (...args) => {
    if (!online) throw new Error("Machine unreachable");
    return exec(...args);
  });
  await refresh();
  assert.equal(panel.error, "Machine unreachable");
  assert.equal(panel.choice[folder], chosen);
  assert.equal(panel.pending.choice, undefined);
  assert.equal(panel.bad.has(chosen), false);
  online = true;
  await refresh();
  assert.equal(panel.root, chosen);
  assert.equal(panel.error, null);
});

test("denied access reports an error and keeps the selected worktree for retry",
  { skip: (process.getuid?.() === 0 && "root bypasses directory permissions") || (process.platform === "win32" && "chmod denies nothing on Windows") }, async t => {
    const { root, chosen, exec } = fixture(t);
    const { panel, folder, refresh } = selected(root, chosen, exec);
    chmodSync(chosen, 0);
    try {
      await refresh();
      assert.match(panel.error, /Permission denied/);
      assert.equal(panel.choice[folder], chosen);
      assert.equal(panel.pending.choice, undefined);
    } finally { chmodSync(chosen, 0o700); }
    await refresh();
    assert.equal(panel.root, chosen);
    assert.equal(panel.error, null);
  });
