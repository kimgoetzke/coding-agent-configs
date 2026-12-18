import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { clear } from "./url-allowlist.ts";

type ExtractedResult = {
  url: string;
  title: string | null;
  content: string;
  contentTokensApprox: number;
  truncated: boolean;
  statusCode?: number;
  source: "html" | "text" | "github-api" | "github-clone" | "browser-html";
  rawHtml?: string;
};

type TestState = {
  config: Record<string, unknown>;
  extractResult: ExtractedResult;
  extractCalls: Array<{ url: string; maxTokens: number; query: string | undefined }>;
  browserResult: ExtractedResult | null;
  browserCalls: Array<{ url: string; maxTokens: number; query: string | undefined }>;
  likelyJSRendered: boolean;
  parseGitHubResult: unknown;
  githubResult: ExtractedResult | null;
  githubCalls: Array<{ descriptor: unknown; maxTokens: number }>;
  prewarmCalls: number;
  closeCalls: number;
  resolvedCheapModel: { provider: string; id: string } | null;
  resolveCheapModelCalls: number;
  summaryText: string | null;
  summarizeCalls: Array<{ resolved: unknown; content: string; query: string }>;
  searchError: Error | null;
};

function makeExtractedResult(overrides: Partial<ExtractedResult> = {}): ExtractedResult {
  return {
    url: "https://example.com/page",
    title: "Example Page",
    content: "Extracted page content",
    contentTokensApprox: 5,
    truncated: false,
    source: "html",
    ...overrides,
  };
}

function resetState(overrides: Partial<TestState> = {}): TestState {
  const state: TestState = {
    config: {},
    extractResult: makeExtractedResult(),
    extractCalls: [],
    browserResult: null,
    browserCalls: [],
    likelyJSRendered: false,
    parseGitHubResult: null,
    githubResult: null,
    githubCalls: [],
    prewarmCalls: 0,
    closeCalls: 0,
    resolvedCheapModel: null,
    resolveCheapModelCalls: 0,
    summaryText: null,
    summarizeCalls: [],
    searchError: null,
    ...overrides,
  };
  (globalThis as typeof globalThis & { __WEB_TOOLS_TEST_STATE?: TestState }).__WEB_TOOLS_TEST_STATE =
    state;
  return state;
}

