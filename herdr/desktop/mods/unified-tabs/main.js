// Modified from Herdr's sheet-tabs mod 0.1.21 (see NOTICE).
import { View, div, svg, image, PathBuilder, Background } from "gpui-kit";
import { Button, h_flex, v_flex, ScrollHandle } from "gpui-base";
import { dockTarget, dockSource, changeDock } from "./dock.js";
import { notify, spaces, panes, focused, exec, checking, keys, nextCommand, run, openOverlay, closeOverlay, props, theme, window, shared, setShared, layout, settings } from "herdr";
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode, railWidth, sidebarMode, sidebarWidthKey, resizeSidebar, rememberWidth, toggleSidebar, hideSidebar, showSidebar } from "./sidebar.js";


// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
const TAB_HEIGHT = 35;
const DISMISS_WINDOW_MS = 3000;
const PANEL_PAD = 5;
const VIEW_TOOL_GAP = 6;
const VIEW_TOOLS_WIDTH = 2 * 28 + VIEW_TOOL_GAP + 13; // Divider with 6px either side.
const PANELS = {
  files: { label: "Files", icon: "mods/files/file.svg", width: 64 },
  changes: { label: "Changes", icon: "mods/changes/changes.svg", width: 86 },
  prs: { label: "PRs", icon: "mods/git-panel/prs/icons/pull-request.svg", width: 62 },
  branches: { label: "Branches", icon: "mods/git-panel/branches/icons/git-branch.svg", width: 92 },
};

function panelOrder() {
  const ids = Object.keys(PANELS);
  try {
    const saved = JSON.parse(localStorage.getItem("panel-order"));
    if (Array.isArray(saved)) return [...new Set([...saved.filter(id => ids.includes(id)), ...ids])];
  } catch {}
  return ids;
}

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

// Black or white text, whichever reads better on a program's background.
function inkOn(hex) {
  const lin = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const [r, g, b] = [1, 3, 5].map(i => lin(parseInt(hex.slice(i, i + 2), 16)));
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? "#000000" : "#ffffff";
}

function mix(background, foreground, weight) {
  return "#" + [1, 3, 5].map(i => {
    const base = parseInt(background.slice(i, i + 2), 16);
    const ink = parseInt(foreground.slice(i, i + 2), 16);
    return Math.round(base + (ink - base) * weight).toString(16).padStart(2, "0");
  }).join("");
}

function agentPane(here, last) {
  return here.find(p => p.terminal && p.pane === last)
    ?? here.find(p => p.terminal && p.program?.agent)
    ?? here.find(p => p.terminal);
}

// Never send pane.close to a terminal: it would end its process.
function isSideView(p) {
  return p.pane && p.terminal === null && (p.mod === "git-diff" || p.mod === "file-editor");
}

// git-diff.shown identifies revisions by a single SHA or a comparison range.
function sameDiff(ask, shown) {
  const s = ask.source;
  const source = s.kind === "work" ? "work" : s.kind === "compare" ? `${s.from}..${s.to}` : s.sha;
  return shown?.root === ask.root && (shown.on ?? null) === (ask.on ?? null)
    && shown.source === source && shown.path === ask.path && shown.group === (ask.group ?? "files");
}

function viewHint(bindings, action, label) {
  const shortcut = bindings.find(k => k.action === "unified-tabs." + action)?.keys;
  if (!shortcut) return label;
  const chord = shortcut.split("-").map(key => key.charAt(0).toUpperCase() + key.slice(1)).join("+");
  return `${label} (${chord})`;
}

function splitIcon(edge, t) {
  return svg("mods/pane/split-" + edge + ".svg").size(14).flex_none().text_color(t.accent);
}

function shownPanel(panel, body) {
  return panel && !panel.hidden ? body?.active ?? null : null;
}

function savedPanels() {
  try {
    const panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    if (panels && typeof panels === "object" && !Array.isArray(panels)) return panels;
  } catch {}
  return {};
}

export default class Tabs extends View {
  // Herdr zooms split panes, but the right panel belongs to the layout.
  hiddenPanels = new Map();

