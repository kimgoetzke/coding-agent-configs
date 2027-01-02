// Modified for this fork: use the local Herdr test harness.
// node --test packages/git-diff/mods/git-diff/lines.test.mjs
// The lines of a diff as a list for the keyboard, and what the pane says of the file it shows.
import test from "node:test";
import assert from "node:assert/strict";
import { events, view } from "./tests/mod-view.mjs";
import * as diff from "./diff.js";
import * as review from "./review.js";
import * as syntax from "./syntax.js";
import * as wrap from "./wrap.js";

const main = new URL("./main.js", import.meta.url);
const key = (name, more = {}) => ({ key: name, modifiers: {}, ...more });
const plain = (value) => JSON.parse(JSON.stringify(value ?? null));

// A file with two hunks: line 5 is changed, and a line is added after line 20.
const PATCH = ["diff --git a/f b/f", "index 1111111..2222222 100644", "--- a/f", "+++ b/f",
  "@@ -4,3 +4,3 @@", " four", "-five", "+FIVE", " six", "@@ -20,2 +20,3 @@ here", " twenty", "+added", " twenty-one", ""].join("\n");

// Elements that keep what they were given, in `node`, and by their ID.
function canvas() {
  const drawn = new Map(), colors = new Proxy({}, { get: (_, name) => name }), stops = [];
  const element = () => {
    const node = { children: [] };
    const el = new Proxy({ node }, { get: (target, method) => {
      if (method === "node") return target.node;
      return (...args) => {
        if (method === "when") { if (args[0]) args[1](el); }
        else if (method === "id") drawn.set(node.id = args[0], node);
        else if (method === "child") node.children.push(args[0]?.node ?? args[0]);
        else node[method] = args[0];
        return el;
      };
    } });
    return el;
  };
  const C = new Proxy({}, { get: (_, kind) => (...args) => {
    if (kind === "listStop") { stops.push(args[0]); return args[0]; }
    if (kind === "tool") drawn.set(args[2], args[3]);
    if (kind === "message") drawn.set("message", args[1]);
    return element();
  } });
  return { drawn, colors, stops, element, C };
}

// The rows of a file with these hunks, each [the line it starts at, a word of its change].
const rowsOf = (...hunks) => diff.unified({ hunks: diff.parse(["diff --git a/f b/f", ...hunks.map(([n, word]) => `@@ -${n},3 +${n},3 @@\n x\n-old ${word}\n+new ${word}\n y`)].join("\n")).hunks });

// The pane with that diff read, in one column and `high` rows tall. `list`: the rows as they were
// drawn last, draw() for the rows alone, and click(), as the list says it.
function pane({ high = 5, more = {}, host = {} } = {}) {
  const kit = canvas(), { cx, settle } = events(), asked = [], told = [];
  const doc = { hunks: diff.parse(PATCH).hunks, oldBlob: "1111111", expanded: new Map(), styles: new Map(), widest: 10 };
  doc.unified = diff.unified(doc, doc.expanded); doc.split = diff.split(doc, doc.expanded);
  const list = { rows: [] };
  const p = view(main, {
    diff, review, wrap, C: kit.C, div: kit.element, h_flex: kit.element, v_flex: kit.element, Scrollbar: { vertical: kit.element },
    settings: () => ({}), checking: () => false, shared: () => null, setShared: (_key, value) => told.push(plain(value)),
    v_virtual_list: (_id, count, _height, _key, render) => {
      list.draw = () => { list.rows = Array.from(render({ start: 0, end: count })); };
      list.draw();
      const el = kit.element();
      list.click = (key, cx) => el.node.on_item_click(key, cx);
      return el;
    },
    ...host,
  });
  const lines = { on: false, is_focused() { return this.on; }, focus() { this.on = true; } };
  const home = { on: true, is_focused() { return this.on; }, focus() { this.on = true; lines.on = false; } };
  const scroll = { at: 0, asked, scroll_to_item(i) { asked.push(i); }, offset: () => ({ x: 0, y: scroll.at * 20 }), viewport_size: () => ({ width: 500, height: high * 20 }), content_size: () => ({ width: 500, height: Math.max(high, doc.unified.length) * 20 }) };
  Object.assign(p, { tab: "tab", handle: home, linesHandle: lines, scroll, line: { rows: [], i: 0 }, mode: "unified", wrap: false, size: { width: 500 }, groups: [], error: null, loaded: true,
    req: { root: "/repo", on: null, source: { kind: "work" } }, cur: { group: "unstaged", path: "f" }, doc, file: () => ({ path: "f" }), ...more });
  const draw = () => { p.lined = null; p.table(kit.colors, cx); return p.lined; };
  const press = (name, o) => { p.lineKey(key(name, o), { ...cx, stop_propagation() { press.stopped = true; } }); draw(); };
  // What the marked line is, or null: its element is one box more than the others.
  const marked = () => list.rows.map((el, i) => [i, el.node]).filter(([, node]) => node.children[0]?.children).filter(([, node]) => node.bg === "selected" || node.children[0].bg === "selected").map(([i]) => i);
  return { p, cx, settle, doc, lines, home, list, asked, told, draw, press, marked, ...kit };
}

