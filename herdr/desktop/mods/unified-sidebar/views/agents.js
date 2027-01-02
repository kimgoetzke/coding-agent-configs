// Modified from Better Sidebar 3.10.0 (see NOTICE).
// Adapted from Herdr's shipped agents mod, with grouping by main space and by
// name prefix. Agents in grouped or priority views; parents take their most urgent sub-agent's place.

import { div, image, svg } from "gpui-kit";
import { v_flex, h_flex, Popup } from "gpui-base";
import {
  agents,
  terminals,
  panes,
  focused,
  spaces,
  run,
  theme,
  shared,
  setShared,
  setAgentOrder,
  window,
  layout,
} from "herdr";
import { findNode } from "./find-node.js";
import { hasIDEIntegration, ideNames, idePopup } from "./ide.js";
import { moveAgent } from "./move.js";
import { loadSettings } from "../settings.js";
import { DEFAULT_SETTINGS } from "../defaults.js";
import { TEXT, CARD_GUTTER, Avatar, Card, Icon, IconButton, GroupHeader, Menu, MenuLabel, MenuOption } from "./ui.js";

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (findNode(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// To the rail (on macOS wide enough for the traffic lights), or back to the width it had.
function toggleSidebar() {
  const width = findNode(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("sidebar.width", width);
  // Mods edited before the rail went by width still read the flag.
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", {
    id: "sidebar",
    px: narrow() ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 76 : 44,
  });
}

// Drops what an agent puts before its title: a status glyph or spinner and the
// separator after it ("✦  Working", "⠋ - Thinking"), and Codex's blinking
// "[ ! ] " / "[ . ] " mark. Stops at an opening bracket or quote, so a title
// that starts with one ("[web] login") keeps it.
const clean = (s) =>
  (s ?? "")
    .replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "")
    .replace(/^\[ [!.] \] /, "")
    .trim();

function lead(tab, all) {
  const mine = all.filter((p) => p.tab === tab.id && p.terminal);
  return mine.find((p) => p.program?.agent) ?? mine.find((p) => p.focused) ?? mine[0];
}

function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((l?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling =
    live &&
    live !== (l?.terminal ?? l?.address) &&
    live !== prog &&
    !path &&
    !live.includes("@") &&
    live.toLowerCase() !== l?.program?.key;
  // A tab nobody named takes the agent's own title, else its program's name, as Herdr's tab
  // bar does: its own name is only its number.
  if ((tab.name === prog || !tab.named) && telling) return live;
  return tab.named ? tab.name : (prog ?? tab.name);
}
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
// A new report supersedes a reminder, even if the entire turn happened between
// draws. Older remote cores don't supply a timestamp; tie it to the pane then.
const reportKey = (a) => a.since ?? a.pane;
// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
const kidStatus = (k, listed) => {
  const s = listed.get(k.address) ?? k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
  { id: "space-priority", label: "By space, then priority", icon: "list-tree" },
  { id: "parent", label: "Grouped by main space", icon: "git-branch" },
  { id: "prefix", label: "Grouped by prefix", icon: "tag" },
];
const sortOf = () => {
  const id = shared("agents.sort");
  return SORTS.find((s) => s.id === id) ?? SORTS[0];
};
const SECTION = { 4: "Needs you", 3: "Done", 2: "Working", 1: "Idle" };
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };

// PR-12, INS-4 and PLAT-work, also after a folder such as feature/INS-4: capitals
// need nothing more, while lower case needs a number so herdr-mods is no prefix.
const PREFIX = /(?:^|\/)(?:([A-Z][A-Z0-9]*)-\S|([A-Za-z][A-Za-z0-9]*)-\d)/;
export function namePrefix(...names) {
  for (const name of names) {
    const match = PREFIX.exec(name ?? "");
    if (match) return (match[1] ?? match[2]).toUpperCase();
  }
  return null;
}

