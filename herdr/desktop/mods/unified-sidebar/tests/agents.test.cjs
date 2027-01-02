// Modified from Better Sidebar 3.10.0 (see NOTICE).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const runtime = path.join(__dirname, "..");

function harness(view) {
  const live = { agents: [], spaces: [], shared: {}, commands: [], root: null, terminals: [] };
  const stored = {};
  const overlays = [],
    order = [],
    commands = [];
  function element() {
    const node = { nodes: [], handlers: {} };
    const proxy = new Proxy(node, {
      get(target, key) {
        if (key in target) return target[key];
        if (key === "child") return (c) => (target.nodes.push(c), proxy);
        if (key === "children") return (c) => (target.nodes.push(...c), proxy);
        if (key === "when") return (c, build) => (c && build(proxy), proxy);
        return (...args) => {
          if (key === "id") target.id = args[0];
          if (key === "bg") target.bg = args[0];
          if (key === "on_click") target.handlers.click = args[0];
          return proxy;
        };
      },
    });
    return proxy;
  }
  const colors = new Proxy({}, { get: (_t, k) => String(k) });
  const context = {
    Date,
    JSON,
    Map,
    Set,
    Math,
    console,
    div: element,
    svg: element,
    image: element,
    v_flex: element,
    h_flex: element,
    Popover: { new: element },
    agents: () => live.agents,
    terminals: () => live.terminals,
    panes: () => [],
    focused: () => null,
    spaces: () => live.spaces,
    run: (name, args) => commands.push({ name, args }),
    theme: () => colors,
    shared: (key) => live.shared[key],
    setShared: (key, value) => {
      live.shared[key] = value;
    },
    setAgentOrder: (list) => {
      order.length = 0;
      order.push(...list);
    },
    openOverlay: (spec) => overlays.push(spec),
    closeOverlay() {},
    props: () => ({ view }),
    window: () => ({ platform: "macos" }),
    layout: () => live.root ?? { id: "sidebar", size: { px: 268 } },
    updates: () => ({ app: { ready: live.updateReady } }),
    nextCommand: () => new Promise((resolve) => live.commands.push(resolve)),
    localStorage: {
      getItem: (key) => stored[key] ?? null,
      setItem: (key, value) => {
        stored[key] = String(value);
      },
      removeItem: (key) => {
        delete stored[key];
      },
    },
    appHome: () => "/app",
    readTextFile: async (file) => live.files?.[file] ?? null,
  };
  vm.createContext(context);
  return { live, stored, overlays, order, commands, context };
}

function read(file) {
  return fs
    .readFileSync(path.join(runtime, file), "utf8")
    .replace(/^import\s+[\s\S]*?;\n/gm, "")
    .replaceAll("export ", "");
}

function load(h, file, name) {
  if (!h.kitLoaded) {
    vm.runInContext(read("settings.js") + read("defaults.js") + read("views/find-node.js") + read("views/ide.js") + read("views/ui.js"), h.context);
    h.kitLoaded = true;
  }
  const source = read(file);
  vm.runInContext(
    `${source}\nglobalThis.${name} = ${name}; globalThis.namePrefix = typeof namePrefix === "function" ? namePrefix : undefined;`,
    h.context,
  );
  return new h.context[name]();
}

const find = (node, id) =>
  node?.id === id ? node : node?.nodes?.map((n) => find(n, id)).find(Boolean);
const strings = (node) =>
  typeof node === "string" ? node : (node?.nodes ?? []).map(strings).join(" ");
const cx = { timer: { every() {} }, notify() {}, stop_propagation() {}, focus_handle: () => ({}), spawn() {} };

function agents(sort) {
  const h = harness("agents");
  const mod = load(h, "views/agents.js", "Agents");
  mod.init({}, cx);
  h.live.shared["agents.sort"] = sort;
  const tab = (id, name) => ({ id, name });
  h.live.spaces = [
    { id: "shop", name: "shop", tabs: [tab("a", "Work"), tab("f", "INS-7 fix")] },
    { id: "wt", name: "PR-6", tabs: [tab("b", "Review")] },
    { id: "plat", name: "PLAT-2", tabs: [tab("c", "Work")] },
    { id: "notes", name: "herdr-mods", tabs: [tab("d", "Notes")] },
    { id: "wt2", name: "PR-9", tabs: [tab("e", "INS-1")] },
  ];
  const agent = (address, space, space_name, tabId, status = "idle") => ({
    address,
    space,
    space_name,
    tab: tabId,
    status,
    pane: `p-${address}`,
    seq: 1,
  });
  h.live.agents = [
    agent("t1", "shop", "shop", "a", "blocked"),
    agent("t2", "wt", "PR-6", "b"),
    agent("t3", "plat", "PLAT-2", "c"),
    agent("t4", "notes", "herdr-mods", "d"),
    agent("t5", "wt2", "PR-9", "e"),
    agent("t6", "shop", "shop", "f"),
  ];
  h.live.shared["unified-sidebar.space-parents"] = {
    shop: { key: "repo1", label: "shop" },
    wt: { key: "repo1", label: "shop" },
    wt2: { key: "repo1", label: "shop" },
    plat: { key: "repo2", label: "platform" },
  };
  return { h, mod };
}

