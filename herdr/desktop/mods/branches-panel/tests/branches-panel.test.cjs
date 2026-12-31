// The panel against real Git repositories in a temporary folder, with a stand-in for gh.
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const source = ["git.js", "main.js"]
  .map((file) => fs.readFileSync(path.join(root, file), "utf8"))
  .join("\n")
  .replace(/^import\s+[\s\S]*?;$/gm, "")
  .replace("export default class BranchesPanel", "globalThis.Mod = class BranchesPanel")
  .replace(/^export /gm, "") + "\nObject.assign(globalThis, { inside });";

const made = [];
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })));
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (cwd, ...args) => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
};

// main, and: in-main (merged), squashed (its PR can say so), local (never pushed).
// Built once and copied for each test, since starting Git is slow on Windows.
let template = null;
const folder = () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "branches-")));
  made.push(dir);
  return dir;
};
const commit = (cwd, name) => {
  fs.writeFileSync(path.join(cwd, name), name);
  git(cwd, "add", name);
  git(cwd, "commit", "-q", "-m", name);
};
function repository() {
  template ??= build();
  const dir = folder();
  const repo = path.join(dir, "repo");
  fs.cpSync(template, repo, { recursive: true });
  const names = () => git(repo, "for-each-ref", "refs/heads", "--format=%(refname:short)").split("\n");
  return { dir, repo, commit, names, oid: (name) => git(repo, "rev-parse", name) };
}
function build() {
  const repo = path.join(folder(), "repo");
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  for (const [key, value] of [["user.name", "t"], ["user.email", "t@example.com"], ["commit.gpgsign", "false"]]) git(repo, "config", key, value);
  git(repo, "remote", "add", "origin", "https://github.com/o/r.git");
  commit(repo, "first");
  git(repo, "branch", "in-main");
  for (const name of ["squashed", "local"]) {
    git(repo, "switch", "-q", "-c", name, "main");
    commit(repo, name);
  }
  git(repo, "config", "branch.squashed.remote", "origin");
  git(repo, "config", "branch.squashed.merge", "refs/heads/squashed");
  git(repo, "switch", "-q", "main");
  return repo;
}

function harness(r, { prs = {}, remote = {}, gh, deleted } = {}) {
  const stored = deleted ? { deleted } : {}, pending = [], timers = [], calls = [];
  const cx = {
    notify() {}, stop_propagation() {}, open_url() {},
    spawn: (fn) => { pending.push(fn(cx)); }, timer: { every: (_ms, fn) => timers.push(fn) },
  };
  function element() {
    const node = { nodes: [], handlers: {} };
    const proxy = new Proxy(node, {
      get(target, key) {
        if (key in target) return target[key];
        if (key === "child") return (c) => (target.nodes.push(c), proxy);
        if (key === "children") return (c) => (target.nodes.push(...c), proxy);
        if (key === "when") return (c, build) => (c && build(proxy), proxy);
        return (...args) => {
          if (key === "id") target.name = args[0];
          if (key === "on_click") target.handlers.click = args[0];
          return proxy;
        };
      },
    });
    return proxy;
  }
  const live = {
    spaces: [{ id: "s", name: "Main", active: true, folder: r.repo, tabs: [{ id: "tab", active: true }] }],
    panes: [{ tab: "tab", cwd: r.repo, focused: true }],
    layout: { content: { mod: "branches-panel" } },
  };
  const context = {
    View: class {}, div: element, svg: element, h_flex: element, v_flex: element,
    checking: () => false, layout: () => live.layout, panes: () => live.panes, spaces: () => live.spaces,
    theme: () => new Proxy({}, { get: (_t, key) => String(key) }),
    localStorage: { getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = String(v); } },
    exec: async (command, args, { cwd } = {}) => {
      calls.push(args.join(" "));
      if (command === "gh") {
        if (gh) return gh();
        const data = {};
        for (const [, i, name] of args.map((a) => /^b(\d+)=(.*)$/.exec(a)).filter(Boolean)) {
          data[`p${i}`] = { nodes: prs[name] ?? [] };
          data[`r${i}`] = remote[name] ? { target: { oid: remote[name] } } : null;
        }
        return { code: 0, stdout: JSON.stringify({ data: { repository: data } }), stderr: "" };
      }
      const result = spawnSync("git", args, { cwd, encoding: "utf8", env });
      return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? String(result.error) };
    },
    console,
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  const mod = new context.Mod();
  mod.init({}, cx);
  return {
    mod, cx, live, calls, stored, context,
    tick: () => timers.forEach((fn) => fn(cx)),
    flush: async () => { while (pending.length) await Promise.all(pending.splice(0)); },
  };
}
const find = (node, name) => (node?.name === name ? node : (node?.nodes ?? []).map((n) => find(n, name)).find(Boolean));
const text = (node) => (typeof node === "string" ? node : (node?.nodes ?? []).map(text).join(" "));
const click = (h, name) => {
  const node = find(h.mod.render(), name);
  assert.ok(node?.handlers.click, `${name} can't be clicked`);
  node.handlers.click({}, h.cx);
};
const PR = (number, state, headRefOid) => ({ number, state, headRefOid, url: `https://github.com/o/r/pull/${number}` });
const groups = (h) => Object.fromEntries(Array.from(h.mod.judged(), (b) => [b.name, b.group]));

