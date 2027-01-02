// The panel against stand-ins for Herdr, Git and gh. Nothing here reaches GitHub.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..", "prs");
function moduleSource(file, names) {
  const js = fs.readFileSync(path.join(root, file), "utf8").replace(/^import\s+[\s\S]*?;$/gm, "").replace(/^export /gm, "");
  return `(() => { ${js}\nreturn {${names}}; })()`;
}
const forge = "repositoryOf, localGh, invalidateGh";
const source = `const { placeKey } = ${moduleSource("../panels.js", "placeKey")};
  const C = ${moduleSource("../controls.js", "icon, control, chevron, panelHeader, message, heading")};
  const { fileRow, pullBadge, reviewStatus } = ${moduleSource("../panel-rows.js", "fileRow, pullBadge, reviewStatus")};
  const { FileTree } = ${moduleSource("../file-tree.js", "FileTree")};
  const { READ, oid, parseNameStatus, parseNumstat } = ${moduleSource("../git.js", "READ, oid, parseNameStatus, parseNumstat")};
  const { ${forge} } = ${moduleSource("../github-local.js", forge)};\n` + ["github.js", "review.js", "main.js"]
  .map((file) => fs.readFileSync(path.join(root, file), "utf8"))
  .join("\n")
  .replace(/^import\s+[\s\S]*?;$/gm, "")
  .replace("export default class PullRequests", "globalThis.Mod = class PullRequests")
  .replace(/^export /gm, "") + "\nObject.assign(globalThis, { timeline, repositoryOf, readable, check, rollup, readPR });";

const page = (nodes, more = {}) => ({ totalCount: nodes.length, pageInfo: { hasPreviousPage: false, startCursor: null }, nodes, ...more });
const CARD = (over = {}) => ({
  id: "p2", number: 2, title: "Example", url: "https://github.com/o/r/pull/2", state: "OPEN", isDraft: false, updatedAt: "2026-01-02T00:00:00Z",
  headRefName: "fix", isCrossRepository: false, reviewDecision: "APPROVED", author: { login: "ann" },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] }, ...over,
});
const COMMENT = (id, over = {}) => ({ id, body: `Body ${id}`, url: "https://x", createdAt: "2026-01-03T00:00:00Z", author: { login: "bob" }, ...over });
const THREAD = (id, over = {}) => ({
  id, path: "src/a.js", line: 3, originalLine: 3, diffSide: "RIGHT", isResolved: false, isOutdated: false, viewerCanReply: true, viewerCanResolve: true, viewerCanUnresolve: true,
  comments: { totalCount: 1, nodes: [COMMENT(`${id}-c`, { diffHunk: "@@\n+new", createdAt: "2026-01-02T00:00:00Z" })] }, ...over,
});
const BASE = "a".repeat(40), HEAD = "b".repeat(40), FORK = "c".repeat(40);
const DETAIL = (over = {}) => ({
  baseRefOid: BASE, headRefOid: HEAD,
  ...CARD(), body: "Why", createdAt: "2026-01-01T00:00:00Z", baseRefName: "main", additions: 1, deletions: 2, changedFiles: 3, mergeable: "MERGEABLE",
  reviewRequests: { nodes: [] },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: { totalCount: 2, nodes: [
    { __typename: "StatusContext", context: "ci", state: "SUCCESS", targetUrl: "https://ci" },
    { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://run" }] } } } }] },
  comments: page([COMMENT("c1")]), reviews: page([]), reviewThreads: page([THREAD("t1")]), ...over,
});

function harness({ gh, stored = {}, remotes = "origin\thttps://github.com/o/r.git (fetch)\n" } = {}) {
  const pending = [], timers = [], opened = [], calls = [], reviews = [];
  const cx = {
    notify() {}, stop_propagation() {}, open_url: (url) => opened.push(url),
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
          if (key === "on_link_click") target.handlers.link = args[0];
          return proxy;
        };
      },
    });
    return proxy;
  }
  const live = {
    detail: DETAIL(), stats: "4\t2\tsrc/a.js\0-\t-\tsrc/new name.js\0" + "0\t3\tgone.js\0", remotes, mergeBase: FORK, files: "M\0src/a.js\0A\0src/new name.js\0D\0gone.js\0",
    shared: {},
    spaces: [{ id: "s", active: true, folder: "/repo", tabs: [{ id: "tab", active: true }] }],
    place: { folder: "/repo", machine: "work", branch: "fix" },
    shown: "prs",
  };
  const answer = (data) => ({ code: 0, stdout: JSON.stringify({ data }), stderr: "" });
  const context = {
    ScrollHandle: { new: () => ({}) }, View: class {}, div: element, svg: element, h_flex: element, v_flex: element, Textarea: { new: element },
    TextView: { markdown: (_id, text) => element().child(text) },
    TextareaState: { new: () => ({ text: "", value() { return this.text; }, set_value(v) { this.text = v; }, on(_e, fn) { this.change = fn; }, focus() {} }) },
    Button: { new: element }, props: () => ({}), checking: () => false,
    appHome: () => "/herdr", readTextFile: async () => live.diffMissing ? null : "{}",
    panelPlace: () => live.place, panelShown: (name) => name === live.shown,
    openReview: (request) => { if (live.diffMissing) return false; reviews.push({ ...request }); return true; },
    setShared: (key, value) => { live.shared[key] = value; },
    spaces: () => live.spaces, settings: () => ({}), shared: (key) => live.shared[key],
    theme: () => new Proxy({}, { get: (_t, key) => String(key) }),
    localStorage: { getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = String(v); } },
    exec: async (command, args, options) => {
      const query = command === "gh" ? args.find((a) => a.startsWith("query=")) : null;
      calls.push({ command, args, options, query });
      if (command === "git") {
        const outputs = { remote: live.remotes, branch: live.head ?? "fix\n", "rev-parse": "/repo\n", "merge-base": live.mergeBase, diff: args.includes("--numstat") ? live.stats : live.files };
        const cmd = args.find((a) => Object.hasOwn(outputs, a));
        assert.ok(cmd, `unexpected git command ${args}`);
        return { code: outputs[cmd] == null ? 1 : 0, stderr: "", stdout: outputs[cmd] ?? "" };
      }
      const custom = await gh?.(query, args, live);
      if (custom) return custom;
      if (query.includes("resolveReviewThread(") || query.includes("unresolveReviewThread(")) {
        const name = query.includes("unresolve") ? "unresolveReviewThread" : "resolveReviewThread";
        const thread = live.detail.reviewThreads.nodes[0];
        thread.isResolved = name === "resolveReviewThread";
        return answer({ [name]: { thread: { id: "t1", isResolved: thread.isResolved } } });
      }
      if (query.includes("addPullRequestReviewThreadReply")) return answer({ addPullRequestReviewThreadReply: { comment: { id: "new", state: "SUBMITTED" } } });
      if (query.includes("pullRequest(number")) return answer({ repository: { pullRequest: live.detail }, node: live.detail.reviewThreads.nodes[0] });
      return answer({ repository: { pullRequests: { totalCount: 2, pageInfo: { hasNextPage: false }, nodes: [CARD(), CARD({ id: "p3", number: 3 })] }, mine: { nodes: [CARD(), CARD({ id: "fork", number: 9, isCrossRepository: true })] } } });
    },
    console,
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  const mod = new context.Mod();
  mod.init({}, cx);
  return {
    mod, cx, live, stored, calls, opened, reviews, context,
    writes: () => calls.filter((c) => c.query?.startsWith("query=mutation")),
    tick: () => timers.forEach((fn) => fn(cx)),
    flush: async () => { while (pending.length) await Promise.all(pending.splice(0)); },
    type: (text) => { mod.editor.set_value(text); mod.editor.change({}, cx); },
  };
}
const find = (node, name) => (node?.name === name ? node : (node?.nodes ?? []).map((n) => find(n, name)).find(Boolean));
const text = (node) => (typeof node === "string" ? node : (node?.nodes ?? []).map(text).join(" "));
const click = (h, name) => {
  const node = find(h.mod.render(), name);
  assert.ok(node?.handlers.click, `${name} can't be clicked`);
  node.handlers.click({}, h.cx);
};
async function opened(options) {
  const h = harness(options);
  await h.flush();
  h.mod.show(2, h.cx);
  await h.flush();
  return h;
}

