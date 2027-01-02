// Modified from Better Sidebar 3.10.0 (see NOTICE).
// The lists view: spaces and agents in one block, under tabs or one above the other.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const runtime = path.join(__dirname, "..");

function element() {
  const node = { nodes: [], handlers: {} };
  // As in Herdr: an element is finished once it has a parent.
  const adopt = (c) => {
    if (c?.nodes) {
      if (c.adopted) throw Error("element was already added to a parent");
      c.adopted = true;
    }
    node.nodes.push(c);
  };
  const proxy = new Proxy(node, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === "adopted") return false;
      if (target.adopted && typeof key === "string" && key !== "id") throw Error(`${key}: element was already added to a parent`);
      if (key === "child" || key === "content") return (c) => (adopt(c), proxy);
      if (key === "children") return (c) => (c.forEach(adopt), proxy);
      if (key === "when") return (c, build) => (c && build(proxy), proxy);
      return (...args) => {
        if (key === "id") target.id = args[0];
        if (key === "text_color") target.color = args[0];
        if (key === "bg") target.background = args[0];
        if (key === "border_color") target.border = args[0];
        if (key === "on_click") target.handlers.click = args[0];
        if (key === "on_mouse_down" && args[0] === "right") target.handlers.right = args[1];
        if (key === "on_mouse_move") target.handlers.move = args[0];
        if (/^on_mouse_(down|up)$/.test(key) && args[0] === "left") target.handlers[key.slice(9)] = args[1];
        return proxy;
      };
    },
  });
  return proxy;
}

async function harness({ settings = {}, tab = null, panes = [], sharedValues = {}, installed = false } = {}) {
  const pending = [];
  const stored = { "lists.tab": tab };
  const ran = [];
  const live = { order: [] };
  const tabOf = (id) => ({ id, name: { a: "1", b: "2", c: "1" }[id] ?? id, named: true });
  const spaces = [
    { id: "shop", name: "shop", folder: "/shop", tabs: [tabOf("a"), tabOf("b"), tabOf("d")] },
    { id: "docs", name: "docs", folder: "/docs", tabs: [tabOf("c")] },
  ];
  const agent = (address, space, tab, status) => ({
    address,
    space,
    space_name: space,
    tab,
    tab_name: { a: "1", b: "2", c: "1" }[tab],
    program: { name: "Claude Code" },
    status,
    pane: `p-${address}`,
    seq: 1,
  });
  const agents = [agent("t1", "shop", "a", "idle"), agent("t2", "docs", "c", "done"), agent("t3", "shop", "b", "blocked")];
  live.agents = agents;
  const cx = { notify() {}, stop_propagation() {}, timer: { every() {} }, focus_handle: () => ({ focus() {} }), spawn: (fn) => pending.push(fn(cx)) };
  const context = {
    Date, JSON, Map, Set, Math, console,
    View: class {},
    div: element, svg: (p) => element().child(`svg:${p}`), image: (p) => element().child(`image:${p}`), v_flex: element, h_flex: element,
    Popover: { new: (id) => element().id(id) },
    Popup: { new: (id, row) => element().id(id).child(row) },
    ScrollHandle: { new: () => ({ scroll_to_item() {} }) },
    spaces: () => spaces,
    agents: () => agents,
    terminals: () => [],
    panes: () => panes,
    focused: () => null,
    machines: () => [],
    theme: () => new Proxy({}, { get: (_t, k) => String(k) }),
    layout: () => ({ id: "sidebar", size: { px: 268 } }),
    window: () => ({ active: true, platform: "macos" }),
    props: () => ({ view: "lists" }),
    shared: (k) => sharedValues[k],
    setShared: (k, v) => (sharedValues[k] = v),
    setAgentOrder: (list) => (live.order = [...list]),
    run: (name, args) => ran.push([name, args]),
    openOverlay() {},
    hc: async () => ({ code: 0, stdout: '{"machines":[]}' }),
    checking: () => false,
    watchFolder: async () => { throw Error("No watcher in tests"); },
    exec: async () => ({ code: 1, stdout: "" }),
    appHome: () => "/app",
    readTextFile: async file => file.endsWith("/ide-integration/mod.json") ? (installed ? "{}" : null) : JSON.stringify({ settings }),
    localStorage: { getItem: (k) => stored[k] ?? null, setItem: (k, v) => (stored[k] = v) },
  };
  vm.createContext(context);
  // Each file in its own scope, as a module is; its exports become globals for the next.
  for (const file of ["settings.js", "defaults.js", "git/pr-status.js", "git/checkouts.js", "views/find-node.js", "views/ide.js", "views/ui.js", "views/spaces.js", "views/move.js", "views/agents.js", "views/lists.js"]) {
    const source = fs.readFileSync(path.join(runtime, file), "utf8").replace(/^import\s+[\s\S]*?;\n/gm, "");
    const names = [...source.matchAll(/^export (?:async )?(?:class|function|const) (\w+)/gm)].map((m) => m[1]);
    vm.runInContext(`Object.assign(globalThis, (() => { ${source.replaceAll("export ", "")}\nreturn { ${names.join(", ")} }; })());`, context);
  }
  const mod = new context.Lists();
  mod.init({}, cx);
  while (pending.length) await Promise.all(pending.splice(0));
  return { mod, live, stored, cx, context, ran, spaces, sharedValues };
}

