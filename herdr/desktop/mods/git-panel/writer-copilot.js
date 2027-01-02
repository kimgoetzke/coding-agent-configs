// Writes a commit message with the GitHub Copilot CLI: `copilot -p`, without tools. It keeps
// a local session record.

import { exec, home } from "herdr";
import { sh } from "./sh.js";

// What GitHub's Copilot SDK sends to list the account's models. It makes no session, so no MCP
// server or hook starts.
const ASK = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "models.list", params: {} });

export const copilot = {
  tool: "copilot",
  name: "Copilot",
  // "auto" picks an available model. `low`: the model takes a low reasoning effort.
  models: [["auto", "Auto"], ["gpt-5.3-codex", "GPT-5.3 Codex", { low: true }]],
  icon: "icons/copilot.svg",
  async list() {
    const r = await sh(["-c", `printf 'Content-Length: %d\\r\\n\\r\\n%s' "\${#1}" "$1" | copilot --headless --stdio --no-auto-update`, "sh", ASK], { cwd: home(), timeout: 8000 });
    const answer = r.stdout.split(/Content-Length: \d+\r?\n\r?\n/).filter((part) => part.trim()).map((part) => JSON.parse(part)).find((m) => m.id === 1);
    const usable = answer.result.models.filter((m) => m.id !== "auto" && (!m.policy || m.policy.state === "enabled"));
    return [["auto", "Auto"], ...usable.map((m) => [m.id, m.name, { low: Boolean(m.supportedReasoningEfforts?.includes("low")) }])];
  },
  async run(who, text, timeout) {
    // Only the answer: no tools, built-in MCP servers, project instructions or remote export.
    // A nonempty allowlist matching no tool: CLI 1.0.64 ignores an empty value.
    const args = ["-p", text, "-s", "--model", who.model, ...(who.low ? ["--effort", "low"] : []), "--available-tools=__none__", "--disable-builtin-mcps", "--no-custom-instructions", "--no-ask-user", "--no-auto-update", "--no-remote-export", "--no-color"];
    // Tool-less writers must not start the user's or plugins' MCP servers.
    const servers = await exec("copilot", ["mcp", "list", "--json"], { cwd: home(), timeout: 10000 });
    if (servers.code !== 0) return { error: `${who.label} could not list MCP servers: ${servers.stderr.trim().slice(0, 200)}` };
    // Every server must be named to be disabled: without the list of them, don't start.
    let listed;
    try { listed = JSON.parse(servers.stdout)?.mcpServers; } catch {}
    if (!listed || typeof listed !== "object" || Array.isArray(listed)) return { error: `${who.label} could not list MCP servers: unexpected response` };
    for (const name of Object.keys(listed)) args.push("--disable-mcp-server", name);
    return exec("copilot", args, { cwd: home(), timeout });
  },
};
