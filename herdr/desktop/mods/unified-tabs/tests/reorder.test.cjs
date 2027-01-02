const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../main.js"), "utf8")
  .replace(/^import .*$/gm, "")
  .replace("export default class Tabs", "globalThis.Tabs = class Tabs");

// Exercise the pointer handlers on rendered elements. Window observers run
// before the release reaches its target, even over another mod.
function bar(storage = new Map(), enabled = ["files", "changes"], git = {}) {
  const nodes = new Map(), ran = [], timers = [];
  function element(icon) {
    const node = { events: {}, styles: {}, icon, childNodes: [] };
    const proxy = new Proxy(node, {
      get(obj, key) {
        if (key in obj) return obj[key];
        return (...args) => {
          if (key === "id") nodes.set(args[0], node);
          if (key === "child") node.childNodes.push(args[0]);
          if (key === "when" && args[0]) args[1](proxy);
          if (key.startsWith("on_")) node.events[key + (args.length === 2 ? ":" + args[0] : "")] = args.at(-1);
          node.styles[key] = args[0];
          return proxy;
        };
      },
    });
    return proxy;
  }
  const space = { id: "s", active: true, tabs: ["a", "b", "c"].map(id => ({ id, name: id, active: id === "a" })) };
  const overlays = new Map();
  let deliver;
  const env = vm.createContext({
    keys: () => git.bindings ?? [],
    nextCommand: () => new Promise(resolve => { deliver = resolve; }),
    openOverlay(spec) { overlays.set("layer", spec); return "layer"; }, closeOverlay(id) { overlays.delete(id); },
    View: class {}, props: () => git.props ?? {}, spaces: () => [space], panes: () => git.panes ?? [],
    focused: () => git.focus, exec: git.exec,
    theme: () => ({ accent: "blue", ansi1: "#f75464", ansi3: "#e0bb65", ansi5: "#c77dbb", chrome: "#111213", background: "#191a1c", selected: "selected" }), settings: () => ({ zoom: 1 }), window: () => ({ active: git.active }),
    layout: () => ({}), findNode: (_, id) => git.layout?.[id], SIDEBAR: {}, rememberWidth() {}, sidebarMode() {},
    div: element, h_flex: element, svg: element, PathBuilder: { fill: element },
    ScrollHandle: { new: () => ({ scroll_to_item() {}, offset: () => ({ x: 0 }), viewport_size: () => ({ width: 0 }) }) },
    shared: key => key === "workspace.panels" ? enabled : git.shared?.[key] ?? null, checking: () => false,
    localStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) },
    run: (command, args) => ran.push([command, { ...args }]),
  });
  if (git.dock) Object.assign(env, git.dock);
  vm.runInContext(source, env);
  const jobs = [], later = [];
  const cx = {
    notify() {}, stop_propagation() {}, spawn(fn) { jobs.push(fn(cx)); },
    timer: { after(ms, cb) {
      const handle = { cancel() { handle.cancelled = true; } };
      (ms ? later : timers).push(() => { if (!handle.cancelled) cb(cx); });
      return handle;
    } },
  };
  const view = new env.Tabs();
  // The command listener runs for the lifetime of the bar, unlike Git jobs.
  view.init({}, { ...cx, spawn(fn) { void fn(cx); } });
  async function command(name) {
    deliver(name);
    await new Promise(setImmediate);
    draw();
  }
  function draw() { nodes.clear(); view.render(cx); }
  draw();
  function pointer(key, x, down, clicks = 1, rowPoint) {
    const e = { position: { x, y: 12 }, local_position: { x: x % 100, y: 12 },
      bounds: { width: 100, height: 35 }, pressed_button: "left", click_count: clicks };
    const row = nodes.get("sheet-tab-row").events;
    if (rowPoint) Object.assign(e, { local_position: rowPoint, bounds: { y: 0, width: 1200, height: 46 } });
    const node = nodes.get(key)?.events;
    if (down === "press") node["on_mouse_down:left"](e, cx);
    if (down === "move") {
      row.on_window_mouse_move?.(e, cx);
      node?.on_mouse_move?.(e, cx);
    }
    if (down === "release") {
      row["on_window_mouse_up:left"]?.(e, cx);
      node?.["on_mouse_up:left"]?.(e, cx);
      for (const timer of timers.splice(0)) timer(cx);
    }
    draw();
  }
  const panels = () => [...nodes.keys()].filter(id => id.startsWith("panel-slot-"));
  async function tick() {
    for (const timer of [...timers.splice(0), ...later.splice(0)]) timer();
    await Promise.all(jobs.splice(0));
    draw();
  }
  const click = id => nodes.get(id).events.on_click?.({}, cx);
  return { nodes, ran, pointer, panels, space, draw, tick, click, command, overlays };
}