// Headers and agents in the order drawn.
const rows = (tree) => find(tree, "ag-list").nodes.flatMap((card) => card.nodes.map((n) => n.id));

test("name prefixes are ticket-like, in either case when numbered", () => {
  const h = harness("agents");
  load(h, "views/agents.js", "Agents");
  const prefix = h.context.namePrefix;
  assert.equal(prefix("PR-12"), "PR");
  assert.equal(prefix("pr-12"), "PR");
  assert.equal(prefix("INS-4 fix login"), "INS");
  assert.equal(prefix("PLAT-work"), "PLAT");
  assert.equal(prefix("feature/INS-4-login"), "INS");
  assert.equal(prefix("herdr-mods"), null);
  assert.equal(prefix("Fix PR-12"), null);
  assert.equal(prefix(null, undefined), null);
  assert.equal(prefix("herdr-mods", "INS-9"), "INS", "the tab name counts too");
  assert.equal(prefix("PR-1", "INS-9"), "PR", "the space name wins");
});

test("group by main space gathers worktrees under their main space", () => {
  const { h, mod } = agents("parent");
  const list = rows(mod.render(cx));
  assert.deepEqual(list, [
    "repo-repo1",
    "ag-t1",
    "ag-t2",
    "ag-t5",
    "ag-t6",
    "repo-repo2",
    "ag-t3",
    "sp-notes",
    "ag-t4",
  ]);
  assert.deepEqual(
    [...h.order],
    ["t1", "t2", "t5", "t6", "t3", "t4"],
    "next-agent keys follow what is drawn",
  );
  const tree = mod.render(cx);
  assert.match(strings(find(tree, "repo-repo1")), /shop/);
  assert.match(strings(find(tree, "ag-t2")), /PR-6/, "the row names its worktree");
});

test("group by prefix reads the space and tab names, with the rest last", () => {
  const { h, mod } = agents("prefix");
  const tree = mod.render(cx);
  assert.deepEqual(rows(tree), [
    "prefix-INS",
    "ag-t6",
    "prefix-PLAT",
    "ag-t3",
    "prefix-PR",
    "ag-t2",
    "ag-t5",
    "prefix-none",
    "ag-t1",
    "ag-t4",
  ]);
  assert.deepEqual([...h.order], ["t6", "t3", "t2", "t5", "t1", "t4"]);
  assert.match(strings(find(tree, "prefix-PR")), /PR-/);
  assert.match(strings(find(tree, "prefix-none")), /No prefix/);
});

test("priority and group by space keep working, and pinned agents stay on top", () => {
  const { mod, h } = agents("priority");
  assert.equal(rows(mod.render(cx))[0], "sec-4");
  h.live.shared["agents.sort"] = "grouped";
  h.live.agents.find((a) => a.address === "t5").pinned = true;
  assert.deepEqual(rows(mod.render(cx)).slice(0, 4), ["pinned", "ag-t5", "sp-shop", "ag-t1"]);
  h.live.shared["agents.sort"] = "prefix";
  assert.deepEqual(rows(mod.render(cx)).slice(0, 2), ["pinned", "ag-t5"]);
});