test("the PR picker shows the checkout name throughout remote discovery", async () => {
  const h = harness();
  h.live.place.folder = "/outer/worktree";
  h.tick();
  const name = () => text(find(h.mod.render(), "pr-head"));
  assert.match(name(), /worktree/);
  assert.doesNotMatch(name(), /outer/);
  await h.flush();
  assert.match(name(), /worktree/);
  assert.match(text(h.mod.render()), /o\/r/);
});

test("the Pull requests header identifies an explicit target even before it loads", async () => {
  const h = harness();
  await h.flush();
  assert.match(text(h.mod.render()), /Pull requests/);
  h.live.shared["pr-panel.open"] = { space: "s", repo: "fork/other", number: 2, at: Date.now() };
  h.tick();
  assert.match(text(h.mod.render()), /fork\/other/);
  await h.flush();
  click(h, "pr-back");
  await h.flush();
  assert.match(text(h.mod.render()), /o\/r/);
});

test("failed checks and the PR row have independent targets", async () => {
  const h = harness({ gh: query => query.includes("pullRequests(") ? {
    code: 0, stdout: JSON.stringify({ data: { repository: { pullRequests: page([CARD({
      isDraft: true, commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] },
    })]), mine: page([]) } } }),
  } : null });
  await h.flush();
  assert.match(text(h.mod.render()), /Draft #2/);
  click(h, "ci-pr-list-2");
  assert.deepEqual(h.opened, ["https://github.com/o/r/pull/2/checks"]);
  click(h, "pr-row-2");
  await h.flush();
  assert.ok(find(h.mod.render(), "pr-back"));
});