// How `sort` gathers agents: a group's key, heading and, for a space, whose icon it wears. Null keeps priority's sections.
function grouping(sort, tabName) {
  if (sort === "grouped" || sort === "space-priority")
    return (a) => ({ id: `sp-${a.space}`, label: a.space_name || "", space: a.space });
  if (sort === "parent") {
    const parents = shared("unified-sidebar.space-parents") ?? {};
    return (a) => {
      const parent = parents[a.space];
      return parent
        ? { id: `repo-${parent.key}`, label: parent.label, space: parent.space ?? a.space }
        : { id: `sp-${a.space}`, label: a.space_name || "", space: a.space };
    };
  }
  if (sort === "prefix")
    return (a) => {
      const prefix = namePrefix(a.space_name, tabName(a));
      return prefix
        ? { id: `prefix-${prefix}`, label: `${prefix}-` }
        : { id: "prefix-none", label: "No prefix" };
    };
  return null;
}

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// The agent's icon from the app's program table: a one-color glyph or a picture.
function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint
    ? svg(p.icon).size(size).flex_none().text_color(color)
    : image(p.icon).w(size).h(size).flex_none();
}

// What a row calls an agent: its tab's title, or failing that its own.
function agentLabel(paneByTab = new Map(), tabCounts = new Map(), tabById = null) {
  const map = tabById ?? new Map(spaces().flatMap((s) => s.tabs).map((tab) => [tab.id, tab]));
  return (a) => {
    const tab = map.get(a.tab);
    if (!tab) return a.title || a.program?.name || "";
    const pane = paneByTab.get(tab.id);
    const many = tabCounts.get(tab.id) > 1;
    return title(tab, many ? a : pane);
  };
}

// Same group next to each other, so the list reads, and next-agent keys move, in order.
// `arrange` orders the agents inside a group; the groups themselves keep their place.
function gatherGroups(list, groupOf, sortId, arrange = (members) => members) {
  const gathered = new Map();
  for (const a of list) {
    const { id } = groupOf(a);
    gathered.set(id, [...(gathered.get(id) ?? []), a]);
  }
  const ids = [...gathered.keys()];
  if (sortId === "prefix")
    ids.sort((x, y) => (x === "prefix-none") - (y === "prefix-none") || x.localeCompare(y));
  return ids.flatMap((id) => arrange(gathered.get(id)));
}

