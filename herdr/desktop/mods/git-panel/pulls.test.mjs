// node --test packages/git-panel/mods/git-panel/pulls.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
// Modified for this fork: use the local Herdr test harness.
import { view, functionsFrom } from "./tests/mod-view.mjs";
import { layout as lanes } from "./lanes.js";
import * as git from "./git.js";

const main = new URL("./main.js", import.meta.url);
const sha = (n) => String(n).padStart(40, "0");

// What pullOf() and history() answered before the look-ups were indexed: a scan per branch.
const scanPull = (panel, h) => {
  const upstream = h.upstream ? panel.remotes.find((r) => r.name === h.upstream)?.sha : null;
  return (panel.hub?.prs ?? []).find((p) => p.branch === h.name && (!p.cross || p.oid === h.sha || (upstream && p.oid === upstream))) ?? null;
};
const scanSynced = (panel, h) => Boolean(h.upstream && panel.remotes.some((r) => r.name === h.upstream && r.sha === h.sha));

test("a branch's pull request: same repository, fork only at the branch's or its upstream's commit, the first that fits", () => {
  const panel = view(main);
  panel.remotes = [
    { name: "origin/feature", sha: sha(2) },
    { name: "origin/feature", sha: sha(9) }, // a second entry of the same name: the first one counts, as before
    { name: "origin/fork-at-upstream", sha: sha(5) },
  ];
  panel.hub = { prs: [
    { number: 1, branch: "feature", cross: false, oid: sha(7) },
    { number: 2, branch: "feature", cross: false, oid: sha(8) },
    { number: 3, branch: "fork", cross: true, oid: sha(3) },
    { number: 4, branch: "fork-at-head", cross: true, oid: sha(4) },
    { number: 5, branch: "fork-at-upstream", cross: true, oid: sha(5) },
  ] };
  const heads = [
    { name: "feature", sha: sha(1), upstream: "origin/feature" },
    { name: "fork", sha: sha(1), upstream: null },
    { name: "fork-at-head", sha: sha(4), upstream: null },
    { name: "fork-at-upstream", sha: sha(1), upstream: "origin/fork-at-upstream" },
    { name: "none", sha: sha(1), upstream: null },
  ];
  assert.deepEqual(heads.map((h) => panel.pullOf(h)?.number ?? null), [1, null, 4, 5, null]);
  for (const h of heads) assert.equal(panel.pullOf(h), scanPull(panel, h));
});

test("the look-ups follow a new read of the repository and of GitHub", () => {
  const panel = view(main);
  const h = { name: "feature", sha: sha(1), upstream: "origin/feature" };
  panel.remotes = [{ name: "origin/feature", sha: sha(2) }];
  panel.hub = { prs: [{ number: 1, branch: "feature", cross: true, oid: sha(2) }] };
  assert.equal(panel.pullOf(h)?.number, 1);
  panel.remotes = [{ name: "origin/feature", sha: sha(3) }];
  assert.equal(panel.pullOf(h), null);
  panel.hub = { prs: [{ number: 2, branch: "feature", cross: true, oid: sha(3) }] };
  assert.equal(panel.pullOf(h)?.number, 2);
  panel.hub = null;
  assert.equal(panel.pullOf(h), null);
});

test("many branches, remote branches and pull requests: the same answers as a scan", () => {
  const panel = view(main, { lanes });
  const heads = [], remotes = [], prs = [];
  for (let i = 0; i < 100; i++) {
    const synced = i % 3 === 0;
    heads.push({ name: `b${i}`, sha: sha(i), upstream: i % 5 === 4 ? null : `origin/b${i}` });
    remotes.push({ name: `origin/b${i}`, sha: synced ? sha(i) : sha(100000 + i) });
    if (i % 2 === 0) prs.push({ number: 1000 + i, branch: `b${i}`, cross: i % 4 === 0, oid: i % 8 === 0 ? sha(100000 + i) : sha(i) });
  }
  for (let i = 0; i < 11000; i++) remotes.push({ name: `origin/other-${i}`, sha: sha(200000 + i) });
  for (let i = 0; i < 700; i++) prs.push({ number: 5000 + i, branch: `other-${i}`, cross: false, oid: sha(200000 + i) });
  Object.assign(panel, { heads, remotes, tags: [], status: { branch: "b0" }, hub: { prs } });

  for (const h of heads) assert.equal(panel.pullOf(h), scanPull(panel, h));

  panel.history(heads.map((h) => ({ sha: h.sha, parents: [], subject: h.name, time: 1, author: "" })), false, 1000);
  for (const h of heads) {
    const pill = panel.pills.get(h.sha).find((p) => p.kind === "head" && p.name === h.name);
    assert.equal(pill.synced, scanSynced(panel, h), h.name);
    const remote = remotes.find((r) => r.name === h.upstream);
    // A remote branch at the same commit as its local one is drawn as one label with it.
    if (remote) assert.equal(panel.pills.get(remote.sha)?.some((p) => p.kind === "remote" && p.name === remote.name) ?? false, !pill.synced, h.name);
  }
});