test("the list pins this branch's own PR and doesn't repeat it", async () => {
  const h = harness();
  await h.flush();
  const names = find(h.mod.render(), "pr-list").nodes.map((n) => n.name).filter((name) => typeof name === "string");
  assert.deepEqual(names, ["pr-row-2", "pr-row-3"]);
  assert.match(text(h.mod.render()), /This branch.*#2 .*o\/r · 2.*#3 /);
  assert.ok(h.calls.some((c) => c.command === "git" && c.options.cwd === "/repo" && c.options.on === "work"));
  assert.ok(h.calls.every((c) => c.command !== "gh" || !c.options?.on));
});

test("returning to a checkout restores its PR filter and its own open files", async () => {
  const h = harness();
  await h.flush();
  click(h, "pr-state-all");
  await h.flush();
  click(h, "pr-row-2");
  await h.flush();
  click(h, "pr-section-files");
  await h.flush();
  click(h, "pr-back");
  await h.flush();
  h.live.place.folder = "/second";
  h.tick();
  await h.flush();
  click(h, "pr-state-closed");
  await h.flush();
  click(h, "pr-row-2");
  await h.flush();
  assert.equal(find(h.mod.render(), "pr-file-0"), undefined);
  click(h, "pr-back");
  await h.flush();
  h.live.place.folder = "/repo";
  h.tick();
  await h.flush();
  assert.match(h.calls.filter(c => c.query).at(-1).query, /states:\[OPEN,CLOSED,MERGED\]/);
  click(h, "pr-row-2");
  await h.flush();
  assert.ok(find(h.mod.render(), "pr-file-0"));
});

test("filters and drafts survive reopening from private storage", async () => {
  const h = harness();
  await h.flush();
  click(h, "pr-state-all");
  await h.flush();
  click(h, "pr-row-2");
  await h.flush();
  click(h, "pr-reply-t1");
  h.type("Private text");
  const next = await opened({ stored: h.stored });
  assert.match(next.calls.find((c) => c.query).query, /states:\[OPEN,CLOSED,MERGED\]/);
  click(next, "pr-reply-t1");
  assert.equal(next.mod.editor.value(), "Private text");
  assert.doesNotMatch(JSON.stringify(h.live.shared), /Private text/);
});

test("a hidden panel asks nothing, and reads as soon as it shows", async () => {
  const h = harness();
  await h.flush();
  h.live.shown = null;
  const before = h.calls.length;
  h.mod.read = 0;
  h.tick();
  assert.equal(h.calls.length, before);
  h.live.shown = "changes";
  h.tick();
  assert.equal(h.calls.length, before, "behind another panel is hidden too");
  h.live.shown = "prs";
  h.tick();
  assert.ok(h.calls.length > before);
});

test("switching an explicitly selected checkout refreshes this branch without waiting for the poll", async () => {
  const h = harness();
  h.live.place = { folder:"/nested", machine:"work", branch:null };
  h.tick();
  await h.flush();
  assert.equal(h.mod.branch, "fix");
  h.live.head = "feature\n";
  h.live.shared["git-panel.checkout-changed"] = { root:"/nested", on:"work", at:Date.now() };
  h.tick();
  await h.flush();
  assert.equal(h.mod.branch, "feature");
});

test("filter clicks during checkout discovery cannot bring back the old repository", async () => {
  const h = harness();
  await h.flush();
  const filter = find(h.mod.render(), "pr-state-all").handlers.click;
  h.live.place.folder = "/other";
  h.live.remotes = "origin\tgit@github.com:o/other.git (fetch)\n";
  h.tick();
  filter({}, h.cx);
  await h.flush();
  assert.match(text(h.mod.render()), /o\/other ·/);
});

test("another repository closes the open PR; a move within the same one keeps it", async () => {
  const h = await opened();
  h.live.place.folder = "/repo/src";
  h.tick();
  await h.flush();
  assert.equal(h.mod.pr.number, 2);
  h.live.remotes = "origin\tgit@github.com:o/other.git (fetch)\n";
  h.live.place.folder = "/other";
  h.tick();
  await h.flush();
  assert.equal(h.mod.pr, null);
  assert.equal(h.mod.repo, "o/other");
});

test("a PR asked for by the sidebar opens once its space shows, also over another repository's", async () => {
  const h = await opened();
  const reads = () => h.calls.filter((c) => c.query?.includes("pullRequest(number"));
  const before = reads().length;
  h.live.spaces.push({ id: "s2", active: false, folder: "/other", tabs: [{ id: "tab2", active: true }] });
  h.live.shared["pr-panel.open"] = { space: "s2", repo: "fork/other", number: 7, at: Date.now() };
  h.tick();
  await h.flush();
  assert.equal(h.mod.opening, 2, "its space isn't shown yet");
  h.live.remotes = "origin\thttps://github.com/o/other.git (fetch)\n";
  h.live.spaces[0].active = false;
  h.live.spaces[1].active = true;
  h.tick();
  await h.flush();
  assert.equal(h.mod.opening, 7);
  const last = reads().at(-1).args;
  assert.ok(reads().length > before && last.includes("number=7") && last.includes("owner=fork"), "read from the PR's own repository");
  h.mod.back(h.cx);
  await h.flush();
  h.tick();
  await h.flush();
  assert.equal(h.mod.opening, null, "asked once, taken once");
  h.live.shared["pr-panel.open"] = { space: "s2", repo: "o/other", number: 8, at: Date.now() - 60000 };
  h.tick();
  assert.equal(h.mod.opening, null, "an old request is over");
});

test("a sidebar request needs a visible panel, not a matching local checkout", async () => {
  const h = harness();
  await h.flush();
  const before = h.calls.length;
  h.live.place = null;
  h.live.shown = "branches";
  h.live.shared["pr-panel.open"] = { space: "s", repo: "fork/other", number: 7, at: Date.now() };
  h.tick();
  await h.flush();
  assert.equal(h.calls.length, before);
  h.live.shown = "prs";
  h.tick();
  await h.flush();
  assert.ok(h.calls.at(-1).args.includes("owner=fork"));
  assert.ok(find(h.mod.render(), "pr-entry-t1"));
  click(h, "pr-back");
  await h.flush();
  assert.ok(find(h.mod.render(), "pr-list"));
  assert.equal(find(h.mod.render(), "pr-row-2"), undefined);
});

test("a retained list row cannot open the same PR number in another repository", async () => {
  const h = harness();
  await h.flush();
  const oldRow = find(h.mod.render(), "pr-row-2").handlers.click;
  h.live.place.folder = "/other";
  h.live.remotes = "origin\thttps://github.com/o/other.git (fetch)\n";
  h.tick();
  await h.flush();
  oldRow({}, h.cx);
  await h.flush();
  assert.equal(h.calls.some((c) => c.query?.includes("pullRequest(number")), false);
  assert.ok(find(h.mod.render(), "pr-list"));
});

test("a late answer for a PR that was left doesn't come back", async () => {
  const h = harness();
  await h.flush();
  h.mod.show(2, h.cx);
  h.mod.back(h.cx);
  await h.flush();
  assert.equal(h.mod.pr, null);
  assert.ok(find(h.mod.render(), "pr-row-2"));
});

test("a PR shows its facts, failed checks first and unfolded, and its comments", async () => {
  const h = await opened();
  const tree = h.mod.render();
  assert.match(text(tree), /Example.*Open.*Approved.*ann.*fix → main.*3 files/);
  assert.match(text(find(tree, "pr-check-0")), /build failed/);
  assert.match(text(find(tree, "pr-check-1")), /ci passed/);
  assert.match(text(find(tree, "pr-entry-c1")), /bob.*Body c1/);
  assert.match(text(find(tree, "pr-entry-t1")), /a\.js:3.*Unresolved.*Body t1-c/);
});

test("review files show local line totals but never offer staging", async () => {
  const h = await opened();
  click(h, "pr-section-files");
  await h.flush();
  const panel = h.mod.render();
  assert.match(text(find(panel, "pr-file-0")), /M.*a.js.*\+4.*−2/);
  assert.match(text(find(panel, "pr-file-2")), /D.*gone.js.*−3/);
  assert.doesNotMatch(text(find(panel, "pr-file-1")), /[+−]\d/);
  assert.equal(find(panel, "pr-file-0-act"), undefined);
  click(h, "pr-file-0");
  await h.flush();
  assert.equal(h.reviews.length, 1);
  assert.equal(h.calls.filter(c => c.args.includes("--numstat")).length, 1);
  assert.ok(!h.calls.some(c => c.command === "git" && c.args.includes("add")));
});

test("Files changed uses the shared tree and the exact merge base and head, including fork PRs", async () => {
  const h = harness();
  await h.flush();
  h.live.detail.isCrossRepository = true;
  h.live.place.folder = "/repo/src";
  h.tick();
  await h.flush();
  click(h, "pr-row-2");
  await h.flush();
  const query = h.calls.find((c) => c.query?.includes("pullRequest(number")).query;
  assert.match(query, /baseRefOid/);
  assert.match(query, /headRefOid/);
  click(h, "pr-section-files");
  await h.flush();
  const merge = h.calls.find((c) => c.args.includes("merge-base"));
  assert.deepEqual(Array.from(merge.args.slice(-2)), [BASE, HEAD]);
  const diff = h.calls.find((c) => c.args.includes("diff"));
  assert.deepEqual(Array.from(diff.args.slice(-3)), [FORK, HEAD, "--"]);
  assert.equal(diff.options.on, "work");
  assert.ok(diff.args.includes("--no-ext-diff") && diff.args.includes("--no-textconv") && diff.args.includes("--no-renames"));
  assert.match(text(h.mod.render()), /Files changed.*new name.js.*src/);
  click(h, "git-file-tree");
  assert.equal(h.live.shared["git.file-tree"], true);
  click(h, "git-dir-prs:src/");
  assert.doesNotMatch(text(h.mod.render()), /new name.js/);
  click(h, "git-dir-prs:src/");
  assert.match(text(h.mod.render()), /new name.js/);
});

test("hiding the view during a file load does not strand Files changed on reopening", async () => {
  const h = await opened();
  click(h, "pr-section-files");
  h.live.shown = "branches";
  await h.flush();
  h.live.shown = "prs";
  h.tick();
  await h.flush();
  assert.ok(find(h.mod.render(), "pr-file-0"));
});

test("only the latest PR file click opens a comparison while verification is pending", async () => {
  const h = await opened();
  click(h, "pr-section-files");
  await h.flush();
  click(h, "pr-file-0");
  click(h, "pr-file-1");
  await h.flush();
  assert.deepEqual(h.reviews.map(r => r.path), ["src/new name.js"]);
  assert.deepEqual(h.opened, []);
});

test("a file and both sides of current review threads open the exact PR comparison in this tab", async () => {
  const h = await opened();
  click(h, "pr-section-files");
  await h.flush();
  click(h, "pr-file-1");
  await h.flush();
  const common = { root: "/repo", on: "work", from: FORK, to: HEAD, tab: "tab" };
  assert.deepEqual(h.reviews[0], { ...common, path: "src/new name.js", side: "right", line: null, url: "https://github.com/o/r/pull/2/files" });
  for (const side of ["right", "left"]) {
    h.live.detail.reviewThreads.nodes[0].diffSide = side.toUpperCase();
    click(h, "pr-refresh");
    await h.flush();
    click(h, "pr-thread-file-t1");
    await h.flush();
    assert.deepEqual(h.reviews.at(-1), { ...common, path: "src/a.js", side, line: 3, url: "https://x" });
  }
  assert.match(h.calls.find((c) => c.query?.includes("reviewThreads(")).query, /diffSide/);
  assert.equal(h.reviews.length, 3);
  click(h, "pr-check-0");
  click(h, "pr-github");
  assert.deepEqual(h.opened, ["https://run", "https://github.com/o/r/pull/2"]);
  assert.equal(h.writes().length, 0);
});

test("outdated or unverified positions use GitHub, never the original line or a guessed side", async () => {
  for (const position of [{ isOutdated: true }, { line: null }, { diffSide: null }, { path: "missing" }, { path: "gone.js" }]) {
    const h = harness();
    await h.flush();
    Object.assign(h.live.detail.reviewThreads.nodes[0], position);
    click(h, "pr-row-2");
    await h.flush();
    click(h, "pr-thread-file-t1");
    await h.flush();
    assert.deepEqual(h.opened, ["https://x"]);
    assert.equal(h.reviews.length, 0);
  }
});

test("a file or thread click rechecks the checkout and live PR revisions before opening Git Diff", async () => {
  for (const change of [
    (live) => { live.detail.headRefOid = "d".repeat(40); },
    (live) => { live.detail.baseRefOid = "e".repeat(40); },
    (live) => { live.remotes = "origin\thttps://github.com/other/repo.git (fetch)\n"; },
    (live) => { live.mergeBase = null; },
    (live) => { live.mergeBase = "f".repeat(40); },
  ]) {
    const h = await opened();
    click(h, "pr-section-files");
    await h.flush();
    change(h.live);
    click(h, "pr-file-0");
    await h.flush();
    click(h, "pr-thread-file-t1");
    await h.flush();
    assert.deepEqual(h.opened, ["https://github.com/o/r/pull/2/files", "https://x"]);
    assert.equal(h.reviews.length, 0);
  }
});

test("missing or invalid GitHub OIDs offer web review without passing a revision to Git", async () => {
  for (const revisions of [{ headRefOid: null }, { headRefOid: "--output=bad" }, { baseRefOid: "HEAD" }, { headRefOid: [HEAD] }]) {
    const h = harness();
    await h.flush();
    Object.assign(h.live.detail, revisions);
    click(h, "pr-row-2");
    await h.flush();
    click(h, "pr-section-files");
    await h.flush();
    click(h, "pr-files-web");
    click(h, "pr-thread-file-t1");
    await h.flush();
    assert.deepEqual(h.opened, ["https://github.com/o/r/pull/2/files", "https://x"]);
    assert.equal(h.calls.some((c) => c.args.includes("merge-base")), false);
  }
});

test("a moved thread or missing diff pane opens GitHub; a late click cannot follow a tab change", async () => {
  const h = await opened();
  h.live.detail.reviewThreads.nodes[0].line = 8;
  click(h, "pr-thread-file-t1");
  await h.flush();
  h.live.detail.reviewThreads.nodes[0].line = 3;
  h.live.diffMissing = true;
  click(h, "pr-thread-file-t1");
  await h.flush();
  h.live.diffMissing = false;
  click(h, "pr-thread-file-t1");
  h.live.spaces[0].tabs[0].id = "other";
  await h.flush();
  assert.deepEqual(h.opened, ["https://x", "https://x"]);
  assert.equal(h.reviews.length, 0);
});

test("the timeline mixes all kinds by time, drops empty review wrappers, and filters to unresolved threads", () => {
  const { context } = harness();
  const pr = {
    comments: [COMMENT("late", { createdAt: "2026-01-09T00:00:00Z" })],
    reviews: [
      { id: "wrap", body: "", state: "COMMENTED", submittedAt: "2026-01-01T00:00:00Z" },
      { id: "ok", body: "", state: "APPROVED", submittedAt: "2026-01-05T00:00:00Z" },
      { id: "mine", body: "x", state: "PENDING", submittedAt: null },
    ],
    threads: [THREAD("t1"), THREAD("t2", { isResolved: true })].map((t) => ({ ...t, comments: t.comments.nodes })),
  };
  assert.deepEqual(Array.from(context.timeline(pr), (e) => e.id), ["t1", "t2", "ok", "late"]);
  assert.deepEqual(Array.from(context.timeline(pr, true), (e) => e.id), ["t1"]);
});

test("older pages of comments are read too, in order", async () => {
  const h = harness({
    gh: (query) => query.includes("node(id:$id){... on PullRequest{comments") &&
      { code: 0, stdout: JSON.stringify({ data: { node: { comments: page([COMMENT("old")]) } } }) },
  });
  await h.flush();
  h.live.detail = DETAIL({ comments: page([COMMENT("c1")], { totalCount: 2, pageInfo: { hasPreviousPage: true, startCursor: "cur" } }) });
  const pr = await h.context.readPR("o/r", 2);
  assert.deepEqual(Array.from(pr.comments, (c) => c.id), ["old", "c1"]);
  assert.ok(h.calls.at(-1).args.includes("before=cur"));
  assert.equal(pr.missing.length, 0);
});

test("leaving the PR view stops a late response from starting further pages", async () => {
  const h = harness();
  await h.flush();
  h.live.detail.comments.pageInfo = { hasPreviousPage: true, startCursor: "cur" };
  click(h, "pr-row-2");
  h.live.shown = "branches";
  await h.flush();
  assert.equal(h.calls.some((c) => c.args.includes("before=cur")), false);
});

test("old thread actions cannot write after changing checkout, tab, PR or view", async () => {
  for (const change of [
    (h) => { h.live.place.machine = "local"; },
    (h) => { h.live.spaces[0].tabs[0].id = "other"; },
    (h) => { h.live.shown = "changes"; },
    (h) => { click(h, "pr-back"); },
  ]) {
    const h = await opened();
    const resolve = find(h.mod.render(), "pr-resolve-t1").handlers.click;
    click(h, "pr-reply-t1");
    h.type("Keep this");
    const send = find(h.mod.render(), "pr-reply-send").handlers.click;
    change(h);
    send({}, h.cx);
    resolve({}, h.cx);
    await h.flush();
    assert.equal(h.writes().length, 0);
    assert.equal(JSON.parse(h.stored.drafts).t1, "Keep this");
  }
});

test("a changed remote cannot receive a stale action; an explicit sidebar PR still accepts replies", async () => {
  const h = await opened();
  h.live.remotes = "origin\thttps://github.com/other/repo.git (fetch)\n";
  click(h, "pr-resolve-t1");
  await h.flush();
  assert.equal(h.writes().length, 0);
  h.live.shared["pr-panel.open"] = { space: "s", repo: "o/r", number: 2, at: Date.now() };
  h.tick();
  await h.flush();
  click(h, "pr-reply-t1");
  h.type("Reviewed");
  click(h, "pr-reply-send");
  await h.flush();
  assert.equal(h.writes().length, 1);
});

test("explicit PR actions expire when changing checkout within the same space", async () => {
  const h = await opened();
  h.live.shared["pr-panel.open"] = { space:"s", repo:"fork/other", number:2, at:Date.now() };
  h.tick();
  await h.flush();
  const resolve = find(h.mod.render(), "pr-resolve-t1").handlers.click;
  h.live.place.folder = "/another";
  h.live.remotes = "origin\thttps://github.com/org/another.git (fetch)\n";
  h.tick();
  await h.flush();
  resolve({}, h.cx);
  await h.flush();
  assert.ok(find(h.mod.render(), "pr-list"));
  assert.match(text(h.mod.render()), /org\/another ·/);
  assert.equal(h.writes().length, 0);
});

test("a manual refresh during a PR mutation cannot replace the post-write read", async () => {
  let release, started;
  const pending = new Promise(done => { release = done; });
  const writing = new Promise(done => { started = done; });
  const h = await opened({ gh: async query => {
    if (query.includes("resolveReviewThread(")) { started(); await pending; }
  } });
  const reads = () => h.calls.filter(c => c.query?.includes("pullRequest(number")).length;
  const before = reads();
  const refresh = find(h.mod.render(), "pr-refresh").handlers.click;
  click(h, "pr-resolve-t1");
  await writing;
  refresh({}, h.cx);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads(), before, "no competing refresh during a write");
  release();
  await h.flush();
  assert.equal(reads(), before + 1);
  assert.equal(h.mod.pr.threads[0].isResolved, true);
});

