// What every writer must hold to. A new one fails here until it says how it runs without tools.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
// Modified for this fork: use the local Herdr test harness.
import { writeModule, writers } from "./tests/writers.mjs";

const ok = value => ({ code: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" });
const codexModel = slug => ({ slug, shell_type: "unified_exec", tool_mode: "code_mode_only", apply_patch_tool_type: "freeform",
  multi_agent_version: "v2", experimental_supported_tools: [], supports_search_tool: true, use_responses_lite: true });

// For each program: what its arguments must say for it to have no tools.
const WITHOUT_TOOLS = {
  claude: args => args[args.indexOf("--tools") + 1] === "" && args.includes("--strict-mcp-config"),
  codex: args => args.includes("shell_tool") && args.includes("--ignore-rules") && args.some(arg => arg.startsWith("model_catalog_json=")),
  copilot: args => args.includes("--available-tools=__none__") && args.includes("--disable-builtin-mcps"),
};

// For each program: what asking for its models gives, what it answers and what is made of it.
const CLAUDE = { type: "control_response", response: { subtype: "success", request_id: "models", response: { models: [
  { value: "default", displayName: "Default (recommended)" }, { value: "haiku", displayName: "Haiku 5.5" }, { value: "claude-opus-5-5", displayName: "Opus 5.5", overflow: true }] } } };
const COPILOT = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { models: [
  { id: "auto", name: "Auto" }, { id: "gpt-6-luna", name: "GPT-6 Luna", supportedReasoningEfforts: ["low", "high"], policy: { state: "enabled" } },
  { id: "gemini-4-neon", name: "Gemini 4 Neon" }, { id: "off", name: "Off", policy: { state: "disabled" } }] } });
const LISTS = {
  claude: { answer: `${JSON.stringify({ type: "system" })}\n${JSON.stringify(CLAUDE)}\n`, models: [["haiku", "Haiku 5.5"]],
    // Without either, this request starts the person's hooks and MCP servers.
    quiet: args => args.includes("--strict-mcp-config") && JSON.parse(args[args.indexOf("--settings") + 1]).disableAllHooks === true },
  codex: { answer: { models: [{ ...codexModel("gpt-6-luna"), display_name: "GPT-6-Luna", visibility: "list" }, { ...codexModel("hidden"), display_name: "Hidden", visibility: "hide" },
    { ...codexModel("keeps-tools"), display_name: "Keeps tools", visibility: "list", use_responses_lite: false }] }, models: [["gpt-6-luna", "GPT-6-Luna"]],
    quiet: args => args.join(" ") === "debug models --bundled" },
  copilot: { answer: `Content-Length: ${COPILOT.length}\r\n\r\n${COPILOT}`, models: [["auto", "Auto"], ["gpt-6-luna", "GPT-6 Luna", { low: true }], ["gemini-4-neon", "Gemini 4 Neon", { low: false }]],
    // Only a session starts servers and hooks, and none is made.
    quiet: args => JSON.parse(args.at(-1)).method === "models.list" && !args.join(" ").includes("session") },
};

const all = Object.values(writers({}));

test("each writer file is in the list, once, in the order that picks the default", () => {
  const files = readdirSync(new URL(".", import.meta.url)).flatMap(name => /^writer-([a-z]+)\.js$/.exec(name)?.[1] ?? []);
  assert.deepEqual(files.sort(), all.map(writer => writer.tool).sort());
  const { WRITERS } = writeModule({}, ["WRITERS"]);
  assert.deepEqual(Array.from(WRITERS, w => w.id),
    ["claude:haiku", "claude:sonnet", "codex:gpt-6-luna", "codex:gpt-6.1-terra", "copilot:auto", "copilot:gpt-5.3-codex"]);
});

for (const { tool, models, icon } of all) {
  test(`${tool} has an icon to draw`, () => {
    assert.ok(icon || existsSync(new URL(`./${tool}.svg`, import.meta.url)));
  });

  test(`${tool} lists its models, without starting servers or hooks`, async () => {
    const asked = [], want = LISTS[tool];
    assert.ok(want, `${tool} has no check of its list`);
    const run = async args => { asked.push(args); return ok(want.answer); };
    const api = writeModule({ exec: async (command, args) => { assert.equal(command, tool); return run(args); }, sh: run, home: () => "/home/fixture" }, ["ask"]);
    const lists = await api.ask(new Set([tool]));
    assert.deepEqual(JSON.parse(JSON.stringify(lists)), { [tool]: want.models });
    assert.equal(asked.length, 1);
    assert.ok(want.quiet(asked[0]));
  });

  test(`${tool} keeps its built-in models when it can't list them`, async () => {
    for (const answer of [() => ok("not signed in"), () => ok("{}"), () => { throw new Error("cannot start"); }]) {
      const api = writeModule({ exec: async () => answer(), sh: async () => answer(), home: () => "/home/fixture" }, ["ask"]);
      assert.deepEqual({ ...await api.ask(new Set([tool])) }, {});
    }
  });

  for (const [model] of models) {
    test(`${tool}:${model} is started without tools`, async () => {
      const started = [];
      const exec = async (command, args) => {
        assert.equal(command, tool);
        if (args[0] === "mcp") return ok(tool === "codex" ? [] : { mcpServers: {} });
        if (args[1] === "models") return ok({ models: [codexModel(model)] });
        if (args[1] === "prompt-input") return ok([]);
        started.push(args);
        return ok("fix: a fixture");
      };
      const api = writeModule({ exec, home: () => "/home/fixture", appHome: () => "/app", app: () => null, settings: () => null,
        readTextFile: async () => null, mkdir: async () => {}, writeFile: async () => {} }, ["writer", "write"]);
      assert.deepEqual({ ...await api.write(api.writer(`${tool}:${model}`), "text") }, { message: "fix: a fixture" });
      assert.equal(started.length, 1);
      assert.ok(WITHOUT_TOOLS[tool]?.(started[0]), `${tool} has no check that it runs without tools`);
    });
  }
}

test("only a model known to take a low effort is asked for one", async () => {
  const lists = { copilot: [["gpt-6-luna", "GPT-6 Luna", { low: true }], ["gemini-4-neon", "Gemini 4 Neon", { low: false }]] };
  for (const [id, low] of [["copilot:gpt-6-luna", true], ["copilot:gemini-4-neon", false], ["copilot:unlisted", false], ["copilot:auto", false]]) {
    let started;
    const api = writeModule({ home: () => "/home/fixture", exec: async (_command, args) => args[0] === "mcp" ? ok({ mcpServers: {} }) : (started = args, ok("fix: a fixture")) }, ["writer", "write"]);
    await api.write(api.writer(id, null, lists), "text");
    assert.equal(started.includes("--effort"), low, id);
  }
});

test("a model's id can't be an option or a path", () => {
  const api = writeModule({}, ["kept", "writer"]);
  assert.deepEqual({ ...api.kept(JSON.stringify({ codex: [["--help", "x"], ["../x", "x"], ["a/b", "x"], [1, "x"], ["ok", ""]], other: [["a", "A"]] })) }, {});
  assert.equal(api.writer("codex:../x"), undefined);
  assert.equal(api.writer("claude:--help"), undefined);
});
