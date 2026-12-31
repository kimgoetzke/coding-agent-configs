// The panel against stand-ins for Herdr, Git and gh. Nothing here reaches GitHub.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const source = ["github.js", "main.js"]
  .map((file) => fs.readFileSync(path.join(root, file), "utf8"))
  .join("\n")
  .replace(/^import\s+[\s\S]*?;$/gm, "")
  .replace("export default class PullRequests", "globalThis.Mod = class PullRequests")
  .replace(/^export /gm, "") + "\nObject.assign(globalThis, { timeline, repositoryOf, readable, check, rollup, readPR, shown });";

const page = (nodes, more = {}) => ({ totalCount: nodes.length, pageInfo: { hasPreviousPage: false, startCursor: null }, nodes, ...more });
const CARD = (over = {}) => ({
  id: "p2", number: 2, title: "Example", url: "https://github.com/o/r/pull/2", state: "OPEN", isDraft: false, updatedAt: "2026-01-02T00:00:00Z",
  headRefName: "fix", isCrossRepository: false, reviewDecision: "APPROVED", author: { login: "ann" },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] }, ...over,
});
const COMMENT = (id, over = {}) => ({ id, body: `Body ${id}`, url: "https://x", createdAt: "2026-01-03T00:00:00Z", author: { login: "bob" }, ...over });
const THREAD = (id, over = {}) => ({
  id, path: "src/a.js", line: 3, originalLine: 3, isResolved: false, isOutdated: false, viewerCanReply: true, viewerCanResolve: true, viewerCanUnresolve: true,
  comments: { totalCount: 1, nodes: [COMMENT(`${id}-c`, { diffHunk: "@@\n+new", createdAt: "2026-01-02T00:00:00Z" })] }, ...over,
});
const DETAIL = (over = {}) => ({
  ...CARD(), body: "Why", createdAt: "2026-01-01T00:00:00Z", baseRefName: "main", additions: 1, deletions: 2, changedFiles: 3, mergeable: "MERGEABLE",
  reviewRequests: { nodes: [] },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: { totalCount: 2, nodes: [
    { __typename: "StatusContext", context: "ci", state: "SUCCESS", targetUrl: "https://ci" },
    { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://run" }] } } } }] },
  comments: page([COMMENT("c1")]), reviews: page([]), reviewThreads: page([THREAD("t1")]), ...over,
});

function harness({ gh, remotes = "origin\thttps://github.com/o/r.git (fetch)\n" } = {}) {
  const stored = {}, pending = [], timers = [], opened = [], calls = [];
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
    detail: DETAIL(),
    shared: {},
    spaces: [{ id: "s", active: true, folder: "/repo", tabs: [{ id: "tab", active: true }] }],
    panes: [{ tab: "tab", cwd: "/repo", branch: "fix", focused: true }],
    layout: { id: "prs", content: { mod: "pr-panel" } },
  };
  const answer = (data) => ({ code: 0, stdout: JSON.stringify({ data }), stderr: "" });
  const context = {
    View: class {}, div: element, svg: element, h_flex: element, v_flex: element, Textarea: { new: element },
    TextView: { markdown: (_id, text) => element().child(text) },
    TextareaState: { new: () => ({ text: "", value() { return this.text; }, set_value(v) { this.text = v; }, on(_e, fn) { this.change = fn; }, focus() {} }) },
    checking: () => false, layout: () => live.layout, panes: () => live.panes, spaces: () => live.spaces, settings: () => ({}), shared: (key) => live.shared[key],
    theme: () => new Proxy({}, { get: (_t, key) => String(key) }),
    localStorage: { getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = String(v); } },
    exec: async (command, args, options) => {
      const query = args.find((a) => a.startsWith("query="));
      calls.push({ command, args, options, query });
      if (command === "git") return { code: 0, stderr: "", stdout: args[0] === "remote" ? remotes : "fix\n" };
      const custom = await gh?.(query, args, live);
      if (custom) return custom;
      if (query.includes("resolveReviewThread(") || query.includes("unresolveReviewThread(")) {
        const name = query.includes("unresolve") ? "unresolveReviewThread" : "resolveReviewThread";
        const thread = live.detail.reviewThreads.nodes[0];
        thread.isResolved = name === "resolveReviewThread";
        return answer({ [name]: { thread: { id: "t1", isResolved: thread.isResolved } } });
      }
      if (query.includes("addPullRequestReviewThreadReply")) return answer({ addPullRequestReviewThreadReply: { comment: { id: "new", state: "SUBMITTED" } } });
      if (query.includes("pullRequest(number")) return answer({ repository: { pullRequest: live.detail } });
      return answer({ repository: { pullRequests: { totalCount: 2, pageInfo: { hasNextPage: false }, nodes: [CARD(), CARD({ id: "p3", number: 3 })] }, mine: { nodes: [CARD(), CARD({ id: "fork", number: 9, isCrossRepository: true })] } } });
    },
    console,
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  const mod = new context.Mod();
  mod.init({}, cx);
  return {
    mod, cx, live, stored, calls, opened, context,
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

test("the list pins this branch's own PR and doesn't repeat it", async () => {
  const h = harness();
  await h.flush();
  const names = find(h.mod.render(), "pr-list").nodes.map((n) => n.name).filter((name) => typeof name === "string");
  assert.deepEqual(names, ["pr-row-2", "pr-row-3"]);
  assert.match(text(h.mod.render()), /This branch.*#2 .*o\/r · 2.*#3 /);
});

test("a hidden panel asks nothing, and reads as soon as it shows", async () => {
  const h = harness();
  await h.flush();
  h.live.layout = { id: "panel", hidden: true, children: [{ content: { mod: "pr-panel" } }] };
  const before = h.calls.length;
  h.mod.read = 0;
  h.tick();
  assert.equal(h.calls.length, before);
  h.live.layout = { type: "stack", active: "files", children: [{ id: "files" }, { id: "prs", content: { mod: "pr-panel" } }] };
  h.tick();
  assert.equal(h.calls.length, before, "behind another panel is hidden too");
  h.live.layout.active = "prs";
  h.tick();
  assert.ok(h.calls.length > before);
});

test("another repository closes the open PR; a move within the same one keeps it", async () => {
  let remotes = "origin\tgit@github.com:o/r.git (fetch)\n";
  const h = await opened();
  h.live.panes[0].cwd = "/repo/src";
  h.tick();
  await h.flush();
  assert.equal(h.mod.pr.number, 2);
  remotes = "origin\tgit@github.com:o/other.git (fetch)\n";
  const exec = h.context.exec;
  h.context.exec = (command, args, options) =>
    command === "git" && args[0] === "remote" ? Promise.resolve({ code: 0, stdout: remotes, stderr: "" }) : exec(command, args, options);
  h.live.panes[0].cwd = "/other";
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
  const exec = h.context.exec;
  h.context.exec = (command, args, options) =>
    command === "git" && args[0] === "remote" ? Promise.resolve({ code: 0, stdout: "origin\thttps://github.com/o/other.git (fetch)\n", stderr: "" }) : exec(command, args, options);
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
  for (const icon of ["pull-request", "draft", "merged", "closed", "refresh", "spinner", "chevron-left", "chevron-right", "chevron-down"]) {
    assert.ok(main.includes(`"${icon}"`), icon);
    assert.ok(fs.existsSync(path.join(root, `icons/${icon}.svg`)), icon);
  }
});
