const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../dock.js"), "utf8")
  .replace(/^import .*$/gm, "").replace(/^export /gm, "");
const fixture = process.env.DOCK_LAYOUT;
const main = { id: "main", type: "block", content: { tab: "active", pane: { gap: 1 } } };
const sheet = { id: "sheet", type: "row", children: [main, { id: "panel", type: "column", hidden: true }] };
const sample = fixture ? fs.readFileSync(fixture, "utf8") : JSON.stringify({ id: "root", type: "column", children: [sheet] }, null, 2) + "\n";
const findNode = (n, id) => n.id === id ? n : n.children?.map(child => findNode(child, id)).find(Boolean);

function setup() {
  const state = { file: sample, writes: 0, layout: "custom",
    space: { id: "s", active: true, tabs: [{ id: "a", active: true }, { id: "b", active: false }] },
    panes: [{ tab: "a", pane: "p1", terminal: "t1" }, { tab: "b", pane: "p2", terminal: "t2" }] };
  const env = vm.createContext({
    findNode, shared: () => state.layout, spaces: () => [state.space], panes: () => state.panes,
    appHome: () => "/test", readTextFile: async () => state.file,
    writeTextFile: async (file, text, expected) => {
      assert.equal(file, "/test/layouts/custom.json");
      if (expected !== state.file) throw Error("concurrent edit");
      state.file = text; state.writes++;
    },
  });
  vm.runInContext(source, env);
  return { state, dock: env };
}

for (const [edge, axis] of [["right", "row"], ["down", "column"]]) {
  test("dock " + edge + " preserves the main tab, divider and original layout", async () => {
    const { state, dock } = setup();
    const spec = dock.dockSource("s", "a", "b");
    await dock.changeDock(spec, edge);
    const layout = JSON.parse(state.file);
    const pair = findNode(layout, "ut-pair");
    assert.equal(pair.type, axis);
    assert.equal(pair.resizable, true);
    assert.equal(pair.children.length, 2);
    assert.deepEqual(findNode(pair.children[0], "main"), findNode(JSON.parse(sample), "main"));
    assert.equal(findNode(pair.children[1], "ut-terminal").content.terminal, "t2");
    assert.equal(findNode(pair.children[1], "ut-header").content.props.dock.tab, "b");
    assert.ok(!pair.children.some(c => c.id === "main"), "divider resize must not resize the original main block");
    // Herdr can pass props back with keys in a different order.
    await dock.changeDock({ owner: spec.owner, tab: spec.tab, space: spec.space, terminal: spec.terminal }, null);
    assert.equal(state.file, sample);
    assert.equal(state.writes, 2);
  });
}

test("only another single-terminal tab in the same space can dock", () => {
  const { state, dock } = setup();
  assert.ok(dock.dockSource("s", "a", "b"));
  assert.ok(!dock.dockSource("s", "a", "a"));
  assert.ok(!dock.dockSource("other", "a", "b"));
  state.panes.push({ tab: "b", pane: "editor", terminal: null });
  assert.ok(!dock.dockSource("s", "a", "b"));
  state.panes.splice(1, 1);
  assert.ok(!dock.dockSource("s", "a", "b"));
});

test("preserve unrelated edits and refuse to overwrite a modified split", async () => {
  const { state, dock } = setup();
  const spec = dock.dockSource("s", "a", "b");
  await dock.changeDock(spec, "right");
  const original = state.file;
  const layout = JSON.parse(original);
  layout.font_size = 19;
  state.file = JSON.stringify(layout, null, 2);
  await dock.changeDock(spec, null);
  assert.equal(JSON.parse(state.file).font_size, 19);
  findNode(layout, "ut-terminal").content.terminal = "t4";
  state.file = JSON.stringify(layout, null, 2);
  await assert.rejects(dock.changeDock(spec, null));
  assert.equal(state.writes, 2);
});

test("a concurrent layout edit cannot be replaced by the split", async () => {
  const { state, dock } = setup();
  const spec = dock.dockSource("s", "a", "b");
  const pending = dock.changeDock(spec, "right");
  state.file += "\n";
  await assert.rejects(pending, /concurrent edit/);
  assert.equal(state.writes, 0);
});

test("changing the tab or layout before a write cancels docking", async () => {
  const { state, dock } = setup();
  const spec = dock.dockSource("s", "a", "b");
  const pending = dock.changeDock(spec, "down");
  state.space.tabs[0].active = false;
  await assert.rejects(pending);
  state.layout = "main";
  await assert.rejects(dock.changeDock(spec, "right"));
  assert.equal(state.writes, 0);
});

test("the preview covers the destination half, excluding the sidebar, panel and tab bar at 2x zoom", () => {
  const { dock } = setup();
  const bounds = { x: 400, y: 20, width: 2000, height: 92 };
  const target = (x, y) => dock.dockTarget({ local_position: { x, y }, bounds }, 1528, 2, 180);
  assert.deepEqual({ ...target(1590, 500).box }, { left: 606, top: 56, width: 406, height: 700 });
  assert.deepEqual({ ...target(830, 1440).box }, { left: 200, top: 406, width: 812, height: 350 });
});

test("an occupied workspace rejects drops across both halves, but not over sidebars or the tab bar", () => {
  const { dock } = setup();
  const bounds = { x: 400, y: 20, width: 2000, height: 92 };
  const target = (x, y) => dock.dockTarget({ local_position: { x, y }, bounds }, 1528, 2, 180, 8, true);
  for (const [x, y] of [[25, 100], [830, 700], [1590, 500], [830, 1440]]) {
    const drop = target(x, y);
    assert.equal(drop.edge, "blocked");
    assert.deepEqual({ ...drop.box }, { left: 208, top: 56, width: 804, height: 700 });
  }
  for (const [x, y] of [[8, 100], [500, 50], [1700, 300], [500, 1500]]) assert.equal(target(x, y), null);
});

test("the wider drop zones scale with zoom and leave the middle of small windows clear", () => {
  const { dock } = setup();
  const bounds = { x: 0, y: 0, width: 1616, height: 100 };
  const target = (x, y) => dock.dockTarget({ local_position: { x, y }, bounds }, 756, 2, 0);
  assert.equal(target(1120, 200).edge, "right");
  assert.equal(target(1119, 200), null);
  assert.equal(target(800, 500), null);
  assert.equal(target(800, 550).edge, "down");
});

test("large workspaces allow drops up to 324px from either edge", () => {
  const { dock } = setup();
  const bounds = { x: 0, y: 0, width: 1208, height: 50 };
  const zone = (x, y) => dock.dockTarget({ local_position: { x, y }, bounds }, 1258, 1, 0)?.edge ?? null;
  assert.equal(zone(876, 500), "right");
  assert.equal(zone(875, 500), null);
  assert.equal(zone(500, 926), "down");
  assert.equal(zone(500, 925), null);
});

test("release at the workspace edge, not over panels, the bar, centre or outside", () => {
  const { dock } = setup();
  const zone = (x, y) => dock.dockTarget({ local_position: { x, y }, bounds: { width: 1200, height: 50, x: 0, y: 0 } }, 858, 1, 180)?.edge ?? null;
  assert.equal(zone(990, 300), "right");
  assert.equal(zone(520, 820), "down");
  assert.equal(zone(709, 300), "right");
  assert.equal(zone(520, 610), "down");
  assert.equal(zone(708, 300), null);
  assert.equal(zone(520, 609), null);
  for (const [x, y] of [[520, 30], [1100, 500], [520, 450], [-1, 50], [520, 860]]) assert.equal(zone(x, y), null);
});