const find = (node, id) => (node?.id === id ? node : node?.nodes?.map((n) => find(n, id)).find(Boolean));
const ids = (node, out = []) => (node?.id && out.push(node.id), (node?.nodes ?? []).forEach((n) => ids(n, out)), out);
const text = (node) => (typeof node === "string" ? node : (node?.nodes ?? []).map(text).join(" "));

test("Spaces shows each space's tabs beneath it, as their agents where they have any, and next-agent keys follow that order", async () => {
  const { mod, live } = await harness();
  const drawn = ids(mod.render()).filter((id) => /^(space-(shop|docs)|ag-t\d|tab-\w)$/.test(id));
  assert.deepEqual(drawn, ["space-shop", "ag-t1", "ag-t3", "tab-d", "space-docs", "ag-t2"]);
  // Its tab's title, then its program, quietly.
  assert.match(text(find(mod.render(), "ag-t1")), /^\s*1\s+Claude Code/);
  assert.deepEqual(live.order, ["t1", "t3", "t2"]);
});

test("the Agents tab counts agents, and picking a tab keeps it", async () => {
  const { mod, stored, cx } = await harness();
  const root = mod.render();
  assert.deepEqual(ids(root).filter((id) => String(id).startsWith("lists-tab-")), ["lists-tab-unified", "lists-tab-spaces", "lists-tab-agents"]);
  assert.match(text(find(root, "lists-tab-agents")), /Agents 3/);
  assert.equal(find(root, "lists-tab-unread"), undefined);
  find(root, "lists-tab-agents").handlers.click({}, cx);
  assert.equal(stored["lists.tab"], "agents");
});

test("the tab picked last comes back, and an old Unread one falls back to Spaces", async () => {
  assert.ok(find((await harness({ tab: "unread" })).mod.render(), "space-shop"));
  const { mod } = await harness({ tab: "agents" });
  const root = mod.render();
  assert.ok(find(root, "ag-list"));
  assert.equal(find(root, "space-shop"), undefined);
});

const drawnIds = (mod) =>
  ids(mod.render()).filter((id) => /^(card-(sp-\w+|pinned)|ag-t\d|tab-\w|sp-\w+-(sec-\d|terminals))$/.test(id));

test("Unified: a card per space, its agents by priority, then its terminals, whatever Agents is sorted by", async () => {
  const { mod, live } = await harness({ tab: "unified", sharedValues: { "agents.sort": "prefix" } });
  assert.deepEqual(drawnIds(mod), [
    "card-sp-shop", "sp-shop-sec-4", "ag-t3", "sp-shop-sec-1", "ag-t1", "sp-shop-terminals", "tab-d",
    "card-sp-docs", "sp-docs-sec-3", "ag-t2",
  ]);
  assert.deepEqual(live.order, ["t3", "t1", "t2"], "next-agent keys follow what is drawn");
});

test("Unified: card background and border follow blocked, done, then working, even when folded", async () => {
  const { mod, live, cx } = await harness({ tab: "unified" });
  const [first, , second] = live.agents;
  const colours = () => {
    const { background, border } = find(mod.render(), "card-sp-shop");
    return [background, border];
  };
  first.status = "done";
  assert.deepEqual(colours(), ["blocked18", "blocked55"]);
  find(mod.render(), "card-header-shop").handlers.click({}, cx);
  second.status = "working";
  assert.deepEqual(colours(), ["done18", "done55"]);
  first.status = "idle";
  assert.deepEqual(colours(), ["working18", "working55"]);
  second.status = "idle";
  assert.deepEqual(colours(), ["foreground08", "border"]);
});