test("a tab change waits for the mutation before reloading the same PR", async () => {
  let release, started;
  const pending = new Promise(done => { release = done; });
  const writing = new Promise(done => { started = done; });
  const h = await opened({ gh: async query => {
    if (query.includes("resolveReviewThread(")) { started(); await pending; }
  } });
  const reads = () => h.calls.filter(c => c.query?.includes("pullRequest(number")).length;
  const before = reads();
  click(h, "pr-resolve-t1");
  await writing;
  h.live.spaces[0].tabs = [{ id:"next", active:true }];
  h.tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads(), before);
  release();
  await h.flush();
  assert.equal(reads(), before + 1);
  assert.equal(h.mod.pr.threads[0].isResolved, true);
});

test("a reply is sent once as plain text, on a click only, and clears its draft", async () => {
  const h = await opened();
  click(h, "pr-reply-t1");
  h.type("  @file 5 \"quoted\"\n$(x)  ");
  assert.equal(h.writes().length, 0, "typing sends nothing");
  assert.ok(JSON.parse(h.stored.drafts).t1);
  const send = find(h.mod.render(), "pr-reply-send").handlers.click;
  send({}, h.cx);
  send({}, h.cx);
  await h.flush();
  assert.equal(h.writes().length, 1, "a double click posts once");
  const { args } = h.writes()[0];
  assert.equal(args[args.indexOf('body=@file 5 "quoted"\n$(x)') - 1], "-f", "never read as a file or number");
  assert.ok(args.includes("id=t1"));
  assert.deepEqual(JSON.parse(h.stored.drafts), {});
  assert.equal(h.mod.replyTo, null);
});

