// node --test packages/git-panel/mods/git-panel/short-id.test.mjs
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

test("a commit's short ID gives way whole to a long subject", () => {
  const sha = "0123456789".repeat(4), subject = "Long subject ".repeat(20);
  const drawn = row({ sha, subject }), nodes = all(drawn);
  const id = nodes.find((node) => node.kids.includes(sha.slice(0, 7)));
  assert.ok(id?.style.flex_none, "the ID can't shrink to a part of itself");
  const box = nodes.find((node) => node.kids.includes(id));
  assert.ok(box.style.flex_wrap && box.style.overflow_hidden, "an ID that wraps is out of sight");
  assert.equal(box.style.h, drawn.style.h);
  const [first, last] = box.kids;
  assert.equal(last, id);
  assert.equal(first.style.h, drawn.style.h, "the subject fills the line, so a wrapped ID is wholly below it");
  assert.ok(all(first).some((node) => node.kids.includes(subject)));
});

test("the row of what is not committed has no ID", () => {
  assert.ok(!all(row({ sha: "WORK" })).some((node) => node.kids.includes("WORK")));
});