  init(_props, cx) {
    if (props()?.preview) {
      this.preview = props().preview;
      return;
    }
    if (props()?.dock) {
      this.dock = props().dock;
      return;
    }
    // Opened as the popup listing tabs scrolled out of view.
    if (props()?.hidden) {
      this.menu = { ids: props().hidden, at: 0, focus: cx.focus_handle(), scroll: ScrollHandle.new() };
      this.menu.focus.focus();
      return;
    }
    this.drag = null;
    this.panelOrder = panelOrder();
    this.scroll = ScrollHandle.new();
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    this.shown = [];
    this.widths = new Map();
    this.lastTerminal = new Map();
    this.diffAt = shared("git-diff.open")?.at;
    this.edges = { left: [], right: [] };
    if (!checking()) cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        this.viewCommand(command, cx);
      }
    });
  }

  viewCommand(command, cx, tab = this.selected) {
    const close = command === "close-side-views";
    if (!close && command !== "focus-agent") return;
    const focus = focused();
    if (!tab || focus?.tab !== tab) return;
    const space = spaces().find(s => s.active);
    if (!space?.tabs.some(t => t.active && t.id === tab)) return;
    const here = panes().filter(p => p.tab === tab);
    const target = here.find(p => p.terminal && p.pane === focus.pane) ?? agentPane(here, this.lastTerminal.get(tab));
    if (!target) return;
    const root = layout();
    const panel = shownPanel(findNode(root, "panel"), findNode(root, "panel-body"));
    const hidden = this.hiddenPanels.get(tab);
    const pane = target.pane;

    if (close) {
      const sideViews = here.filter(isSideView);
      if (!panel && !hidden && !sideViews.length) return;
      if (target.zoomed) run("pane.zoom", { pane });
      if (panel || hidden) this.choosePanel(space, null, cx);
      for (const view of sideViews) run("pane.close", { pane: view.pane });
      run("pane.focus", { pane });
      cx.notify();
      return;
    }

    if (target.zoomed || hidden) {
      if (target.zoomed) run("pane.zoom", { pane });
      if (hidden) this.choosePanel(space, hidden, cx);
    } else {
      if (panel) {
        this.hiddenPanels.set(tab, panel);
        this.showPanel(null, cx);
      }
      // Zoom already focuses the pane. A single terminal cannot zoom.
      run(here.length > 1 ? "pane.zoom" : "pane.focus", { pane });
    }
    cx.notify();
  }

  closeLayer() {
    if (this.layer) closeOverlay(this.layer);
    this.layer = null;
  }

  close() {
    this.closeLayer();
  }

  // A mod can only draw outside its own block through an overlay. The tab
  // row still observes the drag, including the release over a terminal.
  dragLayer(t) {
    const { box, blocked } = this.preview;
    const colour = blocked ? t.ansi1 : t.accent;
    return div().id("drag-layer").relative().size_full().cursor_grabbing()
      .when(box, el => el.child(div().id("dock-preview").absolute()
        .when(blocked, el => el.cursor_not_allowed()).when(!blocked, el => el.cursor_grabbing())
        .left(box.left).top(box.top).w(box.width).h(box.height)
        .rounded(9).border(2).border_color(colour + "b0").bg(colour + "26")));
  }

  cancelDrag(cx) {
    if (!this.drag) return;
    this.closeLayer();
    this.drag = null;
    cx.notify();
  }

  dropEdge(drag, e) {
    if (!drag?.moving || drag.group !== "tabs" || !e.bounds || !(e.local_position?.y > e.bounds.height)
        || drag.owner !== this.selected || this.writingDock) return null;
    const root = layout(), panel = findNode(root, "panel"), margin = findNode(root, "sheet-left-margin");
    const target = dockTarget(e, globalThis.window.viewport_size().height, settings().zoom,
      panel && !panel.hidden ? panel.size?.px ?? 368 : 0, margin && !margin.hidden ? margin.size?.px ?? 8 : 0,
      Boolean(this.pair));
    if (!target || this.pair) return target;
    const spec = dockSource(drag.space, drag.owner, drag.id);
    return spec ? { spec, ...target } : null;
  }

  updateDock(spec, edge, cx) {
    if (checking() || this.writingDock) return;
    this.writingDock = true;
    cx.spawn(async cx => {
      try { await changeDock(spec, edge); }
      catch (error) { notify({ title: "Could not change split", body: String(error), level: "error" }); }
      finally { this.writingDock = false; cx.notify(); }
    });
  }

  splitHeader(t) {
    const spec = this.dock;
    const source = spaces().find(s => s.id === spec.space)?.tabs.find(tab => tab.id === spec.tab);
    const lead = panes().find(p => p.tab === spec.tab && p.terminal === spec.terminal);
    const active = focused()?.pane === null && focused()?.terminal === spec.terminal;
    const confirming = this.dismissUntil > Date.now();
    const background = lead?.program_background ?? t.background;
    const dismiss = cx => {
      this.dismissTimer?.cancel();
      this.dismissUntil = 0;
      this.updateDock(spec, null, cx);
    };
    return h_flex().id("split-header").size_full().items_center().px(14).gap(8)
      .bg(confirming ? mix(background, t.ansi1, 0.09) : background)
      .text_color(active ? t.foreground : t.muted).text_size(12.5).cursor_pointer()
      .on_click((_e, cx) => {
        if (this.writingDock) return;
        const now = Date.now();
        if (now < this.dismissUntil) return dismiss(cx);
        if (lead) run("pane.focus", { terminal: spec.terminal });
        this.dismissTimer?.cancel();
        this.dismissUntil = now + DISMISS_WINDOW_MS;
        this.dismissTimer = cx.timer.after(DISMISS_WINDOW_MS, cx => {
          this.dismissUntil = 0;
          cx.notify();
        });
        cx.notify();
      })
      .child(svg("mods/workspace-chrome/terminal.svg").size(14))
      .child(div().flex_1().min_w(0).truncate().child(source ? label(source, lead) : "Split unavailable"))
      .when(confirming, el => el.child(div().id("dismiss-hint").flex_none()
        .text_size(12).text_color(t.ansi1).child("Click again to remove split")))
      .child(div().id("undock").size(22).rounded(5).flex().items_center().justify_center()
        .hover(s => s.bg(t.hover)).tooltip("Remove split and keep both tabs").accessibility_label("Remove split")
        .on_click((_e, cx) => { cx.stop_propagation(); dismiss(cx); }).child(svg("mods/pane/close.svg").size(13)));
  }

  follow(e, cx) {
    const d = this.drag;
    if (!d) return;
    if (e.pressed_button !== "left") return this.cancelDrag(cx);
    if (!d.moving && Math.hypot(e.position.x - d.x, e.position.y - d.y) >= 4 * settings().zoom) {
      d.moving = true;
      cx.notify();
    }
    if (!d.moving) return;
    const drop = this.dropEdge(d, e);
    const below = e.bounds && e.local_position?.y > e.bounds.height;
    if (this.layer && (!below || d.drop?.edge !== drop?.edge)) this.closeLayer();
    if (below && !this.layer) {
      this.layer = openOverlay({ mod: "unified-tabs", kind: "window", frame: "none", width: 1, height: 1,
        props: { preview: { box: drop?.box ?? null, blocked: drop?.edge === "blocked" } } });
    }
    d.drop = drop;
  }

  // Full-height slots include the padding between controls. The pointer's
  // half of the slot determines which edge will receive the dragged item.
  reorderable(slot, group, id, order, select, move, t) {
    const d = this.drag;
    const dragging = d?.group === group && d.moving;
    const marker = dragging && d.over === id;
    const destination = (drag, e) => {
      const from = order.indexOf(drag.id), to = order.indexOf(id);
      if (from < 0 || from === to || !e.bounds?.width || !e.local_position) return null;
      const after = e.local_position.x >= e.bounds.width / 2;
      // Removing the source shifts later insertion points left by one.
      const index = to + Number(after) - Number(from < to);
      return index === from ? null : { index, after };
    };
    return slot.cursor_grab()
      .when(d?.moving, el => el.cursor_grabbing())
      .when(dragging && d.id === id, el => el.opacity(0.48))
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        if (group === "tabs" && e.click_count === 2) {
          this.cancelDrag(cx);
          run("tab.rename", { id });
          return;
        }
        this.closeLayer();
        this.drag = { group, id, x: e.position.x, y: e.position.y, space: this.spaceId, owner: this.selected };
      })
      .on_mouse_move((e, cx) => {
        const drag = this.drag;
        if (!drag?.moving || drag.group !== group) return;
        const target = destination(drag, e);
        const over = target ? id : null;
        if (drag.over === over && drag.after === target?.after) return;
        drag.over = over;
        drag.after = target?.after;
        cx.notify();
      })
      .on_hover((hovered, cx) => {
        if (!hovered && this.drag?.group === group && this.drag.over === id) {
          this.drag.over = null;
          cx.notify();
        }
      })
      .on_mouse_up("left", (e, cx) => {
        const drag = this.drag;
        this.cancelDrag(cx);
        if (!drag || drag.group !== group) return;
        if (!drag.moving) {
          if (drag.id === id) select(cx);
          return;
        }
        const target = destination(drag, e);
        if (target) move(drag.id, target.index);
      })
      .when(marker, el => el.child(div().id("drop-marker").absolute().top(5).bottom(5).w(3).rounded(2).bg(t.accent)
        .when(d.after, line => line.right(0)).when(!d.after, line => line.left(0))));
  }

  // The scroll position only settles after layout: look once things have moved.
  measure(cx) {
    if (!this.shown.length || this.measuring) return;
    this.measuring = cx.timer.after(30, cx => {
      this.measuring = null;
      // Size observers schedule a fresh measurement when the strip gets space.
      const next = this.hidden(), key = e => `${e.left}|${e.right}`;
      if (key(next) !== key(this.edges)) { this.edges = next; cx.notify(); }
    });
  }

  // Tabs at least partly scrolled out of view on each side, nearest first.
  hidden() {
    const off = this.scroll.offset().x, view = this.scroll.viewport_size().width;
    const left = [], right = [];
    if (view <= 0) return { left, right };
    let x = 0;
    for (const { id } of this.shown) {
      const w = this.widths.get(id);
      if (w === undefined) return this.edges;
      if (x < off - 1) left.unshift(id);
      else if (x + w > off + view + 1) right.push(id);
      x += w;
    }
    return { left, right };
  }

  movePanel(id, index, visible) {
    const next = visible.slice();
    next.splice(next.indexOf(id), 1);
    next.splice(index, 0, id);
    // Disabled buttons keep their place when the user turns them back on.
    this.panelOrder = this.panelOrder.map(key => visible.includes(key) ? next.shift() : key);
    if (!checking()) localStorage.setItem("panel-order", JSON.stringify(this.panelOrder));
  }

  // Only scan the visible checkout. Schedule the next read after this one
  // finishes so a slow repository never builds up a queue of Git processes.
  trackChanges(cwd, on, cx) {
    if (checking() || (this.changes?.cwd === cwd && this.changes?.on === on)) return;
    this.changes?.timer.cancel();
    this.changes = null;
    if (!cwd) return;
    const current = this.changes = { cwd, on, dirty: false };
    const scan = cx => {
      if (this.changes !== current) return;
      if (window()?.active === false) {
        current.timer = cx.timer.after(1000, scan);
        return;
      }
      cx.spawn(async cx => {
        let dirty = false;
        try {
          const status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false",
            "status", "--porcelain=v1", "--no-renames", "--untracked-files=normal"], { cwd, on, timeout: 10000 });
          dirty = status.code === 0 && status.stdout.length > 0;
        } catch { /* No Git, a missing folder or a disconnected machine: show no badge. */ }
        if (this.changes !== current) return;
        current.timer = cx.timer.after(on ? 10000 : 3000, scan);
        if (current.dirty !== dirty) { current.dirty = dirty; cx.notify(); }
      });
    };
    current.timer = cx.timer.after(0, scan);
  }

  savePanel(space, value) {
    const panels = savedPanels();
    if (checking() || panels[space] === value) return;
    localStorage.setItem("panels", JSON.stringify({ ...panels, [space]: value }));
  }

  showPanel(value, cx) {
    const pending = { want: value };
    this.pending = pending;
    // The commands and a reset can both land before the next paint.
    cx.timer.after(1000, cx => {
      if (this.pending !== pending) return;
      this.pending = null;
      cx.notify();
    });
    if (value) {
      run("layout.select", { stack: "panel-body", child: value });
      run("layout.show", { id: "panel" });
    } else {
      run("layout.hide", { id: "panel" });
    }
  }

  choosePanel(space, value, cx) {
    this.hiddenPanels.delete(this.selected);
    if (space) this.savePanel(space.id, value);
    this.showPanel(value, cx);
  }

  // Changes publishes a request before its diff pane exists. Wait for the
  // viewer to display that file before sending its split-layout command.
  syncDiff(panel, tab, here, terminal) {
    if (checking()) return;
    const ask = shared("git-diff.open");
    const diff = here.find(p => p.mod === "git-diff" && p.terminal === null && p.pane);
    const existing = diff && diff.pane === this.diffPane;
    this.diffPane = diff?.pane;
    const fresh = ask && ask.at !== this.diffAt;
    if (fresh) {
      this.diffAt = ask.at;
      this.pendingDiff = ask.path && ask.root && ["work", "commit", "stash", "compare"].includes(ask.source?.kind)
        ? ask : null;
    }
    const request = this.pendingDiff;
    if (!request) return;
    const review = request.source.kind === "compare" && Boolean(request.review);
    if (panel !== (review ? "prs" : "changes") || !terminal || tab !== request.tab || Date.now() - request.at > 10000) {
      this.pendingDiff = null;
      return;
    }
    if (!diff || !sameDiff(request, shared("git-diff.shown")?.[tab])) return;
    this.pendingDiff = null;
    if (!review && fresh && existing) {
      run("pane.close", { pane: diff.pane });
      run("pane.focus", { pane: terminal.pane });
      return;
    }
    if (!diff.zoomed) run("pane.zoom", { pane: diff.pane });
    run("git-diff.split");
  }

  // Unified Sidebar asked for a PR (shared "pr-panel.open"): once its space shows, the PRs panel
  // opens there in place of the one that space had last.
  takeAsk(space, cx) {
    const ask = shared("pr-panel.open");
    if (!space || !ask || ask.at === this.asked || ask.space !== space.id) return false;
    this.asked = ask.at;
    if (Date.now() - ask.at > 5000) return false;
    this.space = space.id;
    this.choosePanel(space, "prs", cx);
    return true;
  }

  syncSidebar(sidebar) {
    const previous = this.sidebarMode;
    const mode = this.sidebarMode = sidebarMode();
    if (!sidebar) return;

    const width = sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    // Only on a switch from rail, or while hidden: a visible sidebar being dragged narrow is the user's.
    if (mode === "hide" && !expanded(width) && (previous === "rail" || sidebar.hidden)) {
      if (previous === "rail" && !sidebar.hidden) hideSidebar();
      const remembered = shared(sidebarWidthKey());
      resizeSidebar(expanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH);
    } else if (mode === "rail" && previous === "hide" && sidebar.hidden) {
      if (expanded(width)) setShared(sidebarWidthKey(), width);
      resizeSidebar(railWidth());
      showSidebar();
    }
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The right panel is shared by a space, except while a tab hides it temporarily.
  syncPanel(space, panel, body, enabled, cx) {
    if (!space || !panel) return;
    const now = shownPanel(panel, body);
    const stored = savedPanels()[space.id];
    const hidden = this.hiddenPanels.has(this.selected);
    const changedFocus = this.panelTab !== this.selected && (hidden || this.hiddenPanels.has(this.panelTab));
    this.panelTab = this.selected;
    if (space.id !== this.space || changedFocus) {
      const switching = this.space !== undefined;
      this.space = space.id;
      this.pending = null;
      const want = !hidden && enabled.includes(stored) ? stored : null;
      if (switching && want !== now) {
        this.showPanel(want, cx);
        return;
      }
    }
    if (this.pending && this.pending.want !== now) return;
    this.pending = null;
    if (hidden) {
      if (!now) return;
      this.hiddenPanels.delete(this.selected);
    }
    // Keep choices for panels available in a different composition.
    if (now !== null || typeof stored !== "string" || enabled.includes(stored)) {
      this.savePanel(space.id, now);
    }
  }

  renderMenu(t) {
    const close = () => closeOverlay(props().overlay);
    const allPanes = panes();
    const tabs = (spaces().find(s => s.active)?.tabs ?? []).filter(tab => this.menu.ids.includes(tab.id));
    const pick = tab => { close(); run("tab.select", { id: tab.id }); };
    return v_flex().id("hidden-tabs").track_focus(this.menu.focus).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .when(tabs.length > 9, el => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(this.menu.scroll))
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else if ((e.key === "up" || e.key === "down") && tabs.length) {
          this.menu.at = (this.menu.at + (e.key === "down" ? 1 : tabs.length - 1)) % tabs.length;
          if (tabs.length > 9) this.menu.scroll.scroll_to_item(this.menu.at);
        }
        else if (e.key === "enter") { if (tabs[this.menu.at]) pick(tabs[this.menu.at]); }
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(tabs.map((tab, i) => {
        const lead = allPanes.find(p => p.tab === tab.id && p.program?.agent) ?? allPanes.find(p => p.tab === tab.id);
        const program = lead?.program;
        return h_flex().id(`hidden-tab-${tab.id}`).h(31).px(8).gap(9).rounded(7).items_center().flex_none()
          .text_color(t.foreground).when(i === this.menu.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
          .on_click(() => pick(tab))
          .child(div().size(14).flex_none().when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14))))
          .child(div().flex_1().min_w(0).truncate().child(label(tab, lead)))
          .when(props().split?.tab === tab.id, el => el.child(splitIcon(props().split.edge, t)))
          .when(tab.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
          .when(tab.status === "blocked" || tab.status === "done", el => el.child(div().size(6).rounded(3).flex_none().bg(t[tab.status])));
      }));
  }

  render(cx) {
    const t = theme();
    if (this.preview) return this.dragLayer(t);
    if (this.menu) return this.renderMenu(t);
    if (this.dock) return this.splitHeader(t);
    const allSpaces = spaces();
    const space = allSpaces.find(p => p.active);
    const shown = space?.tabs ?? [];
    this.spaceId = space?.id;
    if (this.drag && (this.drag.space !== this.spaceId || window()?.active === false)) this.cancelDrag(cx);
    const tabIds = shown.map(tab => tab.id);
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    const allPanes = panes();
    const root = layout(), sidebar = findNode(root, SIDEBAR.id), w = window();
    const pair = this.pair = findNode(root, "ut-header")?.content?.props?.dock;
    let split;
    if (pair && !checking()) {
      // Never show the same terminal twice, or leak it into another space.
      const side = findNode(root, "ut-side");
      const diffZoomed = allPanes.some(p => p.tab === selected && p.mod === "git-diff" && p.zoomed);
      const visible = !diffZoomed && dockSource(pair.space, pair.owner, pair.tab)?.terminal === pair.terminal;
      if (visible && side && !side.hidden) {
        split = { tab: pair.tab, edge: findNode(root, "ut-pair")?.type === "column" ? "down" : "right" };
      }
      if (side && visible === Boolean(side.hidden)) run(visible ? "layout.show" : "layout.hide", { id: "ut-side" });
    }
    rememberWidth(root, sidebar);
    this.syncSidebar(sidebar);
    // With the sidebar gone the sheet would touch the window's edge: give it the same margin as on the right.
    const leftMargin = findNode(root, "sheet-left-margin");
    if (leftMargin && Boolean(leftMargin.hidden) === Boolean(sidebar?.hidden))
      run(sidebar?.hidden ? "layout.show" : "layout.hide", { id: "sheet-left-margin" });
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(0, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 0;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    // Herdr's setting knows only its own two panels; PRs and Branches are this copy's additions and always there.
    const configured = shared("workspace.panels") ?? ["files", "changes"];
    const enabled = this.panelOrder.filter(id => id === "prs" || id === "branches" || configured.includes(id));
    const windows = w?.platform === "windows";
    const rowWidth = (this.rowWidth ?? Infinity) / settings().zoom;
    const captions = w?.buttons ? 3 * (windows ? 28 : 22) + 2 * 8 + 16 : 0;
    const restore = sidebar?.hidden ? 28 : 0;
    const compact = rowWidth - Math.max(11, lightsPadding) - 12 - captions - restore - 28 < 90;
    const left = Math.max(compact ? 4 : 11, lightsPadding);
    const right = compact ? 4 : 12;
    const captionWidth = w?.buttons && compact ? 3 * 20 + 2 * 4 : captions;
    const available = rowWidth - left - right - restore - captionWidth - 28 - (pair ? 28 : 0);
    const viewTools = available >= 90 + VIEW_TOOLS_WIDTH;
    const tabRoom = available - (viewTools ? VIEW_TOOLS_WIDTH : 0);
    // Keep room for the active tab before giving any of it to the panels.
    const panelWidths = enabled.reduce((sum, id) => sum + PANELS[id].width + 2 * PANEL_PAD, 0);
    const iconWidths = enabled.length * 36;
    const panelLabels = tabRoom >= 110 + panelWidths;
    const panelIcons = panelLabels || tabRoom >= 110 + iconWidths;
    const tabWidth = tabRoom - (panelLabels ? panelWidths : panelIcons ? iconWidths : 0);
    const narrowTab = tabWidth < 145;

    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, icon, label, action, round = false, size = round ? 22 : 28) => div().id(id).size(size).flex_none().flex().items_center().justify_center()
      .rounded(round ? size / 2 : 6).when(round, el => el.bg(t.raised)).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label).tooltip(label).on_mouse_down("left", stop).on_click(action).child(icon);
    // A full-screen program that paints its own background (black, say) fills the sheet under the
    // active tab: the tab takes that color too, so it still reads as part of the sheet.
    const onSheet = allPanes.filter(p => p.tab === selected);
    // Match the Changes panel: a diff or editor keeps the last terminal's checkout.
    const focus = focused();
    const pane = onSheet.find(p => p.pane === focus?.pane);
    if (pane?.terminal) this.lastTerminal.set(selected, pane.pane);
    const held = onSheet.find(p => p.pane === this.lastTerminal.get(selected));
    const cwd = pane?.cwd || focus?.cwd || held?.cwd || onSheet.find(p => p.terminal && p.cwd)?.cwd;
    const on = focus?.pane === null
      ? (focus.terminal?.includes("/") ? focus.terminal.split("/")[0] : null)
      : space?.machine ?? null;
    this.trackChanges(panelIcons && enabled.includes("changes") ? cwd : null, on, cx);
    const sheetColor = (onSheet.find(p => p.zoomed) ?? (onSheet.length === 1 ? onSheet[0] : null))?.program_background ?? null;
    const sheetInk = sheetColor && inkOn(sheetColor);
    const closeInk = sheetColor && mix(sheetColor, sheetInk, 0.78);
    const foot = side => svg(`mods/unified-tabs/foot-${side}.svg`).size(9).absolute().bottom(0).text_color(sheetColor ?? t.background);
    const item = (c, i) => {
      const lead = allPanes.find(p => p.tab === c.id && p.program?.agent) ?? allPanes.find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      const programSheet = c.active && sheetColor;
      const ink = c.active ? sheetInk ?? t.foreground : t.muted;
      const squeeze = c.active && narrowTab;
      const tab = h_flex().id(`tab-${c.id}`).h(TAB_HEIGHT).px(squeeze ? 4 : 13).gap(squeeze ? 4 : 7).rounded_t(9).items_center().flex_none().text_size(12.5)
        .when(c.active, el => el.bg(sheetColor ?? t.background).font_medium()
          .when(Number.isFinite(tabWidth), tab => tab.max_w(Math.max(0, tabWidth - (compact ? 0 : 18))).tooltip(name)))
        .when(!programSheet, el => el.hover(s => s.bg(t.hover)))
        .text_color(ink)
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(div().flex_none().opacity(c.active ? 1 : 0.6)
          .child(program.tint ? svg(program.icon).size(14).text_color(ink) : image(program.icon).size(14))))
        .child(div().min_w(0).max_w(170).truncate().child(name))
        .when(split?.tab === c.id, el => el.child(splitIcon(split.edge, t)))
        .when(c.zoomed || this.hiddenPanels.has(c.id), el => el.child(svg("mods/pane/unzoom.svg").size(12).flex_none().text_color(t.accent)))
        .when(!squeeze && c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(!squeeze && (c.status === "blocked" || c.status === "done"), el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active && !squeeze, el => el.child(div().id(`close-${c.id}`).flex_none().text_color(closeInk ?? t.dim).hover(s => s.text_color(ink))
          .accessibility_label("Close tab").tooltip("Close tab")
          .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
      const slot = h_flex().id(`tab-slot-${c.id}`).relative().h(TAB_HEIGHT).items_start().flex_none()
        .when(c.active && !compact, el => el.px(9))
        // A rename or status dot on this or an earlier tab can push the active one out.
        .on_size_change((size, cx) => {
          this.widths.set(c.id, size.width / settings().zoom);
          if (i <= active) { this.scroll.scroll_to_item(active); cx.notify(); }
          this.measure(cx);
        })
        .child(tab)
        .when(c.active && !compact, el => el.child(foot("left").left(0)))
        .when(c.active && !compact, el => el.child(foot("right").right(0)));
      return this.reorderable(slot, "tabs", c.id, tabIds,
        () => run("tab.select", { id: c.id }),
        (id, index) => run("tab.move", { id, index: index + 1 }), t);
    };
    this.shown = shown;
    const ids = new Set(tabIds);
    for (const id of this.widths.keys()) if (!ids.has(id)) this.widths.delete(id);
    for (const id of this.lastTerminal.keys()) if (!ids.has(id)) this.lastTerminal.delete(id);
    if (!shown.length) {
      this.measuring?.cancel();
      this.measuring = null;
      this.edges = { left: [], right: [] };
    }
    const shape = `${[...ids]}|${selected}|${this.rowWidth}`;
    if (shape !== this.shape) { this.shape = shape; this.measure(cx); }
    const hiddenLeft = this.edges.left.filter(id => ids.has(id)), hiddenRight = this.edges.right.filter(id => ids.has(id));
    // How many tabs are off that side; a click lists them.
    const more = (side, hidden) => div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center().when(side === "left", el => el.mr(4)).when(side === "right", el => el.ml(4).mr(6))
      .child(h_flex().id(`more-${side}`).h(22).px(7).items_center().rounded(11).text_size(11.5).font_medium()
        .bg(t.raised).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
        .accessibility_label(`${hidden.length} more tabs`).tooltip(`${hidden.length} more`)
        .on_mouse_down("left", stop).on_click(() => openOverlay({ mod: "unified-tabs", kind: "popup", width: 220,
          height: Math.min(310, hidden.length * 31 + 10), props: { hidden, split: split ?? null } }))
        .when(split && hidden.includes(split.tab), el => el.child(splitIcon(split.edge, t)))
        .child(side === "left" ? `‹ ${hidden.length}` : `${hidden.length} ›`));
    const rect = PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();
    const fade = side => div().absolute().top(0).h_full().w(36).when(side === "left", el => el.left(0)).when(side === "right", el => el.right(0))
      .child(globalThis.window.paint_path(rect, Background.linear_gradient(side === "left" ? 270 : 90, `${t.chrome}00`, t.chrome)).absolute().top(0).left(0).size_full());
    const panel = findNode(root, "panel"), body = findNode(root, "panel-body");
    if (!this.takeAsk(space, cx)) this.syncPanel(space, panel, body, enabled, cx);
    for (const id of this.hiddenPanels.keys()) {
      if (!allSpaces.some(s => s.tabs.some(tab => tab.id === id))) this.hiddenPanels.delete(id);
    }
    const terminal = agentPane(onSheet, this.lastTerminal.get(selected));
    this.syncDiff(shownPanel(panel, body), selected, onSheet, terminal);
    const restoring = terminal?.zoomed || this.hiddenPanels.has(selected);
    const canClose = terminal && (this.hiddenPanels.has(selected) || (panel && !panel.hidden) || onSheet.some(isSideView));
    const bindings = viewTools ? keys() : [];
    const panelButton = id => {
      const { label, icon } = PANELS[id];
      const on = panel && !panel.hidden && body?.active === id;
      const dirty = id === "changes" && this.changes?.dirty;
      const hint = dirty ? "Changes: uncommitted changes" : label;
      const button = h_flex().id(`panel-${id}`).relative().h(28).px(9).gap(6).flex_none().items_center().rounded(7)
        .accessibility_label(hint).when(!panelLabels || dirty, el => el.tooltip(hint))
        .text_size(12.5).when(on, el => el.bg(t.selected)).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).child(svg(icon).size(14)).when(panelLabels, el => el.child(label))
        // Overlay the badge so it never shifts the drag targets.
        .when(dirty, el => el.child(div().id("changes-dot").absolute().top(-3).right(panelLabels ? -3 : -2)
          .size(11).rounded(6).bg(t.ansi5)));
      const slot = h_flex().id(`panel-slot-${id}`).relative().h(TAB_HEIGHT).px(panelLabels ? PANEL_PAD : 2)
        .items_center().flex_none().child(button);
      return this.reorderable(slot, "panels", id, enabled,
        cx => this.choosePanel(space, on ? null : id, cx),
        (from, index) => this.movePanel(from, index, enabled), t);
    };
    const windowIcon = name => svg(`mods/tabs/win-${name}.svg`).size(windows && !compact ? 16 : 14);
    const captionSize = compact ? 20 : windows ? 28 : 22;
    return h_flex().id("sheet-tab-row").relative().size_full().min_w(0).pl(left).pr(right)
      .when(this.drag?.moving, el => el.cursor_grabbing())
      .on_size_change(({ width }, cx) => {
        if (width === this.rowWidth) return;
        this.rowWidth = width;
        cx.notify();
      })
      .on_window_mouse_move((e, cx) => this.follow(e, cx))
      .on_window_mouse_up("left", (e, cx) => {
        const previous = this.drag?.drop;
        const drop = previous?.spec && this.dropEdge(this.drag, e);
        if (drop?.spec && drop.edge === previous.edge && drop.spec.terminal === previous.spec.terminal) {
          this.cancelDrag(cx);
          this.updateDock(drop.spec, drop.edge, cx);
          return;
        }
        // Window observers run before the hovered slot's mouse-up handler.
        const drag = this.drag;
        if (drag) cx.timer.after(0, cx => { if (this.drag === drag) this.cancelDrag(cx); });
      })
      .on_scroll_wheel((e, cx) => { this.wheel(e); this.measure(cx); })
      .when(Boolean(sidebar?.hidden), el => el.child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
        .child(Button.new("restore-sidebar").size(28).flex_none().flex().items_center().justify_center().rounded(6)
          .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).focus(s => s.bg(t.selected))
          .accessibility_label("Show sidebar").tooltip("Show sidebar").on_mouse_down("left", stop)
          .on_click(toggleSidebar).child(svg("mods/workspace-chrome/sidebar.svg").size(15)))))
      .when(hiddenLeft.length > 0, el => el.child(more("left", hiddenLeft)))
      .child(div().relative().flex_initial().min_w(0).h_full()
        .child(h_flex().id("tab-scroll").h_full().items_end().overflow_x_scroll().track_scroll(this.scroll)
          .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } this.measure(cx); })
          .children(shown.map(item)))
        .when(hiddenLeft.length > 0, el => el.child(fade("left")))
        .when(hiddenRight.length > 0, el => el.child(fade("right"))))
      .when(hiddenRight.length > 0, el => el.child(more("right", hiddenRight)))
      .child(div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center()
        .child(button("tab-new", svg("mods/workspace-chrome/plus.svg").size(15), "New tab", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }))))
      .when(pair, el => el.child(div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center()
        .child(button("remove-split", svg("mods/pane/unzoom.svg").size(15), "Remove split and keep both tabs",
          (_e, cx) => this.updateDock(pair, null, cx)))))
      .child(div().flex_1())
      .child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
        .when(viewTools, el => el
          .child(button("focus-agent", svg(restoring ? "mods/pane/unzoom.svg" : "mods/pane/zoom.svg").size(16),
            viewHint(bindings, "focus-agent", restoring ? "Restore panes" : "Maximise agent"),
            (_e, cx) => this.viewCommand("focus-agent", cx, selected))
            .mr(VIEW_TOOL_GAP).when(!terminal, b => b.opacity(0.45)))
          .child(button("close-side-views", svg("mods/unified-tabs/close-side-views.svg").size(16),
            viewHint(bindings, "close-side-views", "Close side views"),
            (_e, cx) => this.viewCommand("close-side-views", cx, selected))
            .when(!canClose, b => b.opacity(0.45)))
          .child(div().w(1).h(16).mx(6).bg(t.border)))
        .when(panelIcons, el => el.children(enabled.map(panelButton)))
        .when(w?.buttons, el => el.child(h_flex().ml(compact ? 0 : 16).gap(compact ? 4 : 8).flex_none()
          .child(button("minimize", windowIcon("min"), "Minimize", () => run("window.minimize"), !windows, captionSize))
          .child(button("maximize", windowIcon(w.maximized ? "restore" : "max"), w.maximized ? "Restore" : "Maximize", () => run("window.maximize"), !windows, captionSize))
          .child(button("close-window", windowIcon("close"), "Close window", () => run("window.close"), !windows, captionSize)))));
  }
}