test("sorts by proof of merging, and selecting the merged ones takes no others", async () => {
  const r = repository();
  const h = harness(r, { prs: { squashed: [PR(1, "MERGED", r.oid("squashed"))] } });
  await h.flush();
  assert.deepEqual(groups(h), { main: "use", "in-main": "safe", squashed: "safe", local: "check" });
  click(h, "br-all-safe");
  assert.deepEqual([...h.mod.ticked].sort(), ["branch:in-main", "branch:squashed"]);
  const writes = h.calls.filter((c) => /^(branch|config|push|fetch|worktree (?!list))/.test(c));
  assert.deepEqual(writes, [], "reading and ticking change nothing");
});

test("a merged PR proves nothing about commits added after it, nor while another PR is open", async () => {
  const r = repository();
  const tip = r.oid("squashed");
  git(r.repo, "switch", "-q", "squashed");
  r.commit(r.repo, "more");
  git(r.repo, "switch", "-q", "main");
  const h = harness(r, { prs: { squashed: [PR(1, "MERGED", tip)], "in-main": [PR(2, "OPEN", r.oid("in-main"))] } });
  await h.flush();
  assert.equal(groups(h).squashed, "check");
  assert.equal(groups(h)["in-main"], "check");
});

test("a branch that is only behind its merged PR is merged", async () => {
  const r = repository();
  git(r.repo, "switch", "-q", "-c", "ahead", "squashed");
  r.commit(r.repo, "fixup");
  git(r.repo, "switch", "-q", "main");
  const h = harness(r, { prs: { squashed: [PR(1, "MERGED", r.oid("ahead"))] } });
  await h.flush();
  assert.equal(groups(h).squashed, "safe");
});

test("a branch cut from origin/main that tracks it is looked up by its own name", async () => {
  const r = repository();
  git(r.repo, "config", "branch.local.remote", "origin");
  git(r.repo, "config", "branch.local.merge", "refs/heads/main");
  const h = harness(r, { prs: { main: [PR(1, "MERGED", r.oid("local"))] } });
  await h.flush();
  assert.equal(groups(h).local, "check");
  assert.ok(h.calls.some((c) => /b\d+=local /.test(c)));
});

test("deletes only after a second click, and restores commit and upstream, also after a reload", async () => {
  const r = repository();
  const tip = r.oid("squashed");
  const h = harness(r, { prs: { squashed: [PR(1, "MERGED", tip)] } });
  await h.flush();
  click(h, "br-all-safe");
  click(h, "br-delete");
  await h.flush();
  assert.equal(r.names().length, 4, "asking deletes nothing");
  assert.equal(find(h.mod.render(), "br-only-copy"), undefined);
  click(h, "br-confirm");
  await h.flush();
  assert.deepEqual(r.names(), ["local", "main"]);
  assert.match(text(find(h.mod.render(), "br-outcome")), /Deleted 2 branches/);
  const again = harness(r, { deleted: h.stored.deleted });
  await again.flush();
  click(again, "br-undo");
  await again.flush();
  assert.deepEqual(r.names(), ["in-main", "local", "main", "squashed"]);
  assert.equal(r.oid("squashed"), tip);
  assert.equal(git(r.repo, "config", "branch.squashed.merge"), "refs/heads/squashed");
  assert.equal(again.mod.undoable(), null);
});

test("warns when a branch may be the only copy", async () => {
  const r = repository();
  const h = harness(r);
  await h.flush();
  click(h, "br-local");
  click(h, "br-delete");
  assert.match(text(find(h.mod.render(), "br-only-copy")), /local/);
  const pushed = harness(r, { remote: { local: r.oid("local") } });
  await pushed.flush();
  click(pushed, "br-local");
  click(pushed, "br-delete");
  assert.equal(find(pushed.mod.render(), "br-only-copy"), undefined);
});

test("keeps a branch that moved or was checked out since the list was read, and deletes the rest", async () => {
  const r = repository();
  const h = harness(r, { prs: { squashed: [PR(1, "MERGED", r.oid("squashed"))] } });
  await h.flush();
  click(h, "br-all-safe");
  click(h, "br-local");
  click(h, "br-delete");
  git(r.repo, "switch", "-q", "squashed");
  r.commit(r.repo, "just-now");
  git(r.repo, "switch", "-q", "local");
  click(h, "br-confirm");
  await h.flush();
  assert.deepEqual(r.names(), ["local", "main", "squashed"]);
  const said = text(find(h.mod.render(), "br-outcome"));
  assert.match(said, /Deleted 1 branch\./);
  assert.match(said, /Kept squashed: has new commits/);
  assert.match(said, /Kept local: now checked out/);
});

