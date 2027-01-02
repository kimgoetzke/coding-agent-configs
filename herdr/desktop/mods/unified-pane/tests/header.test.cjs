const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { runInNewContext } = require("node:vm");

const source = readFileSync(join(__dirname, "../main.js"), "utf8")
  .replace(/^import .*;$/gm, "").replace("export default class", "class");

function header() {
  const pane = { pane: "diff", tab: "a", mod: "git-diff", terminal: null, name: "Git Diff", zoomed: true };
  const shell = { pane: "shell", tab: "a", terminal: "t1", name: "Shell" };
  const all = [shell, pane, { ...pane, pane: "other", tab: "b" }];
  const active = { tab: "a", pane: shell.pane }, props = { pane: pane.pane };
  const nodes = new Map(), ran = [], timers = [];
  let now = 100;
  const cx = {
    notify() {}, stop_propagation() { this.stopped = true; },
    timer: { after(ms, fn) {
      const timer = { ms, fire: () => fn(cx), cancel() { this.cancelled = true; } };
      timers.push(timer);
      return timer;
    } },
  };
  function element() {
    const item = { children: [] };
    const el = new Proxy({ item }, { get(target, method) {
      if (method === "item") return item;
      return (...args) => {
        if (method === "when" && args[0]) args[1](el);
        if (method === "id") nodes.set(args[0], item);
        if (method === "child") item.children.push(args[0]?.item ?? args[0]);
        if (method === "on_click") item.click = () => { cx.stopped = false; args[0]({}, cx); };
        if (method === "on_mouse_down_out") item.outside = () => args[0]({}, cx);
        if (method === "on_hover") item.hover = () => args[0](true, cx);
        if (method === "bg" || method === "text_color") item[method] = args[0];
        return el;
      };
    } });
    return el;
  }
  const view = runInNewContext(source + "\nnew Pane()", {
    View: class {}, h_flex: element, div: element, image: element, svg: element,
    theme: () => ({ background: "#191a1c", ansi1: "#ff0000" }), props: () => props,
    Date: { now: () => now }, panes: () => all, focused: () => active,
    run(name, { pane }) {
      ran.push([name, pane]);
      if (name === "pane.focus") active.pane = pane;
    },
  });
  view.init();
  const draw = () => { nodes.clear(); return view.render().item; };
  return { draw, nodes, ran, timers, pane, all, active, props, cx, advance(ms) { now += ms; } };
}

test("the upper Git Diff header focuses, confirms alongside Zoomed and closes only its pane", () => {
  const { draw, ran, timers } = header();
  draw().click();
  assert.deepEqual(ran, [["pane.focus", "diff"]]);
  assert.equal(timers[0].ms, 3000);
  const area = draw();
  assert.equal(area.bg, "#ff000017");
  assert.match(JSON.stringify(area), /Zoomed/);
  assert.match(JSON.stringify(area), /Click again to close Git Diff/);
  area.click();
  assert.deepEqual(ran.at(-1), ["pane.close", "diff"]);
  assert.ok(timers[0].cancelled);
});

test("clicking outside or waiting three seconds cancels the second click", () => {
  const { draw, ran, timers, advance } = header();
  draw().click();
  draw().outside();
  draw().click();
  advance(3001);
  draw().click();
  timers.at(-1).fire();
  assert.doesNotMatch(JSON.stringify(draw()), /Click again/);
  draw().click();
  assert.equal(ran.some(([op]) => op === "pane.close"), false);
});

test("zoom badge, split, zoom and close buttons handle their own clicks and cancel confirmation", () => {
  for (const [id, command] of [["zoomed", "pane.zoom"], ["r", "pane.split"], ["d", "pane.split"], ["z", "pane.zoom"], ["x", "pane.close"]]) {
    const { draw, ran, nodes, cx } = header();
    draw().hover();
    draw().click();
    draw();
    nodes.get("ph-" + id + "-diff").click();
    assert.equal(cx.stopped, true);
    assert.deepEqual(ran, [["pane.focus", "diff"], [command, "diff"]]);
    assert.doesNotMatch(JSON.stringify(draw()), /Click again/);
  }
});

test("editor and preview headers close the pane, not individual files", () => {
  for (const name of ["main.js", "Preview.png"]) {
    const { pane, draw, ran, timers } = header();
    Object.assign(pane, { mod: "file-editor", name, zoomed: false });
    draw().click();
    assert.equal(timers[0].ms, 3000);
    const area = draw();
    assert.equal(area.bg, "#ff000017");
    assert.match(JSON.stringify(area), /Click again to close File Editor/);
    area.click();
    assert.deepEqual(ran, [["pane.focus", "diff"], ["pane.close", "diff"]]);
  }
});

test("the only pane in a tab is never dismissed by repeated clicks", () => {
  const { all, draw, ran, pane } = header();
  pane.mod = "file-editor";
  all.splice(0, 1);
  draw().click();
  assert.doesNotMatch(JSON.stringify(draw()), /Click again/);
  draw().click();
  assert.equal(ran.some(([op]) => op === "pane.close"), false);
});

test("terminal and unrelated pane headers still only focus", () => {
  for (const patch of [{ terminal: "t2" }, { mod: "file-editor", terminal: "t2" }, { mod: "other" }, { mod: null, terminal: "t3" }]) {
    const { pane, draw, ran } = header();
    Object.assign(pane, patch);
    draw().click(); draw().click();
    assert.deepEqual(ran, [["pane.focus", "diff"], ["pane.focus", "diff"]]);
  }
});

test("a stale click cannot close a replaced or unfocused pane", () => {
  for (const change of [
    h => { h.active.tab = "b"; },
    h => { h.active.pane = "shell"; },
    h => { h.pane.terminal = "t2"; },
    h => { h.pane.mod = "file-editor"; },
    h => { h.all.splice(0, 1); },
    h => { h.all.splice(1, 1); },
    h => { h.props.pane = "other"; },
  ]) {
    const h = header();
    h.draw().click();
    const area = h.draw();
    change(h);
    area.click();
    assert.equal(h.ran.some(([op]) => op === "pane.close"), false);
  }
});