test("by space, then priority keeps the spaces' order and sections each space's agents by state", () => {
  const { h, mod } = agents("space-priority");
  const set = (address, values) => Object.assign(h.live.agents.find((a) => a.address === address), values);
  set("t1", { status: "idle" });
  set("t6", { status: "blocked", program: { name: "Claude Code" } });
  set("t3", { status: "blocked" });
  set("t5", { pinned: true, status: "working" });
  h.live.agents.push({ ...h.live.agents[0], address: "t7", pane: "p-t7", status: "working" });
  const tree = mod.render(cx);
  assert.deepEqual(rows(tree), [
    "pinned",
    "ag-t5",
    "sp-shop",
    "sp-shop-sec-4",
    "ag-t6",
    "sp-shop-sec-2",
    "ag-t7",
    "sp-shop-sec-1",
    "ag-t1",
    "sp-wt",
    "sp-wt-sec-1",
    "ag-t2",
    "sp-plat",
    "sp-plat-sec-4",
    "ag-t3",
    "sp-notes",
    "sp-notes-sec-1",
    "ag-t4",
  ]);
  assert.deepEqual([...h.order], ["t5", "t6", "t7", "t1", "t2", "t3", "t4"], "next-agent keys follow what is drawn");
  assert.match(strings(find(tree, "sp-shop-sec-4")), /Needs you.*1/);
  assert.match(strings(find(tree, "ag-t6")), /Claude Code/, "a row names its program, not its heading's space");
  assert.doesNotMatch(strings(find(tree, "ag-t6")), /shop/);
  assert.match(strings(find(tree, "ag-t5")), /PR-9/, "a pinned row still names its space");
  mod.toggleFold("sp-shop", cx);
  const folded = rows(mod.render(cx));
  assert.ok(folded.includes("sp-shop"));
  assert.ok(!folded.some((id) => id.startsWith("sp-shop-sec") || id === "ag-t6"), "folding hides the sections too");
});

test("by space, then priority counts a sub-agent's urgency as its parent's", () => {
  const { h, mod } = agents("space-priority");
  h.live.agents.forEach((a) => (a.status = "idle"));
  h.live.terminals = [
    { address: "t6", state: "live" },
    { address: "kid", parent: "t6", state: "live", status: "blocked" },
  ];
  assert.deepEqual(rows(mod.render(cx)).slice(0, 5), ["sp-shop", "sp-shop-sec-4", "ag-t6", "sub-kid", "sp-shop-sec-1"]);
});

test("a space's heading wears the icon and color it has in Spaces; other headings have none", () => {
  const { h, mod } = agents("space-priority");
  h.live.shared["space.colors"] = { shop: "ansi5", plat: "#123456" };
  h.live.agents.find((a) => a.address === "t5").pinned = true;
  const fills = (node) => [...(typeof node?.bg === "string" ? [node.bg] : []), ...(node?.nodes ?? []).flatMap(fills)];
  for (const sort of ["space-priority", "grouped"]) {
    h.live.shared["agents.sort"] = sort;
    const tree = mod.render(cx);
    assert.deepEqual(fills(find(tree, "sp-shop")), ["#8b7cf6"], sort);
    assert.deepEqual(fills(find(tree, "sp-plat")), ["#123456"], sort);
    assert.deepEqual(fills(find(tree, "sp-notes")), ["#22a99a"], "no stored color");
    assert.match(strings(find(tree, "sp-shop")), /S shop/);
    assert.deepEqual(fills(find(tree, "pinned")), []);
  }
  h.live.shared["agents.sort"] = "parent";
  h.live.shared["unified-sidebar.space-parents"].wt.space = "shop";
  h.live.agents = h.live.agents.filter((a) => a.space === "wt");
  assert.deepEqual(fills(find(mod.render(cx), "repo-repo1")), ["#8b7cf6"], "a worktree's group wears its main space's");
  for (const [sort, id] of [["priority", "sec-1"], ["prefix", "prefix-PR"]]) {
    h.live.shared["agents.sort"] = sort;
    assert.deepEqual(fills(find(mod.render(cx), id)), [], sort);
  }
});

test("every foldable group is a card of its own in each sort, and stays one when folded", () => {
  const { h, mod } = agents("priority");
  h.live.agents.find((a) => a.address === "t5").pinned = true;
  for (const sort of ["priority", "grouped", "space-priority", "parent", "prefix"]) {
    h.live.shared["agents.sort"] = sort;
    const cards = find(mod.render(cx), "ag-list").nodes;
    assert.deepEqual(cards.map((c) => c.id), Array.from(mod.readView().groups, (g) => `card-${g.id}`), sort);
    assert.ok(cards.length > 1 && cards.every((c) => c.id === `card-${c.nodes[0].id}`), "its heading comes first");
  }
  h.live.shared["agents.sort"] = "grouped";
  mod.toggleFold("sp-shop", cx);
  assert.deepEqual(find(mod.render(cx), "card-sp-shop").nodes.map((n) => n.id), ["sp-shop"]);
});

