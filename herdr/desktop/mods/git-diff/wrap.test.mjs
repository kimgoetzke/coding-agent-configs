// Modified for this fork: use the local Herdr test harness.
import assert from "node:assert/strict";
import test from "node:test";
import { appendRow, clipPieces, logicalRow, wrapEnds } from "./wrap.js";
import { showLine, widest, words } from "./diff.js";
import { colorPieces, language, spans } from "./syntax.js";
import { view } from "./tests/mod-view.mjs";

function parts(text, columns) {
  const ends = wrapEnds(text, columns);
  return ends ? ends.map((end, i) => text.slice(ends[i - 1] ?? 0, end)) : [text];
}

test("wraps at a nearby space or inside a long token without dropping indentation or spaces", () => {
  assert.deepEqual(parts("  alpha beta gamma", 9), ["  alpha ", "beta ", "gamma"]);
  assert.deepEqual(parts("abcdefghij", 4), ["abcd", "efgh", "ij"]);
  assert.deepEqual(parts(showLine("\tabcd"), 5), ["    ", "abcd"]);
  assert.deepEqual(parts("fits", 4), ["fits"]);
});

test("fits wide text without splitting accents, emoji sequences or surrogate pairs", () => {
  assert.deepEqual(parts("ab你好cd", 4), ["ab你", "好cd"]);
  assert.deepEqual(parts("a👩🏽‍💻b🇮🇹c", 2), ["a", "👩🏽‍💻", "b", "🇮🇹", "c"]);
  assert.deepEqual(parts("ae\u0301b", 2), ["ae\u0301", "b"]);
});

test("the horizontal extent includes full-width text and expanded tabs, and counts a joined glyph once", () => {
  const width = (...texts) => widest({ hunks: [{ lines: texts.map(s => ({ text: showLine(s) })) }] });
  assert.equal(width("12345", "你好世界"), 8);
  assert.equal(width("e\u0301👩🏽‍💻", "\t!"), 5);
  assert.equal(width("👩🏽‍💻"), 2);
});

test("word and syntax highlights keep the same glyphs and width as the unstyled diff", () => {
  const before = "👩‍💻".repeat(30), after = "👨‍💻".repeat(30);
  for (const [line, other] of [[before, after], [after, before]]) {
    const pieces = colorPieces(line, words(line, other), []);
    assert.equal(pieces.map(p => p.text).join(""), line);
    assert.ok(pieces.every(p => p.marked));
    const width = text => widest({ hunks: [{ lines: [{ text }] }] });
    assert.equal(pieces.reduce((sum, p) => sum + width(p.text), 0), width(line));
  }
  // The accent changes and the keyword's color ends between the base and its accent.
  const line = "const\u0301 = 1";
  const pieces = colorPieces(line, words(line, "const\u0300 = 1"), spans(line, language("sample.js")));
  assert.deepEqual(pieces.filter(p => p.marked), [{ text: "t\u0301", tone: "keyword", marked: true }]);
});

test("the remembered list choice gives its width back to Auto and survives a narrow pane and file history", () => {
  const stored = new Map();
  const handle = { new: () => ({}) };
  function open() {
    const pane = view(new URL("./main.js", import.meta.url), {
      review: {}, checking: () => true, props: () => ({ tab: "one" }), settings: () => ({ zoom: 2 }),
      ScrollHandle: handle, VirtualListScrollHandle: handle, localStorage: { getItem: key => stored.get(key) },
    });
    pane.init(null, { focus_handle() {} });
    Object.assign(pane, { size: { width: 2000 }, groups: [{ files: [{}] }], doc: { widest: 20 } });
    return pane;
  }
  const pane = open();
  assert.equal(pane.diffWidth(), 750);
  assert.equal(pane.layout(), "unified");
  pane.command("toggle-list");
  assert.equal(pane.diffWidth(), 1000);
  assert.equal(pane.layout(), "split");
  stored.set("listHidden", pane.pending.listHidden);
  const reopened = open();
  reopened.hist = { rows: [{}] };
  assert.equal(reopened.listShown(), false);
  reopened.command("toggle-list");
  assert.equal(reopened.listShown(), true);
  reopened.size.width = 1398;
  assert.equal(reopened.diffWidth(), 699);
  reopened.command("toggle-list");
  reopened.size.width = 1400;
  assert.equal(reopened.diffWidth(), 450);
});

test("both unwrapped code cells and the bottom scrollbar share a handle, including on short rows", () => {
  const horizontal = Symbol("columns"), vertical = Symbol("rows"), tracked = [];
  function element() {
    const node = new Proxy({}, { get: (_, method) => (...args) => {
      if (method === "when" && args[0]) args[1](node);
      if (method === "track_scroll") tracked.push(args[0]);
      return node;
    } });
    return node;
  }
  const pane = view(new URL("./main.js", import.meta.url), {
    review: {}, settings: () => ({}), div: element, h_flex: element, v_flex: element, Scrollbar: { vertical: element },
    v_virtual_list: (_id, count, _height, _key, render) => { render({ start: 0, end: count }); return element(); },
  });
  const pair = text => ({ left: { text, n: 1, kind: "-" }, right: { text, n: 1, kind: "+" } });
  Object.assign(pane, {
    mode: "split", size: { width: 800 }, groups: [], splitScroll: horizontal, scroll: vertical, file: () => ({}),
    doc: { split: [pair("x".repeat(150)), pair("short")], widest: 150, styles: new Map() },
    wrapPlan: () => null, linesHandle: { is_focused: () => false }, line: { rows: [], i: 0 },
  });
  pane.table({}, {});
  assert.equal(tracked.filter(handle => handle === horizontal).length, 5);
  assert.ok(tracked.includes(vertical));
  for (const [wrap, width] of [[true, 800], [false, 3000]]) {
    Object.assign(pane, { wrap, size: { width } });
    tracked.length = 0;
    pane.table({}, {});
    assert.deepEqual(tracked, [vertical]);
  }
});

test("split rows stay aligned and each continuation maps back to its logical row", () => {
  const plan = { starts: [0], ends: [] };
  appendRow(plan, { kind: "hunk" }, true, 4);
  appendRow(plan, { left: { text: "abcdefghij" }, right: { text: "12345" } }, true, 4);
  appendRow(plan, { left: null, right: { text: "x" } }, true, 4);
  assert.deepEqual(plan, { starts: [0, 1, 4, 5], ends: [null, [[4, 8, 10], [4, 5]], null] });
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => logicalRow(plan.starts, i)), [0, 1, 1, 1, 2]);
});

test("clips styled pieces at visual breaks without changing their marks", () => {
  const pieces = [{ text: "let ", tone: "keyword" }, { text: "someLongName", marked: true }, { text: " = 2" }];
  assert.deepEqual(clipPieces(pieces, 0, 8), [{ text: "let ", tone: "keyword" }, { text: "some", marked: true }]);
  assert.deepEqual(clipPieces(pieces, 8, 18), [{ text: "LongName", marked: true }, { text: " =" }]);
});
