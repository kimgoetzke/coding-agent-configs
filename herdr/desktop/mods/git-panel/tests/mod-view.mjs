// Modified for this fork: include the file tree in the isolated host.
// Exercise a mod's view methods with an isolated Herdr host. Test imports supply
// only the services the interaction uses. No owner's app state or CLI is read.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

function sourceOf(url) {
  const source = readFileSync(url, "utf8");
  const tree = source.includes('import { FileTree }') ? sourceOf(new URL("./file-tree.js", url)) : "";
  const panels = source.includes('from "./panels.js"') ? sourceOf(new URL("./panels.js", url)) : "";
  const rows = source.includes('from "./panel-rows.js"') ? sourceOf(new URL("./panel-rows.js", url)) : "";
  return panels + tree + rows + source.replace(/^import .*;$/gm, "");
}

export function functionsFrom(moduleURL, host, names) {
  const source = sourceOf(moduleURL).replace(/^export (?:default )?/gm, "");
  return runInNewContext(source + "\n({" + names.join(", ") + "})", host, { filename: moduleURL.pathname });
}

export function view(moduleURL, host = {}) {
  const source = sourceOf(moduleURL)
    .replace("export default class ", "const Mod = class ")
    .replace(/^export /gm, "");
  return runInNewContext(source + "\nnew Mod()", { View: class {}, shared: () => null, ...host }, { filename: moduleURL.pathname });
}

export function events() {
  const jobs = [];
  // sleep() as Herdr's: a later turn, not a promise job (the mods wait cx.sleep(0) in tasks).
  const cx = { notify() {}, spawn(fn) { jobs.push(fn(cx)); }, sleep(ms = 0) { return new Promise(resolve => setTimeout(resolve, ms)); } };
  cx.timer = { after(ms, fn) {
    const timer = setTimeout(() => fn(cx), ms);
    return { cancel: () => clearTimeout(timer) };
  } };
  return { cx, async settle() { while (jobs.length) await Promise.all(jobs.splice(0)); } };
}