// Two changed files on a remote checkout, opened through the same shared request as Git Panel.
function comparison(more = {}, fixture = {}) {
  const state = new Map(), patches = [], source = { kind: "compare", from: "a".repeat(40), to: "b".repeat(40) };
  const h = pane({ more: { pending: {}, viewed: {}, splitScroll: { scroll_to_item() {} }, ...more }, host: {
    syntax, panes: () => [], theme: () => h.colors, localStorage: { setItem() {} },
    shared: key => state.get(key), setShared: (key, value) => state.set(key, value),
    exec: async (cmd, args, { cwd, on }) => {
      fixture.reads?.push(args);
      if (fixture.error) return { code: 128, stderr: fixture.error, stdout: "" };
      if (args.includes("--name-status")) return { code: 0, stdout: "M\0a\0M\0f\0" };
      if (args.includes("--numstat")) return { code: 0, stdout: "2\t1\ta\0" + "2\t1\tf\0" };
      patches.push([cmd, cwd, on, ...args.slice(-4)]);
      return { code: 0, stdout: fixture.patch ? await fixture.patch() : PATCH.replace(" four", " " + "x".repeat(60)) };
    },
  } });
  delete h.p.file; // Use the pane's actual file list, not the single-file fixture.
  const opened = [];
  h.cx.open_url = url => opened.push(url);
  const draw = () => { h.drawn.clear(); h.p.draw(h.cx); };
  let at = Date.now() - 100;
  const open = async (review, path = "f") => {
    state.set("git-diff.open", { tab: "tab", root: "/fork", on: "remote", source, path, group: null, at: ++at, review });
    h.p.requests(h.cx);
    await h.settle();
    draw();
    await h.settle();
    draw();
  };
  return { ...h, draw, open, opened, patches, source, state };
}

test("PR comparisons use the exact local objects for every Git read, even in an existing comparison", async () => {
  const reads = [];
  const { open } = comparison({}, { reads });
  await open(null);
  assert.ok(reads.every(args => !args.includes("--no-replace-objects")));
  reads.length = 0;
  await open({ side: "right", line: 5 });
  assert.ok(reads.length >= 3);
  for (const args of reads) {
    assert.ok(args.includes("--no-lazy-fetch"));
    assert.ok(args.includes("--no-replace-objects"));
  }
});

test("review requests jump once to the old or new line of the same comparison without taking focus", async () => {
  const { open, asked, draw, lines, patches, source, p, cx, settle } = comparison();
  await open({ side: "left", line: 5 });
  assert.deepEqual(patches, [["git", "/fork", "remote", source.from, source.to, "--", "f"]]);
  assert.equal(asked.at(-1), 3, "deletion");
  await open({ side: "right", line: 5 });
  assert.equal(asked.at(-1), 4, "addition");
  await open({ side: "right", line: 21 });
  assert.equal(asked.at(-1), 9, "second hunk");
  assert.equal(lines.on, false);
  asked.length = 0;
  draw();
  await open(undefined);
  assert.deepEqual(asked, [], "no repeat jump on redraw or an ordinary open");
  for (const command of ["next", "prev"]) {
    p.command(command, cx); await settle(); draw();
    assert.equal(asked.at(-1), 0);
  }
});