const stubSources = new Map<string, string>([
  [
    "web-tools-test:@earendil-works/pi-tui",
    `
      export class Container {
        children = [];
        addChild(child) { this.children.push(child); }
      }
      export class Spacer {
        constructor(size) { this.size = size; }
      }
      export class Text {
        constructor(text, x = 0, y = 0) {
          this.text = text;
          this.x = x;
          this.y = y;
        }
      }
    `,
  ],
  [
    "web-tools-test:@sinclair/typebox",
    `
      export const Type = {
        Object(properties, options = {}) { return { type: "object", properties, ...options }; },
        String(options = {}) { return { type: "string", ...options }; },
        Number(options = {}) { return { type: "number", ...options }; },
        Optional(schema) { return { ...schema, optional: true }; },
        Union(anyOf, options = {}) { return { anyOf, ...options }; },
        Literal(value, options = {}) { return { const: value, type: typeof value, ...options }; },
      };
    `,
  ],
  [
    "web-tools-test:./browser-fetcher.js",
    `
      function state() { return globalThis.__WEB_TOOLS_TEST_STATE; }
      export async function closeBrowserSession() { state().closeCalls += 1; }
      export function prewarmBrowserSession() { state().prewarmCalls += 1; }
      export async function fetchWithBrowser(url, maxTokens, _signal, query) {
        state().browserCalls.push({ url, maxTokens, query });
        return state().browserResult ?? state().extractResult;
      }
    `,
  ],
  [
    "web-tools-test:./concurrency.js",
    `
      export class ConcurrencyLimiter {
        constructor(maxConcurrent) { this.maxConcurrent = maxConcurrent; }
        async run(operation) { return await operation(); }
      }
    `,
  ],
  [
    "web-tools-test:./config.js",
    `
      function state() { return globalThis.__WEB_TOOLS_TEST_STATE; }
      export function loadConfig() { return { config: state().config }; }
    `,
  ],
  [
    "web-tools-test:./content-extractor.js",
    `
      function state() { return globalThis.__WEB_TOOLS_TEST_STATE; }
      export const DEFAULT_MAX_TOKENS = 8000;
      export const MAX_TOKENS_CAP = 16000;
      export function isLikelyJSRendered() { return state().likelyJSRendered; }
      export async function extractContent(url, maxTokens, _signal, query) {
        state().extractCalls.push({ url, maxTokens, query });
        return { ...state().extractResult, url };
      }
    `,
  ],
  [
    "web-tools-test:./github-router.js",
    `
      function state() { return globalThis.__WEB_TOOLS_TEST_STATE; }
      export function clearCloneCache() {}
      export function parseGitHubUrl() { return state().parseGitHubResult; }
      export async function fetchGitHubContent(descriptor, maxTokens) {
        state().githubCalls.push({ descriptor, maxTokens });
        return state().githubResult ?? state().extractResult;
      }
    `,
  ],
  [
    "web-tools-test:./rendering.js",
    `
      export function truncateBody(body, maxLength) {
        return body.length > maxLength ? body.slice(0, maxLength) : body;
      }
    `,
  ],
  [
    "web-tools-test:./search-providers.js",
    `
      function state() { return globalThis.__WEB_TOOLS_TEST_STATE; }
      export async function search(query, maxResults) {
        if (state().searchError) throw state().searchError;
        return {
          results: [{ url: "https://search.example/result", title: "Result", snippet: "Release notes" }],
          provider: "mock",
          searchUrl: "https://search.example/?q=" + encodeURIComponent(query),
          attempts: [{ name: "mock", outcome: "success", resultCount: maxResults }],
        };
      }
    `,
  ],
  [
    "web-tools-test:./cheap-model.js",
    `
      function state() { return globalThis.__WEB_TOOLS_TEST_STATE; }
      export async function resolveCheapModel() {
        state().resolveCheapModelCalls += 1;
        return state().resolvedCheapModel;
      }
      export async function summarizeContent(resolved, content, query) {
        state().summarizeCalls.push({ resolved, content, query });
        return state().summaryText;
      }
    `,
  ],
]);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "./url-allowlist.js") {
      return { shortCircuit: true, url: new URL("./url-allowlist.ts", import.meta.url).href };
    }
    if (specifier === "@earendil-works/pi-tui") {
      return { shortCircuit: true, url: "web-tools-test:@earendil-works/pi-tui" };
    }
    if (specifier === "@sinclair/typebox") {
      return { shortCircuit: true, url: "web-tools-test:@sinclair/typebox" };
    }
    if (stubSources.has(`web-tools-test:${specifier}`)) {
      return { shortCircuit: true, url: `web-tools-test:${specifier}` };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    const source = stubSources.get(url);
    if (source !== undefined) {
      return { format: "module", shortCircuit: true, source };
    }
    return nextLoad(url, context);
  },
});

const { default: registerWebTools } = await import(new URL("./web-tools.ts", import.meta.url).href);

type RegisteredTool = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (
    toolCallId: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: ((update: { content: Array<{ type: string; text: string }> }) => void) | undefined,
    ctx: Record<string, unknown>,
  ) => Promise<{ content: Array<{ type: string; text: string }>; details?: Record<string, unknown> }>;
};

function createPiHarness() {
  const tools = new Map<string, RegisteredTool>();
  const handlers = new Map<string, Array<(event: Record<string, unknown>) => unknown>>();

  return {
    registerTool(tool: RegisteredTool) {
      tools.set(tool.name, tool);
    },
    on(name: string, handler: (event: Record<string, unknown>) => unknown) {
      const existing = handlers.get(name) ?? [];
      existing.push(handler);
      handlers.set(name, existing);
    },
    getTool(name: string): RegisteredTool {
      const tool = tools.get(name);
      assert.ok(tool, `tool ${name} should be registered`);
      return tool;
    },
    async emit(name: string, event: Record<string, unknown>) {
      for (const handler of handlers.get(name) ?? []) {
        await handler(event);
      }
    },
    get toolNames(): string[] {
      return [...tools.keys()].sort();
    },
  };
}