test("a reply that fails keeps the text and says why; an empty or oversized one isn't sent", async () => {
  const h = await opened({ gh: (query) => query.includes("ThreadReply") && { code: 1, stdout: '{"data":{"addPullRequestReviewThreadReply":null},"errors":[{"message":"Must have write access"}]}', stderr: "" } });
  click(h, "pr-reply-t1");
  assert.equal(find(h.mod.render(), "pr-reply-send").handlers.click, undefined, "nothing to send");
  h.type("x".repeat(20001));
  click(h, "pr-reply-send");
  await h.flush();
  assert.equal(h.writes().length, 0);
  h.type("Fixed");
  click(h, "pr-reply-send");
  await h.flush();
  assert.match(text(h.mod.render()), /Must have write access/);
  assert.equal(h.mod.editor.value(), "Fixed");
  assert.equal(JSON.parse(h.stored.drafts).t1, "Fixed");
});

test("losing reply permission on refresh disables an open composer without discarding its draft", async () => {
  const h = await opened();
  click(h, "pr-reply-t1");
  h.type("Keep this");
  h.live.detail.reviewThreads.nodes[0].viewerCanReply = false;
  click(h, "pr-refresh");
  await h.flush();
  assert.equal(find(h.mod.render(), "pr-reply-send")?.handlers.click, undefined);
  assert.equal(JSON.parse(h.stored.drafts).t1, "Keep this");
});

