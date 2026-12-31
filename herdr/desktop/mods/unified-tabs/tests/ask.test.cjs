// What this copy adds to Herdr's tab bar: opening the PRs panel when the sidebar asks for a PR.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../main.js"), "utf8").replace(/\r\n/g, "\n")
  .replace(/^import .*$/gm, "")
  .replace("export default class Tabs", "globalThis.Tabs = class Tabs");

test("a request opens PRs in its space instead of that space's last panel, once", () => {
  const ran = [], stored = { panels: JSON.stringify({ b: "files" }) }, values = {};
  const context = vm.createContext({
    View: class {}, checking: () => false, shared: (key) => values[key], run: (name, args) => ran.push([name, args.child ?? args.id]),
    localStorage: { getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = v; } },
  });
  vm.runInContext(source, context);
  const tabs = new context.Tabs();
  const cx = { timer: { after() {} }, notify() {} };
  const panel = { hidden: true }, body = { active: "files" }, enabled = ["files", "changes", "prs", "branches"];
  const draw = (id) => tabs.takeAsk({ id }, cx) || tabs.syncPanel({ id }, panel, body, enabled, cx);
  draw("a");
  values["pr-panel.open"] = { space: "b", at: Date.now() };
  draw("a");
  assert.deepEqual(ran, [], "its space isn't shown yet");
  draw("b");
  assert.deepEqual(ran, [["layout.select", "prs"], ["layout.show", "panel"]]);
  draw("b");
  assert.equal(ran.length, 2, "not again while the layout catches up");
  Object.assign(panel, { hidden: false });
  body.active = "prs";
  draw("b");
  assert.equal(JSON.parse(stored.panels).b, "prs");
  draw("a");
  assert.deepEqual(ran.at(-1), ["layout.hide", "panel"], "the other space keeps its own choice");
});