// hub.js with `gh` and `git` answered by `answer(command, args)`.
const hub = (answer) => functionsFrom(new URL("./hub.js", import.meta.url),
  { exec: async (command, args) => ({ code: 0, stdout: "", stderr: "", ...answer(command, args) }) }, ["remoteOf", "repo", "read"]);
const PROJECT = { nameWithOwner: "Owner/App", url: "https://github.com/Owner/App" };

test("a remote's address gives its server and repository", () => {
  const { remoteOf } = hub(() => ({}));
  for (const address of ["git@github.com:me/app.git", "https://github.com/me/app", "https://token@github.com/me/app.git/",
    "ssh://git@ssh.github.com:443/me/app.git", "ssh://git@GitHub.com/me/app"]) assert.deepEqual({ ...remoteOf(address) }, { host: "github.com", name: "me/app" }, address);
  assert.equal(remoteOf("/srv/git/app.git"), null);
});

test("a fork's origin: its address and name next to the project gh reads", async () => {
  const names = { "github.com/me/app": "me/app", "github.com/Owner/Old": "Owner/App", "github.com/me/old": "me/new" };
  const at = (origin, code = 0) => hub((command, args) => command === "git" ? { code, stdout: `${origin}\n` }
    : args[2] !== "--json" ? (names[args[2]] ? { stdout: JSON.stringify({ nameWithOwner: names[args[2]] }) } : { code: 1, stderr: "not found" })
      : { stdout: JSON.stringify(PROJECT) }).repo("/r");
  assert.deepEqual({ ...await at("git@github.com:me/app.git") },
    { name: "Owner/App", url: "https://github.com/Owner/App", origin: "https://github.com/me/app", originName: "me/app" });
  // A fork renamed since it was cloned: its name now. One gh can't find keeps the address's.
  assert.equal((await at("git@github.com:me/old.git")).originName, "me/new");
  assert.equal((await at("git@github.com:gone/app.git")).originName, "gone/app");
  // origin is the project itself (also by a name it had before), on another server, or not there: nothing more.
  for (const r of [await at("https://github.com/owner/app.git"), await at("git@github.com:Owner/Old.git"), await at("git@github.example.com:me/app.git"), await at("", 2)])
    assert.deepEqual({ ...r }, { name: "Owner/App", url: "https://github.com/Owner/App" });
});

test("in a fork, a pull request of the project's own branch is not the fork's branch of that name", async () => {
  const pr = (number, owner, oid) => ({ number, headRefName: "main", headRefOid: oid, isCrossRepository: owner !== "Owner",
    headRepositoryOwner: { login: owner }, headRepository: { name: "app" }, statusCheckRollup: [] });
  const g = hub((_, args) => ({ stdout: JSON.stringify(args[0] === "pr" ? [pr(1, "Owner", sha(1)), pr(2, "Me", sha(2)), pr(3, "else", sha(3))] : []) }));
  const panel = view(main), h = { name: "main", sha: sha(9), upstream: null };
  panel.remotes = [];
  const pull = async (repo, branch = h) => { panel.hub = await g.read("/r", null, repo); return panel.pullOf(branch)?.number ?? null; };
  const fork = { name: "Owner/App", url: "https://github.com/Owner/App", originName: "me/app" };
  assert.equal(await pull(fork), 2);
  assert.equal(await pull({ ...fork, originName: "other/app" }), null);
  // The same commit is the same work, and without a fork the project's own branches count, as before.
  assert.equal(await pull({ ...fork, originName: "other/app" }, { ...h, sha: sha(1) }), 1);
  assert.equal(await pull({ name: "Owner/App", url: "https://github.com/Owner/App" }), 1);
});

// Elements that keep what they were given: { id, bg, tooltip, text } of each, in `drawn`. A color
// is its name in the theme.
function canvas() {
  const drawn = [], colors = new Proxy({}, { get: (_, name) => name });
  const element = () => {
    const node = { text: "" };
    drawn.push(node);
    const el = new Proxy({}, { get: (_, method) => (...args) => {
      if (method === "when") { if (args[0]) args[1](el); }
      else if (method === "child" && typeof args[0] === "string") node.text = args[0];
      else if (["id", "bg", "tooltip"].includes(method)) node[method] = args[0];
      return el;
    } });
    return el;
  };
  const host = { div: element, h_flex: element, v_flex: element, svg: element, settings: () => ({}), theme: () => colors,
    Scrollbar: { vertical: element }, Editor: { new: element }, C: new Proxy({}, { get: (_, k) => k === "control" ? (_t, id, click) => element().id(id).on_click(click) : element }), git, forgeOf: () => github };
  return { drawn, colors, host, dots: () => drawn.filter((n) => ["working", "blocked", "ansi1", "ansi2", "ansi4"].includes(n.bg)) };
}
const github = functionsFrom(new URL("./hub.js", import.meta.url), {}, ["WORDS"]);
const STATES = [["fail", "ansi1", "failed"], ["running", "working", "running"], ["waiting", "ansi4", "waiting"], ["pass", "ansi2", "passed"]];