test("Unified: a live helper can raise its card's status above a finished parent", async () => {
  const { mod, context } = await harness({ tab: "unified" });
  const helper = { address: "child", parent: "t2", state: "live", status: "working" };
  context.terminals = () => [helper];
  const background = () => find(mod.render(), "card-sp-docs").background;
  assert.equal(background(), "done18");
  helper.status = "blocked";
  assert.equal(background(), "blocked18");
  helper.state = "exited";
  assert.equal(background(), "done18");
});

test("only Unified tints pinned cards, independently of the space they came from", async () => {
  const { mod, live, cx } = await harness({ tab: "unified" });
  const [first, , second] = live.agents;
  second.pinned = true;
  first.status = "working";
  const root = mod.render();
  assert.equal(find(root, "card-pinned").background, "blocked18");
  assert.equal(find(root, "card-pinned").border, "blocked55");
  assert.equal(find(root, "card-sp-shop").background, "working18");
  find(root, "lists-tab-agents").handlers.click({}, cx);
  const pinned = find(mod.render(), "card-pinned");
  assert.equal(pinned.background, "foreground08");
  assert.equal(pinned.border, "border");
});

test("Unified: a pinned agent has its own card on top, and a click folds a space's card", async () => {
  const { mod, live, cx } = await harness({ tab: "unified" });
  live.agents.find((a) => a.address === "t1").pinned = true;
  assert.deepEqual(drawnIds(mod).slice(0, 4), ["card-pinned", "ag-t1", "card-sp-shop", "sp-shop-sec-4"]);
  find(mod.render(), "card-header-shop").handlers.click({}, cx);
  assert.deepEqual(drawnIds(mod), ["card-pinned", "ag-t1", "card-sp-shop", "card-sp-docs", "sp-docs-sec-3", "ag-t2"]);
});

test("Unified: spaces with only terminals come last, dimmed, and a drag can't cross that line", async () => {
  const { mod, live, cx, ran, sharedValues } = await harness({ tab: "unified" });
  const cards = () => drawnIds(mod).filter((id) => id.startsWith("card-"));
  const nameColour = (id) => {
    const named = (node) => (node?.nodes?.includes(id) && node.color ? node : node?.nodes?.map(named).find(Boolean));
    return named(find(mod.render(), `card-header-${id}`).nodes[1]).color;
  };
  live.agents.splice(0, live.agents.length, live.agents.find((a) => a.space === "docs"));
  for (const sort of ["manual", "name", "recent"]) {
    sharedValues["spaces.sort"] = sort;
    assert.deepEqual(cards(), ["card-sp-docs", "card-sp-shop"], sort);
  }
  assert.deepEqual([nameColour("docs"), nameColour("shop")], ["foreground", "muted"]);
  assert.deepEqual(["docs", "shop"].map((id) => find(mod.render(), `card-sp-${id}`).background), ["done18", "foreground03"]);
  sharedValues["spaces.sort"] = "manual";
  find(mod.render(), "card-header-docs").handlers.down({}, cx);
  find(mod.render(), "card-sp-shop").handlers.move({ pressed_button: "left" }, cx);
  find(mod.render(), "card-sp-shop").handlers.up({}, cx);
  assert.equal(ran.length, 0);
  live.agents.length = 0;
  assert.deepEqual(cards(), ["card-sp-shop", "card-sp-docs"], "all alike: the picked order");
});