export class Agents {
  init(_props, cx) {
    this.sortOpen = false;
    this.sortFocus = cx.focus_handle();
    this.menuFocus = cx.focus_handle();
    this.folded = new Set();
    // Each agent's last state and when it changed (ms), kept across restarts.
    try {
      this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}");
    } catch {
      this.changed = {};
    }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};
    // Pins kept by this mod before Herdr kept them with the terminal: they are
    // handed over once, then the core holds them.
    try {
      this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]");
    } catch {
      this.pendingPins = [];
    }
    if (!Array.isArray(this.pendingPins)) this.pendingPins = [];
    this.migratingPins = new Set();
    this.nameBy = DEFAULT_SETTINGS.agent_name;
    cx.timer.every(30000, (cx) => cx.notify());
    // The spaces view reports problems with the settings; this one only needs the name.
    cx.spawn(async (cx) => {
      const { settings } = await loadSettings("unified-sidebar", DEFAULT_SETTINGS);
      this.nameBy = settings.agent_name;
      this.hasIDE = await hasIDEIntegration();
      cx.notify();
    });
  }

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  track(list, now, focus) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      const last = this.changed[a.address];
      if (last?.s !== s) {
        this.changed[a.address] = { s, at: now };
        dirty = true;
        continue;
      }
      const mark = last.review;
      if (!mark) continue;
      // Marking the current session must survive until we leave and return.
      // Missing focus during start-up isn't evidence that we left.
      if (a.status !== "idle" || mark.report !== reportKey(a) ||
          (!mark.waitForLeave && focus?.terminal === a.address)) {
        delete last.review;
        dirty = true;
      } else if (mark.waitForLeave && focus && focus.terminal !== a.address) {
        mark.waitForLeave = false;
        dirty = true;
      }
    }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed))
      if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
  }

  toggleReview({ address, pane, report, marked }) {
    const live = agents().find((a) => a.address === address && a.pane === pane);
    const last = this.changed[address];
    if (live?.status !== "idle" || reportKey(live) !== report) return;
    if (last?.s !== "idle" || Boolean(last.review) !== marked) return;
    if (marked) delete last.review;
    else last.review = { report, waitForLeave: focused()?.terminal === address };
    localStorage.setItem("changed", JSON.stringify(this.changed));
  }

  // Hands the pins this mod kept over to the core, which keeps them with the
  // terminal: every Herdr client shows them, and they end with the agent.
  migratePins(all) {
    const listed = new Map(all.filter((t) => t.state === "live").map((t) => [t.address, t]));
    const pending = this.pendingPins.filter((address) => {
      const terminal = listed.get(address);
      if (!terminal) return true;
      if (terminal.labels?.["herdr.pinned"]) return false;
      if (!this.migratingPins.has(address)) {
        this.migratingPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length === this.pendingPins.length) return;
    this.pendingPins = pending;
    if (pending.length) localStorage.setItem("pins", JSON.stringify(pending));
    else localStorage.removeItem("pins");
  }

  since(a) {
    return this.changed[a.address]?.at ?? 0;
  }

  rank(a) {
    return RANK[a.status] ?? 0;
  }

  // Sort menu for the lists view's tab bar.
  sortMenu() {
    return this.renderSortMenu(sortOf());
  }

  sortOptions(on = sortOf().id) {
    return SORTS.map((s) =>
      MenuOption({
        id: `sort-${s.id}`,
        icon: s.icon,
        label: s.label,
        selected: s.id === on,
        onClick: (cx) => {
          setShared("agents.sort", s.id);
          this.sortOpen = false;
          cx.notify();
        },
      }),
    );
  }

  renderSortMenu(sort) {
    return Menu({
      id: "ag-sort-menu",
      open: this.sortOpen,
      focus: this.sortFocus,
      onOpenChange: (open, cx) => {
        this.sortOpen = open;
        cx.notify();
      },
      trigger: IconButton({
        id: "ag-sort",
        icon: sort.icon,
        label: `Sort agents: ${sort.label}`,
        iconSize: 14,
        muted: true,
      }),
      children: [MenuLabel("Sort agents"), ...this.sortOptions(sort.id)],
    });
  }

  peek(addr) {
    run("terminal.peek", { terminal: addr });
  }

  // Live sub-agents grouped by parent address so tree() builds in one pass.
  liveChildrenMap(all) {
    const map = new Map();
    for (const k of all) {
      if (k.state !== "live" || !k.parent) continue;
      let list = map.get(k.parent);
      if (!list) map.set(k.parent, (list = []));
      list.push(k);
    }
    return map;
  }

  // Live sub-agents of `addr`, depth first, each with the tree lines in front of it.
  tree(all, addr, lead = [], childrenByParent = null) {
    const kids = childrenByParent
      ? (childrenByParent.get(addr) ?? [])
      : all.filter((k) => k.parent === addr && k.state === "live");
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"], childrenByParent),
      ];
    });
  }

  subRow(t, s, shown, compact) {
    const k = s.t;
    const st = kidStatus(k, this.listed);
    const pic = icon(k.program, 14, t.foreground);
    const on = k.address === shown;
    return h_flex()
      .id(`sub-${k.address}`)
      .pl(39)
      .pr(8)
      .rounded(8)
      .h(26)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12.5)
      .when(on, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover))
      .on_click(() =>
        this.listed.has(k.address)
          ? run("pane.focus", { terminal: k.address })
          : this.peek(k.address),
      )
      .children(
        s.lines.map((l) =>
          div()
            .self_start()
            .mt(-4)
            .w(9)
            .h(17)
            .mr(4)
            .flex_none()
            .when(Boolean(l), (el) => el.border_l(1.5).border_color(t.input))
            .when(l === "└" || l === "├", (el) => el.border_b(1.5).rounded_bl(6)),
        ),
      )
      .when(Boolean(pic), (el) => el.child(div().mr(8).child(pic)))
      .child(
        div()
          .flex_1()
          .truncate()
          .text_color(on ? t.foreground : t.muted)
          .child(k.name || k.template || k.program?.name || k.address),
      )
      .child(this.status(t, { status: st }, compact));
  }

  // compact: a ! for blocked where a header already says "Needs you".
  status(t, a, compact = false) {
    const color = t[a.status] ?? t.dim;
    if (a.status === "working")
      return Icon("spinner").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (a.status === "blocked" && compact)
      return div()
        .size(14)
        .flex_none()
        .rounded(4)
        .bg(t.blocked + "26")
        .text_size(TEXT.avatar)
        .font_bold()
        .text_color(t.blocked)
        .flex()
        .items_center()
        .justify_center()
        .child("!");
    if (a.status === "blocked")
      return div()
        .flex_none()
        .px(6)
        .h(18)
        .rounded(5)
        .bg(t.blocked + "26")
        .text_size(TEXT.avatar)
        .font_semibold()
        .text_color(t.blocked)
        .flex()
        .items_center()
        .child("Needs you");
    // Idle: a ring; done: a dot.
    if (a.status === "idle")
      return div()
        .size(7)
        .mx(3)
        .flex_none()
        .rounded(4)
        .border(1.5)
        .border_color(t.idle ?? t.dim);
    return div()
      .size(7)
      .mx(3)
      .flex_none()
      .rounded(4)
      .bg(a.status === "done" ? color : t.dim + "00");
  }

  // opts, from the lists view: `view` already read, `heading: false` under its tabs.
  render(opts = {}) {
    const t = theme();
    const view = opts.view ?? this.readView();
    setAgentOrder(view.list.map((a) => a.address));
    const rows = view.collapsed
      ? view.list.flatMap((a, i) => this.agentWithSubs(a, i, view, t))
      : view.groups.map((group) => Card(`card-${group.id}`, this.groupRows(group, view, t)));

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      // Under the lists view's tabs, the tab bar's space divides it instead.
      .when(opts.heading !== false, (el) => el.border_t(1).border_color(t.border))
      .text_size(TEXT.body)
      .when(!view.collapsed && opts.heading !== false, (el) => el.child(this.heading(view.sort, t)))
      .when(view.list.length === 0 && !view.collapsed, (el) => el.child(this.emptyMessage(t)))
      .child(
        v_flex()
          .id("ag-list")
          .flex_1()
          .min_h(0)
          .pl(view.collapsed ? 0 : 8)
          .pr(view.collapsed ? 0 : CARD_GUTTER)
          .overflow_y_scrollbar()
          .mode("always")
          .children(rows),
      )
      .when(view.collapsed, (el) => el.child(this.expandRow(t)));
  }

  // ── What to show ──────────────────────────────────────────────────────────

  // Everything one render needs: the agents in order, in their groups.
  readView() {
    const sort = sortOf();
    const all = terminals();
    const now = Date.now();
    const reported = agents();
    const focus = focused();
    this.listed = new Map(reported.map((a) => [a.address, a.status]));
    this.track(reported, now, focus);
    // Only the sidebar sees the override. Keep the original activity timestamp.
    const unordered = reported.map((a) => this.changed[a.address]?.review ? { ...a, status: "done" } : a);
    this.migratePins(all);
    // A kept sub-agent (one with a pane) is in agents() too: where a tree shows
    // it, it gets no row of its own, unless it's pinned.
    const childrenByParent = this.liveChildrenMap(all);
    const nested = new Set(
      unordered.flatMap((a) => this.tree(all, a.address, [], childrenByParent).map((s) => s.t.address)),
    );
    const shown = unordered.filter((a) => a.pinned || !nested.has(a.address));

    const byPriority = sort.id === "priority";
    const spacePriority = sort.id === "space-priority";
    const urgency = this.urgencies(shown, all, childrenByParent);
    const ordered = byPriority ? this.byUrgency(shown, urgency) : shown;
    const pinned = ordered.filter((a) => a.pinned);
    const unpinned = ordered.filter((a) => !a.pinned);

    const sp = spaces();
    const tabById = new Map();
    for (const s of sp) {
      for (const tab of s.tabs ?? []) tabById.set(tab.id, tab);
    }
    const allPanes = panes();
    const panesByTab = new Map();
    for (const p of allPanes) {
      let list = panesByTab.get(p.tab);
      if (!list) panesByTab.set(p.tab, (list = []));
      list.push(p);
    }
    const paneByTab = new Map();
    for (const [id, tab] of tabById) {
      const p = lead(tab, panesByTab.get(id) ?? []);
      if (p) paneByTab.set(id, p);
    }
    const tabCounts = new Map();
    for (const a of shown) tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);
    const label = agentLabel(paneByTab, tabCounts, tabById);
    const groupOf = grouping(sort.id, label);
    const rest = groupOf
      ? gatherGroups(
          unpinned,
          groupOf,
          sort.id,
          spacePriority ? (members) => this.byUrgency(members, urgency) : undefined,
        )
      : unpinned;
    const list = [...pinned, ...rest];
    return {
      sort,
      count: shown.length,
      all,
      sp,
      allPanes,
      editors: ideNames(this.hasIDE),
      panesByTab,
      childrenByParent,
      model: shown,
      now,
      byPriority,
      spacePriority,
      urgency,
      collapsed: narrow(),
      shown: focus?.agent,
      shownTab: focus?.tab,
      list,
      label,
      colors: (groupOf && shared("space.colors")) || {},
      groups: this.makeGroups(pinned, rest, groupOf, byPriority, urgency),
    };
  }

  // An agent's urgency is its own or its most urgent sub-agent's.
  urgencies(list, all, childrenByParent = null) {
    const kids = (a) =>
      this.tree(all, a.address, [], childrenByParent).map((s) => RANK[kidStatus(s.t, this.listed)] ?? 0);
    return new Map(list.map((a) => [a.address, Math.max(this.rank(a), ...kids(a))]));
  }

  groupStatus(members, urgency) {
    const rank = members.reduce((top, a) => Math.max(top, urgency.get(a.address)), RANK.idle);
    return SECTION_STATUS[rank];
  }

  byUrgency(list, urgency) {
    const rankOf = (a) => urgency.get(a.address);
    return [...list].sort(
      (x, y) => rankOf(y) - rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq,
    );
  }

  // Groups in list order: spaces (grouped) or priority sections. Agents of a
  // space are next to each other in agents(), so neighbours make a group.
  makeGroups(pinned, rest, groupOf, byPriority, urgency) {
    const groups = pinned.length
      ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }]
      : [];
    for (const a of rest) {
      const rank = urgency.get(a.address) || RANK.idle;
      const group = groupOf ? groupOf(a) : { id: `sec-${rank}`, label: SECTION[rank] };
      if (groups.at(-1)?.id === group.id) groups.at(-1).members.push(a);
      else
        groups.push({ ...group, status: byPriority ? SECTION_STATUS[rank] : null, members: [a] });
    }
    return groups;
  }

  toggleFold(id, cx) {
    if (!this.folded.delete(id)) this.folded.add(id);
    cx.notify();
  }

  // ── Drawing ───────────────────────────────────────────────────────────────

  heading(sort, t) {
    return h_flex()
      .px(16)
      .h(41)
      .pt(14)
      .pb(5)
      .flex_none()
      .items_center()
      .justify_between()
      .child(div().text_size(TEXT.label).font_medium().text_color(t.dim).child("Agents"))
      .child(this.renderSortMenu(sort));
  }

  emptyMessage(t) {
    return div()
      .px(12)
      .text_size(TEXT.small)
      .text_color(t.dim)
      .child(
        "No agent status yet. Agents show up here when they report their status. Older versions and agents inside tmux may not.",
      );
  }

  // Under the compact rail, the way back to the full sidebar.
  expandRow(t) {
    return h_flex()
      .h(28)
      .items_center()
      .justify_center()
      .child(
        div()
          .id("collapse")
          .text_size(TEXT.body)
          .text_color(t.dim)
          .hover((s) => s.text_color(t.foreground))
          .on_click(toggleSidebar)
          .child("»"),
      );
  }

  groupRows(group, view, t) {
    return [this.groupHeader(group, view, t), ...this.memberRows(group, view, t)];
  }

  // A group's agents, under their states where the view has those; none while it's folded.
  memberRows(group, view, t) {
    const sections = view.spacePriority && group.id !== "pinned";
    let last = null;
    return this.folded.has(group.id)
      ? []
      : group.members.flatMap((a, i) => {
          const rows = this.agentWithSubs(a, i, view, t);
          const rank = view.urgency.get(a.address) || RANK.idle;
          if (!sections || rank === last) return rows;
          last = rank;
          const count = group.members.filter((m) => (view.urgency.get(m.address) || RANK.idle) === rank).length;
          return [this.sectionLabel(`${group.id}-sec-${rank}`, SECTION[rank], count, t, t[SECTION_STATUS[rank]]), ...rows];
        });
  }

  // Inside a space's group, what its next rows share and how many there are.
  sectionLabel(id, label, count, t, color = null) {
    return h_flex()
      .id(id)
      .h(22)
      .flex_none()
      .px(8)
      .gap(5)
      .items_center()
      .text_size(TEXT.caption)
      .child(div().text_color(color ?? t.dim).child(label))
      .child(div().text_color(t.dim).child(String(count)));
  }

  // A folded group's most urgent state, or null when nothing in it is going on.
  foldedStatus(group, t) {
    const top = group.members.reduce(
      (most, a) => ((RANK[a.status] ?? 0) > (RANK[most] ?? 0) ? a.status : most),
      null,
    );
    return this.folded.has(group.id) && top && top !== "idle" ? this.status(t, { status: top }, true) : null;
  }

  // Folded, a group's header also says its most urgent state.
  groupHeader(group, view, t) {
    const folded = this.folded.has(group.id);
    return GroupHeader({
      id: group.id,
      label: group.label,
      count: group.members.length,
      labelColor: t[group.status],
      folded,
      icon: group.space ? Avatar(group.label, view.colors[group.space]) : null,
      action: view.byPriority ? null : this.foldedStatus(group, t),
      onClick: (cx) => this.toggleFold(group.id, cx),
    });
  }

  agentWithSubs(a, i, view, t) {
    if (view.collapsed) return [this.railRow(a, i, t)];
    const subs = this.tree(view.all, a.address, [], view.childrenByParent);
    let row = this.agentRow(a, subs, view, t);
    if (this.menuPane === a.pane) row = this.agentMenu(a, row, view, t);
    if (this.folded.has(a.address)) return [row];
    return [row, ...subs.map((s) => this.subRow(t, s, view.shown, view.byPriority || view.spacePriority))];
  }

  railRow(a, i, t) {
    return h_flex()
      .id(`ag-${a.address}`)
      .h(26)
      .px(8)
      .flex_none()
      .items_center()
      .gap(4)
      .hover((s) => s.bg(t.hover))
      .on_click(() => run("pane.focus", { pane: a.pane }))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .whitespace_nowrap()
          .text_right()
          .text_color(t.muted)
          .child(String(i + 1)),
      )
      .child(
        h_flex()
          .w(14)
          .flex_none()
          .items_center()
          .justify_center()
          .child(this.status(t, a, true)),
      );
  }

  agentMenu(a, row, view, t) {
    const marked = Boolean(this.changed[a.address]?.review);
    const review = { address: a.address, pane: a.pane, report: reportKey(a), marked };
    const source = view.sp.find((s) => s.id === a.space);
    const choices = view.sp.filter((s) => s.id !== a.space && s.machine === source?.machine);
    const dismiss = (cx) => {
      this.menuPane = null;
      cx.notify();
    };
    const cwd = source && !source.machine && !a.address.includes("/")
      && view.allPanes.find(p => p.pane === a.pane && p.terminal === a.address)?.cwd;
    const editors = cwd ? view.editors : [];
    const divider = () => div().mx(7).my(4).h(1).flex_none().bg(t.border);
    const body = v_flex()
      .id(`move-${a.address}`)
      .w(236).max_h(320).p(5).rounded(8).border_1().border_color(t.border)
      .bg(t.popover).text_color(t.foreground).overflow_y_scrollbar()
      .track_focus(this.menuFocus)
      .on_mouse_down_out((_e, cx) => dismiss(cx))
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        dismiss(cx);
      })
      .when(a.status === "idle" || marked, (el) => el.child(MenuOption({
        id: `review-${a.address}`,
        icon: "check",
        label: marked ? "Clear mark" : "Mark as done",
        onClick: (cx) => {
          cx.stop_propagation();
          if (this.menuPane !== review.pane) return;
          this.toggleReview(review);
          dismiss(cx);
        },
      })).child(divider()))
      .child(MenuLabel("Move to space…"))
      .when(!choices.length, (el) => el.child(MenuLabel("No other space on this machine")))
      .children(choices.map((space) => MenuOption({
        id: `move-to-${space.id}`,
        icon: "layers",
        label: choices.some((s) => s.id !== space.id && s.name === space.name) ? `${space.name} (${space.index})` : space.name,
        onClick: (cx) => {
          cx.stop_propagation();
          if (this.menuPane !== a.pane) return;
          dismiss(cx);
          moveAgent(a, space, cx);
        },
      })))
      .when(editors.length > 0, el => el.child(divider()).child(MenuLabel("Open with…")))
      .children(editors.map((editor, i) => MenuOption({
        id: `ide-${a.address}-${i}`,
        icon: "monitor",
        label: editor,
        onClick: cx => {
          cx.stop_propagation();
          if (this.menuPane !== a.pane) return;
          dismiss(cx);
          idePopup(cwd, { editor });
        },
      })));
    return Popup.new(`destinations-${a.address}`, row).anchor("bottom_left").content(body);
  }

  agentRow(a, subs, view, t) {
    const pic = icon(a.program, 16, t.foreground);
    const hovered = this.hovered === a.address;
    const when = this.since(a);
    // An agent on another machine (`vps/t7`) says which.
    const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
    return h_flex()
      .id(`ag-${a.address}`)
      .px(8)
      .h(30)
      .flex_none()
      .rounded(8)
      .items_center()
      .gap(9)
      .when(a.focused, (el) => el.bg(t.selected))
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_hover((on, cx) => {
        if (on) this.hovered = a.address;
        else if (hovered) this.hovered = null;
        cx.notify();
      })
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.menuPane = a.pane;
        this.menuFocus.focus();
        cx.notify();
      })
      .on_click(() => run("pane.focus", { pane: a.pane }))
      .when(Boolean(pic), (el) => el.child(this.agentIcon(a, pic, subs)))
      .child(this.agentName(a, view, t))
      .when(Boolean(machine), (el) =>
        el.child(div().text_size(TEXT.badge).text_color(t.dim).child(machine)),
      )
      .when(subs.length > 0, (el) => el.child(this.foldButton(a, subs, t)))
      .when(hovered, (el) => el.child(this.pinButton(a, t)))
      .when(!hovered && Boolean(when), (el) =>
        el.child(
          div()
            .flex_none()
            .text_size(TEXT.caption)
            .text_color(t.dim)
            .child(duration(view.now - when)),
        ),
      )
      .child(this.status(t, a, (view.byPriority || view.spacePriority) && !a.pinned));
  }

  // A tab with no agent, under its space in the lists view: its program and its name.
  tabRow(w, tab, lit, t, view = null) {
    const tabPanes = view?.panesByTab
      ? (view.panesByTab.get(tab.id) ?? [])
      : panes().filter((p) => p.tab === tab.id);
    const l = lead(tab, tabPanes);
    // The tab's title, as Herdr's tab bar shows it: unnamed, its program, not its number.
    const prog = l?.program?.name;
    const name = tab.named ? tab.name : (prog ?? tab.name);
    // A mod's pane runs no program, but any of them may publish its own icon in
    // shared("pane-heads"), as a file tab does, else the mod may publish one, as Better Tabs reads them.
    const mods = tabPanes.filter((p) => p.mod);
    const heads = view ? (view.paneHeads ??= shared("pane-heads") ?? {}) : (shared("pane-heads") ?? {});
    const head = heads[mods.find((p) => heads[p.pane]?.icon)?.pane];
    const icons = view ? (view.modIcons ??= shared("mod-icons") ?? {}) : (shared("mod-icons") ?? {});
    const pub = head
      ? { icon: head.icon, tint: !head.color }
      : { icon: icons[mods[0]?.mod], tint: true };
    const pic = icon(l?.program, 16, t.dim) ?? icon(pub, 16, t.dim);
    return h_flex()
      .id(`tab-${tab.id}`)
      .px(8)
      .h(30)
      .flex_none()
      .rounded(8)
      .items_center()
      .gap(9)
      .when(lit, (el) => el.bg(t.selected))
      .when(Boolean(view?.editors?.length && l?.cwd && !w.machine && !l.terminal.includes("/")), el =>
        el.on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          idePopup(l.cwd);
        }))
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => {
        run("space.select", { id: w.id });
        run("tab.select", { id: tab.id });
      })
      .child(pic ?? div().w(16).flex_none())
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(5)
          .items_center()
          .child(div().min_w(0).truncate().text_color(lit ? t.foreground : t.muted).child(name))
          .when(Boolean(prog) && prog !== name, (el) => el.child(this.programName(prog, t))),
      );
  }

  // The program, quietly after a row's name under its space.
  programName(prog, t) {
    return div().flex_1().min_w(0).truncate().text_size(TEXT.caption).text_color(t.dim).child(prog);
  }

  // With sub-agents, clicking the icon folds them.
  agentIcon(a, pic, subs) {
    return div()
      .id(`agent-fold-${a.address}`)
      .when(subs.length > 0, (el) =>
        el.on_click((_e, cx) => {
          cx.stop_propagation();
          this.toggleFold(a.address, cx);
        }),
      )
      .child(pic);
  }

  // What a row is called: its tab's title, as Herdr's tab bar shows it, or with
  // `agent_name: "title"` the terminal's live title, what the agent says it's doing.
  // Either falls back to the other. The icon says which agent it is.
  rowName(a, label) {
    const tab = label || a.tab_name;
    return this.nameBy === "title" ? clean(a.title) || tab : tab;
  }

  // The row's name, then quietly its space; nested under its space's row, its program.
  agentName(a, view, t) {
    const label = view.label(a);
    // Its heading already names the space, unless the agent sits under Pinned.
    const underSpace = view.nested || (view.spacePriority && !a.pinned);
    const namesSpace = !underSpace;
    const name = this.rowName(a, label);
    const prog = a.program?.name;
    const idle = a.status === "idle" && !a.focused;
    return h_flex()
      .flex_1()
      .min_w(0)
      .gap(5)
      .items_center()
      .child(
        div()
          .min_w(0)
          .max_w(namesSpace ? 140 : 200)
          .truncate()
          .text_color(idle ? t.muted : t.foreground)
          .child(name),
      )
      // The space, quietly after the name.
      .when(namesSpace && Boolean(a.space_name), (el) =>
        el.child(div().flex_1().min_w(0).truncate().text_size(TEXT.caption).text_color(t.dim).child(a.space_name)),
      )
      // Under its space, the program instead.
      .when(underSpace && Boolean(prog) && prog !== name, (el) => el.child(this.programName(prog, t)));
  }

  // The fold chevron; folded, the count too, colored by the most urgent one.
  foldButton(a, subs, t) {
    const statuses = subs.map((s) => kidStatus(s.t, this.listed));
    const top = statuses.reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);
    const open = !this.folded.has(a.address);
    return div()
      .id(`fold-${a.address}`)
      .h(18)
      .px(3)
      .gap(3)
      .flex()
      .items_center()
      .rounded(4)
      .text_size(TEXT.caption)
      .text_color(open ? t.dim : (t[top] ?? t.dim))
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.toggleFold(a.address, cx);
      })
      .child(Icon(`chevron-${open ? "down" : "right"}`, 11))
      .when(!open, (el) => el.child(String(subs.length)));
  }

  pinButton(a, t) {
    const pinned = a.pinned;
    return div()
      .id(`pin-${a.address}`)
      .flex_none()
      .p(2)
      .rounded(4)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(pinned ? "Unpin" : "Pin to the top")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run("terminal.pin", { terminal: a.address, pinned: !pinned });
        // The row moves away from under the pointer, and no hover-out comes.
        this.hovered = null;
        cx.notify();
      })
      .child(Icon(pinned ? "pin-off" : "pin", 13));
  }
}
