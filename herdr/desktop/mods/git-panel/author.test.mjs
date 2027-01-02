// node --test packages/git-panel/mods/git-panel/author.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
// Modified for this fork: use the local Herdr test harness.
import { view } from "./tests/mod-view.mjs";
import * as git from "./git.js";

// An element that keeps its children, and the last value given to each style.
const el = () => {
  const own = { kids: [], style: {} };
  const self = new Proxy(own, { get: (_t, key) => {
    if (key in own) return own[key];
    return (...args) => {
      if (key === "child") own.kids.push(args[0]);
      else if (key === "children") own.kids.push(...args[0]);
      else if (key === "when") { if (args[0]) args[1](self); }
      else own.style[key] = args[0] ?? true;
      return self;
    };
  } });
  return self;
};
const all = (node) => [node, ...node.kids.filter((kid) => kid?.kids).flatMap(all)];

// The row of a commit, as the graph draws it.
const row = (commit) => {
  const panel = view(new URL("./main.js", import.meta.url), { git, div: el, h_flex: el, settings: () => ({}) });
  Object.assign(panel, { cell: el, status: { oid: null, staged: [], unstaged: [] } });
  return panel.graphRow({ parents: [], author: "Ada Fixture", time: 1, subject: "Subject", ...commit }, {}, [], {});
};

test("the circle with an author's initials names the author on hover", () => {
  const circles = ["a", "b"].map((digit) => all(row({ sha: digit.repeat(40) })).find((node) => node.kids.includes("AF")));
  for (const circle of circles) assert.equal(circle.style.tooltip, "Ada Fixture");
  assert.notEqual(circles[0].style.id, circles[1].style.id, "two commits of one author are two elements");
});