test("a done agent ranks as idle as soon as Herdr reports idle", () => {
  const { mod } = agents("priority");
  const agent = { address: "done-agent", status: "done" };
  assert.equal(mod.rank(agent), 3);
  agent.status = "idle";
  assert.equal(mod.rank(agent), 1);
});

test("agents sharing a tab use their own live terminal titles", () => {
  const { h, mod } = agents("grouped");
  const first = h.live.agents[0];
  const second = { ...first, address: "t7", title: "Second task" };
  first.title = "First task";
  h.live.agents = [first, second];
  h.context.panes = () => [
    { tab: "a", terminal: "t1", title: "First task", focused: true },
  ];
  const view = mod.readView();
  assert.equal(view.label(first), "First task");
  assert.equal(view.label(second), "Second task");
});

test("a row is called what the tab bar calls its tab", () => {
  const { h, mod } = agents("grouped");
  const agent = { ...h.live.agents[0], tab: "x", tab_name: "2", program: { name: "Claude Code", key: "claude", agent: true } };
  const tab = { id: "x", name: "2", named: false };
  const pane = { tab: "x", terminal: agent.address, title: "✳ allow-multiple-orchestrators", program: agent.program };
  const space = h.context.spaces()[0];
  h.context.spaces = () => [{ ...space, tabs: [tab] }];
  h.context.panes = () => [pane];
  h.live.agents = [agent];
  const name = () => mod.rowName(agent, mod.readView().label(agent));
  assert.equal(name(), "allow-multiple-orchestrators", "unnamed: the session, not the tab's number");
  pane.title = "✳ Claude Code";
  assert.equal(name(), "Claude Code", "no session name yet");
  Object.assign(tab, { name: "mine", named: true });
  pane.title = "✳ something-else";
  assert.equal(name(), "mine", "a name someone gave stays");
  h.live.agents = [agent, { ...agent, address: "t9", title: "other" }];
  assert.equal(name(), "mine", "also with two agents in the tab");
});

test("a kept sub-agent focuses its pane, while a parked one peeks", () => {
  const { h, mod } = agents("grouped");
  h.live.terminals = [
    { address: "t1", state: "live", name: "parent" },
    { address: "kid", parent: "t1", state: "live", name: "child" },
  ];
  h.live.agents.push({ address: "kid", status: "working", pane: "p-kid" });
  mod.listed = new Map([["kid", "working"]]);
  let row = mod.subRow(h.context.theme(), { t: h.live.terminals[1], lines: [] }, null, false);
  row.handlers.click();
  assert.equal(h.commands.at(-1).name, "pane.focus");
  assert.equal(h.commands.at(-1).args.terminal, "kid");
  h.live.agents = h.live.agents.filter((a) => a.address !== "kid");
  mod.render(cx);
  mod.listed = new Map();
  row = mod.subRow(h.context.theme(), { t: h.live.terminals[1], lines: [] }, null, false);
  row.handlers.click();
  assert.equal(h.commands.at(-1).name, "terminal.peek");
});

test("without parents published, main space grouping falls back to each space", () => {
  const { mod, h } = agents("parent");
  delete h.live.shared["unified-sidebar.space-parents"];
  assert.ok(rows(mod.render(cx)).includes("sp-wt"));
});

test("the group menu offers all five and sets the choice", () => {
  const { h, mod } = agents("priority");
  mod.render(cx);
  const options = mod.sortOptions();
  assert.deepEqual(
    Array.from(options, (o) => o.id),
    ["sort-priority", "sort-grouped", "sort-space-priority", "sort-parent", "sort-prefix"],
  );
  mod.sortOpen = true;
  options[4].handlers.click({}, cx);
  assert.equal(h.live.shared["agents.sort"], "prefix");
  assert.equal(mod.sortOpen, false);
});

test("the footer is one line of icons that still reaches Settings and Add machine", () => {
  const h = harness("footer");
  const footer = load(h, "views/footer.js", "Footer");
  footer.init();
  const tree = footer.render();
  find(tree, "settings").handlers.click({}, cx);
  find(tree, "machine").handlers.click({}, cx);
  assert.equal(h.commands[0].name, "app.settings");
  assert.equal(h.commands[1].name, "mod.open");
  assert.equal(h.commands[1].args.name, "machine-add");
  assert.equal(strings(tree).trim(), "", "icons only, labels live in the tooltips");
  assert.equal(find(tree, "settings").nodes.length, 1);
  h.live.updateReady = true;
  assert.equal(find(footer.render(), "settings").nodes.length, 2, "a ready update adds its dot");
  assert.ok(!find(tree, "mod-settings"), "no Better Config, no button");
});

