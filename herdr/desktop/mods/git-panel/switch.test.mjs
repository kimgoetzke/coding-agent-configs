// node --test packages/git-panel/mods/git-panel/switch.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Modified for this fork: use the local Herdr test harness.
import { functionsFrom, view } from "./tests/mod-view.mjs";
import * as git from "./git.js";

const source = name => new URL(`./${name}.js`, import.meta.url);
const plain = (value) => JSON.parse(JSON.stringify(value));

// The panel with these refs. `menu(sha)` opens the menu of a commit as a right-click does and gives
// its items, and `asked()` is the request the last chosen one left.
const fixture = ({ heads = [], remotes = [], tags = [], branch = "main", oid = null, commits, root = "/repo", ...host }) => {
  let overlay, requested;
  const { rows } = functionsFrom(source("menu"), { forgeOf: () => ({}), openOverlay() {}, ops: { request: (r) => { requested = r; } } }, ["rows"]);
  const panel = view(source("main"), {
    git, any: () => true, height: () => 100, openOverlay: (data) => { overlay = data; },
    focused: () => ({ tab: "tab", pane: "pane" }), run() {}, ...host,
    lanes: (list) => ({ rows: list.map(() => ({ lane: 0, lines: [] })), width: 1 }),
  });
  Object.assign(panel, { root, on: null, heads, remotes, tags, remoteNames: ["origin"], hub: null, sel: null, status: { branch, oid, staged: [], unstaged: [] } });
  panel.history(commits.map((sha) => ({ sha, parents: [], subject: "A commit" })), false, 1000);
  const menu = (sha) => { panel.rowMenu(sha, panel.pills.get(sha)); return rows(overlay.props.menu); };
  return { panel, menu, asked: () => plain(requested) };
};
const head = (name, sha, more) => ({ name, sha, upstream: null, checkedOut: false, ...more });
const remote = (name, sha) => ({ name: `origin/${name}`, remote: "origin", branch: name, sha });
const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40);
const moves = (list) => plain(list.filter((r) => /^(Switch|Go) to/.test(r.label ?? "")).map((r) => r.label));

test("a commit's menu switches to the branch on it, and not to the one HEAD is on", () => {
  const { menu, asked } = fixture({ commits: [A, B, C], oid: A, heads: [head("main", A), head("side", B)], tags: [{ name: "v1", sha: C }] });
  assert.deepEqual(moves(menu(A)), []);
  assert.deepEqual(moves(menu(C)), [], "a tag is no branch");

  const list = menu(B), labels = list.map((r) => r.label);
  assert.deepEqual(moves(list), ["Switch to branch"]);
  assert.equal(labels.indexOf("New branch here…"), labels.indexOf("Switch to branch") + 1);
  // One line above the group, whether or not there is a branch to switch to.
  assert.deepEqual(plain(list.filter((r) => r.rule).map((r) => r.label)), ["Switch to branch"]);
  assert.deepEqual(plain(menu(A).filter((r) => r.rule).map((r) => r.label)), ["New branch here…"]);

  list.find((r) => r.label === "Switch to branch").act();
  assert.deepEqual(asked(), { root: "/repo", on: null, op: "switch", branch: "side", expect: { refs: [["refs/heads/side", B]] } });
});

test("several branches on a commit are named, and one open in another worktree is gone to", () => {
  const { menu, asked } = fixture({ commits: [A], oid: A, heads: [head("main", A), head("one", A), head("two", A, { checkedOut: true })] });
  const list = menu(A);
  assert.deepEqual(moves(list), ["Switch to one", "Go to open checkout of two"]);
  list.find((r) => r.label === "Go to open checkout of two").act();
  assert.deepEqual(asked(), { root: "/repo", on: null, op: "open-checkout", branch: "two" });

  const alone = fixture({ commits: [A, B], oid: A, heads: [head("main", A), head("two", B, { checkedOut: true })] });
  assert.deepEqual(moves(alone.menu(B)), ["Go to open checkout"]);
});

