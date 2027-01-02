// Writes a commit message with Codex: `codex exec`, after taking its tools away.

import { appHome, exec, home, readTextFile, settings, window as app } from "herdr";
import { mkdir, writeFile } from "fs/promises";

// Codex has no option for "no tools", and `--sandbox read-only` still lets a command read every
// file. These features are its tools, and what plugins and hooks add: those on by default, then
// those a person can have turned on. An unknown name is an error, so each is one that 0.162.0
// knows, the first version that can show its tools (below).
const CODEX_OFF = ["shell_tool", "view_image", "apps", "plugins", "hooks", "image_generation", "goals", "multi_agent",
  "multi_agent_v2", "memories", "request_permissions_tool", "send_message_to_user_async", "current_time_reminder", "sleep_tool", "token_budget", "deferred_executor"]
  .flatMap((feature) => ["--disable", feature]);
// Its model list gives a model more of them (code mode, patches, agents), whatever features are
// off. A model's entry in that list, without tools:
const NO_TOOLS = { shell_type: "disabled", tool_mode: "direct", apply_patch_tool_type: null, multi_agent_version: "disabled", experimental_supported_tools: [], supports_search_tool: false };

// Codex ignores a field it doesn't know: were one renamed, its tools would be back. And the
// preview shows the tools only of a "Responses Lite" model: for another, none proves nothing.
const canLoseTools = (entry) => Object.keys(NO_TOOLS).every((field) => field in entry) && entry.use_responses_lite === true;

// The arguments that start Codex without tools: its own entry for the model, changed and kept in
// a file, and the person's MCP servers off by name. Their other settings stay: a provider of
// their own is one. Then, before it gets the diff, Codex says what it would send with all this,
// and a tool that is left stops the run. It shows its core, skill and MCP tools there, not those
// of its other extensions (web search, images, goals, memories): those are only turned off.
// Resolves with { args } or { error }.
async function codexWithoutTools(who) {
  // `exec --sandbox` overrides the person's mode. These commands need it too: where the computer's
  // rules forbid that mode, they would fail.
  const ask = (args) => exec("codex", [...args, "-c", 'sandbox_mode="read-only"'], { cwd: home(), timeout: 10000 });
  const failed = (what, r) => ({ error: /Unknown feature flag/.test(r?.stderr)
    ? "This version of Codex can't be started without tools. Update Codex or choose another writer."
    : `${who.label} could not list ${what}: ${r ? r.stderr.trim().slice(0, 200) : "unexpected response"}` });
  const [models, servers] = await Promise.all([
    ask(["debug", "models", "--bundled"]),
    // With plugins off, as in the run: a plugin's server is not one the settings can name.
    ask(["mcp", "list", "--json", ...CODEX_OFF]),
  ]);
  if (models.code !== 0) return failed("its models", models);
  if (servers.code !== 0) return failed("MCP servers", servers);
  let list, names, left;
  try { list = JSON.parse(models.stdout)?.models; } catch {}
  try { names = JSON.parse(servers.stdout).map((server) => server.name); } catch {}
  if (!Array.isArray(list)) return failed("its models");
  if (!names?.every((name) => name && typeof name === "string")) return failed("MCP servers");
  const entry = list.find((model) => model?.slug === who.model);
  if (!entry) return { error: `This version of Codex does not know ${who.model}. Update Codex or choose another writer.` };
  if (!canLoseTools(entry)) return { error: "This version of Codex can't be started without tools. Choose another writer." };

  // One file for each model, written again only when Codex's own entry changed.
  const dir = `${appHome()}/data/git-panel`, file = `${dir}/codex-${who.model}.json`;
  const catalog = JSON.stringify({ models: [{ ...entry, ...NO_TOOLS }] });
  if (await readTextFile(file).catch(() => null) !== catalog) {
    await mkdir(dir, { recursive: true });
    await writeFile(file, catalog);
  }
  let path = file;
  // In WSL mode appHome() is a Windows path, and Codex runs in Linux.
  if (app()?.platform === "windows" && settings()?.wsl) {
    const linux = await exec("wslpath", ["-u", file], { timeout: 10000 });
    path = linux.stdout.trim();
    if (linux.code !== 0 || !path.startsWith("/")) return { error: "Couldn't convert the model list's path for WSL" };
  }

  const args = [
    ...CODEX_OFF,
    "-c", 'web_search="disabled"', "-c", "tools.experimental_request_user_input.enabled=false", "-c", "tools.update_plan.enabled=false",
    "-c", `model_catalog_json=${JSON.stringify(path)}`,
    ...(names.length ? ["-c", `mcp_servers={${names.map((name) => `${JSON.stringify(name)}={enabled=false}`).join(",")}}`] : []),
    // The preview shows tools only with this feature on. A version without it stops here.
    "--enable", "incremental_tools",
  ];
  const preview = await ask(["debug", "prompt-input", "-c", `model=${JSON.stringify(who.model)}`, ...args]);
  if (preview.code !== 0) return failed("its tools", preview);
  try { left = JSON.parse(preview.stdout).filter((item) => item.type === "additional_tools").flatMap((item) => item.tools); } catch {}
  if (!left) return failed("its tools");
  if (left.length) {
    const called = left.flatMap((tool) => tool.tools?.length ? tool.tools.map((inner) => `${tool.name}.${inner.name}`) : tool.name);
    return { error: `Codex would still give the model tools: ${called.join(", ").slice(0, 200)}. Turn them off in its settings or choose another writer.` };
  }
  return { args: [...args, "--ignore-rules"] };
}

export const codex = {
  tool: "codex",
  name: "Codex",
  models: [["gpt-6-luna", "GPT-6 Luna"], ["gpt-6.1-terra", "GPT-6.1 Terra"]],
  // The list `run` takes the model's entry from, as far as it can take the tools away. It is the
  // installed version's own: nothing goes online, and no MCP server starts.
  async list() {
    const r = await exec("codex", ["debug", "models", "--bundled"], { cwd: home(), timeout: 8000 });
    return JSON.parse(r.stdout).models.filter((m) => m.visibility === "list" && canLoseTools(m)).map((m) => [m.slug, m.display_name]);
  },
  async run(who, text, timeout) {
    const bare = await codexWithoutTools(who);
    if (bare.error) return bare;
    // No session kept. Read-only stays, under the tools being off (codexWithoutTools()).
    return exec("codex", ["exec", "--model", who.model, "-c", 'model_reasoning_effort="low"', "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral", "--color", "never", ...bare.args, text], { cwd: home(), timeout });
  },
};
