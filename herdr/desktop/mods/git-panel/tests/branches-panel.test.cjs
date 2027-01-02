// The panel against real Git repositories in a temporary folder, with a stand-in for gh.
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..", "branches");
const panels = fs.readFileSync(path.join(root, "../panels.js"), "utf8").replace(/^import .*;$/gm, "").replace(/^export /gm, "");
const controls = fs.readFileSync(path.join(root, "../controls.js"), "utf8").replace(/^import .*;$/gm, "").replace(/^export /gm, "");
const moduleText = file => fs.readFileSync(path.join(root, "..", file), "utf8").replace(/^export /gm, "");
const source = `const { tool, panelHeader, message, control, filter, heading } = (() => { ${controls}; return { tool, panelHeader, message, control, filter, heading }; })();
const { parseRefs, refArgs } = (() => { ${moduleText("git.js")}; return { parseRefs, refArgs }; })();
const { sections, words } = (() => { ${moduleText("refs.js")}; return { sections, words }; })();
const C = { control };
const { pullBadge } = (() => { ${moduleText("panel-rows.js").replace(/^import .*;$/gm, "")}; return { pullBadge }; })();
const placeKey = (() => { ${panels}; return placeKey; })();\n` + ["../github-local.js", "git.js", "main.js"]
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

function harness(r, { prs = {}, remote = {}, gh, deleted, shown = true, selected, beforeGit } = {}) {
  const stored = deleted ? { deleted } : {}, pending = [], timers = [], calls = [], pulls = [], actions = [];
  const web = [];
  const cx = {
    notify() {}, stop_propagation() {}, open_url(url) { web.push(url); },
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
  const field = { text: "", value() { return this.text; }, set_value(s) { this.text = s; },
    on(event, fn) { if (event === "change") this.change = fn; } };
  const live = {
    spaces: [{ id: "s", name: "Main", active: true, folder: r.repo, tabs: [{ id: "tab", active: true }] }],
    panes: [{ tab: "tab", cwd: r.repo, focused: true }],
    shown, selected,
  };
  const context = {
    View: class {}, div: element, svg: element, h_flex: element, v_flex: element,
    shared: key => live.shared?.[key],
    checking: () => false, panes: () => live.panes, spaces: () => live.spaces,
    panelShown: (panel) => panel === "branches" && live.shown,
    panelPlace: () => live.selected === undefined ? { folder: live.panes[0].cwd, machine: null, branch: "main" } : live.selected,
    openPull: (pr, from) => { assert.equal(from, cx); pulls.push({ ...pr }); },
    branchAction: (request, from) => { assert.equal(from, cx); actions.push({ ...request }); },
    ScrollHandle: { new: () => ({}) }, window: () => null, InputState: { new: () => field }, Input: { new: element },
    repoAt: async () => live.forge ?? null, forgeOf: () => ({
      read: async () => ({ releases: live.releases }),
      links: { release: (url, tag) => url + "/releases/tag/" + tag },
    }),
    Button: { new: element }, props: () => ({}),
    theme: () => new Proxy({}, { get: (_t, key) => String(key) }),
    localStorage: {
      getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = String(v); },
      removeItem: (k) => { delete stored[k]; }, async flush() {},
    },
    github: async (args) => {
      calls.push(args.join(" "));
      if (gh) return gh(args);
      const data = {};
      for (const [, i, name] of args.map((a) => /^b(\d+)=(.*)$/.exec(a)).filter(Boolean)) {
        data[`p${i}`] = { nodes: prs[name] ?? [] };
        data[`r${i}`] = remote[name] ? { target: { oid: remote[name] } } : null;
      }
      return { code: 0, stdout: JSON.stringify({ data: { repository: data } }), stderr: "" };
    },
    exec: async (command, args, { cwd } = {}) => {
      if (command === "gh") return context.github(args);
      assert.equal(command, "git");
      calls.push(args.join(" "));
      beforeGit?.(args, live, stored);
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
    mod, cx, live, calls, stored, context, pulls, actions, web,
    search(s) { field.set_value(s); field.change({}, cx); },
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
const PR = (number, state, headRefOid, nameWithOwner = "o/r") => ({
  number, state, headRefOid, url: `https://github.com/o/r/pull/${number}`, headRepository: { nameWithOwner },
});
const groups = (h) => Object.fromEntries(Array.from(h.mod.judged(), (b) => [b.name, b.group]));

test("checkout changes restore branch filter and folds, never cleanup", async () => {
  const r = repository(), other = repository(), h = harness(r);
  await h.flush();
  click(h, "br-section-trees");
  h.search("local");
  click(h, "br-cleanup");
  click(h, "br-local");
  h.live.selected = { folder: other.repo, machine: null, branch: "main" };
  h.tick();
  await h.flush();
  assert.ok(find(h.mod.render(), "br-in-main"));
  h.live.selected = undefined;
  h.tick();
  await h.flush();
  assert.equal(find(h.mod.render(), "br-in-main"), undefined);
  assert.equal(find(h.mod.render(), "br-footer"), undefined);
  click(h, "filter-clear");
  assert.equal(find(h.mod.render(), "br-tree:" + r.repo), undefined);
});

test("branch indicators identify draft, review and failed checks only for the matching tip", async () => {
  const r = repository();
  const pr = { ...PR(77, "OPEN", r.oid("local")), isDraft: true, reviewDecision: "CHANGES_REQUESTED",
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] } };
  const h = harness(r, { prs: { local: [pr], squashed: [{ ...pr, number: 78 }] } });
  await h.flush();
  const panel = h.mod.render();
  assert.match(text(panel), /Draft.*#77.*Changes requested/);
  assert.doesNotMatch(text(panel), /#78/);
  click(h, "br-local-pr");
  assert.equal(h.pulls.length, 1);
  click(h, "ci-br-local-pr");
  assert.equal(h.pulls.length, 1);
  assert.deepEqual(h.web, ["https://github.com/o/r/pull/77/checks"]);
});

test("a release opens directly from its tag before Changes has loaded", async () => {
  const r = repository();
  git(r.repo, "tag", "version/2");
  const h = harness(r);
  h.live.forge = { url: "https://github.com/o/r" };
  h.live.releases = { "version/2": { latest:true } };
  await h.flush();
  assert.match(text(h.mod.render()), /Latest release/);
  click(h, "br:actions:tag:version/2");
  click(h, "br:release:version/2");
  assert.deepEqual(h.web, ["https://github.com/o/r/releases/tag/version%2F2"]);
  assert.deepEqual(h.actions, []);
});

test("search finds remote tips and tags even in collapsed groups", async () => {
  const r = repository();
  git(r.repo, "update-ref", "refs/remotes/origin/feature", r.oid("local"));
  git(r.repo, "tag", "v-feature", "squashed");
  const h = harness(r);
  await h.flush();
  assert.ok(find(h.mod.render(), "br-section-remote:origin"));
  assert.equal(find(h.mod.render(), "br-remote:origin/feature"), undefined);
  h.search("FEATURE");
  assert.equal(find(h.mod.render(), "br-local"), undefined);
  click(h, "br-remote:origin/feature");
  click(h, "br-tag:v-feature");
  assert.deepEqual(h.actions.map(a => [a.action, a.kind, a.oid]), [
    ["show", "remote", r.oid("local")], ["show", "tag", r.oid("squashed")],
  ]);
  click(h, "filter-clear");
  assert.ok(find(h.mod.render(), "br-local"));
  assert.equal(find(h.mod.render(), "br-remote:origin/feature"), undefined);
});

test("browsing reveals a tip without switching; leaving cleanup cancels confirmation", async () => {
  const r = repository(), h = harness(r);
  await h.flush();
  const before = git(r.repo, "show-ref");
  assert.equal(find(h.mod.render(), "br-all-safe"), undefined);
  click(h, "br-local");
  assert.deepEqual(h.actions, [{ folder: r.repo, machine: null, action: "show", name: "local", oid: r.oid("local") }]);
  assert.equal(find(h.mod.render(), "br-footer"), undefined);
  click(h, "br-cleanup");
  click(h, "br-in-main");
  click(h, "br-delete");
  const confirm = find(h.mod.render(), "br-confirm").handlers.click;
  click(h, "br-cleanup");
  confirm({}, h.cx);
  await h.flush();
  click(h, "br-cleanup");
  assert.equal(find(h.mod.render(), "br-footer"), undefined);
  assert.equal(git(r.repo, "branch", "--show-current"), "main");
  assert.equal(git(r.repo, "show-ref"), before);
});

test("reads the selected checkout only when visible and opens its PR in Git Panel", async () => {
  const r = repository(), other = repository();
  git(other.repo, "branch", "picked");
  const selected = { folder: other.repo, machine: "work", branch: "main" };
  const h = harness(r, { selected, shown: false, prs: { picked: [PR(17, "OPEN", other.oid("picked"))] } });
  await h.flush();
  assert.deepEqual(h.calls, []);
  h.live.shown = true;
  h.tick();
  await h.flush();
  assert.match(text(h.mod.render()), /Branches/);
  assert.ok(text(h.mod.render()).includes(path.basename(other.repo)));
  click(h, "br-picked-pr");
  assert.deepEqual(h.pulls, [{ number: 17, url: "https://github.com/o/r/pull/17" }]);
  assert.equal(find(h.mod.render(), "br-footer"), undefined);
  h.live.selected = null;
  h.tick();
  assert.equal(find(h.mod.render(), "br-picked"), undefined);
});

test("a switch in a selected checkout updates Open and Switch even if the panel never polled while hidden", async () => {
  const r = repository();
  const h = harness(r, {selected:{folder:r.repo, machine:null, branch:null}});
  await h.flush();
  click(h, "br:actions:local");
  assert.ok(find(h.mod.render(), "br:switch:local"));
  git(r.repo, "switch", "local");
  h.live.shared = { "git-panel.checkout-changed": { root:r.repo, on:null, at:Date.now() } };
  h.tick();
  await h.flush();
  click(h, "br:actions:local");
  assert.ok(find(h.mod.render(), "br:open:local"));
});

test("actions target the selected linked checkout, with exact row tips and no cleanup ticks", async () => {
  const r = repository();
  const folder = path.join(r.dir, "checkout");
  git(r.repo, "worktree", "add", "-q", folder, "local");
  git(r.repo, "branch", "team/next", "squashed");
  const at = { folder, machine: "remote" };
  const h = harness(r, { selected: { ...at, branch: "local" } });
  await h.flush();
  click(h, "br:create");
  for (const action of ["switch", "review", "compare"]) {
    click(h, "br:actions:team/next");
    click(h, `br:${action}:team/next`);
  }
  click(h, "br:actions:main");
  assert.equal(find(h.mod.render(), "br:switch:main"), undefined);
  click(h, "br:open:main");
  const next = { ...at, name: "team/next", oid: r.oid("team/next") };
  assert.deepEqual(h.actions, [
    { ...at, action: "create", name: null, oid: null },
    { ...next, action: "switch" }, { ...next, action: "review" }, { ...next, action: "compare" },
    { ...at, name: "main", oid: r.oid("main"), action: "open" },
  ]);
  assert.equal(find(h.mod.render(), "br-footer"), undefined);
  click(h, "br:actions:team/next");
  h.live.selected = { ...at, machine: null };
  click(h, "br:switch:team/next");
  assert.equal(h.actions.length, 5);
});

test("sorts by proof of merging, and selecting the merged ones takes no others", async () => {
  const r = repository();
  const h = harness(r, { prs: { squashed: [PR(1, "MERGED", r.oid("squashed"))] } });
  await h.flush();
  assert.deepEqual(groups(h), { main: "use", "in-main": "safe", squashed: "safe", local: "check" });
  click(h, "br-cleanup");
  click(h, "br-all-safe");
  assert.deepEqual([...h.mod.ticked].sort(), ["branch:in-main", "branch:squashed"]);
  const writes = h.calls.filter((c) => /^(branch(?! --show-current$)|config|push|fetch|worktree (?!list))/.test(c));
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

test("same-named fork PRs cannot mark a different branch merged or replace its PR link", async () => {
  const r = repository();
  const h = harness(r, { prs: {
    local: [PR(7, "MERGED", r.oid("local"), "fork/r")],
    squashed: [PR(8, "OPEN", r.oid("squashed"), "fork/r"), PR(9, "MERGED", r.oid("squashed"))],
  } });
  await h.flush();
  assert.equal(find(h.mod.render(), "br-local-pr"), undefined);
  click(h, "br-squashed-pr");
  assert.equal(h.pulls[0].number, 9);
  click(h, "br-cleanup");
  click(h, "br-all-safe");
  click(h, "br-delete");
  click(h, "br-confirm");
  await h.flush();
  assert.deepEqual(r.names(), ["local", "main"]);
});

test("checks later PR pages for open work, but stops when Branches is hidden", async () => {
  const r = repository();
  const tip = r.oid("squashed");
  let hide = false;
  const gh = (args) => {
    const next = args.includes("after=next");
    const repository = {};
    for (const [, i, name] of args.map((arg) => /^b(\d+)=(.*)$/.exec(arg)).filter(Boolean)) {
      repository[`p${i}`] = name !== "squashed" ? { nodes: [] } : {
        nodes: [next ? PR(3, "OPEN", tip) : PR(2, "MERGED", tip)],
        pageInfo: { hasNextPage: !next, endCursor: "next" },
      };
    }
    if (hide) h.live.shown = false;
    return { code: 0, stdout: JSON.stringify({ data: { repository } }) };
  };
  const h = harness(r, { gh });
  await h.flush();
  click(h, "br-cleanup");
  assert.match(text(find(h.mod.render(), "br-squashed")), /PR open.*#3/);
  const count = h.calls.length;
  hide = true;
  click(h, "br-refresh");
  await h.flush();
  h.tick();
  assert.equal(h.calls.slice(count).filter((c) => c.startsWith("api graphql")).length, 1);
  assert.equal(find(h.mod.render(), "br-squashed"), undefined);
});

test("does not continue checking old PR tips after leaving the checkout", async () => {
  const r = repository();
  const h = harness(r, {
    prs: { squashed: [PR(4, "MERGED", r.oid("local")), PR(3, "MERGED", r.oid("main"))] },
    beforeGit: (args, live) => { if (args[0] === "merge-base") live.shown = false; },
  });
  await h.flush();
  assert.equal(h.calls.filter((c) => c.startsWith("merge-base ")).length, 1);
  assert.equal(find(h.mod.render(), "br-squashed"), undefined);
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
  click(h, "br-cleanup");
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

test("recovery is private to the machine and repository, even if the folder is reused", async () => {
  const r = repository(), other = repository();
  const h = harness(r);
  await h.flush();
  click(h, "br-cleanup");
  click(h, "br-in-main");
  click(h, "br-delete");
  click(h, "br-confirm");
  await h.flush();
  const deleted = h.stored.deleted;
  assert.ok(find(h.mod.render(), "br-undo"));
  for (const selected of [
    { folder: r.repo, machine: "another", branch: "main" },
    { folder: other.repo, machine: null, branch: "main" },
  ]) {
    h.live.selected = selected;
    click(h, "br-undo");
    h.tick();
    await h.flush();
    assert.equal(find(h.mod.render(), "br-undo"), undefined);
    assert.equal(h.stored.deleted, deleted);
    h.live.selected = undefined;
    h.tick();
    await h.flush();
  }
  git(r.repo, "remote", "remove", "origin");
  click(h, "br-undo");
  await h.flush();
  assert.ok(!r.names().includes("in-main"));
  assert.equal(h.stored.deleted, deleted);
  assert.equal(find(h.mod.render(), "br-undo"), undefined);
  git(r.repo, "remote", "add", "origin", "https://github.com/o/r.git");
  const legacy = JSON.stringify({ folder: r.repo, machine: null, branches: JSON.parse(deleted).branches });
  const again = harness(r, { deleted: legacy });
  await again.flush();
  click(again, "br-undo");
  await again.flush();
  assert.ok(r.names().includes("in-main"));
});

test("warns when a branch may be the only copy", async () => {
  const r = repository();
  const h = harness(r);
  await h.flush();
  click(h, "br-cleanup");
  click(h, "br-local");
  click(h, "br-delete");
  assert.match(text(find(h.mod.render(), "br-only-copy")), /local/);
  const pushed = harness(r, { remote: { local: r.oid("local") } });
  await pushed.flush();
  click(pushed, "br-cleanup");
  click(pushed, "br-local");
  click(pushed, "br-delete");
  assert.equal(find(pushed.mod.render(), "br-only-copy"), undefined);
});

test("refresh never transfers a cleanup tick to a new tip, or a confirmation to new evidence", async () => {
  const r = repository();
  const h = harness(r);
  await h.flush();
  click(h, "br-cleanup");
  click(h, "br-in-main");
  click(h, "br-delete");
  const confirm = find(h.mod.render(), "br-confirm").handlers.click;
  git(r.repo, "branch", "-f", "in-main", "local");
  click(h, "br-refresh");
  await h.flush();
  assert.equal(find(h.mod.render(), "br-footer"), undefined);
  confirm({}, h.cx);
  await h.flush();
  assert.equal(r.oid("in-main"), r.oid("local"));
});

test("a changed selection cancels cleanup before the next tick or during the final read", async () => {
  const r = repository(), other = repository();
  const selected = { folder: other.repo, machine: null, branch: "main" };
  let change = false;
  const h = harness(r, { beforeGit: (_args, live) => { if (change) live.selected = selected; } });
  await h.flush();
  click(h, "br-cleanup");
  click(h, "br-in-main");
  click(h, "br-delete");
  const confirm = find(h.mod.render(), "br-confirm").handlers.click;
  h.live.selected = selected;
  confirm({}, h.cx);
  await h.flush();
  assert.ok(r.names().includes("in-main"));
  h.tick();
  await h.flush();
  assert.equal(find(h.mod.render(), "br-footer"), undefined);
  click(h, "br-cleanup");
  click(h, "br-in-main");
  click(h, "br-delete");
  confirm({}, h.cx);
  await h.flush();
  assert.ok(other.names().includes("in-main"));
  h.live.selected = undefined;
  h.tick();
  await h.flush();
  click(h, "br-cleanup");
  click(h, "br-in-main");
  click(h, "br-delete");
  change = true;
  click(h, "br-confirm");
  await h.flush();
  assert.ok(r.names().includes("in-main"));
  assert.ok(other.names().includes("in-main"));
  assert.equal(h.stored.deleted, undefined);
});

test("keeps a branch that moved or was checked out since the list was read, and deletes the rest", async () => {
  const r = repository();
  const h = harness(r, { prs: { squashed: [PR(1, "MERGED", r.oid("squashed"))] } });
  await h.flush();
  click(h, "br-cleanup");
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

test("does not delete a previously merged branch when its base moves away", async () => {
  const r = repository();
  git(r.repo, "update-ref", "refs/remotes/origin/main", "local");
  const h = harness(r);
  await h.flush();
  click(h, "br-cleanup");
  click(h, "br-all-safe");
  click(h, "br-delete");
  git(r.repo, "update-ref", "refs/remotes/origin/main", "main");
  click(h, "br-confirm");
  await h.flush();
  assert.deepEqual(r.names(), ["local", "main", "squashed"]);
  assert.match(text(find(h.mod.render(), "br-outcome")), /Kept local: no longer merged/);
});

test("a newly protected default branch survives confirmation, including its linked tree", async () => {
  const r = repository();
  const tree = path.join(r.dir, "stable");
  git(r.repo, "worktree", "add", "-q", "-b", "stable", tree, "main");
  const h = harness(r);
  await h.flush();
  click(h, "br-cleanup");
  click(h, "br-all-trees");
  click(h, "br-all-safe");
  click(h, "br-delete");
  for (const [remote, branch] of [["origin", "in-main"], ["upstream", "stable"]]) {
    const ref = `refs/remotes/${remote}/${branch}`;
    git(r.repo, "update-ref", ref, "main");
    git(r.repo, "symbolic-ref", `refs/remotes/${remote}/HEAD`, ref);
  }
  click(h, "br-confirm");
  await h.flush();
  assert.ok(r.names().includes("in-main"));
  assert.ok(fs.existsSync(tree));
  assert.match(text(find(h.mod.render(), "br-outcome")), /protected/i);
  assert.equal(find(h.mod.render(), "br-all-trees"), undefined);
  assert.equal(find(h.mod.render(), "br-undo"), undefined);
});

test("another Branches copy cannot overwrite recovery during deletion or after a failed deletion", async () => {
  const r = repository(), h = harness(r);
  const second = { ...h, mod: new h.context.Mod() };
  second.mod.init({}, h.cx);
  const third = { ...h, mod: new h.context.Mod() };
  third.mod.init({}, h.cx);
  await h.flush();
  const remove = (view, name) => {
    click(view, "br-cleanup");
    click(view, "br-" + name);
    click(view, "br-delete");
    click(view, "br-confirm");
  };
  remove(h, "in-main");
  remove(second, "local");
  await h.flush();
  assert.ok(r.names().includes("local"), "concurrent cleanup refused");
  git(r.repo, "branch", "-f", "local", "main");
  remove(third, "local");
  await h.flush();
  assert.match(text(find(third.mod.render(), "br-outcome")), /has new commits/);
  click(third, "br-undo");
  await h.flush();
  assert.ok(r.names().includes("in-main"));
  assert.equal(r.oid("local"), r.oid("main"));
});

test("leaving Branches during a failed deletion preserves the last successful undo", async () => {
  const r = repository();
  const h = harness(r, { beforeGit(args, live) {
    if (args.includes("-D") && args.includes("local")) live.shown = false;
  } });
  await h.flush();
  click(h, "br-cleanup");
  const remove = async name => {
    click(h, "br-" + name);
    click(h, "br-delete");
    click(h, "br-confirm");
    await h.flush();
  };
  await remove("in-main");
  assert.ok(!r.names().includes("in-main"));
  const lock = path.join(r.repo, ".git/refs/heads/local.lock");
  fs.writeFileSync(lock, "");
  await remove("local");
  fs.unlinkSync(lock);
  assert.ok(r.names().includes("local"));
  const again = harness(r, { deleted: h.stored.deleted });
  await again.flush();
  click(again, "br-undo");
  await again.flush();
  assert.ok(r.names().includes("in-main"));
});

test("a restart reconciles an interrupted cleanup before offering undo", async () => {
  const r = repository(), h = harness(r);
  await h.flush();
  click(h, "br-cleanup");
  const remove = async name => {
    click(h, "br-" + name);
    click(h, "br-delete");
    click(h, "br-confirm");
    await h.flush();
  };
  await remove("in-main");
  let provisional;
  h.context.localStorage.flush = async () => {
    provisional = h.stored.deleted;
    throw new Error("interrupted before Git");
  };
  await remove("local");
  for (const absent of [false, true]) {
    if (absent) git(r.repo, "branch", "-D", "local");
    const again = harness(r, { deleted: provisional });
    await again.flush();
    click(again, "br-undo");
    await again.flush();
    assert.ok(r.names().includes(absent ? "local" : "in-main"));
  }
});

test("closing a copy during recovery flush does not lock out its replacement", async () => {
  const r = repository(), h = harness(r);
  await h.flush();
  const remove = (view, name) => {
    click(view, "br-cleanup");
    click(view, "br-" + name);
    click(view, "br-delete");
    click(view, "br-confirm");
  };
  h.context.localStorage.flush = () => new Promise(() => {});
  remove(h, "local");
  await h.mod.close?.();
  h.context.localStorage.flush = async () => {};
  const next = { ...h, mod: new h.context.Mod() };
  next.mod.init({}, h.cx);
  // Herdr cancelled the original task; let the replacement finish reading.
  await new Promise(resolve => setImmediate(resolve));
  remove(next, "in-main");
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(r.names().includes("local"));
  assert.ok(!r.names().includes("in-main"));
});

test("recreating a branch at a different tip cannot discard interrupted recovery", async () => {
  const r = repository(), h = harness(r);
  await h.flush();
  const oid = r.oid("local");
  let provisional;
  h.context.localStorage.flush = async () => { provisional = h.stored.deleted; };
  click(h, "br-cleanup");
  click(h, "br-local");
  click(h, "br-delete");
  click(h, "br-confirm");
  await h.flush();
  git(r.repo, "branch", "local", "main");
  const again = harness(r, { deleted: provisional });
  await again.flush();
  assert.equal(again.stored.deleted, provisional);
  assert.match(text(again.mod.render()), /local.*different commit/);
  git(r.repo, "branch", "-m", "local", "replacement");
  click(again, "br-refresh");
  await again.flush();
  click(again, "br-undo");
  await again.flush();
  assert.equal(r.oid("local"), oid);
  assert.equal(r.oid("replacement"), r.oid("main"));
});

test("requires durable recovery before deleting and checks the tip after storage completes", async () => {
  const r = repository();
  const h = harness(r);
  await h.flush();
  click(h, "br-cleanup");
  for (const flush of [
    async () => { throw new Error("disk full"); },
    async () => { git(r.repo, "branch", "-f", "in-main", "local"); },
  ]) {
    h.context.localStorage.flush = flush;
    click(h, "br-in-main");
    click(h, "br-delete");
    click(h, "br-confirm");
    await h.flush();
    assert.ok(r.names().includes("in-main"));
    assert.equal(find(h.mod.render(), "br-undo"), undefined);
    assert.match(text(find(h.mod.render(), "br-outcome")), /disk full|has new commits/);
  }
  assert.equal(r.oid("in-main"), r.oid("local"));
});

test("after worktree removal, rechecks tips and saves only actual deletions for undo", async () => {
  const r = repository();
  const tree = path.join(r.dir, "tree");
  git(r.repo, "worktree", "add", "-q", "-b", "tree", tree, "main");
  const old = r.oid("local"), tip = r.oid("squashed");
  const lock = path.join(r.repo, ".git/refs/heads/in-main.lock");
  const saved = [];
  const h = harness(r, { beforeGit: (args, _live, stored) => {
    if (args[0] === "worktree" && args[1] === "remove") git(r.repo, "branch", "-f", "squashed", "main");
    if (args[0] === "branch" && args.includes("-D")) saved.push(JSON.parse(stored.deleted).branches);
  } });
  await h.flush();
  click(h, "br-cleanup");
  click(h, "br-all-trees");
  click(h, "br-all-safe");
  click(h, "br-squashed");
  click(h, "br-local");
  click(h, "br-delete");
  fs.writeFileSync(lock, "");
  click(h, "br-confirm");
  await h.flush();
  fs.unlinkSync(lock);
  assert.ok(saved.some((batch) => batch.some((b) => b.name === "local" && b.oid === old)));
  assert.deepEqual(r.names(), ["in-main", "main", "squashed", "tree"]);
  assert.notEqual(r.oid("squashed"), tip);
  assert.match(text(find(h.mod.render(), "br-outcome")), /in-main.*lock|lock.*in-main/);
  assert.deepEqual(JSON.parse(h.stored.deleted).branches.map((b) => b.name), ["local"]);
  click(h, "br-undo");
  await h.flush();
  assert.equal(r.oid("local"), old);
  assert.ok(!fs.existsSync(tree));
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
  click(h, "br-cleanup");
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

test("reports newly opened, locked or switched worktrees and keeps the selected checkout", async () => {
  const r = repository();
  const [opened, locked, switched, selected] = ["opened", "locked", "switched", "selected"].map((name) => {
    const dir = path.join(r.dir, name);
    git(r.repo, "worktree", "add", "-q", "-b", name, dir, "main");
    return dir;
  });
  const h = harness(r, { selected: { folder: selected, machine: null, branch: "selected" } });
  await h.flush();
  click(h, "br-cleanup");
  click(h, "br-all-trees");
  click(h, "br-delete");
  git(r.repo, "worktree", "lock", locked);
  git(switched, "switch", "-q", "--detach", "HEAD");
  h.live.spaces.push({ name: "Open elsewhere", folder: opened });
  click(h, "br-confirm");
  await h.flush();
  const outcome = text(find(h.mod.render(), "br-outcome"));
  assert.match(outcome, /Open in Open elsewhere/);
  assert.match(outcome, /Locked/);
  assert.match(outcome, /checkout changed/);
  for (const dir of [opened, locked, switched, selected]) assert.ok(fs.existsSync(dir));
});

test("a worktree changed after it was ticked stays", async () => {
  const r = repository();
  const dir = path.join(r.dir, "tree");
  git(r.repo, "worktree", "add", "-q", "-b", "tree", dir, "main");
  const h = harness(r);
  await h.flush();
  click(h, "br-cleanup");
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
  click(h, "br-cleanup");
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
  click(h, "br-cleanup");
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

test("a second slot rendering during cleanup cannot take the branch recovery record", async () => {
  const r = repository(), h = harness(r);
  await h.flush();
  click(h, "br-cleanup");
  click(h, "br-in-main");
  click(h, "br-delete");
  click(h, "br-confirm");
  const writes = [];
  h.context.localStorage = { setItem: k => writes.push(k), async flush() {} };
  await h.flush();
  assert.deepEqual(writes, []);
  assert.equal(JSON.parse(h.stored.deleted).branches[0].name, "in-main");
});