function makeContext() {
  return {
    model: { provider: "openai", id: "gpt-5" },
    modelRegistry: {},
  };
}

test.beforeEach(() => {
  clear();
  resetState();
});

test("web-tools registers fetch_content with the public mode parameter", () => {
  const pi = createPiHarness();
  registerWebTools(pi as never);

  assert.deepEqual(pi.toolNames, ["fetch_content", "web_search"]);

  const fetchContent = pi.getTool("fetch_content");
  assert.match(fetchContent.description, /verbatim extracted content or a cheap-model summary/);
  assert.match(fetchContent.description, /GitHub\/code URLs default to verbatim/);

  const parameters = fetchContent.parameters as { properties: Record<string, { anyOf?: Array<{ const: string }> }> };
  assert.ok(parameters.properties.mode, "mode parameter should be registered");
  assert.deepEqual(
    parameters.properties.mode.anyOf?.map((entry) => entry.const),
    ["auto", "verbatim", "summary"],
  );
});

test("custom runs preserve URL permissions and the user query without prewarming the browser", async () => {
  const state = resetState();
  const pi = createPiHarness();
  registerWebTools(pi as never);
  const fetch = (url: string) =>
    pi.getTool("fetch_content").execute("fetch", { url, mode: "summary" }, undefined, undefined, makeContext());

  const userUrl = "https://user.example/article";
  const workerUrl = "https://worker.example/private";
  const prompt = `Read ${userUrl}`;
  await pi.emit("before_agent_start", { messageType: "user", prompt: `${prompt}\n\nSent · 14:00` });
  await pi.emit("before_agent_start", {
    messageType: "custom",
    message: { customType: "herdr-worker-event", display: false, content: `Question: read ${workerUrl}?` },
  });

  await assert.rejects(fetch(workerUrl), /fetch_content blocked/);
  assert.equal((await fetch(userUrl)).details?.queryFilter, prompt);
  assert.equal(state.prewarmCalls, 1);

  const nextPrompt = `Now read ${workerUrl}`;
  await pi.emit("before_agent_start", { messageType: "user", prompt: nextPrompt });
  assert.equal((await fetch(workerUrl)).details?.queryFilter, nextPrompt);
  assert.equal(state.prewarmCalls, 2);
});

test("a custom run in a fresh session cannot reuse the previous session's query or approvals", async () => {
  const pi = createPiHarness();
  registerWebTools(pi as never);
  const url = "https://search.example/result";
  const fetch = (query?: string) =>
    pi.getTool("fetch_content").execute("fetch", { url, query, mode: "summary" }, undefined, undefined, makeContext());

  await pi.emit("before_agent_start", { messageType: "user", prompt: `Review ${url}` });
  await pi.emit("session_start", { reason: "new" });
  await pi.emit("before_agent_start", {
    messageType: "custom",
    message: { customType: "notification", display: true, content: url },
  });

  await assert.rejects(fetch(), /fetch_content blocked/);
  await pi.getTool("web_search").execute("search", { query: "release notes" }, undefined, undefined, makeContext());
  assert.equal((await fetch()).details?.queryFilter, null);
  assert.equal((await fetch("specific topic")).details?.queryFilter, "specific topic");
});

test("fetch_content auto mode returns verbatim content for docs-like URLs without resolving a summary model", async () => {
  const url = "https://docs.example.com/docs/getting-started";
  const state = resetState({
    extractResult: makeExtractedResult({ url, content: "Verbatim docs content" }),
    resolvedCheapModel: { provider: "mock", id: "mini" },
    summaryText: "Summary that should not be used",
  });

  const pi = createPiHarness();
  registerWebTools(pi as never);
  await pi.emit("before_agent_start", { messageType: "user", prompt: `Fetch ${url}` });

  const result = await pi.getTool("fetch_content").execute(
    "tool-call-1",
    { url },
    undefined,
    undefined,
    makeContext(),
  );

  assert.equal(result.content[0]?.text, "Verbatim docs content");
  assert.equal(result.details?.responseMode, "verbatim");
  assert.equal(result.details?.queryFilter, null);
  assert.match(String(result.details?.modeReason), /built-in subdomain docs/);
  assert.equal(result.details?.cheapModel, "n/a - verbatim mode");
  assert.equal(state.resolveCheapModelCalls, 0);
  assert.equal(state.summarizeCalls.length, 0);
  assert.deepEqual(state.extractCalls, [{ url, maxTokens: 16000, query: undefined }]);
});