test("a wrapped split review marks only the requested gutter, including with an existing wrap plan", async () => {
  const { open, asked, list, p, cx, settle, draw } = comparison({ mode: "split", wrap: true });
  const gutters = i => [0, 2].map(side => list.rows[i].node.children[side].children[0].text_color);
  await open({ side: "right", line: 5 });
  assert.equal(asked.at(-1), 5, "gap, heading and three wrapped fragments before the pair");
  assert.deepEqual(gutters(5), ["muted", "accent"]);
  await open({ side: "left", line: 5 });
  assert.equal(asked.at(-1), 5);
  assert.deepEqual(gutters(5), ["accent", "muted"]);
  await open({ side: "left", line: 21 });
  assert.equal(asked.at(-1), 11, "left context line 21 faces right line 22");
  assert.deepEqual(gutters(11), ["accent", "muted"]);
  p.command("next", cx); await settle(); draw(); await settle(); draw();
  assert.equal(asked.at(-1), 0);
  assert.deepEqual(gutters(11), ["muted", "muted"]);
});

const commentURL = "https://github.com/owner/repo/pull/123#discussion_r456";

test("a review of a missing path never opens a different file or keeps the previous comparison visible", async () => {
  const { open, opened, patches, drawn, state, cx } = comparison();
  await open({ side: "right", line: 5 });
  for (const path of ["gone.js", null]) {
    await open({ side: "right", line: 5, url: commentURL }, path);
    assert.equal(patches.length, 1, "no substitute patch");
    assert.equal(state.get("git-diff.shown")?.tab, undefined);
    assert.match(drawn.get("message"), /file.*comparison/i);
    assert.deepEqual(opened, []);
  }
  drawn.get("Open on GitHub")(cx);
  assert.deepEqual(opened, [commentURL]);
});

test("old review positions offer an explicit GitHub link, never a gap, the other side or an arbitrary URL", async () => {
  const { open, opened, asked, drawn, cx, p, settle, draw } = comparison();
  await open({ side: "right", line: 22, url: commentURL });
  assert.equal(drawn.has("Open on GitHub"), false);
  asked.length = 0;
  for (const line of [undefined, 1, 22, 0, 5.5]) {
    await open({ side: "left", line, url: commentURL });
    assert.equal(typeof drawn.get("Open on GitHub"), "function", `left ${line}`);
  }
  assert.deepEqual(asked, []);
  assert.deepEqual(opened, []);
  drawn.get("Open on GitHub")(cx);
  assert.deepEqual(opened, [commentURL]);
  p.command("next", cx); await settle(); draw();
  assert.equal(drawn.has("Open on GitHub"), false);
  for (const url of ["javascript:alert(1)", commentURL.replace("https:", "http:"), commentURL.replace(".com", ".com.example.org"), commentURL.replace(".com", ".com@evil.org")]) {
    await open({ side: "right", url });
    assert.equal(drawn.has("Open on GitHub"), false, url);
  }
  assert.deepEqual(opened, [commentURL]);
});

test("a missing review commit shows Git's error and the web fallback instead of the cached diff", async () => {
  const fixture = {};
  const { open, opened, drawn, state, cx } = comparison({}, fixture);
  await open({ side: "right", line: 5 });
  fixture.error = "fatal: bad object";
  await open({ side: "left", line: 5, url: commentURL });
  assert.equal(drawn.get("message"), fixture.error);
  assert.equal(state.get("git-diff.shown")?.tab, undefined);
  assert.deepEqual(opened, []);
  drawn.get("Open on GitHub")(cx);
  assert.deepEqual(opened, [commentURL]);
});

test("a review arriving during a file change never jumps in the previous file's cached patch", async () => {
  const fixture = {}, started = Promise.withResolvers(), release = Promise.withResolvers();
  const { open, asked, drawn } = comparison({}, fixture);
  await open(undefined, "f");
  fixture.patch = async () => { started.resolve(); await release.promise; return "@@ -1 +1 @@\n-old\n+new\n"; };
  const reading = open(undefined, "a");
  await started.promise;
  await open({ side: "right", line: 1, url: commentURL }, "a");
  release.resolve();
  await reading;
  assert.equal(drawn.has("Open on GitHub"), false);
  assert.equal(asked.at(-1), 2, "line one of file a is an addition, not the gap in f");
});