function maximised(nodes, id) {
  return nodes.get(`tab-${id}`).childNodes.some(child => child.icon === "mods/pane/unzoom.svg");
}

function sideViews() {
  return {
    focus: { tab: "a", pane: "second" },
    panes: [
      { tab: "a", pane: "first", terminal: "t1" },
      { tab: "a", pane: "second", terminal: "t2", program: { agent: true } },
      { tab: "a", pane: "diff", terminal: null, mod: "git-diff" },
      { tab: "a", pane: "editor", terminal: null, mod: "file-editor" },
      { tab: "a", pane: "board", terminal: null, mod: "board" },
      { tab: "b", pane: "other", terminal: null, mod: "file-editor" },
    ],
    layout: { panel: { hidden: false }, "panel-body": { active: "changes" } },
  };
}

test("focus hides the panel and zooms the last terminal; restore never closes a pane", () => {
  const state = sideViews(), storage = new Map();
  const { nodes, ran, click, draw } = bar(storage, undefined, state);
  state.focus.pane = "editor";
  draw();
  assert.equal(nodes.get("focus-agent").styles.mr, 6);
  click("focus-agent");
  assert.deepEqual(ran, [
    ["layout.hide", { id: "panel" }],
    ["pane.zoom", { pane: "second" }],
  ]);
  assert.equal(JSON.parse(storage.get("panels")).s, "changes");
  state.layout.panel.hidden = true;
  state.panes[1].zoomed = true;
  state.focus.pane = "second";
  draw();
  assert.equal(nodes.get("focus-agent").styles.tooltip, "Restore panes");
  click("focus-agent");
  assert.deepEqual(ran.slice(2), [
    ["pane.zoom", { pane: "second" }],
    ["layout.select", { stack: "panel-body", child: "changes" }],
    ["layout.show", { id: "panel" }],
  ]);
});

test("close side views hides the panel, closes only this tab's diffs and editors and focuses its agent", () => {
  const state = sideViews();
  state.focus.pane = "diff";
  const { ran, click } = bar(undefined, undefined, state);
  click("close-side-views");
  assert.deepEqual(ran, [
    ["layout.hide", { id: "panel" }],
    ["pane.close", { pane: "diff" }],
    ["pane.close", { pane: "editor" }],
    ["pane.focus", { pane: "second" }],
  ]);
});

test("clearing from focus mode restores other terminal splits and rechecks pane types before closing", () => {
  const state = sideViews();
  state.layout.panel.hidden = true;
  state.panes[1].zoomed = true;
  const { ran, click } = bar(undefined, undefined, state);
  state.panes[2] = { tab: "a", pane: "diff", terminal: "t3" };
  click("close-side-views");
  assert.deepEqual(ran, [
    ["pane.zoom", { pane: "second" }],
    ["pane.close", { pane: "editor" }],
    ["pane.focus", { pane: "second" }],
  ]);
});

test("neither tool closes a mod-only tab or acts on a stale tab", () => {
  const state = sideViews();
  const { click, ran, draw } = bar(undefined, undefined, state);
  state.focus.tab = "b";
  click("close-side-views");
  click("focus-agent");
  state.focus = { tab: "a", pane: "editor" };
  state.panes = state.panes.filter(p => !p.terminal);
  draw();
  click("close-side-views");
  click("focus-agent");
  assert.deepEqual(ran, []);
});