test("fetch_content auto mode returns verbatim GitHub content without resolving a summary model", async () => {
  const url = "https://github.com/example/repo";
  const descriptor = { owner: "example", repo: "repo", type: "root" };
  const state = resetState({
    parseGitHubResult: descriptor,
    githubResult: makeExtractedResult({
      url,
      content: "# File Tree\n\nREADME.md\n\n# README\n\nRepo readme",
      source: "github-api",
    }),
    resolvedCheapModel: { provider: "mock", id: "mini" },
    summaryText: "Summary that should not be used",
  });

  const pi = createPiHarness();
  registerWebTools(pi as never);
  await pi.emit("before_agent_start", { messageType: "user", prompt: `Fetch ${url}` });

  const result = await pi.getTool("fetch_content").execute(
    "tool-call-github-auto",
    { url },
    undefined,
    undefined,
    makeContext(),
  );

  assert.match(result.content[0]?.text ?? "", /# File Tree/);
  assert.equal(result.details?.responseMode, "verbatim");
  assert.equal(result.details?.cheapModel, "n/a - verbatim mode");
  assert.deepEqual(state.githubCalls, [{ descriptor, maxTokens: 16000 }]);
  assert.equal(state.resolveCheapModelCalls, 0);
  assert.equal(state.summarizeCalls.length, 0);
});

test("fetch_content explicit summary mode returns cheap-model output for GitHub content", async () => {
  const url = "https://github.com/example/repo";
  const descriptor = { owner: "example", repo: "repo", type: "root" };
  const state = resetState({
    parseGitHubResult: descriptor,
    githubResult: makeExtractedResult({ url, content: "GitHub README content", source: "github-api" }),
    resolvedCheapModel: { provider: "mock", id: "mini" },
    summaryText: "GitHub repo summary",
  });

  const pi = createPiHarness();
  registerWebTools(pi as never);
  await pi.emit("before_agent_start", { messageType: "user", prompt: `Summarise ${url}` });

  const result = await pi.getTool("fetch_content").execute(
    "tool-call-github-summary",
    { url, mode: "summary" },
    undefined,
    undefined,
    makeContext(),
  );

  assert.equal(result.content[0]?.text, "GitHub repo summary");
  assert.equal(result.details?.responseMode, "summary");
  assert.equal(result.details?.requestedMode, "summary");
  assert.equal(result.details?.cheapModel, "mock/mini (active)");
  assert.deepEqual(state.summarizeCalls, [
    {
      resolved: { provider: "mock", id: "mini" },
      content: "GitHub README content",
      query: `Summarise ${url}`,
    },
  ]);
});

test("fetch_content summary mode returns cheap-model output through the registered tool", async () => {
  const url = "https://example.com/blog/post";
  const prompt = `Summarise ${url} for deployment changes`;
  const state = resetState({
    extractResult: makeExtractedResult({ url, content: "Long extracted article" }),
    resolvedCheapModel: { provider: "mock", id: "mini" },
    summaryText: "Summarised deployment changes",
  });

  const pi = createPiHarness();
  registerWebTools(pi as never);
  await pi.emit("before_agent_start", { messageType: "user", prompt });

  const result = await pi.getTool("fetch_content").execute(
    "tool-call-2",
    { url, mode: "summary" },
    undefined,
    undefined,
    makeContext(),
  );

  assert.equal(result.content[0]?.text, "Summarised deployment changes");
  assert.equal(result.details?.responseMode, "summary");
  assert.equal(result.details?.requestedMode, "summary");
  assert.equal(result.details?.queryFilter, prompt);
  assert.equal(result.details?.queryFilterSource, "prompt");
  assert.equal(result.details?.cheapModel, "mock/mini (active)");
  assert.equal(state.resolveCheapModelCalls, 1);
  assert.deepEqual(state.extractCalls, [{ url, maxTokens: 8000, query: undefined }]);
  assert.deepEqual(state.summarizeCalls, [
    {
      resolved: { provider: "mock", id: "mini" },
      content: "Long extracted article",
      query: prompt,
    },
  ]);
});

test("fetch_content summary mode falls back to verbatim extracted content when no cheap model is available", async () => {
  const url = "https://example.com/reference/page";
  const prompt = `Check ${url} for config keys`;
  const state = resetState({
    extractResult: makeExtractedResult({ url, content: "Filtered extracted reference text" }),
    resolvedCheapModel: null,
    summaryText: null,
  });

  const pi = createPiHarness();
  registerWebTools(pi as never);
  await pi.emit("before_agent_start", { messageType: "user", prompt });

  const result = await pi.getTool("fetch_content").execute(
    "tool-call-3",
    { url, mode: "summary" },
    undefined,
    undefined,
    makeContext(),
  );

  assert.equal(result.content[0]?.text, "Filtered extracted reference text");
  assert.equal(result.details?.responseMode, "verbatim");
  assert.equal(result.details?.requestedMode, "summary");
  assert.equal(result.details?.queryFilter, prompt);
  assert.equal(result.details?.queryFilterSource, "prompt");
  assert.equal(result.details?.cheapModel, "n/a - verbatim mode");
  assert.equal(state.resolveCheapModelCalls, 1);
  assert.deepEqual(state.extractCalls, [{ url, maxTokens: 8000, query: prompt }]);
  assert.deepEqual(state.summarizeCalls, []);
});

test("fetch_content reports progress through extraction, browser fallback, and summarisation", async () => {
  const url = "https://example.com/app";
  resetState({
    extractResult: makeExtractedResult({ url, content: "Static shell", rawHtml: "<main></main>" }),
    browserResult: makeExtractedResult({ url, content: "Browser-rendered content", source: "browser-html" }),
    likelyJSRendered: true,
    resolvedCheapModel: { provider: "mock", id: "mini" },
    summaryText: "Rendered summary",
  });

  const pi = createPiHarness();
  registerWebTools(pi as never);
  await pi.emit("before_agent_start", { messageType: "user", prompt: `Summarise ${url}` });

  const updates: string[] = [];
  const result = await pi.getTool("fetch_content").execute(
    "tool-call-progress",
    { url, mode: "summary" },
    undefined,
    (update) => updates.push(update.content[0]?.text ?? ""),
    makeContext(),
  );

  assert.equal(result.content[0]?.text, "Rendered summary");
  assert.deepEqual(updates, [
    "fetch_content: checking URL approval",
    "fetch_content: approved; mode summary",
    "fetch_content: extracting page content",
    "fetch_content: retrying with browser rendering",
    "fetch_content: summarising extracted content",
  ]);
});

test("fetch_content rejects blocked URLs instead of returning an isError payload", async () => {
  const pi = createPiHarness();
  registerWebTools(pi as never);

  await assert.rejects(
    () => pi.getTool("fetch_content").execute(
      "tool-call-blocked",
      { url: "https://blocked.example/page" },
      undefined,
      undefined,
      makeContext(),
    ),
    /fetch_content blocked: "https:\/\/blocked\.example\/page" is not in the approved URL list/,
  );
});

test("web_search rejects provider failures instead of returning an isError payload", async () => {
  resetState({ searchError: new Error("search backend down") });
  const pi = createPiHarness();
  registerWebTools(pi as never);

  await assert.rejects(
    () => pi.getTool("web_search").execute(
      "tool-call-search",
      { query: "pi docs" },
      undefined,
      undefined,
      makeContext(),
    ),
    /web_search failed: search backend down/,
  );
});
