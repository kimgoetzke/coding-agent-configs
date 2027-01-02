// The Git panel's write.js with its writers, each a module of its own, under one host.
import { functionsFrom } from "./mod-view.mjs";

// Modified for this fork: resolve the adjacent Git Panel sources.
const source = name => new URL(`../${name}.js`, import.meta.url);

export const writers = host => ({
  claude: functionsFrom(source("writer-claude"), host, ["claude"]).claude,
  codex: functionsFrom(source("writer-codex"), host, ["codex"]).codex,
  copilot: functionsFrom(source("writer-copilot"), host, ["copilot"]).copilot,
});

export const writeModule = (host, names) => functionsFrom(source("write"), { ...host, ...writers(host) }, names);