test("Unified: a card names its branch, and its PR opens in the PRs panel or, Cmd-clicked, on GitHub", async () => {
  const { mod, cx, ran, spaces, sharedValues } = await harness({
    tab: "unified",
    panes: [{ pane: "p", tab: "c", terminal: "t2", cwd: "/docs", branch: "topic" }],
  });
  const key = JSON.stringify([null, "/docs"]);
  mod.spaces.git[key] = { branch: "topic", repo: JSON.stringify([null, "/docs/.git"]), linked: false };
  mod.spaces.prObserver.entries.set(key, { branch: "topic", prs: [{ repository: "o/r", number: 7, title: "Fix", state: "OPEN", url: "https://github.com/o/r/pull/7" }] });
  const header = () => find(mod.render(), "card-header-docs");
  assert.match(text(header()), /docs.*topic.*#7/);
  assert.equal(find(header(), "card-pr-shop"), undefined);
  const opened = [];
  const click = (modifiers) => find(header(), "card-pr-docs").handlers.click({ modifiers }, { ...cx, open_url: (url) => opened.push(url) });
  click({ platform: true });
  assert.deepEqual(opened, ["https://github.com/o/r/pull/7"]);
  assert.equal(sharedValues["pr-panel.open"], undefined);
  click({});
  const { at, ...ask } = sharedValues["pr-panel.open"];
  assert.deepEqual({ ...ask }, { space: "docs", repo: "o/r", number: 7 });
  assert.ok(Date.now() - at < 5000);
  assert.deepEqual(ran.map(([name, args]) => [name, args.id]), [["space.select", "docs"]]);
  spaces[1].active = true;
  click({});
  assert.equal(ran.length, 1, "the shown space isn't selected again");
});

test("Unified: dragging a card by its header moves its space, only when sorted by Manual", async () => {
  const { mod, cx, ran, sharedValues } = await harness({ tab: "unified" });
  const card = (id) => find(mod.render(), `card-sp-${id}`);
  const drag = () => {
    find(mod.render(), "card-header-docs").handlers.down({}, cx);
    card("shop").handlers.move({ pressed_button: "left" }, cx);
    card("shop").handlers.up({}, cx);
  };
  drag();
  assert.deepEqual(ran.map(([name, args]) => [name, args.id, args.index]), [["space.move", "docs", 1]]);
  sharedValues["spaces.sort"] = "name";
  drag();
  assert.equal(ran.length, 1, "a sorted list would put it back");
  sharedValues["spaces.sort"] = "manual";
  find(mod.render(), "card-header-docs").handlers.down({}, cx);
  card("docs").handlers.up({}, cx);
  assert.equal(ran.length, 1, "a plain press moves and selects nothing");
  find(mod.render(), "card-header-docs").handlers.down({}, cx);
  card("shop").handlers.move({}, cx);
  card("shop").handlers.up({}, cx);
  assert.equal(ran.length, 1, "let go outside the list: over");
});

test("a terminal's row is called what the tab bar calls it", async () => {
  const { mod, spaces } = await harness({ tab: "unified", panes: [{ pane: "p", tab: "d", terminal: "t9", program: { name: "pwsh", shell: true } }] });
  assert.match(text(find(mod.render(), "tab-d")), /^\s*d\s+pwsh/);
  spaces[0].tabs[2].named = false;
  assert.match(text(find(mod.render(), "tab-d")), /^\s*pwsh\s*$/);
});

test("combined off puts spaces above agents, without tabs", async () => {
  const { mod } = await harness({ settings: { combined: false } });
  const root = mod.render();
  assert.equal(find(root, "lists-tab-spaces"), undefined);
  assert.ok(find(root, "space-shop"));
  assert.ok(find(root, "ag-list"));
  assert.equal(find(root, "space-agents-shop"), undefined);
});

test("in Spaces a pinned agent sits above every space", async () => {
  const { mod, live } = await harness();
  live.agents.find((a) => a.address === "t3").pinned = true;
  const drawn = ids(mod.render()).filter((id) => /^ag-t\d$/.test(id));
  assert.deepEqual(drawn, ["ag-t3", "ag-t1", "ag-t2"]);
  const order = ids(mod.render()).filter((id) => /^(space-(shop|docs)|ag-t\d)$/.test(id));
  assert.deepEqual(order, ["ag-t3", "space-shop", "ag-t1", "space-docs", "ag-t2"]);

});

test("a mod's tab shows its pane's own published icon before the mod's, in colour when it says so", async () => {
  const panes = [{ pane: "pd", tab: "d", mod: "better-files" }];
  const modIcons = { "better-files": "mods/better-files/icons/file.svg" };
  const { mod } = await harness({
    panes,
    sharedValues: { "mod-icons": modIcons, "pane-heads": { pd: { icon: "mods/better-icons/icons/javascript.svg", color: true } } },
  });
  const row = text(find(mod.render(), "tab-d"));
  assert.match(row, /image:mods\/better-icons\/icons\/javascript\.svg/);
  assert.doesNotMatch(row, /svg:mods\/better-files/);
  const { mod: plain } = await harness({
    panes,
    sharedValues: { "mod-icons": modIcons, "pane-heads": { pd: { icon: "mods/better-changes/icons/file.svg" } } },
  });
  assert.match(text(find(plain.render(), "tab-d")), /svg:mods\/better-changes\/icons\/file\.svg/);
  const { mod: other } = await harness({
    panes,
    sharedValues: { "mod-icons": modIcons, "pane-heads": { p9: { icon: "mods/better-icons/icons/javascript.svg", color: true } } },
  });
  assert.match(text(find(other.render(), "tab-d")), /svg:mods\/better-files\/icons\/file\.svg/);
});

test("a split mod tab shows the head any of its panes published", async () => {
  const { mod } = await harness({
    panes: [
      { pane: "pa", tab: "d", mod: "branch-pr" },
      { pane: "pd", tab: "d", mod: "better-files" },
    ],
    sharedValues: {
      "mod-icons": { "branch-pr": "mods/branch-pr/pull-request.svg" },
      "pane-heads": { pd: { icon: "mods/better-icons/icons/javascript.svg", color: true } },
    },
  });
  const row = text(find(mod.render(), "tab-d"));
  assert.match(row, /image:mods\/better-icons\/icons\/javascript\.svg/);
  assert.doesNotMatch(row, /pull-request/);
});

const isDivider = row => "background" in row && row.background === "border";

test("right-clicking an agent offers only other spaces on its machine", async () => {
  const { mod, spaces, cx, ran } = await harness({ tab: "unified" });
  spaces.push({ id: "remote/work", machine: "remote", name: "Other machine", tabs: [] });
  find(mod.render(), "ag-t1").handlers.right({}, cx);
  const menu = find(mod.render(), "move-t1");
  assert.match(text(menu), /Move to space/);
  assert.equal(menu.nodes.filter(isDivider).length, 1, "only the divider after Mark as done");
  assert.doesNotMatch(text(menu), /Open with/);
  find(mod.render(), "ag-t3").handlers.right({}, cx);
  assert.ok(!find(mod.render(), "move-t3").nodes.some(isDivider), "no leading divider on a busy agent");
  assert.ok(find(menu, "move-to-docs"));
  assert.equal(find(menu, "move-to-shop"), undefined);
  assert.equal(find(menu, "move-to-remote/work"), undefined);
  assert.deepEqual(ran, []);
});

test("Open in IDE follows the clicked agent, terminal or space, not the focused pane", async () => {
  const panes = [
    { tab: "b", pane: "p-t3", terminal: "t3", focused: true, cwd: "/main" },
    { tab: "a", pane: "p-t1", terminal: "t1", cwd: "/linked/src" },
    { tab: "d", pane: "p-t4", terminal: "t4", cwd: "/another" },
  ];
  const sharedValues = {};
  const { mod, cx, context, ran, spaces } = await harness({ tab: "unified", panes, installed: true, sharedValues });
  const overlays = [];
  context.openOverlay = o => overlays.push(o);
  const right = id => find(mod.render(), id).handlers.right({}, cx);
  assert.ok(!find(mod.render(), "tab-d").handlers.right);
  sharedValues["ide-integration.v1"] = ["IDEA", "Zed"].map(name => ({ name, executable: name, enabled: true, args: [] }));
  right("ag-t1");
  const menu = find(mod.render(), "move-t1");
  assert.deepEqual(menu.nodes.map(row => isDivider(row) ? "—" : text(row).replace(/^svg:\S+\s*/, "")), [
    "Mark as done", "—", "Move to space…", "docs", "—", "Open with…", "IDEA", "Zed",
  ]);
  find(menu, "ide-t1-1").handlers.click({}, cx);
  right("tab-d");
  mod.spaces.git[JSON.stringify([null, "/main"])] = { linked: true, repo: "[null, \"/main/.git\"]" };
  right("card-header-shop");
  assert.deepEqual(overlays.map(o => [o.mod, o.props.target.cwd, o.props.editor, o.props.checkout]), [
    ["ide-integration", "/linked/src", "Zed", undefined],
    ["ide-integration", "/another", undefined, undefined],
    ["ide-integration", "/main", undefined, "linked"],
  ]);
  assert.deepEqual(ran, []);
  spaces[0].machine = "remote";
  assert.ok(!find(mod.render(), "tab-d").handlers.right);
  right("card-header-shop");
  assert.equal(overlays.at(-1).mod, "menu");
});

test("stale shared preferences cannot enable sidebar actions without the mod", async () => {
  const { mod, cx, context } = await harness({ tab: "unified",
    panes: [{ tab: "d", pane: "p-t4", terminal: "t4", cwd: "/repo" }],
    sharedValues: { "ide-integration.v1": [{ name: "IDEA", executable: "idea", enabled: true, args: [] }] } });
  const drawn = mod.render();
  assert.ok(!find(drawn, "tab-d").handlers.right);
  let menu;
  context.openOverlay = o => { menu = o.mod; };
  find(drawn, "card-header-shop").handlers.right({}, cx);
  assert.equal(menu, "menu");
});

function reviewOption(h, address = "t1") {
  find(h.mod.render(), "ag-" + address).handlers.right({}, h.cx);
  return find(h.mod.render(), "review-" + address);
}

test("Mark as done uses real Done priority and card colours without changing or focusing the agent", async () => {
  const h = await harness({ tab: "unified" });
  const { live, mod, ran, cx } = h;
  const [idle, , other] = live.agents;
  other.status = "working";
  const option = reviewOption(h);
  assert.match(text(option), /Mark as done/);
  option.handlers.click({}, cx);
  const tree = mod.render();
  assert.equal(find(tree, "move-t1"), undefined);
  assert.equal(find(tree, "card-sp-shop").background, "done18");
  assert.ok(find(tree, "sp-shop-sec-3"));
  assert.deepEqual(live.order, ["t1", "t3", "t2"]);
  assert.equal(idle.status, "idle");
  assert.deepEqual(ran, []);
  other.status = "blocked";
  assert.equal(find(mod.render(), "card-sp-shop").background, "blocked18");
  idle.pinned = true;
  assert.equal(find(mod.render(), "card-pinned").background, "done18");
  const undo = reviewOption(h);
  assert.match(text(undo), /Clear mark/);
  undo.handlers.click({}, cx);
  assert.equal(find(mod.render(), "card-pinned").background, "foreground08");
});

test("marking a focused agent waits for a visit after leaving, even across a sidebar restart", async () => {
  const h = await harness({ tab: "unified" });
  const { mod, context, cx, live } = h;
  const a = live.agents[0];
  a.since = 100;
  let terminal = a.address;
  context.focused = () => ({ terminal });
  const status = () => mod.agents.readView().model.find(x => x.address === a.address)?.status;
  reviewOption(h).handlers.click({}, cx);
  assert.equal(status(), "done");
  const restart = () => { mod.agents = new context.Agents(); mod.agents.init({}, cx); };
  restart();
  context.agents = () => [];
  mod.render();
  context.agents = () => live.agents;
  assert.equal(status(), "done");
  terminal = "t2";
  assert.equal(status(), "done");
  restart();
  assert.equal(status(), "done");
  terminal = "t1";
  assert.equal(status(), "idle");
  terminal = "t2";
  restart();
  assert.equal(status(), "idle");
});

test("an unfocused mark clears on the next visit, resumed work or a new idle report", async () => {
  const h = await harness({ tab: "agents" });
  const { mod, context, cx, live } = h;
  const a = live.agents[0];
  a.since = 100;
  let terminal = "t3";
  context.focused = () => ({ terminal });
  const status = () => mod.agents.readView().model[0].status;
  const mark = () => {
    reviewOption(h).handlers.click({}, cx);
    assert.equal(status(), "done");
  };
  mark();
  terminal = "t1";
  assert.equal(status(), "idle");
  terminal = "t3";
  for (const state of ["working", "blocked", "done"]) {
    mark();
    a.status = state;
    assert.equal(status(), state);
    a.status = "idle";
    assert.equal(status(), "idle");
  }
  mark();
  a.since++;
  assert.equal(status(), "idle", "work that finished between draws also clears the mark");
});

test("only idle agents offer marking and a stale menu cannot mark a different turn", async () => {
  for (const state of ["working", "blocked", "done"]) {
    const h = await harness();
    h.live.agents[0].status = state;
    assert.equal(reviewOption(h), undefined);
  }
  const h = await harness();
  const option = reviewOption(h);
  h.live.agents[0].since = 101;
  option.handlers.click({}, h.cx);
  assert.equal(h.mod.agents.readView().model[0].status, "idle");
});

async function moveFixture() {
  const pane = { pane: "p-t1", terminal: "t1", tab: "a" };
  const panes = [pane];
  const { mod, context, cx, spaces, ran } = await harness({ tab: "unified", panes });
  const [from, to] = spaces;
  const tab = from.tabs[0];
  tab.panes = 1;
  const terminal = { address: "t1", state: "live", created_ms: 123, labels: { "herdr.space": from.id, "herdr.tab": tab.id } };
  const notices = [];
  context.notify = (notice) => notices.push(notice);
  context.terminals = () => [terminal];
  context.run = (name, args) => {
    ran.push([name, JSON.parse(JSON.stringify(args))]);
    if (name === "terminal.park") {
      from.tabs.shift();
      panes.pop();
      terminal.labels = {};
    }
  };
  context.hc = async (args) => {
    if (args[0] === "label") {
      const [, address, space, id] = args;
      ran.push(["label", address, space, id]);
      const dest = spaces.find((s) => space === "herdr.space=" + s.id);
      terminal.labels = { "herdr.space": dest.id, "herdr.tab": tab.id };
      dest.tabs.push({ ...tab, name: "2", named: false });
      panes.push({ ...pane, pane: "new-pane" });
    }
    return { code: 0, stdout: JSON.stringify(terminal) };
  };
  let task;
  cx.spawn = (fn) => { task = fn({ ...cx, sleep: async () => {} }); };
  find(mod.render(), "ag-t1").handlers.right({}, cx);
  const option = find(mod.render(), "move-to-docs");
  const move = async () => {
    option.handlers.click({}, cx);
    await task;
  };
  return { move, from, to, tab, panes, notices, ran, context };
}

test("Move to space parks the clicked terminal, then restores its tab ID and name", async () => {
  const { move, ran, notices } = await moveFixture();
  await move();
  assert.deepEqual(ran, [
    ["terminal.park", { terminal: "t1" }],
    ["label", "t1", "herdr.space=docs", "herdr.tab=a"],
    ["tab.rename", { id: "a", name: "1" }],
  ]);
  assert.equal(notices.some((n) => n.level === "error"), false);
});

test("the menu rechecks the selected space, tab and pane before parking anything", async () => {
  for (const change of [
    ({ from }) => { from.tabs.length = 1; },
    ({ tab }) => { tab.panes = 2; },
    ({ panes }) => { panes[0].pane = "another"; },
    ({ to }) => { to.machine = "remote"; },
  ]) {
    const f = await moveFixture();
    change(f);
    await f.move();
    assert.deepEqual(f.ran, []);
    assert.equal(f.notices[0].level, "error");
  }
});

test("a failed attachment restores a still-parked terminal to its original space", async () => {
  const { context, move, ran, notices } = await moveFixture();
  const hc = context.hc;
  context.hc = async (args) => args.includes("herdr.space=docs") ? { code: 1 } : hc(args);
  await move();
  assert.deepEqual(ran.slice(1), [
    ["label", "t1", "herdr.space=shop", "herdr.tab=a"],
    ["tab.rename", { id: "a", name: "1" }],
  ]);
  assert.match(notices[0].body, /restored/i);
});

test("a lost reply does not pull an adopted terminal out of the destination", async () => {
  const { context, move, ran } = await moveFixture();
  const hc = context.hc;
  context.hc = async (args) => {
    const result = await hc(args);
    if (args[0] === "label") throw new Error("Lost reply");
    return result;
  };
  await move();
  assert.deepEqual(ran.filter(([name]) => name === "label"), [["label", "t1", "herdr.space=docs", "herdr.tab=a"]]);
});

test("an Agents row reads its tab's title, then its space", async () => {
  const { mod } = await harness({ tab: "agents" });
  assert.match(text(find(mod.render(), "ag-t1")), /^\s*1\s+shop/);
});

test("a mod's tab shows the icon the mod publishes, and a tab with neither keeps the gap", async () => {
  const { mod } = await harness({
    panes: [{ pane: "pd", tab: "d", mod: "better-files" }],
    sharedValues: { "mod-icons": { "better-files": "mods/better-files/icons/file.svg" } },
  });
  assert.match(text(find(mod.render(), "tab-d")), /svg:mods\/better-files\/icons\/file\.svg/);
  const { mod: bare } = await harness();
  assert.doesNotMatch(text(find(bare.render(), "tab-d")), /svg:/);
});

test("the Spaces tab offers the space sort beside New space, and Agents its own sort", async () => {
  const { mod } = await harness({ tab: "spaces" });
  const tree = mod.render();
  assert.ok(find(tree, "space-sort-menu"), "space sort on Spaces");
  assert.ok(find(tree, "space-new"));
  const { mod: agentsTab } = await harness({ tab: "agents" });
  const other = agentsTab.render();
  assert.equal(find(other, "space-sort-menu"), undefined);
  assert.ok(find(other, "ag-sort-menu"));
});

test("combined render reuses one spaces/panes snapshot and shared icon maps across plain tabs", async () => {
  const manySpaces = Array.from({ length: 10 }, (_, i) => ({
    id: `s${i}`,
    name: `space-${i}`,
    folder: `/repo-${i}`,
    tabs: [
      { id: `ag${i}`, name: `agent-${i}` },
      { id: `pl${i}`, name: `plain-${i}` },
    ],
  }));
  const manyAgents = Array.from({ length: 10 }, (_, i) => ({
    address: `a${i}`,
    space: `s${i}`,
    space_name: `space-${i}`,
    tab: `ag${i}`,
    tab_name: `agent-${i}`,
    program: { name: "Claude Code" },
    status: "idle",
    pane: `pa${i}`,
    seq: i,
  }));
  const manyPanes = Array.from({ length: 10 }, (_, i) => ({
    pane: `pp${i}`,
    tab: `pl${i}`,
    mod: "better-files",
  }));
  const sharedValues = {
    "mod-icons": { "better-files": "mods/better-files/icons/file.svg" },
    "pane-heads": { pp0: { icon: "mods/better-icons/icons/javascript.svg", color: true } },
  };
  const { mod, context } = await harness({ panes: manyPanes, sharedValues });
  context.spaces = () => manySpaces;
  context.agents = () => manyAgents;
  for (const s of manySpaces) mod.spaces.shown.add(s.id);
  const counts = { spaces: 0, panes: 0, agents: 0, terminals: 0, focused: 0, shared: 0 };
  for (const name of Object.keys(counts)) {
    const orig = context[name];
    context[name] = (...args) => {
      counts[name]++;
      return orig(...args);
    };
  }
  const tree = mod.render();
  assert.deepEqual(counts, { spaces: 1, panes: 1, agents: 1, terminals: 1, focused: 1, shared: 6 });
  assert.equal(mod.spaces.renderFrame, null);
  assert.match(text(find(tree, "tab-pl0")), /image:mods\/better-icons\/icons\/javascript\.svg/);
  assert.match(text(find(tree, "tab-pl1")), /svg:mods\/better-files\/icons\/file\.svg/);
});

test("combined render replaces a stale spaces renderFrame left by an interrupted pass", async () => {
  const { mod, context } = await harness({
    panes: [
      { pane: "p-t1", terminal: "t1", tab: "a", cwd: "/shop" },
      { pane: "p-d", terminal: "t4", tab: "d", cwd: "/shop", program: { name: "fish", shell: true } },
    ],
  });
  context.spaces = () => [
    {
      id: "shop",
      name: "shop",
      folder: "/shop",
      tabs: [
        { id: "a", name: "a" },
        { id: "d", name: "shop fish" },
      ],
    },
  ];
  mod.spaces.renderFrame = {
    sp: [{ id: "shop", name: "stale-shop", folder: "/shop", tabs: [{ id: "a", name: "a" }] }],
    ps: [{ pane: "p-t1", terminal: "t1", tab: "a", cwd: "/shop" }],
    ms: [],
    sort: { id: "manual" },
    colors: {},
    folderBySpace: new Map([["shop", "/shop"]]),
    branchBySpace: new Map(),
    checkoutKeyBySpace: new Map([["shop", '[null,"/shop"]']]),
    statusBySpace: new Map(),
  };
  const tree = mod.render();
  assert.equal(mod.spaces.renderFrame, null);
  assert.ok(find(tree, "tab-d"), "new plain terminal tab appears instead of stale renderFrame");
  assert.ok(!text(tree).includes("stale-shop"));
});


// The harness strips imports and shares one scope, so a missing import would pass everything above.
test("every file imports what it uses from the others and from Herdr", () => {
  const files = ["main.js", "settings.js", ...["git", "views"].flatMap((dir) => fs.readdirSync(path.join(runtime, dir)).map((f) => `${dir}/${f}`))];
  const imports = (source) =>
    [...source.matchAll(/^import\s*\{([\s\S]*?)\}/gm)].flatMap((m) => m[1].split(",").map((n) => n.trim().split(/\s+as\s+/).pop()).filter(Boolean));
  const sources = files.map((file) => [file, fs.readFileSync(path.join(runtime, file), "utf8")]);
  const known = new Set(sources.flatMap(([, source]) => imports(source)));
  const missing = [];
  for (const [file, source] of sources) {
    const own = new Set(imports(source));
    const code = source.replace(/^import[\s\S]*?;$/gm, "").replace(/^\s*\/\/.*$/gm, "");
    for (const name of known) {
      if (own.has(name) || new RegExp(`(?:const|let|function|class)\\s+${name}\\b|[{,(]\\s*${name}\\s*[,})=]`).test(code)) continue;
      if (new RegExp(`(?<![.\\w$#"'\`])${name}(?:\\(|\\.\\w)`).test(code) && !new RegExp(`^\\s+(?:async )?${name}\\(.*\\{$`, "m").test(code)) missing.push(`${file}: ${name}`);
    }
  }
  assert.deepEqual(missing, []);
});