test("removes a clean worktree but not one with changes, a lock or an open terminal", async () => {
  const r = repository();
  const [clean, dirty, locked, busy] = ["clean", "dirty", "locked", "busy"].map((name) => {
    const dir = path.join(r.dir, name);
    git(r.repo, "worktree", "add", "-q", "-b", name, dir, "main");
    return dir;
  });
  fs.writeFileSync(path.join(dirty, "untracked"), "x");
  git(r.repo, "worktree", "lock", locked);
  const h = harness(r);
  h.live.spaces.push({ id: "b", name: "Agent", folder: "/elsewhere", tabs: [{ id: "bt" }] });
  h.live.panes.push({ tab: "bt", cwd: path.join(busy, "src") });
  await h.flush();
  const state = Object.fromEntries(Array.from(h.mod.trees(), (tree) => [tree.branch, tree.blocked]));
  assert.deepEqual(state, { clean: null, dirty: "1 uncommitted file", locked: "Locked", busy: "Open in Agent" });
  click(h, "br-all-trees");
  assert.equal(h.mod.ticked.size, 1);
  click(h, "br-delete");
  assert.match(text(find(h.mod.render(), "br-footer")), /files Git ignores/);
  click(h, "br-confirm");
  await h.flush();
  assert.equal(fs.existsSync(clean), false);
  for (const dir of [dirty, locked, busy]) assert.ok(fs.existsSync(dir), dir);
  assert.equal(groups(h).clean, "safe", "its branch can go next");
});

test("a worktree changed after it was ticked stays", async () => {
  const r = repository();
  const dir = path.join(r.dir, "tree");
  git(r.repo, "worktree", "add", "-q", "-b", "tree", dir, "main");
  const h = harness(r);
  await h.flush();
  click(h, "br-all-trees");
  click(h, "br-delete");
  fs.writeFileSync(path.join(dir, "new"), "x");
  click(h, "br-confirm");
  await h.flush();
  assert.ok(fs.existsSync(path.join(dir, "new")));
  assert.match(text(find(h.mod.render(), "br-outcome")), /Nothing was deleted.*1 uncommitted file/);
});

test("points out commits only a detached worktree has, and clears a worktree whose folder is gone", async () => {
  const r = repository();
  const loose = path.join(r.dir, "loose"), missing = path.join(r.dir, "missing");
  git(r.repo, "worktree", "add", "-q", "--detach", loose, "main");
  r.commit(loose, "orphan");
  git(r.repo, "worktree", "add", "-q", "-b", "missing", missing, "main");
  fs.rmSync(missing, { recursive: true });
  const h = harness(r);
  await h.flush();
  h.mod.tick(Array.from(h.mod.trees(), (tree) => `tree:${tree.path}`), true, h.cx);
  click(h, "br-delete");
  assert.match(text(find(h.mod.render(), "br-only-copy")), /loose/);
  assert.doesNotMatch(text(find(h.mod.render(), "br-only-copy")), /missing/);
  click(h, "br-confirm");
  await h.flush();
  assert.equal(git(r.repo, "worktree", "list").split("\n").length, 1);
});

test("without GitHub only what Git itself can prove counts as merged", async () => {
  const r = repository();
  const h = harness(r, { gh: () => ({ code: 1, stdout: "", stderr: "not logged in" }) });
  await h.flush();
  assert.deepEqual(groups(h), { main: "use", "in-main": "safe", squashed: "check", local: "check" });
  assert.match(text(find(h.mod.render(), "br-warning")), /not logged in/);
});

test("another repository clears the ticks, and a plain folder says so", async () => {
  const r = repository(), other = repository();
  const h = harness(r);
  await h.flush();
  click(h, "br-in-main");
  h.live.panes[0].cwd = other.repo;
  h.tick();
  await h.flush();
  assert.equal(h.mod.ticked.size, 0);
  h.live.panes[0].cwd = other.dir;
  h.tick();
  await h.flush();
  assert.match(text(h.mod.render()), /isn't in a Git repository/);
});

test("paths compare by whole folder names, ignoring letter case on Windows drives only", () => {
  const { inside } = harness({ repo: os.tmpdir() }).context;
  assert.ok(inside("C:\\Work\\Tree\\src", "c:/work/tree"));
  assert.ok(!inside("C:/work/tree-2", "C:/work/tree"));
  assert.ok(!inside("/Work/tree", "/work/tree"));
});
