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
  function element() {
    const node = { events: {}, styles: {} };
    const proxy = new Proxy(node, {
      get(obj, key) {
        if (key in obj) return obj[key];
        return (...args) => {
          if (key === "id") nodes.set(args[0], node);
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
  const env = vm.createContext({
    View: class {}, props: () => ({}), spaces: () => [space], panes: () => git.panes ?? [],
    focused: () => git.focus, exec: git.exec,
    theme: () => ({ accent: "blue", ansi3: "#e0bb65", ansi5: "#c77dbb", chrome: "#111213", selected: "selected" }), settings: () => ({ zoom: 1 }), window: () => ({ active: git.active }),
    layout: () => ({}), findNode: (_, id) => git.layout?.[id], SIDEBAR: {}, rememberWidth() {}, sidebarMode() {},
    div: element, h_flex: element, svg: element, PathBuilder: { fill: element },
    ScrollHandle: { new: () => ({ scroll_to_item() {}, offset: () => ({ x: 0 }), viewport_size: () => ({ width: 0 }) }) },
    shared: key => key === "workspace.panels" ? enabled : null, checking: () => false,
    localStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) },
    run: (command, args) => ran.push([command, { ...args }]),
  });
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
  view.init({}, cx);
  function draw() { nodes.clear(); view.render(cx); }
  draw();
  function pointer(key, x, down, clicks = 1) {
    const e = { position: { x, y: 12 }, local_position: { x: x % 100, y: 12 },
      bounds: { width: 100, height: 35 }, pressed_button: "left", click_count: clicks };
    const row = nodes.get("sheet-tab-row").events;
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
  return { nodes, ran, pointer, panels, space, draw, tick };
}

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
    assert.equal(nodes.get("panel-changes").styles.bg, "#c77dbb17");
    assert.equal(nodes.get("changes-outline").styles.border_color, "#c77dbb55");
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
