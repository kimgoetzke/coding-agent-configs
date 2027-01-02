// Shared by the Changes, PRs and Branches slots. Adapted from git-panel/main.js (see NOTICE).
import { focused, layout, panes, run, setShared, shared, spaces } from "herdr";

function visibility(node, panel, shown = true) {
  if (!node) return null;
  const here = shown && !node.hidden;
  if (node.content?.mod === "git-panel" && (node.content.props?.panel ?? "changes") === panel) return here;
  const children = node.children ?? [];
  const active = node.type === "stack" && (children.find(c => c.id === node.active && !c.hidden) ?? children.find(c => !c.hidden));
  let found = null;
  for (const child of [...children, ...(node.floating ?? [])]) {
    const match = visibility(child, panel, here && (!active || child === active));
    if (match) return true;
    if (match === false) found = false;
  }
  return found;
}

export const hasBranches = () => visibility(layout(), "branches") !== null;
export const panelShown = panel => visibility(layout(), panel) === true;
// Standalone Changes windows need not have a slot in the layout.
export const visible = () => visibility(layout(), "changes") !== false;
export const onScreen = () => panelShown("changes") ||
  panes().some(p => p.mod === "git-panel" && p.tab === focused()?.tab);

// A mod pane (the diff, the editor) is in no folder: while one has the focus, the panel goes
// on showing the repository of the terminal that had it before, in that tab. With nothing
// held (a reload of the mod empties `held`, and a tab can come back with its mod pane
// focused) it is the tab's first terminal's, else the space's first terminal's. The space's
// `folder` is the last resort: it is where the space was made, often another project.
const held = new Map();
export function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  if (pane?.mod && held.has(pane.tab)) return held.get(pane.tab);
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  const at = { cwd: pane?.cwd || f?.cwd || terminalFolder(space, pane?.tab ?? f?.tab) || space?.folder, on };
  if (pane && !pane.mod) held.set(pane.tab, at);
  return at;
}
function terminalFolder(space, tab) {
  const all = panes().filter((p) => p.terminal && p.cwd), tabs = new Set((space?.tabs ?? []).map((t) => t.id));
  return (all.find((p) => p.tab === tab) ?? all.find((p) => tabs.has(p.tab)))?.cwd ?? null;
}

// Stack slots start lazily. PRs or Branches may be first after a restart.
const CHOICES = "git-panel.checkouts";
export function shareChoices(current) {
  if (JSON.stringify(shared(CHOICES) ?? {}) !== JSON.stringify(current)) setShared(CHOICES, current);
}

export function pickerTarget(panel) {
  if (!panelShown(panel)) return null;
  return { panel, tab: focused()?.tab, key: JSON.stringify(location()), place: placeKey(panelPlace()) };
}

export function selectRepo(target, repo) {
  const now = target && pickerTarget(target.panel);
  if (!now || now.tab !== target.tab || now.key !== target.key || now.place !== target.place) return;
  const choices = { ...shared(CHOICES) };
  if (repo.kind === "here") delete choices[target.key];
  else choices[target.key] = repo.root;
  shareChoices(choices);
}

export function panelPlace() {
  const at = location();
  if (!at.cwd) return null;
  const chosen = shared(CHOICES)?.[JSON.stringify(at)];
  const folder = typeof chosen === "string" && chosen ? chosen : at.cwd;
  const f = focused();
  const branch = folder === at.cwd ? panes().find(p => p.terminal && p.cwd === at.cwd &&
    (f?.pane === null ? p.terminal === f.terminal : p.tab === f?.tab))?.branch ?? null : null;
  return { folder, machine: at.on, branch };
}

// Explicit selections need not have a terminal reporting their branch.
export function placeKey(place) {
  const switched = shared("git-panel.checkout-changed");
  const at = place && switched?.root === place.folder && switched.on === place.machine ? switched.at : null;
  return JSON.stringify([place?.machine, place?.folder, place?.branch, at]);
}

// Select by URL, never by an ambiguous branch name or the currently selected fork.
export function openPull(pr, cx) {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)\/?$/i.exec(pr.url);
  const space = spaces().find(s => s.active)?.id;
  if (match && Number(match[2]) === pr.number && space && visibility(layout(), "prs") !== null) {
    setShared("pr-panel.open", { space, repo: match[1], number: pr.number, at: Date.now() });
    run("layout.select", { stack: "panel-body", child: "prs" });
  } else if (/^https?:\/\//i.test(pr.url ?? "")) cx.open_url(pr.url);
}

// Reuse the pane in this tab. An async lookup must not open it in a different tab.
export function showPane(mod, request, targetTab) {
  const f = focused(), tab = f?.tab;
  if (!tab || (targetTab && targetTab !== tab)) return false;
  const here = panes().filter(p => p.tab === tab);
  const there = here.find(p => p.mod === mod && p.terminal == null);
  const beside = here.find(p => p.pane === f.pane) ?? here[0];
  if (!there && !beside) return false;
  setShared(mod + ".open", { ...request, tab, at: Date.now() });
  if (there) {
    run("pane.focus", { pane: there.pane });
    if (mod === "git-diff") run("git-diff.focus");
  } else run("pane.split", { pane: beside.pane, direction: "right", mod, props: { tab } });
  return true;
}

export function openReview({ root, on, from, to, path, line, side, tab, url }) {
  if (!tab || !panelShown("prs") || panelPlace()?.machine !== (on ?? null)) return false;
  return showPane("git-diff", {
    root, on, path, group: null, source: { kind: "compare", from, to }, review: { line, side, url },
  }, tab);
}

// Never persist a potential write: a reload must not replay a switch. Changes
// refreshes its own Git data before handling the request.
let pendingBranch = null, generation = 0;
export function branchAction(request) {
  const tab = focused()?.tab, space = spaces().find(s => s.active)?.id;
  if (!tab || !space || !panelShown("branches") || visibility(layout(), "changes") === null) return;
  pendingBranch = { ...request, tab, space, generation: ++generation, at: Date.now() };
  run("layout.select", { stack: "panel-body", child: "changes" });
}

export function branchPending(folder, machine) {
  if (pendingBranch && Date.now() - pendingBranch.at >= 10000) pendingBranch = null;
  return !!pendingBranch && pendingBranch.folder === folder && pendingBranch.machine === machine;
}
export function takeBranchAction(folder, machine) {
  if (!branchPending(folder, machine)) return null;
  const action = pendingBranch;
  pendingBranch = null;
  return action;
}

export function matchesBranchAction(r) {
  const place = panelPlace();
  return r.generation === generation && Date.now() - r.at < 10000 && panelShown("changes") &&
    r.space === spaces().find(s => s.active)?.id && r.tab === focused()?.tab &&
    r.folder === place?.folder && r.machine === place.machine;
}