test("the lines are gaps, hunks and code, and the mark goes through all of them", () => {
  const { p, lines, draw, press, marked, asked, doc } = pane();
  draw();
  assert.deepEqual(marked(), [], "the keyboard is elsewhere");
  lines.on = true;
  draw();
  assert.deepEqual([doc.unified.map((r) => r.kind), marked()], [["gap", "hunk", " ", "-", "+", " ", "gap", "hunk", " ", "+", " "], [0]]);
  press("up"); assert.deepEqual(marked(), [0]);
  press("down"); press("down"); assert.deepEqual(marked(), [2]);
  assert.equal(asked.at(-1), 2);
  press("end"); assert.deepEqual(marked(), [10]);
  press("down"); assert.deepEqual(marked(), [10]);
  press("home"); assert.deepEqual(marked(), [0]);
  // A screen is five rows here.
  press("pagedown"); assert.deepEqual(marked(), [5]);
  press("pagedown"); press("pagedown"); assert.deepEqual(marked(), [10]);
  press("pageup"); assert.deepEqual(marked(), [5]);
  // With a modifier it is a shortcut, and a letter is the pane's.
  press.stopped = false;
  press("down", { modifiers: { shift: true } }); press("j");
  assert.deepEqual([marked(), press.stopped], [[5], false]);
  press("escape", { is_held: true });
  assert.equal(lines.on, true, "the Escape that closed a dialog");
  press("escape");
  assert.deepEqual([lines.on, marked()], [false, []]);
  assert.equal(p.line.i, 5, "Tab comes back to it");
});

test("the mark is under a line's green or red, and over a heading's solid background", () => {
  const { lines, draw, press, list } = pane();
  lines.on = true;
  draw();
  const at = (i) => { const { node } = list.rows[i]; return [node.bg, node.children[0].bg]; };
  assert.deepEqual(at(0), ["surface", "selected"]);
  press("down"); assert.deepEqual(at(1), ["raised", "selected"]);
  press("down"); assert.deepEqual(at(2), ["selected", undefined]);
  press("down"); assert.deepEqual(at(3), ["selected", "ansi140"]);
  press("down"); assert.deepEqual(at(4), ["selected", "ansi240"]);
  // The keyboard leaves by a press: the rows are drawn again, and nothing else is.
  lines.on = false;
  list.draw();
  assert.equal(list.rows[4].node.bg, "ansi240");
});

test("Enter and Space do what a click on the line does, once a press", () => {
  const { p, cx, lines, draw, press, list, doc } = pane(), did = [];
  Object.assign(p, { expand: (_d, row) => did.push(["gap", row.hunk]), stageHunk: (_d, i) => did.push(["hunk", i]), noteLine: (row, side) => { did.push(["line", row.text, side]); return true; } });
  lines.on = true;
  draw();
  const letGo = (name) => p.lineUp({ key: name, modifiers: {} }, { ...cx, stop_propagation() {} });
  press("enter"); press("enter", { is_held: true });
  assert.deepEqual(did, [], "not before the key is let go: a dialog would get it too");
  letGo("enter"); letGo("enter");
  press("down"); press("space"); letGo("space");
  assert.deepEqual(did, [["gap", 0], ["hunk", 0]]);
  // Another key in between, or one that was pressed elsewhere.
  press("enter"); press("up"); letGo("enter"); press("down");
  press("enter", { is_held: true }); letGo("enter");
  assert.equal(did.length, 2);
  assert.equal(Boolean(p.fromLine), false);
  press("down"); press("down"); press("enter"); letGo("enter");
  assert.deepEqual(did.at(-1), ["line", "five", false]);
  // The note's dialog was opened from a line: the keyboard comes back to the lines.
  assert.equal(p.fromLine, true);
  list.click("7:7", cx);
  assert.deepEqual(did.at(-1), ["hunk", 1]);
  // Not when another diff came meanwhile.
  p.doc = { ...doc };
  list.click("7:7", cx);
  assert.equal(did.length, 4);
});