test("a single terminal restores the exact panel, even though Herdr never zooms it", async () => {
  for (const id of ["files", "changes", "prs", "branches"]) {
    const state = sideViews(), storage = new Map();
    state.layout["panel-body"].active = id;
    state.panes = [state.panes[1]];
    const { nodes, ran, click, draw, command } = bar(storage, undefined, state);
    click("focus-agent");
    assert.deepEqual(ran.splice(0), [["layout.hide", { id: "panel" }], ["pane.focus", { pane: "second" }]]);
    state.layout.panel.hidden = true;
    draw();
    draw();
    assert.equal(nodes.get("focus-agent").styles.tooltip, "Restore panes");
    assert.ok(maximised(nodes, "a"));
    assert.equal(JSON.parse(storage.get("panels")).s, id);
    await command("focus-agent");
    assert.deepEqual(ran, [["layout.select", { stack: "panel-body", child: id }], ["layout.show", { id: "panel" }]]);
    state.layout.panel.hidden = false;
    draw();
    assert.equal(nodes.get("focus-agent").styles.tooltip, "Maximise agent");
    assert.ok(!maximised(nodes, "a"));
  }
});

test("focus is local to its tab and closing while maximised forgets the hidden panel", async () => {
  const state = sideViews(), storage = new Map();
  state.panes = [state.panes[1], { tab: "b", pane: "other", terminal: "t3" }];
  const { ran, draw, click, command, space, nodes } = bar(storage, undefined, state);
  function select(id, pane) {
    state.focus = { tab: id, pane };
    for (const tab of space.tabs) tab.active = tab.id === id;
    draw();
  }
  await command("focus-agent");
  state.layout.panel.hidden = true;
  draw();
  ran.length = 0;
  select("b", "other");
  assert.ok(maximised(nodes, "a"));
  assert.ok(!maximised(nodes, "b"));
  assert.deepEqual(ran.splice(0), [["layout.select", { stack: "panel-body", child: "changes" }], ["layout.show", { id: "panel" }]]);
  state.layout.panel.hidden = false;
  draw();
  assert.equal(nodes.get("focus-agent").styles.tooltip, "Maximise agent");
  select("a", "second");
  assert.deepEqual(ran.splice(0), [["layout.hide", { id: "panel" }]]);
  state.layout.panel.hidden = true;
  draw();
  assert.equal(nodes.get("focus-agent").styles.tooltip, "Restore panes");
  click("close-side-views");
  draw();
  assert.equal(nodes.get("focus-agent").styles.tooltip, "Maximise agent");
  assert.ok(!maximised(nodes, "a"));
  assert.equal(JSON.parse(storage.get("panels")).s, null);
});

test("zoom and restore without a panel never opens a sidebar", async () => {
  const state = sideViews();
  state.layout.panel.hidden = true;
  const { ran, command, click, draw, nodes, space } = bar(undefined, undefined, state);
  await command("focus-agent");
  state.panes[1].zoomed = space.tabs[0].zoomed = true;
  draw();
  assert.ok(maximised(nodes, "a"));
  click("focus-agent");
  assert.deepEqual(ran, [["pane.zoom", { pane: "second" }], ["pane.zoom", { pane: "second" }]]);
});

test("custom shortcuts match the buttons, and closing side views never falls back to closing a terminal", async () => {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "../../../keys.json"), "utf8"));
  const section = "layout:custom";
  const state = sideViews();
  state.bindings = Object.entries(config[section]).map(([keys, action]) => ({ section, keys, action }));
  const { nodes, command, ran } = bar(undefined, undefined, state);
  const press = shortcut => {
    const action = config[section][shortcut];
    assert.ok(action.startsWith("unified-tabs."));
    return command(action.slice("unified-tabs.".length));
  };
  assert.equal(nodes.get("focus-agent").styles.tooltip, "Maximise agent (Ctrl+Shift+Z)");
  assert.equal(nodes.get("close-side-views").styles.tooltip, "Close side views (Ctrl+Shift+X)");
  await press("ctrl-shift-z");
  assert.deepEqual(ran.splice(0), [["layout.hide", { id: "panel" }], ["pane.zoom", { pane: "second" }]]);
  state.layout.panel.hidden = true;
  state.panes[1].zoomed = true;
  await command("unknown");
  assert.equal(nodes.get("focus-agent").styles.tooltip, "Restore panes (Ctrl+Shift+Z)");
  await press("ctrl-shift-z");
  assert.deepEqual(ran.splice(0), [["pane.zoom", { pane: "second" }],
    ["layout.select", { stack: "panel-body", child: "changes" }], ["layout.show", { id: "panel" }]]);
  state.layout.panel.hidden = false;
  state.panes[1].zoomed = false;
  await press("ctrl-shift-x");
  assert.deepEqual(ran.splice(0), [["layout.hide", { id: "panel" }], ["pane.close", { pane: "diff" }], ["pane.close", { pane: "editor" }], ["pane.focus", { pane: "second" }]]);
  state.layout.panel.hidden = true;
  state.panes = state.panes.filter(p => p.terminal);
  await press("ctrl-shift-x");
  assert.deepEqual(ran, []);
});