test("a reply with no confirmation keeps the draft and warns before retrying", async () => {
  const h = await opened({ gh: (query) => query.includes("ThreadReply") && { code: 0, stdout: '{"data":{"addPullRequestReviewThreadReply":null}}' } });
  click(h, "pr-reply-t1");
  h.type("Keep this");
  click(h, "pr-reply-send");
  await h.flush();
  assert.equal(JSON.parse(h.stored.drafts).t1, "Keep this");
  assert.match(text(h.mod.render()), /Check GitHub before retrying/);
});

test("typing during a send preserves the newer draft, even after success", async () => {
  const h = await opened();
  click(h, "pr-reply-t1");
  h.type("First");
  click(h, "pr-reply-send");
  h.type("Second");
  await h.flush();
  assert.equal(h.writes().length, 1);
  assert.equal(JSON.parse(h.stored.drafts).t1, "Second");
  assert.equal(h.mod.editor.value(), "Second");
});

test("a reply that lands in a pending review says so", async () => {
  const h = await opened({ gh: (query) => query.includes("ThreadReply") && { code: 0, stdout: '{"data":{"addPullRequestReviewThreadReply":{"comment":{"id":"n","state":"PENDING"}}}}' } });
  click(h, "pr-reply-t1");
  h.type("Later");
  click(h, "pr-reply-send");
  await h.flush();
  assert.match(text(h.mod.render()), /pending review/);
});

