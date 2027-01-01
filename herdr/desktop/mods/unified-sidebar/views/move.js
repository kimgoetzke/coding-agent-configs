import { hc, notify, panes, run, spaces } from "herdr";

// tab.move only reorders a space. Herdr adopts labelled terminals without a
// pane, so park first. Never close a pane: that would kill the session.
const localId = (id) => id.slice(id.indexOf("/") + 1);
const hasTab = (space, id) => space?.tabs.some((tab) => tab.id === id);
const paneOf = (address) => panes().find((p) => p.terminal === address);

async function waitFor(cx, ready) {
  for (let i = 0; i < 60; i++) {
    if (ready()) return true;
    await cx.sleep(50);
  }
  return ready();
}

async function getTerminal(address) {
  const result = await hc(["get", address, "--json"]);
  if (result.code !== 0) throw new Error(`Cannot check ${address}.`);
  const term = JSON.parse(result.stdout);
  if (term.state !== "live" || term.created_ms == null) throw new Error(`${address} is no longer live.`);
  // Keep the app’s machine-qualified address even if the remote core returns a bare ID.
  return { address, created_ms: term.created_ms, labels: term.labels };
}

async function attach(before, tab, target, cx) {
  const terminal = before.address;
  const current = await getTerminal(terminal);
  const all = spaces();
  if (current.created_ms !== before.created_ms || current.labels?.["herdr.space"] || current.labels?.["herdr.tab"] ||
      paneOf(terminal) || all.some((s) => hasTab(s, tab.id)))
    throw new Error(`Cannot confirm that ${terminal} is still parked.`);
  if (!all.some((s) => s.id === target.id && s.machine === target.machine))
    throw new Error("The destination space is no longer available.");

  const result = await hc(["label", terminal, `herdr.space=${localId(target.id)}`, `herdr.tab=${localId(tab.id)}`, "--json"]);
  if (result.code !== 0) throw new Error(`Could not attach ${terminal} to ${target.name}.`);
  const attached = await waitFor(cx, () => paneOf(terminal)?.tab === tab.id &&
    hasTab(spaces().find((s) => s.id === target.id), tab.id));
  if (!attached) throw new Error(`Could not confirm ${terminal} in ${target.name}.`);
  if (tab.named) run("tab.rename", { id: tab.id, name: tab.name });
}

async function move(a, target, cx) {
  const terminal = a.address;
  const before = await getTerminal(terminal);
  const all = spaces();
  const source = all.find((s) => s.id === a.space);
  const dest = all.find((s) => s.id === target.id);
  const tab = source?.tabs.find((t) => t.id === a.tab);
  const pane = paneOf(terminal);
  if (!tab || !dest || dest.id === source.id || dest.machine !== source.machine || !pane || pane.pane !== a.pane || pane.tab !== a.tab)
    throw new Error("The agent or space changed. Open the menu again.");
  if (tab.panes !== 1) throw new Error("Only single-pane tabs can move between spaces.");
  if (source.tabs.length === 1) throw new Error("Open another tab in the source space first so it stays open.");

  run("terminal.park", { terminal });
  const parked = await waitFor(cx, () => !paneOf(terminal) && !spaces().some((s) => hasTab(s, tab.id)));
  if (!parked) throw new Error(`Could not confirm that Herdr parked ${terminal}. Check its pane.`);
  try {
    await attach(before, tab, dest, cx);
  } catch (error) {
    // An acknowledgement can be lost. attach rechecks identity, labels and
    // pane ownership so recovery never pulls back an already adopted terminal.
    try {
      await attach(before, tab, source, cx);
    } catch {
      throw new Error(`${error.message} Check ${terminal} before retrying.`);
    }
    throw new Error(`${error.message} Restored ${terminal} to ${source.name}.`);
  }
}

export function moveAgent(agent, target, cx) {
  cx.spawn(async (cx) => {
    try {
      await move(agent, target, cx);
    } catch (error) {
      notify({ title: "Could not move agent", body: error.message, level: "error" });
    }
  });
}