// GitHub gives no name for the run of an organization's ruleset workflow.
const NAMES = [["CI", "CI · "], ["", ""]];

test("a commit's dot has the color of its run's state, and says the state", () => {
  for (const [state, color, word] of STATES) for (const [name, start] of NAMES) {
    const { host, colors, dots } = canvas();
    const panel = view(main, host), c = { sha: sha(1), parents: [], subject: "Change", time: 1, author: "Ada" };
    Object.assign(panel, { status: {}, width: 1, cell: host.div, author: host.div, hub: { runs: { [c.sha]: { state, name } } } });
    panel.graphRow(c, {}, [], colors, null);
    assert.deepEqual(dots().map((d) => [d.bg, d.tooltip]), [[color, start + word]]);
  }
});

test("the run in a commit's details has the same color, and its state beside the dot and in the tooltip", () => {
  for (const [state, color, word] of STATES) for (const [name, start] of NAMES) {
    const { host, colors, drawn, dots } = canvas();
    const panel = view(main, host), c = { sha: sha(1), parents: [], subject: "Change", time: 1, author: "Ada" };
    Object.assign(panel, { sel: { kind: "commit", sha: c.sha }, commits: [c], index: new Map([[c.sha, 0]]),
      hub: { runs: { [c.sha]: { state, name } } }, changed: (_t, _sha, top) => top({ body: "Change" }) });
    panel.detail(colors);
    assert.deepEqual(dots().map((d) => d.bg), [color]);
    assert.ok(drawn.some((n) => n.text === word), word);
    assert.equal(drawn.find((n) => n.id === "git-run").tooltip, start + (state === "fail" ? "Show failed step…" : `${word} · Open workflow run`));
  }
});

test("repeated pull links and failure targets are scoped to their own rows", () => {
  const { host, colors, drawn } = canvas();
  const panel = view(main, host);
  const pr = { number: 7, draft: true, checks: "fail", failure: { id:"3" }, url:"https://github.com/o/r/pull/7" };
  panel.pr(colors, pr, "head-main");
  panel.pr(colors, pr, "head-tracking");
  assert.ok(drawn.some(n => n.text === "Draft #7"));
  for (const id of ["head-main", "head-tracking"]) {
    assert.ok(drawn.some(n => n.id === id));
    assert.ok(drawn.some(n => n.id === "ci-" + id));
  }
});

test("a pull request's number says the state of its checks, and a failed one what a click shows", () => {
  for (const [state, color, word] of STATES) {
    const { host, colors, drawn, dots } = canvas(), panel = view(main, host);
    panel.pr(colors, { number: 7, checks: state, failure: state === "fail" ? { id: "3" } : null });
    assert.deepEqual(dots().map((d) => d.bg), [color]);
    assert.equal(drawn.find((n) => n.id === "ci-pr-7").tooltip, state === "fail" ? "Show failed step…" : `Checks ${word}`);
  }
  const { host, colors, drawn } = canvas(), panel = view(main, host);
  panel.pr(colors, { number: 7, checks: null, failure: null });
  assert.ok(drawn.every((n) => !n.tooltip), "a pull request with no checks says nothing of them");
});

test("a failed job has the color of a failed check in the failure window", () => {
  const { host, dots } = canvas();
  const failure = view(new URL("./failure.js", import.meta.url), host);
  Object.assign(failure, { target: { run: { name: "CI", url: "" } }, forge: github, message: "Loading", jobs: [{ id: "3", name: "Tests", conclusion: "failure", steps: [] }] });
  failure.render();
  assert.deepEqual(dots().map((d) => d.bg), ["ansi1"]);
});

test("the text in the graph's place looks like an error only when something failed", () => {
  const said = (error, loading = false) => {
    let out;
    const el = new Proxy({}, { get: () => () => el });
    const panel = view(main, { div: () => el, C: { message: (_t, text, failed) => { out = [text, failed]; return el; } } });
    Object.assign(panel, { error, loading }).blank({}, "No commits yet");
    return out;
  };
  assert.deepEqual([said(null), said(null, true)], [["No commits yet", false], ["Loading the repository…", false]]);
  assert.deepEqual([said("Not a Git repository"), said("Machine unreachable")], [["Not a Git repository", false], ["Machine unreachable", true]]);
});