test("dragging another tab to the workspace edge previews then docks without moving a session", async () => {
  const state = sideViews(), writes = [];
  state.layout.panel.hidden = true;
  state.dock = {
    dockSource: (id, owner, tab) => tab === owner || !space.tabs[0].active ? null : { space: id, owner, tab, terminal: "t3" },
    dockTarget: e => e.local_position.y > 46 && e.local_position.x > 1100
      ? { edge: "right", box: { left: 596, top: 46, width: 596, height: 746 } } : null,
    changeDock: async (spec, direction) => writes.push([spec.tab, direction]),
    window: Object.assign(() => ({}), { viewport_size: () => ({ height: 800 }) }),
  };
  const { pointer, ran, nodes, tick, click, space, draw, overlays } = bar(undefined, undefined, state);
  const edge = { x: 1160, y: 330 };
  pointer("tab-slot-b", 150, "press");
  pointer(null, 1160, "move", 1, edge);
  assert.ok(!nodes.has("dock-preview"));
  assert.ok(nodes.has("panel-branches"));
  const overlay = overlays.get("layer");
  assert.equal(overlay.frame, "none");
  const preview = bar(undefined, undefined, { props: overlay.props }).nodes;
  assert.ok("cursor_grabbing" in preview.get("drag-layer").styles);
  assert.equal(preview.get("dock-preview").styles.left, 596);
  assert.equal(preview.get("dock-preview").styles.h, 746);
  pointer(null, 500, "move", 1, { x: 500, y: 300 });
  assert.ok(overlays.has("layer"));
  assert.ok(!overlays.get("layer").props.preview.box);
  assert.deepEqual(writes, []);
  pointer("tab-slot-b", 150, "move");
  assert.equal(overlays.size, 0);
  pointer(null, 500, "move", 1, { x: 500, y: 300 });
  pointer(null, 500, "release", 1, { x: 500, y: 300 });
  await tick();
  assert.equal(overlays.size, 0);
  assert.deepEqual(writes, []);
  pointer("tab-slot-b", 150, "press");
  pointer(null, 1160, "move", 1, edge);
  pointer(null, 1160, "release", 1, edge);
  await tick();
  assert.deepEqual(writes, [["b", "right"]]);
  assert.equal(overlays.size, 0);
  assert.ok(!nodes.has("dock-preview"));
  state.layout["ut-header"] = { content: { props: { dock: { tab: "b", owner: "a", space: "s", terminal: "t3" } } } };
  await tick();
  state.layout["ut-pair"] = { type: "row" };
  state.layout["ut-side"] = { hidden: false };
  draw();
  const marked = id => nodes.get("tab-" + id).childNodes.some(child => child.icon === "mods/pane/split-right.svg");
  assert.ok(marked("b"));
  assert.ok(!marked("a"));
  state.layout["ut-pair"].type = "column";
  draw();
  assert.ok(nodes.get("tab-b").childNodes.some(c => c.icon === "mods/pane/split-down.svg"));
  space.tabs[0].active = false;
  space.tabs[1].active = true;
  draw();
  assert.deepEqual(ran.splice(0), [["layout.hide", { id: "ut-side" }]]);
  assert.ok(!marked("b"));
  state.layout["ut-side"].hidden = true;
  space.tabs[0].active = true;
  space.tabs[1].active = false;
  draw();
  assert.deepEqual(ran.splice(0), [["layout.show", { id: "ut-side" }]]);
  state.layout["ut-side"].hidden = false;
  click("remove-split");
  await tick();
  assert.deepEqual(writes, [["b", "right"], ["b", null]]);
  assert.deepEqual(ran, []);
});