test("N and Shift+N mark the next and the previous hunk, and give the lines the keyboard", () => {
  const { p, lines, home, draw, marked, asked, doc } = pane();
  const hunk = (shift = false) => { assert.equal(p.hunkKey(key("n", { modifiers: { shift } }), {}), true); draw(); return marked(); };
  draw();
  // Nothing was marked: the first hunk from the mark's place on. Its heading goes to the top, since its
  // last line is below the pane.
  assert.deepEqual([hunk(), lines.on, doc.unified[1].kind, asked.at(-1)], [[1], true, "hunk", 1]);
  assert.deepEqual([hunk(), asked.at(-1)], [[7], 7]);
  p.scroll.at = 7;
  assert.deepEqual(hunk(), [7], "it is the last one");
  assert.deepEqual([hunk(true), asked.at(-1)], [[1], 1]);
  p.scroll.at = 1;
  assert.deepEqual(hunk(true), [1]);
  // From a line of a hunk, the hunk's own heading is the previous one.
  p.goLine(9); draw(); p.scroll.at = 6;
  assert.deepEqual(hunk(true), [7]);
  // Back on the pane, with the mark scrolled away: from the first line on screen.
  p.line.i = 0; lines.on = false; home.on = true; draw();
  p.scroll.at = 2;
  assert.deepEqual(hunk(), [7]);
  lines.on = false; draw(); p.line.i = 0;
  assert.deepEqual(hunk(true), [1]);
  // While the next file is read there is none.
  p.lined = null;
  p.hunkKey(key("n"), {});
  assert.equal(p.hunkKey(key("j"), {}), false);
});

test("A stages the hunk the mark is in, only while the mark is on screen, and once a press", () => {
  const { p, lines, draw, doc } = pane(), staged = [];
  p.stageHunk = (d, i) => { assert.equal(d, p.doc); staged.push(i); };
  const at = (i, more) => { p.line.i = i; staged.length = 0; assert.equal(p.hunkKey(key("a", more), {}), true); return [...staged]; };
  p.scroll.at = 0;
  draw();
  assert.deepEqual(at(1), [], "nothing is marked while the pane has the keyboard");
  lines.on = true; draw();
  assert.deepEqual([at(1), at(3)], [[0], [0]]);
  assert.deepEqual(at(0), [], "a gap is in no hunk");
  assert.deepEqual(at(1, { is_held: true }), []);
  assert.deepEqual(at(9), [], "the wheel took the mark away");
  p.scroll.at = 6;
  assert.deepEqual([at(9), at(1)], [[1], []]);
  // The unchanged lines that a gap was opened to stand before the heading, after the hunk above.
  doc.expanded.set(1, ["nineteen"]);
  doc.unified = diff.unified(doc, doc.expanded);
  draw();
  const opened = doc.unified.findIndex((r) => r.text === "nineteen");
  assert.equal(doc.unified[opened + 1].kind, "hunk");
  assert.deepEqual([at(opened), at(opened + 1)], [[], [1]]);
});

test("the pane is named Git Diff, also when it has the name this mod gave it before, and a name of the person stays", async () => {
  for (const [name, asked] of [[null, ["Git Diff"]], ["Git Diff Viewer", ["Git Diff"]], ["Git Diff", []], ["My review", []]]) {
    const names = [];
    const { p, cx, settle } = pane({ host: { panes: () => [{ mod: "git-diff", tab: "tab", pane: "p1", name }], run: (command, args) => { assert.equal(command, "pane.rename"); names.push(args.name); } } });
    p.title(cx); p.title(cx);
    await settle();
    assert.deepEqual(names, asked, String(name));
  }
});

test("a wrapped line is one line: the mark covers all of it, and all of it comes in sight", () => {
  const { p, lines, draw, press, marked, asked } = pane({ high: 4, more: { wrap: true } });
  // The third line, a line of code, is three rows on screen.
  const starts = [0, 1, 2, 5, 6, 7, 8, 9, 10, 11, 12, 13], ends = starts.map(() => null);
  ends[2] = [[1, 2, 4], [1, 2, 4]];
  p.wrapPlan = () => ({ starts, ends });
  lines.on = true;
  draw();
  press("down"); press("down");
  assert.deepEqual([marked(), asked.at(-1)], [[2, 3, 4], 4]);
  press("down");
  assert.deepEqual([marked(), asked.at(-1)], [[5], 5]);
  // Upward the start of the line is asked for.
  p.scroll.at = 5;
  press("up");
  assert.deepEqual([marked(), asked.at(-1)], [[2, 3, 4], 2]);
  // A line taller than the pane shows its start.
  p.scroll = { ...p.scroll, viewport_size: () => ({ width: 500, height: 40 }), offset: () => ({ x: 0, y: 0 }) };
  press("home"); press("down"); press("down");
  assert.equal(asked.at(-1), 3);
});

