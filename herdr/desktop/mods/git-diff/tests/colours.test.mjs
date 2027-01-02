import test from "node:test";
import assert from "node:assert/strict";
import { view } from "./mod-view.mjs";
import * as diff from "../diff.js";
import * as review from "../review.js";
import * as syntax from "../syntax.js";
import * as wrap from "../wrap.js";

// Capture the text runs Herdr would draw, including the word-level backgrounds.
function element() {
  return {
    children(rows) { this.rows = rows; return this; },
    child(text) { this.text = text; return this; },
    text_color(ink) { this.ink = ink; return this; },
    bg(fill) { this.fill = fill; return this; },
    when(on, apply) { return on ? apply(this) : this; },
    flex_none() { return this; }, whitespace_nowrap() { return this; }, rounded() { return this; },
  };
}

test("a wrapped method call beyond 18,000 characters keeps its colour and word marks in both views", async () => {
  const pane = view(new URL("../main.js", import.meta.url), { div: element, h_flex: element, diff, review, wrap, syntax });
  const context = Array.from({ length: 200 }, (_, i) => " // " + String(i).padStart(3, "0") + "x".repeat(94));
  const stdout = ["diff --git a/Test.java b/Test.java", "@@ -1,201 +1,201 @@", ...context,
    "-return repo.fetch(id);", "+return repo.store(id);", ""].join("\n");
  Object.assign(pane, {
    req: { root: "/test", source: { kind: "work" } }, viewed: {},
    cur: { path: "Test.java", group: "unstaged" },
    groups: [{ id: "unstaged", files: [{ path: "Test.java", mark: "M" }] }],
    gitOf: async () => ({ code: 0, stdout }),
  });
  await pane.open({}, false);
  const doc = pane.doc, theme = { ansi1: "red", ansi2: "green", ansi4: "blue" };
  const pair = doc.split.at(-1);
  for (const [line, word, background] of [
    [pair.left, "fetch", "red50"], [pair.right, "store", "green50"],
    [doc.unified.at(-1), "store", "green50"],
  ]) {
    const cell = pane.text(doc, line, theme, 1, [12, line.text.length]);
    assert.equal(cell.rows[0].text, word);
    assert.equal(cell.rows[0].fill, background);
    assert.equal(cell.rows[0].ink, "blue");
  }
});