test("a remote branch leads to the local one that tracks it, or to a new one", () => {
  const { menu, asked } = fixture({
    commits: [A, B, C], oid: A,
    heads: [head("main", A, { upstream: "origin/main" }), head("mine", A, { upstream: "origin/topic" }), head("taken", A), head("synced", C, { upstream: "origin/synced" })],
    remotes: [remote("main", B), remote("topic", B), remote("new", B), remote("taken", B), remote("synced", C)],
  });
  // origin/main belongs to the branch HEAD is on, and the name of origin/taken is another branch's.
  const list = menu(B);
  assert.deepEqual(moves(list), ["Switch to mine", "Switch to origin/new"]);
  list.find((r) => r.label === "Switch to origin/new").act();
  assert.deepEqual(asked(), {
    root: "/repo", on: null, op: "pick-branch", row: { name: "origin/new", branch: "new", ref: "refs/remotes/origin/new", remote: true },
    expect: { branch: "main", refs: [["refs/remotes/origin/new", B]] },
  });
  // In the same place as its remote branch it is one label, and one branch.
  assert.deepEqual(moves(menu(C)), ["Switch to branch"]);
});

test("the menu's requests switch a real repository, and a branch that moved is left alone", async (t) => {
  let root = realpathSync(mkdtempSync(join(tmpdir(), "git-panel-switch-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // Without Git's own variables. A hook in a linked worktree gets GIT_DIR, and with it these
  // commands would run against the checkout the tests are in, not the folder made for them.
  const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  const env = { ...own, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const exec = async (command, args, o = {}) => {
    const r = spawnSync(command, args, { cwd: o.cwd, env, encoding: "utf8" });
    if (r.error) throw r.error;
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const run = (...args) => {
    const r = spawnSync("git", args, { cwd: root, env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const commit = (text) => { writeFileSync(join(root, "story.txt"), text); run("add", "."); run("commit", "-qm", text); return run("rev-parse", "HEAD"); };
  run("init", "-q", "-b", "main");
  root = run("rev-parse", "--show-toplevel");
  run("config", "user.name", "Fixture"); run("config", "user.email", "fixture@example.invalid");
  const first = commit("First");
  run("switch", "-qc", "side");
  const side = commit("Side");
  run("switch", "-q", "main");
  run("remote", "add", "origin", root);
  run("update-ref", "refs/remotes/origin/topic", first);

  const { guard, probe } = functionsFrom(source("git-guard"), { exec, sh: (args, o) => exec("sh", args, o) }, ["guard", "probe"]);
  const { perform } = functionsFrom(source("ops"), { exec, guard, probe, READ: git.READ, sh: (args, o) => exec("sh", args, o) }, ["perform"]);
  const switches = [];
  const { panel, menu, asked } = fixture({
    setShared: (key, value) => switches.push([key, value.root, value.on]),
    commits: [side, first], oid: first, root, ops: { perform },
    heads: [head("main", first), head("side", side)], remotes: [remote("topic", first)],
  });
  Object.assign(panel, { drafts: new Map(), writers: new Map(), refresh() {}, draftKey: JSON.stringify([null, root]) });
  const cx = { notify() {} };
  const choose = async (sha, label) => {
    menu(sha).find((r) => r.label === label).act();
    await panel.act(asked(), cx);
    return panel.note?.error ?? null;
  };

  assert.equal(await choose(side, "Switch to branch"), null);
  assert.equal(run("branch", "--show-current"), "side");
  run("switch", "-q", "main");
  assert.equal(await choose(first, "Switch to origin/topic"), null);
  assert.equal(run("branch", "--show-current"), "topic");
  assert.equal(run("rev-parse", "--abbrev-ref", "topic@{upstream}"), "origin/topic");

  run("switch", "-q", "main");
  run("branch", "-f", "side", first);
  assert.match(await choose(side, "Switch to branch"), /not what it was a moment ago/);
  assert.deepEqual(switches, Array(2).fill(["git-panel.checkout-changed", root, null]));
  assert.equal(run("branch", "--show-current"), "main");
});