test("resolving folds the thread, and it can be reopened", async () => {
  const h = await opened();
  click(h, "pr-resolve-t1");
  await h.flush();
  assert.match(h.writes()[0].query, /\{resolveReviewThread/);
  assert.equal(find(h.mod.render(), "pr-resolve-t1"), undefined, "folded");
  assert.match(text(find(h.mod.render(), "pr-entry-t1")), /Resolved/);
  click(h, "pr-thread-t1");
  click(h, "pr-resolve-t1");
  await h.flush();
  assert.match(h.writes()[1].query, /unresolveReviewThread/);
  assert.match(text(find(h.mod.render(), "pr-entry-t1")), /Unresolved/);
});

test("manual refresh bypasses cached reads; resolve, reopen and resolve again always write", async () => {
  const h = await opened();
  h.live.detail.title = "Updated title";
  click(h, "pr-refresh");
  await h.flush();
  assert.match(text(h.mod.render()), /Updated title/);
  for (const resolved of [true, false, true]) {
    if (!resolved) click(h, "pr-thread-t1");
    click(h, "pr-resolve-t1");
    await h.flush();
    assert.equal(h.live.detail.reviewThreads.nodes[0].isResolved, resolved);
  }
  assert.equal(h.writes().length, 3);
});

test("no write is offered where GitHub doesn't allow it", async () => {
  const h = harness();
  await h.flush();
  h.live.detail = DETAIL({ reviewThreads: page([THREAD("t1", { viewerCanReply: false, viewerCanResolve: false })]) });
  h.mod.show(2, h.cx);
  await h.flush();
  const tree = h.mod.render();
  assert.equal(find(tree, "pr-reply-t1"), undefined);
  assert.equal(find(tree, "pr-resolve-t1"), undefined);
});

test("a read missing only a part this login may not see still shows; a failed one says why and keeps the old", async () => {
  let fail = false;
  const h = await opened({ gh: (query, _args, live) => query.includes("pullRequest(number") && (fail
    ? { code: 1, stdout: "", stderr: "gh: Bad credentials" }
    : { code: 1, stdout: JSON.stringify({ data: { repository: { pullRequest: live.detail } }, errors: [{ message: "read:org" }] }), stderr: "" }) });
  assert.equal(h.mod.pr.number, 2);
  fail = true;
  h.mod.refresh(h.cx);
  await h.flush();
  assert.match(text(find(h.mod.render(), "pr-error")), /Bad credentials/);
  assert.equal(h.mod.pr.number, 2);
});

test("comments load no pictures, hide HTML comments, and leave code alone", () => {
  const { readable } = harness().context;
  assert.equal(readable("![shot](https://x/a.png)"), "[shot](https://x/a.png)");
  assert.equal(readable("![](https://x/a.png)"), "[image](https://x/a.png)");
  assert.equal(readable("[![CI](https://x/b.svg)](https://ci)"), "[CI](https://ci)");
  assert.equal(readable('<img width="4" src="https://x/a.png">'), "[image](https://x/a.png)");
  assert.equal(readable("a<!-- hidden -->b"), "ab");
  assert.equal(readable("[INC-1 broken \n\n](https://x/1) now"), "[INC-1 broken](https://x/1) now");
  assert.equal(readable('<a href="https://x"><img src="https://x/a.png">\n\nRead <b>on</b></a>'), "[image Read on](https://x)");
  assert.equal(readable("- [ ] one\n- [x] two"), "- [ ] one\n- [x] two");
  assert.equal(readable("<details><summary>More</summary>text</details>"), "**More**\ntext");
  assert.equal(readable("`![x](y)` and\n```html\n<img src=\"z\">\n```"), "`![x](y)` and\n```html\n<img src=\"z\">\n```");
});

test("only web links open", async () => {
  const h = await opened();
  const links = [];
  const walk = (n) => { if (n?.handlers?.link) links.push(n.handlers.link); (n?.nodes ?? []).forEach(walk); };
  walk(h.mod.render());
  links[0]("file:///C:/Windows/system32/calc.exe", h.cx);
  links[0]("https://github.com", h.cx);
  assert.deepEqual(h.opened, ["https://github.com"]);
});

test("the repository comes from github.com remotes, upstream before origin", () => {
  const { repositoryOf } = harness().context;
  const line = (name, url) => `${name}\t${url} (fetch)\n${name}\t${url} (push)\n`;
  assert.equal(repositoryOf(line("origin", "git@github.com:me/r.git") + line("upstream", "https://github.com/o/r")), "o/r");
  assert.equal(repositoryOf(line("origin", "https://token@github.com/o/r.git")), "o/r");
  assert.equal(repositoryOf(line("origin", "ssh://git@github.com/o/r.git")), "o/r");
  assert.equal(repositoryOf(line("origin", "https://gitlab.com/o/r.git")), null);
  assert.equal(repositoryOf(line("origin", "https://github.com.evil.io/o/r.git")), null);
});

test("every icon used ships with the mod", () => {
  const main = fs.readFileSync(path.join(root, "main.js"), "utf8");
  assert.ok(main.includes("mods/git-panel/prs/icons/"));
  assert.ok(fs.existsSync(path.join(root, "../refresh.svg")));
  for (const icon of ["pull-request", "draft", "merged", "closed", "chevron-left", "chevron-right", "chevron-down"]) {
    assert.ok(main.includes(`"${icon}"`), icon);
    assert.ok(fs.existsSync(path.join(root, `icons/${icon}.svg`)), icon);
  }
});

test("reply completion cannot clear a different slot's drafts after an await", async () => {
  const h = await opened();
  click(h, "pr-reply-t1");
  h.type("Ready");
  click(h, "pr-reply-send");
  const writes = [];
  h.context.localStorage = { setItem: k => writes.push(k) };
  await h.flush();
  assert.deepEqual(writes, []);
  assert.deepEqual(JSON.parse(h.stored.drafts), {});
});