test("the mark stays on its line in the other layout, in a gap opened and in a file read again", () => {
  const { p, lines, draw, press, marked, doc } = pane({ high: 20 });
  lines.on = true;
  draw();
  for (let i = 0; i < 9; i++) press("down");
  assert.equal(doc.unified[p.line.i].text, "added");
  p.mode = "split"; draw();
  assert.deepEqual([doc.split[p.line.i].right.text, marked()], ["added", [8]]);
  p.mode = "unified"; draw();
  assert.equal(doc.unified[p.line.i].text, "added");
  // Two lines of the first gap are shown above it.
  doc.expanded.set(0, ["two", "three"]);
  doc.unified = diff.unified(doc, doc.expanded);
  draw();
  assert.equal(doc.unified[p.line.i].text, "added");
  // The first hunk was staged: the second one is the first now.
  const hunks = diff.parse(PATCH.replace(/@@ -4,3[\s\S]*?(?=@@ -20)/, "")).hunks;
  p.doc = { ...doc, hunks, expanded: new Map(), styles: new Map() };
  p.doc.unified = diff.unified(p.doc, p.doc.expanded);
  draw();
  assert.equal(p.doc.unified[p.line.i].text, "added");
});

test("where a row of the diff is after its rows were made again", () => {
  const d = { hunks: diff.parse(PATCH).hunks }, one = diff.unified(d), two = diff.split(d);
  const back = one.map((row) => two[diff.place(two, row)]);
  assert.deepEqual(back.map((r) => r.kind ?? [r.left?.n ?? null, r.right?.n ?? null]),
    ["gap", "hunk", [4, 4], [5, 5], [5, 5], [6, 6], "gap", "hunk", [20, 20], [null, 21], [21, 22]]);
  // A gap that is open to its end has only "Hide", and one that is closed only "Show".
  const open = diff.unified(d, new Map([[0, ["1", "2", "3"]]]));
  assert.deepEqual([open[diff.place(open, one[0])].action, one[diff.place(one, open[0])].action], ["hide", "show"]);
  // Nothing like it is left.
  assert.equal(diff.place(diff.unified({ hunks: d.hunks.slice(0, 1) }), one[7]), -1);
});

test("the mark stays on its hunk and its gap when a hunk is new above it, and goes to the next one when it is gone", () => {
  const before = rowsOf([100, "A"], [200, "B"]), after = rowsOf([20, "agent"], [100, "A"], [200, "B"]);
  // The change under a heading, or under the heading after a gap.
  const under = (rows, i) => rows.slice(i).find((r) => r.kind === "+")?.text;
  const at = (rows, kind, word) => rows.findIndex((r, i) => r.kind === kind && under(rows, i) === `new ${word}`);
  for (const kind of ["hunk", "gap"]) for (const word of ["A", "B"]) assert.equal(diff.place(after, before[at(before, kind, word)]), at(after, kind, word), `${kind} ${word}`);
  // Staged: the next hunk has its number, and after the last one nothing has.
  const staged = rowsOf([200, "B"]);
  assert.equal(diff.place(staged, before[at(before, "hunk", "A")]), at(staged, "hunk", "B"));
  assert.equal(diff.place(rowsOf([100, "A"]), before[at(before, "hunk", "B")]), -1);
});

test("at a zoom the first row on screen is the right one, also far down a long diff", () => {
  const { p } = pane();
  // A row of 20 px as it is drawn: exact, a little less (25 of the screen's pixels for 25.3, as a row of
  // 23 px has at a zoom of 1.1), and a little more.
  for (const [real, high] of [[20, 600], [25 / 1.1 * (20 / 23), 600], [20.4, 610]]) {
    const count = 6000, first = 3000;
    p.drawn = { rows: { length: count }, plan: null };
    p.scroll = { offset: () => ({ y: first * real }), viewport_size: () => ({ height: high }), content_size: () => ({ height: count * real }) };
    assert.deepEqual({ ...p.screen() }, { top: first, most: Math.floor(high / real + 0.1) }, String(real));
    // A wrapped diff has more rows on screen than lines.
    p.drawn = { rows: { length: 2 }, plan: { starts: [0, 1, count] } };
    assert.equal(p.screen().top, first);
  }
  // The list was not laid out since other rows were drawn: what it says is of those before.
  p.drawn = { rows: { length: 50 }, plan: null };
  p.scroll = { offset: () => ({ y: 200 }), viewport_size: () => ({ height: 100 }), content_size: () => ({ height: 6000 }) };
  assert.equal(p.screen().top, 10);
});