test("a third tab gets a red no-drop preview and can still be reordered", async () => {
  const state = sideViews(), writes = [];
  const pair = { tab: "b", owner: "a", space: "s", terminal: "t3" };
  state.layout["ut-header"] = { content: { props: { dock: pair } } };
  state.layout["ut-side"] = { hidden: false };
  state.dock = {
    dockSource: () => pair,
    dockTarget: (_e, _height, _zoom, _panel, _margin, occupied) => occupied
      ? { edge: "blocked", box: { left: 0, top: 46, width: 824, height: 746 } } : null,
    changeDock: async spec => writes.push(spec),
    window: Object.assign(() => ({}), { viewport_size: () => ({ height: 800 }) }),
  };
  const { pointer, ran, overlays, tick } = bar(undefined, undefined, state);
  const middle = { x: 420, y: 300 };
  pointer("tab-slot-c", 250, "press");
  pointer(null, 420, "move", 1, middle);
  const layer = bar(undefined, undefined, { props: overlays.get("layer").props });
  const preview = layer.nodes.get("dock-preview").styles;
  assert.equal(preview.w, 824);
  assert.match(preview.bg, /^#f75464/);
  assert.ok("cursor_not_allowed" in preview);
  pointer(null, 420, "release", 1, middle);
  await tick();
  assert.deepEqual(writes, []);
  assert.deepEqual(ran, []);
  assert.equal(overlays.size, 0);
  pointer("tab-slot-c", 250, "press");
  pointer(null, 420, "move", 1, middle);
  pointer("tab-slot-a", 10, "move");
  assert.equal(overlays.size, 0);
  pointer("tab-slot-a", 10, "release");
  assert.deepEqual(ran, [["tab.move", { id: "c", index: 1 }]]);
});

test("losing focus while dragging cannot strand the cursor layer", () => {
  const state = { active: true };
  const { pointer, draw, overlays } = bar(undefined, undefined, state);
  pointer("panel-slot-files", 30, "press");
  pointer(null, 200, "move", 1, { x: 200, y: 120 });
  assert.equal(overlays.size, 1);
  state.active = false;
  draw();
  assert.equal(overlays.size, 0);
});

test("split headers use the terminal background, not the top-bar chrome", () => {
  const state = sideViews();
  state.props = { dock: { space: "s", tab: "a", terminal: "t2" } };
  const { nodes, draw } = bar(undefined, undefined, state);
  assert.equal(nodes.get("split-header").styles.bg, "#191a1c");
  state.panes[1].program_background = "#191820";
  draw();
  assert.equal(nodes.get("split-header").styles.bg, "#191820");
});

function splitBar() {
  const state = sideViews(), writes = [];
  let now = 10000;
  state.props = { dock: { space: "s", tab: "a", terminal: "t2" } };
  state.dock = {
    Date: { now: () => now },
    changeDock: async (spec, edge) => writes.push([spec.terminal, edge]),
  };
  return { ...bar(undefined, undefined, state), writes, advance(ms) { now += ms; } };
}

test("clicking the split header focuses it, then removes only the split within three seconds", async () => {
  const { click, ran, draw, nodes, advance, writes, tick } = splitBar();
  click("split-header");
  draw();
  assert.deepEqual(ran, [["pane.focus", { terminal: "t2" }]]);
  assert.deepEqual(writes, []);
  assert.equal(nodes.get("dismiss-hint").styles.child, "Click again to remove split");
  assert.equal(nodes.get("dismiss-hint").styles.text_color, "#f75464");
  assert.equal(nodes.get("split-header").styles.bg, "#2d1f22");
  advance(2999);
  click("split-header");
  await tick();
  assert.deepEqual(writes, [["t2", null]]);
  assert.equal(ran.length, 1);
  assert.ok(!nodes.has("dismiss-hint"));
});

test("a late click starts a new three-second window, even if the timer has not run", async () => {
  const { click, draw, nodes, advance, writes, tick } = splitBar();
  click("split-header");
  advance(3001);
  click("split-header");
  draw();
  assert.ok(nodes.has("dismiss-hint"));
  advance(3000);
  await tick();
  assert.ok(!nodes.has("dismiss-hint"));
  assert.equal(nodes.get("split-header").styles.bg, "#191a1c");
  assert.deepEqual(writes, []);
});

test("the split header × still removes the split immediately without focusing it", async () => {
  const { click, ran, writes, tick } = splitBar();
  click("undock");
  await tick();
  assert.deepEqual(writes, [["t2", null]]);
  assert.deepEqual(ran, []);
});

test("dragging across tabs previews the insertion edge and moves only on release", () => {
  const { nodes, ran, pointer } = bar();
  pointer("tab-slot-a", 40, "press");
  pointer("tab-slot-c", 210, "move");
  assert.equal(nodes.get("drop-marker").styles.left, 0);
  assert.deepEqual(ran, []);
  pointer("tab-slot-c", 210, "release");
  assert.deepEqual(ran, [["tab.move", { id: "a", index: 2 }]]);
  assert.ok(!nodes.has("drop-marker"));
  pointer("tab-slot-c", 250, "press");
  pointer("tab-slot-a", 15, "move");
  pointer("tab-slot-a", 15, "release");
  assert.deepEqual(ran.at(-1), ["tab.move", { id: "c", index: 1 }]);
});

test("the four panel buttons have spaced drop zones and remember order without opening a panel", () => {
  const storage = new Map();
  const { nodes, ran, pointer, panels } = bar(storage);
  assert.equal(panels().length, 4);
  assert.equal(nodes.get("panel-slot-files").styles.px, 5);
  pointer("panel-slot-files", 20, "press");
  pointer("panel-slot-branches", 380, "move");
  assert.equal(nodes.get("drop-marker").styles.right, 0);
  pointer("panel-slot-branches", 380, "release");
  assert.deepEqual(ran, []);
  const expected = ["panel-slot-changes", "panel-slot-prs", "panel-slot-branches", "panel-slot-files"];
  assert.deepEqual(panels(), expected);
  assert.deepEqual(bar(storage).panels(), expected);
  assert.deepEqual(bar(storage, []).panels(), expected.slice(1, 3));
});

test("small movements still click; double-click renames, and dragging never toggles panels", () => {
  const { ran, pointer } = bar();
  pointer("tab-slot-b", 150, "press");
  pointer("tab-slot-b", 152, "move");
  pointer("tab-slot-b", 152, "release");
  pointer("tab-slot-b", 152, "press", 2);
  pointer("tab-slot-b", 152, "release");
  pointer("panel-slot-prs", 212, "press");
  pointer("panel-slot-prs", 214, "release");
  assert.deepEqual(ran, [
    ["tab.select", { id: "b" }], ["tab.rename", { id: "b" }],
    ["layout.select", { stack: "panel-body", child: "prs" }], ["layout.show", { id: "panel" }],
  ]);
});

test("outside releases, group boundaries, and space changes cancel without stale moves", () => {
  const { pointer, ran, nodes, space, draw } = bar();
  for (const target of ["outside", "panel-slot-branches"]) {
    pointer("tab-slot-a", 20, "press");
    pointer("tab-slot-c", 280, "move");
    pointer(target, 380, "release");
    assert.ok(!nodes.has("drop-marker"));
    pointer("tab-slot-c", 280, "release");
  }
  pointer("tab-slot-a", 20, "press");
  pointer("tab-slot-c", 280, "move");
  space.id = "different";
  draw();
  pointer("tab-slot-c", 280, "release");
  assert.deepEqual(ran, []);
});

test("reordering a subset preserves hidden panels and normalises stale stored IDs", () => {
  const storage = new Map([["panel-order", '["unknown","files","files"]']]);
  const { pointer } = bar(storage, []);
  pointer("panel-slot-branches", 150, "press");
  pointer("panel-slot-prs", 10, "move");
  pointer("panel-slot-prs", 10, "release");
  assert.deepEqual(bar(storage).panels(), ["panel-slot-files", "panel-slot-changes", "panel-slot-branches", "panel-slot-prs"]);
});

test("Changes maximises a new diff in split mode and a repeat click closes only the diff", () => {
  const state = sideViews(), shared = state.shared = {};
  const diff = state.panes.splice(2, 1)[0];
  const { ran, draw } = bar(undefined, undefined, state);
  const open = { tab: "a", root: "/repo", path: "src/a", group: "unstaged", source: { kind: "work" }, at: Date.now() };
  shared["git-diff.open"] = open;
  draw();
  assert.deepEqual(ran, [], "wait for the pane");
  state.panes.push(diff);
  state.focus.pane = "diff";
  draw();
  shared["git-diff.open"] = null;
  shared["git-diff.shown"] = { a: { root: "/repo", path: "src/a", group: "unstaged", source: "work" } };
  draw();
  draw();
  assert.deepEqual(ran.splice(0), [["pane.zoom", { pane: "diff" }], ["git-diff.split", {}]]);
  diff.zoomed = true;
  shared["git-diff.open"] = { ...open, at: open.at + 1 };
  draw();
  draw();
  assert.deepEqual(ran, [["pane.close", { pane: "diff" }], ["pane.focus", { pane: "second" }]]);
});

test("changing file, staging group, revision or checkout keeps the maximised diff open", () => {
  const state = sideViews(), shared = state.shared = {};
  state.panes[2].zoomed = true;
  state.focus.pane = "diff";
  const shown = { root: "/repo", on: null, source: "work", group: "unstaged", path: "a" };
  shared["git-diff.shown"] = { a: shown };
  const { ran, draw } = bar(undefined, undefined, state);
  let at = Date.now();
  for (const [source, group, path, root, on] of [
    [{ kind: "work" }, "staged", "a"], [{ kind: "work" }, "staged", "b"],
    [{ kind: "work" }, "staged", "b", "/other"], [{ kind: "work" }, "staged", "b", "/other", "remote"],
    [{ kind: "commit", sha: "abc" }, null, "b"], [{ kind: "commit", sha: "def" }, null, "b"],
    [{ kind: "compare", from: "abc", to: "def" }, null, "b"], [{ kind: "stash", sha: "fed" }, "untracked", "b"],
  ]) {
    const ask = { at: ++at, tab: "a", root: root ?? "/repo", on: on ?? null, path, group, source };
    shared["git-diff.open"] = ask;
    draw();
    shared["git-diff.open"] = null;
    shared["git-diff.shown"].a = { ...ask, group: group ?? "files",
      source: source.kind === "compare" ? "abc..def" : source.sha ?? "work" };
    draw();
    assert.deepEqual(ran.splice(0), [["git-diff.split", {}]]);
  }
  shared["git-diff.shown"].a.path = "internal";
  draw();
  assert.deepEqual(ran, [], "navigation inside the diff viewer is unchanged");
});

test("ignore requests from other panels or tabs, history and stale requests", () => {
  const state = sideViews(), shared = state.shared = {};
  const file = { root: "/repo", group: "unstaged", path: "a", source: "work" };
  shared["git-diff.shown"] = { a: file };
  const { ran, draw } = bar(undefined, undefined, state);
  const ask = { ...file, tab: "a", source: { kind: "work" }, at: Date.now() };
  state.layout["panel-body"].active = "files";
  shared["git-diff.open"] = ask;
  draw();
  state.layout["panel-body"].active = "changes";
  draw();
  for (const change of [{ tab: "b" }, { source: { kind: "history" } }, { at: 1 }]) {
    shared["git-diff.open"] = { ...ask, at: ++ask.at, ...change };
    draw();
  }
  assert.deepEqual(ran, []);
});

test("Changes shows a mauve corner badge for staged, unstaged or untracked files, even when open", async () => {
  let stdout = "";
  const git = {
    panes: [{ terminal: "t1", pane: "p1", tab: "a", cwd: "/repo" }],
    focus: { tab: "a", pane: "p1", cwd: "/repo" },
    layout: { panel: { hidden: true }, "panel-body": { active: "changes" } },
    exec: async () => ({ code: 0, stdout }),
  };
  const { nodes, tick, draw } = bar(undefined, undefined, git);
  await tick();
  assert.ok(!nodes.has("changes-dot"));
  for (stdout of ["M  file", " M file", "?? file"]) {
    await tick();
    const badge = nodes.get("changes-dot").styles;
    assert.equal(badge.bg, "#c77dbb");
    assert.equal(badge.border, undefined);
    assert.equal(badge.border_color, undefined);
    assert.ok(badge.size > 6 && badge.top < 0 && badge.right < 0);
    assert.equal(nodes.get("panel-changes").styles.bg, undefined);
    assert.ok(!nodes.has("changes-outline"));
    assert.equal(nodes.get("panel-files").styles.bg, undefined);
    git.layout.panel.hidden = false;
    draw();
    assert.equal(nodes.get("panel-changes").styles.bg, "selected");
    assert.ok(nodes.has("changes-dot"));
    assert.ok(!nodes.has("changes-outline"));
    git.layout.panel.hidden = true;
    stdout = "";
    await tick();
    assert.ok(!nodes.has("changes-dot"));
    assert.equal(nodes.get("panel-changes").styles.bg, undefined);
  }
});

test("Changes follows the focused split and keeps that checkout while its editor has focus", async () => {
  const calls = [];
  const git = {
    panes: [
      { pane: "p1", tab: "a", terminal: "t1", cwd: "/clean" },
      { pane: "p2", tab: "a", terminal: "t2", cwd: "/dirty" },
      { pane: "p3", tab: "a", mod: "file-editor" },
    ],
    focus: { tab: "a", pane: "p2", cwd: "/dirty" },
    exec: async (_cmd, _args, { cwd, on }) => {
      calls.push([cwd, on]);
      return { code: 0, stdout: cwd === "/dirty" ? "?? new" : "" };
    },
  };
  const { nodes, space, tick, draw } = bar(undefined, undefined, git);
  space.machine = "dev";
  draw();
  await tick();
  assert.ok(nodes.has("changes-dot"));
  git.focus = { tab: "a", pane: "p3" };
  draw();
  await tick();
  assert.deepEqual(calls, [["/dirty", "dev"], ["/dirty", "dev"]]);
  assert.ok(nodes.has("changes-dot"));
  git.focus = { tab: "a", pane: "p1", cwd: "/clean" };
  draw();
  assert.ok(!nodes.has("changes-dot"));
  await tick();
  assert.deepEqual(calls.at(-1), ["/clean", "dev"]);
});

test("late Git results, failures and background tabs cannot light up Changes", async () => {
  let finish;
  const calls = [];
  const git = {
    focus: { tab: "a", cwd: "/slow" },
    exec: async (cmd, args, { cwd }) => {
      calls.push({ cmd, args, cwd });
      if (cwd === "/slow") return new Promise(resolve => { finish = resolve; });
      if (cwd === "/offline") throw new Error("disconnected");
      return { code: 128, stdout: "error" };
    },
  };
  const { nodes, space, draw, tick } = bar(undefined, undefined, git);
  const slow = tick();
  space.tabs[0].active = false;
  space.tabs[1].active = true;
  git.focus = { tab: "b", cwd: "/other" };
  draw();
  await tick();
  finish({ code: 0, stdout: "?? file" });
  await slow;
  assert.ok(!nodes.has("changes-dot"));
  git.focus.cwd = "/offline";
  draw();
  await tick();
  assert.ok(!nodes.has("changes-dot"));
  git.active = false;
  await tick();
  git.active = true;
  await bar(undefined, ["files"], git).tick();
  assert.deepEqual(calls.map(c => c.cwd), ["/slow", "/other", "/offline"]);
  assert.equal(calls[0].cmd, "git");
  assert.ok(calls[0].args.includes("--no-optional-locks"));
  assert.ok(calls[0].args.includes("--untracked-files=normal"));
});

test("PR files maximise only for explicit reviews; a second thread in the same file never closes it", () => {
  const state = sideViews(), shared = state.shared = {};
  state.layout["panel-body"].active = "prs";
  const { ran, draw } = bar(undefined, undefined, state);
  const ask = { tab: "a", root: "/repo", path: "a", source: {kind:"compare",from:"abc",to:"def"}, at: Date.now() };
  shared["git-diff.shown"] = { a: { root:"/repo", path:"a", source:"abc..def", group:"files" } };
  shared["git-diff.open"] = ask;
  draw();
  assert.deepEqual(ran, []);
  shared["git-diff.open"] = { ...ask, at: ++ask.at, review:{line:1,side:"right"} };
  draw();
  assert.deepEqual(ran.splice(0), [["pane.zoom",{pane:"diff"}],["git-diff.split",{}]]);
  state.panes[2].zoomed = true;
  shared["git-diff.open"] = { ...ask, at: ++ask.at, review:{line:99,side:"left"} };
  draw();
  assert.deepEqual(ran, [["git-diff.split",{}]]);
});
