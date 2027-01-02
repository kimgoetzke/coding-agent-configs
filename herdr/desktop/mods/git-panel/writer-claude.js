// Writes a commit message with Claude Code: `claude -p`, without tools.

import { exec, home } from "herdr";
import { sh } from "./sh.js";

// The Agent SDK's first request: Claude Code answers with the account's models, and with no
// prompt sent there is no call to a model.
const HELLO = JSON.stringify({ type: "control_request", request_id: "models", request: { subtype: "initialize" } });

export const claude = {
  tool: "claude",
  name: "Claude",
  models: [["haiku", "Haiku"], ["sonnet", "Sonnet"]],
  color: "#d97757",
  // Hooks are off by name: this request starts the person's `SessionStart` ones otherwise. Their
  // other settings stay, since a provider of their own has its own models.
  async list() {
    const r = await sh(["-c", `printf '%s\\n' "$1" | { shift; claude "$@"; }`, "sh", HELLO,
      "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--settings", '{"disableAllHooks":true}',
      "--tools", "", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"], { cwd: home(), timeout: 8000 });
    const answer = r.stdout.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line)).find((m) => m.type === "control_response");
    // "default" is one of the others, and those marked `overflow` are the older ones.
    return answer.response.response.models.filter((m) => m.value !== "default" && !m.overflow).map((m) => [m.value, m.displayName]);
  },
  // No tools, no MCP servers, no commands, no session kept.
  run: (who, text, timeout) => exec("claude", ["-p", text, "--model", who.model, "--tools", "", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence", "--output-format", "text"], { cwd: home(), timeout }),
};
