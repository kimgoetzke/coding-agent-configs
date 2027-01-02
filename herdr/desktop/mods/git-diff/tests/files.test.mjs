import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { view } from "./mod-view.mjs";
import * as review from "../review.js";

function pane(state) {
  const nodes = new Map();
  function element() {
    const item = {};
    const el = new Proxy({}, { get: (_, method) => (...args) => {
      if (method === "when" && args[0]) args[1](el);
      if (method === "id") nodes.set(args[0], item);
      if (method === "on_click") item.click = () => args[0]({}, { notify() {} });
      if (method === "tooltip") item.tip = args[0];
      if (method === "bg") item.bg = args[0];
      return el;
    } });
    return el;
  }
  const C = {
    icon(_t, id, _icon, tip, click, o) { nodes.set(id, { tip, click, on: o.on }); return element(); },
    segmented: element, tool: element, heading: element, chevron: element,
  };
  const p = view(new URL("../main.js", import.meta.url), {
    C, review, settings: () => ({}), div: element, svg: element, h_flex: element, v_flex: element, Scrollbar: { vertical: element },
    shared: key => state.get(key), setShared: (key, value) => state.set(key, value),
  });
  Object.assign(p, {
    req: { root: "/repo", source: { kind: "work" } }, size: { width: 1200 }, mode: "split",
    groups: [
      { id: "staged", label: "Staged", files: ["README", "src/app/a", "src/app/b", "test/a"].map(path => ({ path, mark: "M" })) },
      { id: "unstaged", label: "Changes", files: [{ path: "src/app/a", mark: "M" }] },
    ],
    cur: { group: "staged", path: "src/app/a" }, isViewed: () => false,
    select(file) { this.cur = file; }, handle: { focus() {} },
  });
  const draw = () => {
    nodes.clear();
    p.head({});
    if (p.listShown()) p.list({ selected: "active" });
    return [...nodes.values()].filter(n => n.tip === "src/app/a");
  };
  return { p, nodes, draw };
}

test("folder and flat views keep selection, viewed navigation and independent folds", () => {
  const state = new Map(), { p, nodes, draw } = pane(state);
  assert.equal(draw().length, 2);
  nodes.get("git-file-tree").click();
  assert.deepEqual(draw().map(n => n.bg), ["active", undefined]);
  assert.equal(nodes.get("git-file-tree").on, true);
  const folder = () => nodes.get("git-dir-staged:src/app/");
  folder().click();
  assert.equal(draw().length, 1);
  assert.equal(p.cur.path, "src/app/a");
  assert.equal(pane(state).draw().length, 2);
  p.stepFile(1, {});
  assert.equal(p.cur.path, "src/app/b");
  assert.equal(draw().length, 2, "next reveals its folded parent");
  p.nextUnread(p.cur, {});
  assert.equal(p.cur.path, "test/a");
  p.stepFile(1, {});
  assert.equal(p.cur.path, "README", "directories precede files in tree mode");
  draw();
  nodes.get("git-file-tree").click();
  draw();
  assert.equal(folder(), undefined);
  assert.equal(p.all()[0].path, "README");
  p.listHidden = true;
  draw();
  assert.equal(nodes.has("git-file-tree"), false);
});

test("the display cap counts files across groups, not folders, and navigation matches it", () => {
  const { p, nodes, draw } = pane(new Map());
  draw();
  nodes.get("git-file-tree").click();
  p.groups[0].files = Array.from({ length: 499 }, (_, i) => ({ path: "src/" + i, mark: "A" }));
  p.groups[1].files = [{ path: "first", mark: "M" }, { path: "other/second", mark: "A" }];
  draw();
  const shown = [...nodes.values()].filter(n => n.tip === "first" || n.tip === "other/second");
  assert.deepEqual(shown.map(n => n.tip), ["first"]);
  assert.equal(p.all()[499].path, "first");
  assert.equal(p.all().length, 501);
});

test("both isolated mods ship the same tree implementation and icon", t => {
  const sibling = new URL("../../git-panel/", import.meta.url);
  if (!existsSync(sibling)) return t.skip("Git Panel not installed");
  for (const file of ["file-tree.js", "file-tree.svg"]) {
    assert.equal(readFileSync(new URL(file, sibling), "utf8"), readFileSync(new URL("../" + file, import.meta.url), "utf8"));
  }
});
