import test from "node:test";
import assert from "node:assert/strict";
// Modified for this fork: use the local Herdr test harness.
import { events, view } from "./tests/mod-view.mjs";
import { writeModule } from "./tests/writers.mjs";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { createServer as createSocketServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const source = name => new URL(`./${name}.js`, import.meta.url);

function panelWith(exec, id = "copilot:auto", servers = { code: 0, stdout: '{"mcpServers":{"fixture":{}}}', stderr: "" }) {
  const run = (command, args, options) => command === "copilot" && args[0] === "mcp" ? Promise.resolve(servers) : exec(command, args, options);
  const write = writeModule({ exec: run, home: () => "/home/fixture" }, ["writer", "prompt", "write"]);
  write.gather = async () => ({ stat: "story.txt | 1 +", diff: "+new line", added: "", earlier: [] });
  const panel = view(source("main"), { write });
  let field = "";
  Object.assign(panel, {
    root: "/work", on: null, writer: id, status: { staged: [1], unstaged: [], branch: "main" },
    writerTools: new Set(["copilot"]), displayedWriter: id, view: "graph", sel: { kind: "work" },
    drafts: new Map(), writers: new Map(), pending: {},
    input: { value: () => field, set_value: value => { field = value; } },
  });
  panel.showDraft(JSON.stringify([null, "/work"]));
  panel.setDraft(panel.draftKey, "My draft");
  return { panel, field: () => field };
}

for (const id of ["copilot:auto", "copilot:gpt-5.3-codex"]) {
  test(`${id} fills the panel with a cleaned message without committing`, async () => {
    const { panel, field } = panelWith(async (command, args) => {
      if (command !== "copilot") throw new Error("Only Copilot is installed");
      // Auto chooses the model later, so the CLI rejects reasoning effort for it.
      if (args[args.indexOf("--model") + 1] === "auto" && args.includes("--effort")) {
        return { code: 1, stdout: "", stderr: 'Model "auto" does not support reasoning effort configuration' };
      }
      if (!args.includes("fixture")) return { code: 1, stdout: "", stderr: "A configured MCP server started instead of being disabled" };
      return { code: 0, stdout: "```text\r\nfeat: add a new line\r\n- extend the story\r\n```\r\n", stderr: "" };
    }, id);
    panel.ask = () => assert.fail("Generating a message must not commit");
    const { cx, settle } = events();
    panel.generate(cx); await settle();
    assert.equal(field(), "feat: add a new line\n\n- extend the story");
    assert.equal(panel.note, null);
  });
}

const failures = [
  ["authentication failure", async () => ({ code: 1, stdout: "Sign in to continue", stderr: "Authentication required" }),
    "Copilot · Auto did not answer: Authentication required"],
  ["empty response", async () => ({ code: 0, stdout: " \n", stderr: "" }), "Copilot · Auto did not answer"],
  ["missing CLI", async () => { throw new Error("copilot not found"); }, "The program “copilot” was not found"],
  ["timeout", async () => { throw new Error("Program timed out"); }, "Program timed out"],
];

for (const [name, exec, expected] of failures) {
  test(`Copilot ${name} keeps the draft and reports the error`, async () => {
    const { panel, field } = panelWith(exec);
    const { cx, settle } = events();
    panel.generate(cx); await settle();
    assert.equal(field(), "My draft");
    assert.equal(panel.note.error, expected);
    assert.equal(panel.drafts.get(panel.draftKey).suggestion, undefined);
  });
}

test("Copilot MCP inventory failure preserves the draft and does not launch generation", async () => {
  const { panel, field } = panelWith(async () => assert.fail("Do not generate with an unreadable MCP inventory"), "copilot:auto",
    { code: 1, stdout: "", stderr: "MCP configuration is unreadable" });
  const { cx, settle } = events();
  panel.generate(cx); await settle();
  assert.equal(field(), "My draft");
  assert.equal(panel.note.error, "Copilot · Auto could not list MCP servers: MCP configuration is unreadable");
  assert.equal(panel.drafts.get(panel.draftKey).suggestion, undefined);
});

for (const stdout of ["not JSON", "null", "{}", '{"mcpServers":null}', '{"mcpServers":false}', '{"mcpServers":[]}', '{"mcpServers":["example"]}', '{"mcpServers":"example"}']) {
  test(`an unexpected Copilot MCP inventory keeps the draft: ${stdout}`, async () => {
    const { panel, field } = panelWith(async () => assert.fail("Do not generate with an unexpected MCP inventory"), "copilot:auto",
      { code: 0, stdout, stderr: "" });
    const { cx, settle } = events();
    panel.generate(cx); await settle();
    assert.equal(field(), "My draft");
    assert.equal(panel.note.error, "Copilot · Auto could not list MCP servers: unexpected response");
    assert.equal(panel.drafts.get(panel.draftKey).suggestion, undefined);
  });
}

// What `codex debug models --bundled` says of a model, cut down: its own fields give it tools.
const codexModel = slug => ({ slug, base_instructions: "Fixture instructions", shell_type: "unified_exec", tool_mode: "code_mode_only",
  apply_patch_tool_type: "freeform", multi_agent_version: "v2", experimental_supported_tools: ["clock"], supports_search_tool: true, use_responses_lite: true });
const ok = value => ({ code: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" });

// The panel with a Codex that answers from `replies`. `runs` holds each `codex exec`, with the
// model list it could read at that moment; `files` holds what is on the disk; `previews` the
// arguments of each `codex debug prompt-input`.
function codexPanel(replies = {}, { id = "codex:gpt-6-luna", wsl = false } = {}) {
  const files = new Map(), runs = [], previews = [];
  let writes = 0;
  const exec = async (command, args, options) => {
    if (command === "wslpath") return replies.wslpath ?? ok(`/mnt/c${args[1].slice(2)}\n`);
    assert.equal(command, "codex");
    assert.equal(options.cwd, "/home/fixture");
    // The person's own sandbox mode can be one that the computer's rules forbid.
    if (args[0] !== "exec") assert.ok(args.includes('sandbox_mode="read-only"'), args.join(" "));
    if (args[1] === "prompt-input") {
      previews.push([...args]);
      return replies.preview ?? ok([{ type: "message", role: "developer", content: [] }]);
    }
    if (args[0] === "debug") return replies.models ?? ok({ models: [codexModel("gpt-6-luna"), codexModel("gpt-6.1-terra")] });
    if (args[0] === "mcp") return replies.servers ?? ok([]);
    assert.equal(args[0], "exec");
    const [text] = files.values();
    runs.push({ args: [...args], list: text && JSON.parse(text), file: [...files.keys()][0] });
    return replies.exec ? replies.exec() : ok("fix: a fixture");
  };
  const write = writeModule({
    exec, home: () => "/home/fixture", appHome: () => wsl ? "C:/herdr" : "/app",
    settings: () => ({ wsl }), window: () => ({ platform: wsl ? "windows" : "linux" }), app: () => ({ platform: wsl ? "windows" : "linux" }),
    mkdir: async () => {}, writeFile: async (path, text) => { files.set(path, text); writes++; }, readTextFile: async path => files.get(path) ?? null,
  }, ["writer", "prompt", "write"]);
  write.gather = async () => ({ stat: "story.txt | 1 +", diff: "+new line", added: "", earlier: [] });
  const panel = view(source("main"), { write });
  let field = "";
  Object.assign(panel, {
    root: "/work", on: null, writer: id, status: { staged: [1], unstaged: [], branch: "main" },
    writerTools: new Set(["codex"]), displayedWriter: id, view: "graph", sel: { kind: "work" },
    drafts: new Map(), writers: new Map(), pending: {},
    input: { value: () => field, set_value: value => { field = value; } },
  });
  panel.showDraft(JSON.stringify([null, "/work"]));
  panel.setDraft(panel.draftKey, "My draft");
  return { panel, files, runs, previews, writes: () => writes, field: () => field, async generate() { const { cx, settle } = events(); panel.generate(cx); await settle(); } };
}
const option = (args, name) => args.flatMap((arg, i) => arg === name ? [args[i + 1]] : []);

for (const id of ["codex:gpt-6-luna", "codex:gpt-6.1-terra"]) {
  test(`${id} is started with every tool off`, async () => {
    const codex = codexPanel({ servers: ok([{ name: "fixture", enabled: true }, { name: 'odd "name".x', enabled: true }]) }, { id });
    await codex.generate();
    assert.equal(codex.panel.note, null);
    assert.equal(codex.field(), "fix: a fixture");
    assert.equal(codex.runs.length, 1);
    const [{ args, list, file }] = codex.runs, settings = option(args, "-c");
    // The model's own entry, with nothing in it that gives it a tool.
    assert.deepEqual(list, { models: [{ slug: id.slice("codex:".length), base_instructions: "Fixture instructions", shell_type: "disabled", tool_mode: "direct",
      apply_patch_tool_type: null, multi_agent_version: "disabled", experimental_supported_tools: [], supports_search_tool: false, use_responses_lite: true }] });
    assert.ok(settings.includes(`model_catalog_json=${JSON.stringify(file)}`));
    assert.deepEqual(option(args, "--disable"), ["shell_tool", "view_image", "apps", "plugins", "hooks", "image_generation", "goals", "multi_agent",
      "multi_agent_v2", "memories", "request_permissions_tool", "send_message_to_user_async", "current_time_reminder", "sleep_tool", "token_budget", "deferred_executor"]);
    for (const off of ['web_search="disabled"', "tools.update_plan.enabled=false", "tools.experimental_request_user_input.enabled=false"]) assert.ok(settings.includes(off), off);
    assert.ok(settings.includes('mcp_servers={"fixture"={enabled=false},"odd \\"name\\".x"={enabled=false}}'));
    // An "allow" rule runs its command outside the sandbox.
    assert.ok(args.includes("--ignore-rules"));
    assert.deepEqual(option(args, "--sandbox"), ["read-only"]);
    // Ignoring the settings would send the diff to another provider than the person's own.
    assert.ok(!args.includes("--ignore-user-config"));
    assert.match(args.at(-1), /^You write git commit messages/);
    // What Codex was asked to show first is this run: the same model, with the same things off.
    const [preview] = codex.previews;
    assert.equal(codex.previews.length, 1);
    assert.deepEqual(option(preview, "--disable"), option(args, "--disable"));
    assert.deepEqual(option(preview, "-c"), [`model="${id.slice("codex:".length)}"`, ...settings.filter(setting => !setting.startsWith("model_reasoning_effort")), 'sandbox_mode="read-only"']);
    for (const all of [preview, args]) assert.deepEqual(option(all, "--enable"), ["incremental_tools"], "Without it the preview hides the tools");
    assert.ok(!preview.some(arg => arg.includes("+new line")), "The diff is not part of it");
  });
}

test("Codex's model list is one file, written again only when it changed", async () => {
  const replies = {}, codex = codexPanel(replies);
  await codex.generate(); await codex.generate();
  assert.deepEqual([...codex.files.keys()], ["/app/data/git-panel/codex-gpt-6-luna.json"]);
  assert.equal(codex.writes(), 1);
  replies.models = ok({ models: [{ ...codexModel("gpt-6-luna"), base_instructions: "Newer" }] });
  await codex.generate();
  assert.equal(codex.writes(), 2);
  assert.equal(codex.files.size, 1);
  assert.deepEqual(codex.runs.map(run => run.list.models[0].base_instructions), ["Fixture instructions", "Fixture instructions", "Newer"]);
  assert.equal(codex.runs[2].list.models[0].shell_type, "disabled");
});

test("Codex in WSL gets the model list by its Linux path", async () => {
  const codex = codexPanel({}, { wsl: true });
  await codex.generate();
  assert.equal(codex.field(), "fix: a fixture");
  const [{ args, file }] = codex.runs;
  assert.match(file, /^C:\/herdr\/data\/git-panel\//);
  assert.ok(option(args, "-c").includes(`model_catalog_json=${JSON.stringify(`/mnt/c${file.slice(2)}`)}`));
});

const without = field => { const { [field]: _, ...entry } = codexModel("gpt-6-luna"); return entry; };
for (const [name, replies, expected] of [
  ["model list failure", { models: { code: 1, stdout: "", stderr: "unrecognized subcommand" } }, "Codex · GPT-6 Luna could not list its models: unrecognized subcommand"],
  ["unreadable model list", { models: ok("not JSON") }, "Codex · GPT-6 Luna could not list its models: unexpected response"],
  ["unknown model", { models: ok({ models: [codexModel("another")] }) }, "This version of Codex does not know gpt-6-luna. Update Codex or choose another writer."],
  ...["shell_type", "tool_mode", "apply_patch_tool_type", "multi_agent_version", "experimental_supported_tools", "supports_search_tool", "use_responses_lite"].map(field =>
    [`model entry without ${field}`, { models: ok({ models: [without(field)] }) }, "This version of Codex can't be started without tools. Choose another writer."]),
  ["tools left by the person's settings", { preview: ok([{ type: "additional_tools", tools: [{ type: "namespace", name: "skills", tools: [{ name: "list" }, { name: "read" }] }, { type: "function", name: "other" }] }, { type: "message" }]) },
    "Codex would still give the model tools: skills.list, skills.read, other. Turn them off in its settings or choose another writer."],
  // Its tools (an always-on sleep tool, say) would be in the request and not in the preview.
  ["model whose tools the preview can't show", { models: ok({ models: [{ ...codexModel("gpt-6-luna"), use_responses_lite: false }] }), preview: ok([{ type: "message" }]) },
    "This version of Codex can't be started without tools. Choose another writer."],
  ["version that can't show its tools", { preview: { code: 1, stdout: "", stderr: "Error: Unknown feature flag: incremental_tools" } },
    "This version of Codex can't be started without tools. Update Codex or choose another writer."],
  ["version without one of the features", { servers: { code: 1, stdout: "", stderr: "Error: Unknown feature flag: goals" } },
    "This version of Codex can't be started without tools. Update Codex or choose another writer."],
  ["preview failure", { preview: { code: 1, stdout: "", stderr: "Error: no" } }, "Codex · GPT-6 Luna could not list its tools: Error: no"],
  ["unreadable preview", { preview: ok("not JSON") }, "Codex · GPT-6 Luna could not list its tools: unexpected response"],
  ["preview that is no list", { preview: ok({}) }, "Codex · GPT-6 Luna could not list its tools: unexpected response"],
  ["MCP list failure", { servers: { code: 1, stdout: "", stderr: "MCP configuration is unreadable" } }, "Codex · GPT-6 Luna could not list MCP servers: MCP configuration is unreadable"],
  ["unreadable MCP list", { servers: ok("not JSON") }, "Codex · GPT-6 Luna could not list MCP servers: unexpected response"],
  ["MCP list that is no list", { servers: ok({ fixture: {} }) }, "Codex · GPT-6 Luna could not list MCP servers: unexpected response"],
  ["MCP server without a name", { servers: ok([{ enabled: true }]) }, "Codex · GPT-6 Luna could not list MCP servers: unexpected response"],
]) {
  test(`Codex is not started: ${name}`, async () => {
    const codex = codexPanel(replies);
    await codex.generate();
    assert.equal(codex.runs.length, 0);
    assert.equal(codex.field(), "My draft");
    assert.equal(codex.panel.note.error, expected);
  });
}

for (const [name, replies, wsl, expected] of [
  ["a failed run", { exec: () => ({ code: 1, stdout: "", stderr: "Not logged in" }) }, false, "Codex · GPT-6 Luna did not answer: Not logged in"],
  ["a timeout", { exec: () => { throw new Error("Program timed out"); } }, false, "Program timed out"],
  ["a path WSL can't convert", { wslpath: { code: 1, stdout: "", stderr: "" } }, true, "Couldn't convert the model list's path for WSL"],
]) {
  test(`Codex keeps the draft: ${name}`, async () => {
    const codex = codexPanel(replies, { wsl });
    await codex.generate();
    assert.equal(codex.field(), "My draft");
    assert.equal(codex.panel.note.error, expected);
  });
}

// The smallest PNG: one pixel.
const PICTURE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const signs = text => text.replaceAll("\uff20", "@").replaceAll("\uff04", () => "$");
for (const id of ["claude:haiku", "codex:gpt-6-luna", "copilot:auto"]) {
  test(`${id} gets no mention the diff can make, and its answer keeps no trace of that`, async () => {
    let sent;
    const [tool] = id.split(":");
    const exec = async (command, args) => {
      if (args[0] === "mcp") return ok(tool === "codex" ? [] : { mcpServers: {} });
      if (args[1] === "models") return ok({ models: [codexModel("gpt-6-luna")] });
      if (args[1] === "prompt-input") return ok([]);
      sent = tool === "codex" ? args.at(-1) : args[1];
      return ok("fix: send \uff04name to \uff20owner");
    };
    const api = writeModule({ exec, home: () => "/home/fixture", appHome: () => "/app", app: () => null, settings: () => null,
      readTextFile: async () => null, mkdir: async () => {}, writeFile: async () => {} }, ["writer", "prompt", "write"]);
    const text = api.prompt({ stat: "", diff: '+see @/etc/hosts and @"a b" and $skill', added: "", earlier: ["fix: x @~/y"], branch: "a@b" });
    assert.deepEqual({ ...await api.write(api.writer(id), text) }, { message: "fix: send $name to @owner" });
    assert.doesNotMatch(sent, /[@$]/);
    assert.ok(signs(sent).startsWith(text), "Nothing else of the prompt changes");
    assert.match(sent.slice(text.length), /^\n\nIn the data above, \uff20 stands for the at sign and \uff04 for the dollar sign\.$/);
  });
}

async function cliCommand(file) {
  if (!/\.cmd$/i.test(file)) return { file, args: [] };
  // npm's global and project-local shims both resolve their package from here.
  const manifest = createRequire(resolve(file)).resolve("@github/copilot/package.json");
  const { bin } = JSON.parse(await readFile(manifest, "utf8"));
  const entry = typeof bin === "string" ? bin : bin.copilot;
  return { file: process.execPath, args: [resolve(dirname(manifest), entry)] };
}

function runCli(command, args, { cwd, env, signal, timeout = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    let stopping, failure;
    const stop = () => {
      if (!child.pid || stopping) return;
      stopping = process.platform === "win32"
        ? new Promise((done, fail) => execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, error => error ? fail(error) : done()))
        : Promise.resolve().then(() => {
          try { process.kill(-child.pid, "SIGKILL"); }
          catch (error) { if (error.code !== "ESRCH") throw error; }
        });
      stopping.catch(reject);
    };
    // spawn(), unlike execFile(), supports a separate POSIX process group.
    const child = spawn(command.file, [...command.args, ...args], { cwd, env, detached: process.platform !== "win32" });
    const output = { stdout: "", stderr: "" }, sizes = { stdout: 0, stderr: 0 };
    for (const name of ["stdout", "stderr"]) child[name].setEncoding("utf8").on("data", chunk => {
      if (failure) return;
      sizes[name] += Buffer.byteLength(chunk);
      if (sizes[name] > 1024 * 1024) {
        failure = new Error(`${name} exceeded maxBuffer`);
        stop();
      } else output[name] += chunk;
    });
    child.once("error", error => { failure = error; });
    child.once("close", async (code, exitSignal) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      try {
        await stopping;
        if (failure) reject(failure);
        else if (stopping) reject(signal?.aborted ? signal.reason : new Error("Program timed out"));
        else if (exitSignal) reject(new Error(`CLI terminated by ${exitSignal}`));
        else resolve({ code, ...output });
      } catch (error) { reject(error); }
    });
    const timer = setTimeout(stop, timeout);
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
    child.stdin.end();
  });
}

for (const cause of ["timeout", "cancellation"]) for (const forwarded of [false, true]) {
  test(`${cause} of a ${forwarded ? "forwarded" : "direct"} CLI leaves no live child`, { timeout: 5000 }, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let socket, connected;
    const ready = new Promise(resolve => { connected = resolve; });
    const server = createSocketServer();
    const closed = new Promise(resolve => server.once("connection", connection => {
      socket = connection;
      socket.once("close", resolve);
      // Windows resets, rather than ends, the connection of a process it kills.
      socket.on("error", error => assert.equal(error.code, "ECONNRESET"));
      connected();
    }));
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    // The stalled process holds this connection until it exits; teardown alone can end it.
    const stalled = `require("node:net").createConnection(${server.address().port}, "127.0.0.1").on("end", () => process.exit(0));`;
    const script = forwarded
      ? `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(stalled)}], { stdio: "inherit" });`
      : stalled;
    const controller = new AbortController(), signal = AbortSignal.any([t.signal, controller.signal]);
    const result = runCli({ file: process.execPath, args: [] }, ["-e", script], { signal });
    const stopped = assert.rejects(result, cause === "timeout" ? /Program timed out/ : /Fixture cancelled/);
    t.after(async () => {
      socket?.end();
      await result.catch(() => {});
      await new Promise(resolve => server.close(resolve));
    });
    await ready;
    if (cause === "timeout") t.mock.timers.tick(10000);
    else controller.abort(new Error("Fixture cancelled"));
    await stopped;
    await closed;
  });
}