test("the IDE settings button needs the mod but no configured IDE", async () => {
  const h = harness("footer");
  h.live.files = { "/app/mods/ide-integration/mod.json": "{}" };
  const footer = load(h, "views/footer.js", "Footer");
  footer.init({}, cx);
  await new Promise(resolve => setTimeout(resolve, 0));
  find(footer.render(), "ide-settings").handlers.click({}, cx);
  assert.equal(h.commands[0].name, "mod.open");
  assert.equal(h.commands[0].args.name, "ide-integration");
});

test("Mod settings sits after Settings and opens Better Config, when it's installed", async () => {
  const h = harness("footer");
  h.live.files = { "/app/mods/better-config/mod.json": "{}" };
  const footer = load(h, "views/footer.js", "Footer");
  let notified = 0;
  footer.init(null, { notify: () => notified++ });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(notified, 1);
  const tree = footer.render();
  const ids = tree.nodes.map((n) => n.id).filter((id) => typeof id === "string");
  assert.deepEqual(ids, ["settings", "mod-settings", "machine"]);
  assert.equal(tree.nodes.at(-1).id, "machine", "Add machine sits at the right end of the line");
  assert.notEqual(
    tree.nodes.at(-2).id,
    "mod-settings",
    "a gap between them puts Add machine at the right end",
  );
  find(tree, "mod-settings").handlers.click({}, cx);
  assert.equal(h.commands[0].name, "mod.open");
  assert.equal(h.commands[0].args.name, "better-config");
});

test("the panel toggle hides the right panel by click and key, and names what it will do", async () => {
  const h = harness("panel-toggle");
  const toggle = load(h, "views/panel-toggle.js", "PanelToggle");
  const spawned = [];
  toggle.init({}, { spawn: (fn) => spawned.push(fn()) });
  h.live.root = { id: "root", children: [{ id: "panel", hidden: false }] };
  find(toggle.render(), "panel-toggle").handlers.click({}, cx);
  assert.deepEqual({ ...h.commands[0] }, { name: "layout.toggle", args: h.commands[0].args });
  assert.equal(h.commands[0].args.id, "panel");
  h.live.commands.shift()("toggle-panel");
  await new Promise(setImmediate);
  assert.equal(h.commands.length, 2, "the key command does the same");
  h.live.commands.shift()("something-else");
  await new Promise(setImmediate);
  assert.equal(h.commands.length, 2);
  h.live.root = { id: "root", children: [{ id: "panel", hidden: true }] };
  assert.ok(find(toggle.render(), "panel-toggle"));
  h.live.root = { id: "root", children: [] };
  assert.equal(find(toggle.render(), "panel-toggle"), undefined, "no panel, no button");
});

test("agent_name: title names a row by the terminal's live title, falling back to its tab's name", async () => {
  const h = harness("agents");
  h.live.files = { "/app/mods/unified-sidebar/mod.json": JSON.stringify({ settings: { agent_name: "title" } }) };
  const mod = load(h, "views/agents.js", "Agents");
  const pending = [];
  mod.init({}, { ...cx, spawn: (fn) => pending.push(fn(cx)) });
  assert.equal(mod.rowName({ tab_name: "2", title: "✳ Fix login redirect" }, "2"), "2", "the tab until the settings are read");
  await Promise.all(pending);
  assert.equal(mod.rowName({ tab_name: "2", title: "✳ Fix login redirect" }, "2"), "Fix login redirect");
  assert.equal(mod.rowName({ tab_name: "Work", title: "" }, "Work"), "Work", "no title: the tab");
  assert.equal(mod.rowName({ tab_name: "", title: "⠂ " }, "label"), "label", "a title that's only a spinner counts as none");
});

test("agent_name defaults to the tab's name, whatever the terminal's title", () => {
  const h = harness("agents");
  const mod = load(h, "views/agents.js", "Agents");
  mod.init({}, cx);
  assert.equal(mod.rowName({ tab_name: "Work", title: "Fix login redirect" }, "Work"), "Work");
  assert.equal(mod.rowName({ tab_name: "", title: "Fix login redirect" }, "label"), "label");
});

