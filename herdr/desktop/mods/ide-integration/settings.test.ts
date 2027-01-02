import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { discover, launch, validExecutable } from "./ide.js";

// Exercise the view as a user: edit the native fields, click controls, reopen.
function dialog(saved = new Map()) {
  const fields = [], buttons = new Map(), tasks = [];
  const cx = { notify() {}, spawn: f => tasks.push(f(cx)), focus_handle: () => ({ focus() {} }) };
  function element() {
    const el = new Proxy({}, { get: (_, key) => (...args) => {
      if (key === "when" && args[0]) args[1](el);
      return el;
    }});
    return el;
  }
  const state = { new({ value = "" }) {
    const field = { value: () => value, set_value: s => { value = s; }, focus() {}, on() {} };
    fields.push(field);
    return field;
  }};
  const source = readFileSync(new URL("main.js", import.meta.url), "utf8")
    .replace(/^import .*;$/gm, "").replace("export default class", "class");
  const View = runInNewContext(source + "\nIntegration", {
    View: class {}, theme: () => ({}), props: () => ({ overlay: "test" }), checking: () => false,
    window: () => ({ platform: "linux" }), settings: () => ({}), closeOverlay() {},
    shared: k => structuredClone(saved.get(k)), setShared: (k, v) => saved.set(k, structuredClone(v)),
    exec: async () => ({ code: 0, stdout: "Zed\tzed\n" }), pickFiles: async () => ["/My IDE"],
    InputState: state, TextareaState: state, Input: { new: element }, Textarea: { new: element },
    div: element, h_flex: element, v_flex: element, discover, launch, validExecutable,
    Button: { new(id) {
      let action;
      buttons.set(id, () => action({}, cx));
      const el = element();
      const proxy = new Proxy(el, { get: (_, k) => (...args) => {
        if (k === "on_click") action = args[0];
        return proxy;
      }});
      return proxy;
    } },
  });
  const view = new View();
  view.init({}, cx);
  return { fields, saved, async click(id) {
    buttons.clear();
    view.render();
    assert.ok(buttons.has(id), id);
    buttons.get(id)();
    await Promise.all(tasks.splice(0));
  }, settle: () => Promise.all(tasks.splice(0)) };
}

test("settings save only on confirmation and keep the preferred enabled launcher first", async () => {
  const { click, fields, saved, settle } = dialog();
  await settle();
  await click("enable-0");
  await click("add");
  fields[0].set_value("Local");
  await click("browse");
  fields[2].set_value("--open\n{project}");
  await click("apply");
  await click("default-1");
  assert.equal(saved.size, 0);
  await click("save");
  const original = structuredClone(saved.get("ide-integration.v1"));
  assert.deepEqual(saved.get("ide-integration.v1"), [
    { name: "Local", executable: "/My IDE", enabled: true, args: ["--open", "{project}"] },
    { name: "Zed", executable: "zed", enabled: true, args: [] },
  ]);
  const next = dialog(saved);
  await next.settle();
  await next.click("edit-0");
  assert.deepEqual(next.fields.map(f => f.value()), ["Local", "/My IDE", "--open\n{project}"]);
  await next.click("remove");
  await next.click("cancel");
  assert.deepEqual(saved.get("ide-integration.v1"), original);
});

test("only a command name or absolute path can be saved, never a project-relative executable", async () => {
  const { click, fields, settle } = dialog();
  await settle();
  await click("add");
  fields[0].set_value("Test");
  fields[1].set_value("./editor");
  await click("apply");
  fields[1].set_value("editor");
  await click("apply");
  await click("save");
});