test("the keyboard comes back to the lines right after a note's dialog, and only then", async () => {
  const { p, lines, home, draw } = pane();
  const copy = Object.assign(Object.create(Object.getPrototypeOf(p)), { notes: {} });
  const back = () => { lines.on = home.on = false; p.takeKeys(); return lines.on ? "lines" : "pane"; };
  draw();
  assert.equal(back(), "pane");
  p.fromLine = true;
  await copy.close();
  assert.equal(back(), "lines");
  // Once: the next one is from the Git panel, for a file opened there.
  assert.equal(back(), "pane");
  // The pane was reached with a click, so Herdr said nothing after the dialog.
  p.fromLine = true;
  await copy.close();
  await new Promise((done) => setTimeout(done, 550));
  assert.equal(back(), "pane");
});

test("the keyboard comes to the first line on screen when the mark is out of sight", () => {
  const { p, lines, draw, marked, asked } = pane({ high: 4 });
  draw();
  p.scroll.at = 5;
  lines.on = true;
  draw();
  assert.deepEqual([marked(), asked], [[5], []]);
  // Not again while it has it: the wheel may take the mark out of sight.
  p.scroll.at = 0;
  draw();
  assert.deepEqual(marked(), [5]);
});

test("Tab stops at the lines while there are any, and they keep the keyboard while a file is read", () => {
  const { p, lines, draw, stops, drawn } = pane();
  draw();
  p.lineStop();
  assert.deepEqual([stops, drawn.get("gd-lines").track_focus, drawn.get("gd-lines").size], [[lines], lines, 0]);
  const stop = (more) => { stops.length = 0; Object.assign(p, { lined: null }, more); p.lineStop(); return stops.length; };
  assert.equal(stop({ doc: null }), 0);
  lines.on = true;
  assert.equal(stop({ doc: null }), 1);
  assert.equal(stop({ cur: null, loaded: true }), 0, "nothing changed here");
  assert.equal(stop({ cur: null, loaded: false }), 1);
  assert.equal(stop({ error: "unreadable" }), 0);
  assert.equal(stop({ error: null, doc: { pictures: [] }, loaded: true }), 0, "a picture has no lines");
});

test("the pane says which file it shows, once for each, and nothing when it closes", async () => {
  let state = { other: { path: "theirs" } };
  const { p, cx, settle, told } = pane({ host: { shared: () => state, setShared: (key, value) => { assert.equal(key, "git-diff.shown"); state = plain(value); told.push(state); } } });
  const tell = async () => { p.tell(cx); await settle(); };
  await tell(); await tell();
  assert.deepEqual(told, [{ other: { path: "theirs" }, tab: { root: "/repo", on: null, source: "work", group: "unstaged", path: "f" } }]);
  // A request that names a file is told at once, and one that names none when it is read.
  p.want = { path: "g", group: "staged" };
  await tell();
  assert.deepEqual([state.tab.path, state.tab.group], ["g", "staged"]);
  p.error = "unreadable";
  await tell();
  assert.equal(state.tab.path, "f");
  Object.assign(p, { cur: null, loaded: false, error: null, want: { path: null, group: null } });
  await tell();
  assert.deepEqual([told.length, state.tab.path], [3, "f"]);
  const a = "a".repeat(40), b = "b".repeat(40);
  for (const [source, said] of [[{ kind: "commit", sha: a, parent: null }, a], [{ kind: "compare", from: a, to: b }, `${a}..${b}`], [{ kind: "history", path: "f" }, "history:f"], [{ kind: "branch", branch: "refs/heads/x", base: "refs/heads/main" }, null]]) {
    Object.assign(p, { req: { root: "/repo", on: "server", source }, cur: { group: "files", path: "f" }, loaded: true });
    await tell();
    assert.deepEqual([state.tab.source, state.tab.on], [said, "server"]);
  }
  await p.close();
  assert.deepEqual(state, { other: { path: "theirs" } });
  const writes = told.length;
  await p.close();
  assert.equal(told.length, writes);
});

test("a PR file without a thread never displays a missing comment warning", async () => {
  const { open, drawn } = comparison();
  await open({side:"right",line:null,url:commentURL});
  assert.equal(drawn.has("Open on GitHub"),false);
});