test("a title that starts with a bracket keeps it, and Codex's marker goes", () => {
  const h = harness("agents");
  const mod = load(h, "views/agents.js", "Agents");
  mod.init({}, cx);
  mod.nameBy = "title";
  assert.equal(mod.rowName({ tab_name: "2", title: "[web] login" }, "2"), "[web] login");
  assert.equal(mod.rowName({ tab_name: "2", title: "[ ! ] Working" }, "2"), "Working");
  assert.equal(mod.rowName({ tab_name: "2", title: "✳ Fix login" }, "2"), "Fix login");
});

test("a kept sub-agent shows once, under its parent", () => {
  const { h, mod } = agents("grouped");
  // The sub-agent has a pane, so it is in agents() and under its parent too.
  h.live.agents.push({
    address: "t9",
    space: "shop",
    space_name: "shop",
    tab: "a",
    status: "working",
    pane: "p-t9",
    seq: 2,
  });
  h.live.terminals = [
    { address: "t9", parent: "t1", state: "live", name: "helper", program: { name: "Claude Code" } },
  ];
  const drawn = rows(mod.render(cx));
  assert.ok(drawn.includes("sub-t9"), "it is under its parent");
  assert.ok(!drawn.includes("ag-t9"), "it has no row of its own");
});

test("the pin button asks the core to pin the agent", () => {
  const { h, mod } = agents("grouped");
  const agent = h.live.agents.find((a) => a.address === "t5");
  find(mod.pinButton(agent, h.context.theme()), "pin-t5").handlers.click({}, cx);
  assert.deepEqual(JSON.parse(JSON.stringify(h.commands.at(-1))), {
    name: "terminal.pin",
    args: { terminal: "t5", pinned: true },
  });
  agent.pinned = true;
  find(mod.pinButton(agent, h.context.theme()), "pin-t5").handlers.click({}, cx);
  assert.deepEqual(JSON.parse(JSON.stringify(h.commands.at(-1))), {
    name: "terminal.pin",
    args: { terminal: "t5", pinned: false },
  });
});

test("pins this mod kept are handed to the core, then dropped", () => {
  const h = harness("agents");
  h.stored["pins"] = JSON.stringify(["t5"]);
  h.live.terminals = [{ address: "t5", state: "live", labels: {} }];
  const mod = load(h, "views/agents.js", "Agents");
  mod.init({}, cx);
  mod.render(cx);
  assert.deepEqual(JSON.parse(JSON.stringify(h.commands.at(-1))), {
    name: "terminal.pin",
    args: { terminal: "t5", pinned: true },
  });
  assert.equal(h.stored["pins"], '["t5"]', "kept until the core says it is pinned");
  // The core keeps the pin with the terminal; then this mod's own list is done.
  h.live.terminals[0].labels["herdr.pinned"] = "1";
  mod.render(cx);
  assert.equal(h.stored["pins"], undefined, "the core holds them now");
});

test("a damaged saved state does not stop the list", () => {
  const h = harness("agents");
  h.stored["changed"] = "{not json";
  h.stored["pins"] = "{not json";
  const mod = load(h, "views/agents.js", "Agents");
  mod.init({}, cx);
  assert.equal(Object.keys(mod.changed).length, 0);
  assert.equal(mod.pendingPins.length, 0);
});

test("render reads host state once and reuses pre-indexed lookups across rows", () => {
  const { h, mod } = agents("grouped");
  h.live.spaces = Array.from({ length: 10 }, (_, i) => ({
    id: `sp${i}`,
    name: `space-${i}`,
    tabs: [{ id: `tb${i}`, name: `tab-${i}` }],
  }));
  h.live.agents = Array.from({ length: 10 }, (_, i) => ({
    address: `t${i}`,
    space: `sp${i}`,
    space_name: `space-${i}`,
    tab: `tb${i}`,
    status: i % 2 ? "working" : "idle",
    pane: `p${i}`,
    seq: i,
  }));
  h.live.terminals = Array.from({ length: 10 }, (_, i) => ({
    address: `sub${i}`,
    parent: `t${i}`,
    state: "live",
    name: `helper-${i}`,
    program: { name: "Claude Code" },
  }));
  const counts = { spaces: 0, panes: 0, terminals: 0, agents: 0, focused: 0, shared: 0 };
  for (const name of Object.keys(counts)) {
    const orig = h.context[name];
    h.context[name] = (...args) => {
      counts[name]++;
      return orig(...args);
    };
  }
  const tree = mod.render(cx);
  assert.deepEqual(counts, { spaces: 1, panes: 1, terminals: 1, agents: 1, focused: 1, shared: 2 });
  assert.ok(find(tree, "sub-sub0"));
});