// Opt in to the installed CLI, never the owner's Copilot configuration or a real provider.
const cli = process.env.COPILOT_WRITER_TEST_CLI;
for (const mode of ["native", "npm-global", "npm-local"]) for (const id of ["copilot:auto", "copilot:gpt-5.3-codex"]) {
  test(`${id} exposes no tools through the real CLI (${mode})`, { skip: !cli, timeout: 20000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), "writer-tools-"));
    const requests = [], message = "fix(search): match queries case-insensitively";
    let invocation;
    const server = createServer(async (req, res) => {
      if (req.method !== "POST" || !req.url.endsWith("/chat/completions")) {
        res.writeHead(404).end();
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      requests.push(body);
      const base = { id: "chatcmpl-fixture", created: 1, model: "gpt-5.3-codex" };
      if (body.stream) {
        res.setHeader("content-type", "text/event-stream");
        res.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: message }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
        res.end("data: [DONE]\n\n");
      } else {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ ...base, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: message }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      }
    });
    t.after(async () => {
      await invocation?.catch(() => {});
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      await rm(root, { recursive: true, force: true });
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    let command = await cliCommand(cli);
    if (mode !== "native") {
      const prefix = join(root, "npm prefix with spaces"), packageRoot = join(prefix, "node_modules", "@github", "copilot");
      const shim = mode === "npm-global" ? join(prefix, "copilot.cmd") : join(prefix, "node_modules", ".bin", "copilot.cmd");
      await mkdir(packageRoot, { recursive: true });
      await mkdir(dirname(shim), { recursive: true });
      await writeFile(join(packageRoot, "package.json"), JSON.stringify({ name: "@github/copilot", type: "module", bin: { copilot: "npm-loader.js" } }));
      await writeFile(join(packageRoot, "npm-loader.js"), `import { spawn } from "node:child_process";
const child = spawn(${JSON.stringify(command.file)}, [...${JSON.stringify(command.args)}, ...process.argv.slice(2)], { stdio: "inherit" });
child.on("error", error => { console.error(error.message); process.exitCode = 1; });
child.on("exit", code => { process.exitCode = code ?? 1; });
`);
      // This must never run: the JavaScript entry point, not the shell shim, is launched.
      await writeFile(shim, "@echo off\r\nexit /b 1\r\n");
      command = await cliCommand(shim);
    }
    // Allow only platform process essentials; no inherited credentials or GIT_ variables.
    const env = Object.fromEntries(["PATH", "SystemRoot", "WINDIR", "PATHEXT", "TMPDIR", "TMP", "TEMP"]
      .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
    Object.assign(env, {
      HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root,
      COPILOT_HOME: root, XDG_CONFIG_HOME: root, XDG_CACHE_HOME: root, XDG_STATE_HOME: root,
      COPILOT_PROVIDER_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`,
      COPILOT_PROVIDER_TYPE: "openai", COPILOT_PROVIDER_WIRE_API: "completions",
      COPILOT_PROVIDER_MODEL_ID: "gpt-5.3-codex", COPILOT_PROVIDER_API_KEY: "fixture",
      COPILOT_AUTO_UPDATE: "false", DO_NOT_TRACK: "1", NO_COLOR: "1",
    });
    const exec = (_command, args, options) => invocation = runCli(command, args, { cwd: options.cwd, env, signal: t.signal });
    const api = writeModule({ exec, home: () => root }, ["writer", "prompt", "write"]);
    const marker = "literal & | < > % ! $ ' \" \\ $(not-a-command)";
    // Copilot adds an image that the prompt names, and only a real one.
    await writeFile(join(root, "picture.png"), PICTURE);
    const named = ["picture.png", "./picture.png", "~/picture.png", join(root, "picture.png"), "x/../picture.png"].map(name => `+ see @${name} here`).join("\n");
    const text = api.prompt({ stat: "search.js | 2 +-", diff: `${named}\n- return name.includes(query);\n+ return name.toLowerCase().includes(query.toLowerCase());\n+ // ${marker}`, added: "", earlier: [], branch: "fix/search-case" });
    const result = await api.write(api.writer(id), text);
    assert.equal(result.message, message, result.error);
    assert.ok(requests.length > 0, "The CLI must send an actual model request");
    for (const request of requests) assert.deepEqual(request.tools ?? [], [], "No file, shell or other tools may reach the model");
    const userText = requests.flatMap(request => request.messages ?? []).filter(message => message.role === "user")
      .flatMap(message => typeof message.content === "string" ? [message.content] : message.content.filter(part => part.type === "text").map(part => part.text));
    assert.ok(userText.some(text => signs(text).includes(marker)), "Prompt punctuation must reach the model literally, without a shell");
    assert.doesNotMatch(JSON.stringify(requests), /image_url|iVBORw0KGgo/, "An image named in the diff must not be added");
  });
}

// The same for the installed Codex: a fresh home, a local endpoint, no login and no paid call.
const codexCli = process.env.CODEX_WRITER_TEST_CLI;
for (const id of ["codex:gpt-6-luna", "codex:gpt-6.1-terra"]) {
  test(`${id} exposes no tools through the real CLI`, { skip: !codexCli, timeout: 30000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), "writer-codex-")), config = join(root, ".codex"), mark = join(root, "mcp-started");
    const requests = [], message = "fix(search): match queries case-insensitively";
    let invocation;
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      if (req.method !== "POST" || !req.url.endsWith("/responses")) return void res.writeHead(404).end();
      requests.push(JSON.parse(Buffer.concat(chunks).toString()));
      const item = { id: "msg_fixture", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: message, annotations: [] }] };
      const response = { id: "resp_fixture", object: "response", status: "completed", output: [item],
        usage: { input_tokens: 1, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2 } };
      res.setHeader("content-type", "text/event-stream");
      for (const event of [
        { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
        { type: "response.output_item.done", output_index: 0, item },
        { type: "response.completed", response },
      ]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      res.end();
    });
    t.after(async () => {
      await invocation?.catch(() => {});
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      await rm(root, { recursive: true, force: true });
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    await mkdir(config, { recursive: true });
    // The provider is the person's own setting, which must stay in use. The MCP server only
    // leaves a mark: it must never start. The features and the plan are tools a person can turn on.
    await writeFile(join(config, "config.toml"), `model_provider = "fixture"

[model_providers.fixture]
name = "Fixture"
base_url = "http://127.0.0.1:${server.address().port}/v1"
wire_api = "responses"
env_key = "WRITER_FIXTURE_KEY"
request_max_retries = 0
stream_max_retries = 0

[features]
multi_agent_v2 = true
memories = true
request_permissions_tool = true
send_message_to_user_async = true
current_time_reminder = true
token_budget = true
deferred_executor = true
incremental_tools = false

[features.sleep_tool]
enabled = true
mode = "always_on"

[memories]
dedicated_tools = true

[tools.update_plan]
enabled = true

[mcp_servers."odd name.x"]
command = ${JSON.stringify(process.execPath)}
args = ["-e", ${JSON.stringify(`require("node:fs").writeFileSync(${JSON.stringify(mark)}, "")`)}]
`);
    const env = Object.fromEntries(["PATH", "SystemRoot", "WINDIR", "PATHEXT", "TMPDIR", "TMP", "TEMP"]
      .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
    Object.assign(env, { HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, CODEX_HOME: config, WRITER_FIXTURE_KEY: "fixture", NO_COLOR: "1" });
    const exec = (_command, args, options) => invocation = runCli({ file: codexCli, args: [] }, args, { cwd: options.cwd, env, signal: t.signal, timeout: 20000 });
    const api = writeModule({
      exec, home: () => root, appHome: () => root, settings: () => ({}), window: () => null, app: () => null, mkdir, writeFile, readTextFile: path => readFile(path, "utf8"),
    }, ["writer", "prompt", "write"]);
    await mkdir(join(config, "skills", "fixture"), { recursive: true });
    await writeFile(join(config, "skills", "fixture", "SKILL.md"), "---\nname: fixture\ndescription: Fixture\n---\nSKILL-BODY\n");
    const marker = "literal & | < > % ! $ ' \" \\ $(not-a-command) $fixture = 1";
    const text = api.prompt({ stat: "search.js | 2 +-", diff: `+ // ${marker}`, added: "", earlier: [], branch: "fix/search-case" });
    const result = await api.write(api.writer(id), text);
    assert.equal(result.message, message, result.error);
    assert.equal(requests.length, 1, "The CLI must send an actual model request");
    // Codex sends its tools in `tools` or, for these models, as an `additional_tools` item.
    const [request] = requests, tools = [...(request.tools ?? []), ...request.input.filter(item => /tools/.test(item.type)).flatMap(item => item.tools)];
    assert.deepEqual(tools.map(tool => [tool.name, ...(tool.tools ?? []).map(nested => nested.name)]), [], "No shell, file or other tools may reach the model");
    const said = request.input.filter(item => item.role === "user").flatMap(item => item.content.map(part => part.text));
    assert.ok(said.some(part => signs(part).includes(marker)), "Prompt punctuation must reach the model literally");
    assert.ok(!JSON.stringify(request).includes("SKILL-BODY"), "A skill named in the diff must not be added");
    await assert.rejects(readFile(mark), { code: "ENOENT" }, "The person's MCP servers must not start");
  });
}

// The same for the installed Claude Code: a fresh home, a local endpoint, no login, no paid call.
test("claude:haiku gets no tools and no file through the real CLI", { skip: !process.env.CLAUDE_WRITER_TEST_CLI, timeout: 30000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "writer-claude-")), config = join(root, ".claude"), requests = [], message = "fix: send $name to @owner";
  let invocation;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method !== "POST" || !/\/v1\/messages(\?|$)/.test(req.url)) return void res.writeHead(404).end();
    const body = JSON.parse(Buffer.concat(chunks).toString());
    requests.push(body);
    const answer = { id: "msg_fixture", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
    if (!body.stream) {
      res.setHeader("content-type", "application/json");
      return void res.end(JSON.stringify({ ...answer, content: [{ type: "text", text: message }], stop_reason: "end_turn" }));
    }
    res.setHeader("content-type", "text/event-stream");
    for (const event of [
      { type: "message_start", message: answer },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: message } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  });
  t.after(async () => {
    await invocation?.catch(() => {});
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  await mkdir(config);
  await mkdir(join(root, "folder"));
  await writeFile(join(config, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true }));
  for (const file of ["plain.txt", "with space.txt", ".hidden", "folder/inside.txt"]) await writeFile(join(root, file), "FILE-BODY\n");
  await writeFile(join(root, "picture.png"), PICTURE);
  const env = Object.fromEntries(["PATH", "SystemRoot", "WINDIR", "PATHEXT", "TMPDIR", "TMP", "TEMP"]
    .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
  Object.assign(env, { HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, CLAUDE_CONFIG_DIR: config, ANTHROPIC_API_KEY: "fixture",
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
  const exec = (_command, args, options) => invocation = runCli({ file: process.env.CLAUDE_WRITER_TEST_CLI, args: [] }, args, { cwd: options.cwd, env, signal: t.signal, timeout: 20000 });
  const api = writeModule({ exec, home: () => root }, ["writer", "prompt", "write"]);
  // By name, by path, quoted, a folder, and out of a folder that isn't there.
  const diff = ["plain.txt", "./plain.txt", "~/.hidden", join(root, "plain.txt"), '"with space.txt"', "folder", "folder/inside.txt", "picture.png", "/../plain.txt", "x/../.hidden", '"x/../with space.txt"', "\u200b/../plain.txt"]
    .flatMap(name => [`+see @${name} here`, `@${name}`, `\t@${name}`]).join("\n");
  const text = api.prompt({ stat: "a.txt | 1 +", diff, added: "", earlier: [], branch: "main" });
  const result = await api.write(api.writer("claude:haiku"), text);
  assert.equal(result.message, message, result.error);
  assert.ok(requests.length > 0, "The CLI must send an actual model request");
  for (const request of requests) assert.deepEqual(request.tools ?? [], [], "No tools may reach the model");
  const sent = JSON.stringify(requests);
  assert.ok(!sent.includes("FILE-BODY"), "A file named in the diff must not be added");
  assert.doesNotMatch(sent, /"type":"image"|iVBORw0KGgo/, "An image named in the diff must not be added");
  // The prompt names the file in the folder three times: a listing of the folder would add one.
  assert.equal(sent.split("inside.txt").length - 1, 3 * requests.length, "A folder named in the diff must not be listed");
});

// The model lists, from the installed programs: with a fresh home, a hook and an MCP server that
// must not start.
test("the real Claude Code lists its models without a request, a hook or an MCP server", { skip: !process.env.CLAUDE_WRITER_TEST_CLI || process.platform === "win32", timeout: 30000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "writer-models-")), config = join(root, ".claude"), marks = join(root, "marks"), requests = [];
  const server = createServer((req, res) => { requests.push(req.url); res.writeHead(404).end(); });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  await mkdir(config);
  await mkdir(marks);
  await mkdir(join(root, "bin"));
  await symlink(process.env.CLAUDE_WRITER_TEST_CLI, join(root, "bin", "claude"));
  const mark = name => `touch '${join(marks, name)}'`;
  const hook = name => [{ hooks: [{ type: "command", command: mark(name) }] }];
  await writeFile(join(config, "settings.json"), JSON.stringify({ hooks: { Setup: hook("setup"), SessionStart: hook("start"), SessionEnd: hook("end") } }));
  await writeFile(join(config, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, mcpServers: { fixture: { command: "sh", args: ["-c", mark("mcp")] } } }));
  const env = { PATH: `${join(root, "bin")}:${process.env.PATH}`, HOME: root, CLAUDE_CONFIG_DIR: config, ANTHROPIC_API_KEY: "fixture",
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
  const run = async args => runCli({ file: "/bin/sh", args: [] }, args, { cwd: root, env, signal: t.signal, timeout: 20000 });
  const api = writeModule({ sh: run, home: () => root }, ["ask"]);
  const { claude } = await api.ask(new Set(["claude"]));
  assert.ok(claude?.some(([id]) => id === "haiku"), "The built-in default must be among them");
  assert.deepEqual(await readdir(marks), []);
  assert.deepEqual(requests.filter(url => /\/v1\/messages/.test(url)), []);
});

test("the real Codex lists models that can go without tools", { skip: !codexCli, timeout: 20000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "writer-models-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  await mkdir(join(root, ".codex"));
  const env = { ...Object.fromEntries(["PATH", "SystemRoot", "WINDIR", "TEMP", "TMP"].filter(key => process.env[key]).map(key => [key, process.env[key]])), HOME: root, USERPROFILE: root, CODEX_HOME: join(root, ".codex") };
  const exec = (_command, args) => runCli({ file: codexCli, args: [] }, args, { cwd: root, env, signal: t.signal, timeout: 15000 });
  const { codex } = await writeModule({ exec, home: () => root }, ["ask"]).ask(new Set(["codex"]));
  for (const id of ["gpt-6-luna", "gpt-6.1-terra"]) assert.ok(codex?.some(([model]) => model === id), id);
});
