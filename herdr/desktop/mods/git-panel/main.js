// Modified for this fork: shared trees, folder staging, PRs and branch management.
// The Git panel: the history of the repository the focused pane is in, as a graph, with its
// branches, remotes, tags and stashes, and what is not committed yet. A click on a file shows
// its diff in the tab's `git-diff` pane, beside the terminals.
//
//   refresh()   reads the repository (status, refs, stashes), and the log again only when
//               something in it moved (`stamp`)
//   graph()     the list of commits; cell() draws one row's lines; near its end (nearEnd())
//               the next page of the log is read by itself (loadMore())
//   refs()      the other view: branches, stashes, remotes and tags in sections (refs.js
//               orders, filters and caps them), with a filter above and buttons on a row
//   detail()    what is selected: the uncommitted files, a commit's, a stash's, or what
//               two commits differ by (compare(), pair(), compared())
//   act()       runs a request (ops.js) and says what went wrong
//   show()      asks the tab's diff pane for a file; edit() asks its editor
//   listKey()   the keys of the graph and of Refs. The files of the lower half are a list of their
//               own (rows.js), and Tab goes to it. M opens the menu of a row (rowMenu(), menu())
//
// The panel reads only while it is on screen (shows()), and writes only what ops.js lists.

import { View, div, svg, PathBuilder } from "gpui-kit";
import { v_flex, h_flex, Popover, TextareaState, Textarea, InputState, ScrollHandle, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { spaces, panes, focused, exec, appHome, readTextFile, watchFolder, theme, settings, props, openOverlay, nextCommand, run, shared, setShared, layout, checking, keys, window as app } from "herdr";
import Menu, { any, height } from "./menu.js";
import Naming from "./naming.js";
import BranchPicker, { missingUpstreamBadge } from "./review-base.js";
import Confirm from "./confirm.js";
import Failure from "./failure.js";
import * as C from "./controls.js";
import * as ops from "./ops.js";
import { forgeOf, repoAt } from "./forge.js";
import * as git from "./git.js";
import * as write from "./write.js";
import * as checkout from "./checkout.js";
import { sections, isFolded } from "./refs.js";
import { Rows } from "./rows.js";
import { fileRow, pullBadge } from "./panel-rows.js";
import { FileTree } from "./file-tree.js";
import PullRequests from "./prs/main.js";
import { location, hasBranches, pickerTarget, panelPlace, visible, onScreen, shareChoices, openPull, showPane, branchPending, takeBranchAction, matchesBranchAction } from "./panels.js";
import BranchesPanel from "./branches/main.js";
import { layout as lanes, TOP, MID } from "./lanes.js";

const MOD = "git-panel";
// The diff pane and the editor: what they read in shared state.
const DIFF = "git-diff", EDITOR = "file-editor";
// The command on which each mod that is a pane takes the keyboard.
const TAKES = { [DIFF]: "focus", [EDITOR]: "focus", "database-explorer": "focus-pane" };
// The menu and the dialogs of this mod that are open. Each is a copy of it, and copies share this.
const over = new Set();
// When a menu that M opened last went without giving the keyboard back, and how long after it one `focus`
// from Herdr is not answered (takeKeys()). The copies share this too.
let passedAt = 0;
const PASS_FOR = 500;
const IDE_FOOTER = 40;
const ICON = (name) => `mods/${MOD}/${name}.svg`;
const CHROME = (name) => `mods/workspace-chrome/${name}.svg`;

// The graph: a row's height, a column's width, the room left of the first column, and the
// most columns drawn (a wider history is drawn with its last columns on top of each other).
const ROW = 26, LANE = 12, PAD = 9, LANES = 9;
// In a row: the circle with the author's initials, and the least room the date has.
const AVATAR = 16, AGO = 30;
// About the room a Refs row's buttons take: one with a word on it, and the menu's.
const ACTS = 100;
// The key of the row for what is not committed yet.
const WORK = "WORK";
// Commits read at first, and more with each "Load more".
const PAGE = 1000, MOST = 10000;
// Files listed for one commit, and uncommitted files drawn in one list.
const FILES = 300;
// The lower half's height, as a share of the panel's (`split`, dragged on the line above it,
// kept; null: SPLIT). Neither half is ever shorter than SPLIT_LEAST.
const SPLIT = 0.42, SPLIT_LEAST = 120;
// How often the timer looks (it does nothing unless something is due), and when a look is due
// with no word from the folder watch: on this machine, and on another, which has no watch.
const TICK = 1500, HERE_EVERY = 15000, THERE_EVERY = 8000;
// GitHub or GitLab is asked this often, and this often while a workflow runs. A repository that is not
// there is asked about again after a while: a remote may have been added.
const HUB_EVERY = 60000, HUB_RUNNING = 15000, HUB_AGAIN = 600000;
const NOTE_FOR = 5000;
// While an arrow key is held in the graph, a commit is read once the key has stayed on it this long.
const PASSING = 150;
// What `error` says when nothing failed: there is only no repository to show.
const NO_FOLDER = "No folder", NO_REPO = "Not a Git repository";
// How deep repositories are looked for under the pane's folder, and how long what was found is
// believed. The depth is that of the `.git` inside one, so 6 finds a repository five folders
// down. A WordPress theme is four down (wordpress/wp-content/themes/<name>): at 4 a project
// folder that is no repository itself, with its only ones there, showed none.
const DEPTH = 6, SURVEY_EVERY = 300000;
// With several repositories, how each one stands (branch, changes, ahead, behind) is read this
// often, and not sooner than ten times as long as the last round took; for the first PEEK_MOST
// of them, PEEK_AT_ONCE at a time. Up to STRIP_MOST are shown as a strip under the header.
const PEEK_EVERY = 30000, PEEK_MOST = 12, PEEK_AT_ONCE = 4, STRIP_MOST = 6;
// No request runs longer than this (ops.js waits two minutes for the network). One still
// marked as running after it was cut off (the mod was reloaded under it), and is let go.
const BUSY_MOST = 135000;
// How long the writers' lists of models are good for before opening the picker asks again.
const ASK_AGAIN = 10 * 60_000;

const short = (sha) => sha.slice(0, 7);
const base = (path) => path.slice(path.lastIndexOf("/") + 1);

// A commit's message is wrapped for a terminal: its paragraphs are joined again, to wrap at
// the panel's width. Lists, quotes, trailers and indented lines stay as they are.
function unwrap(text) {
  const out = [];
  for (const line of text.split("\n")) {
    const last = out[out.length - 1];
    const own = !line.trim() || /^(\s|[-*+>#]|\d+[.)]\s|[\w-]+: )/.test(line);
    if (!own && last && last.trim() && !/^([\w-]+: )/.test(last)) out[out.length - 1] = `${last} ${line}`;
    else out.push(line);
  }
  return out.join("\n");
}
// How a repository stands, from its status: { branch, changes (files), ahead, behind }.
const stands = (st) => ({ branch: st.branch, changes: new Set([...st.staged, ...st.unstaged].map((f) => f.path)).size, ahead: st.ahead, behind: st.behind });

const checkColor = (t, state) => (state === "fail" ? t.ansi1 : state === "running" ? t.working : state === "waiting" ? t.ansi4 : t.ansi2);
// The same state in a word.
const checkWord = (state) => (state === "fail" ? "failed" : state === "running" || state === "waiting" ? state : "passed");
const modified = (e) => Object.values(e.modifiers ?? {}).some(Boolean);
const branchPill = (p) => p.kind === "head" || p.kind === "remote";

// Cmd+Enter (Ctrl+Enter on Windows and Linux) in the commit message. The field itself takes it for
// a line break, in place of any selected text, and only then says `submit`: a commit made there
// had that line break in its message. So the key is bound as deep as the field, which then never
// gets it, and arrives as the command `commit`. Herdr drops every binding when keys.json changes:
// bound again then (draw()).
let boundKeys = null;
const keysMoved = () => boundKeys !== JSON.stringify(keys());
function bindCommit(cx) {
  if (!keysMoved()) return;
  cx.bind_keys([{ keystroke: app()?.platform === "macos" ? "cmd-enter" : "ctrl-enter", action: `${MOD}.commit`, context: `mod == ${MOD} > GitCommitMessage > Input` }]);
  boundKeys = JSON.stringify(keys());
}

// Whether this mod's block in the layout is inside the `sheet`, where Herdr 0.1.19 draws its own
// Changes bare (`props: { bare: true }`). This one takes no new props: views with the same props
// share `localStorage`, and the commit drafts are kept there. One walk a draw, from `draw()`.
function inSheet() {
  const walk = (node, inside) => {
    if (!node || typeof node !== "object") return null;
    const here = inside || node.id === "sheet";
    if (node.content?.mod === MOD && !node.content.props?.panel) return here;
    for (const child of node.children ?? []) {
      const found = walk(child, here);
      if (found !== null) return found;
    }
    return null;
  };
  return walk(layout(), false) === true;
}

export default class GitPanel extends View {
  tree = new FileTree();
  positions = new Map();

  init(_props, cx) {
    // Opened by itself as a popup or a dialog: the menu, the name prompt, the question.
    const p = props();
    const Other = p?.reviewBase || p?.branchPicker ? BranchPicker : p?.failure ? Failure : p?.menu ? Menu : p?.naming ? Naming : p?.confirm ? Confirm : null;
    if (Other) {
      this.other = new Other();
      this.refocus = (p.refocus ?? p.menu?.refocus) === true;
      over.add(this);
      // The failed run's window stays open beside the panel. It takes the keyboard only as it opens.
      if (Other === Failure) cx.timer.after(500, () => over.delete(this));
      this.other.init(cx);
      return;
    }
    if (p?.panel === "prs" || p?.panel === "branches") {
      this.secondary = p.panel;
      this.loadLegacy(cx);
      return;
    }
    // Props { root, on } pin the folder shown, whatever has the focus: for a test window. Read
    // here and kept: after an `await`, `props()` and `localStorage` may answer for another
    // copy, the one that drew last.
    this.pin = typeof p?.root === "string" ? { cwd: p.root, on: p.on ?? null } : null;
    this.pending = {};
    this.handle = cx.focus_handle();
    this.scroll = VirtualListScrollHandle.new();
    // The files of the lower half have a focus handle of their own, apart from the graph and Refs.
    // They are in one of two lists: what is not committed, or what a commit, a stash or a comparison has.
    this.filesHandle = cx.focus_handle();
    this.ideFocus = cx.focus_handle();
    this.lists = {
      refs: new Rows(this.handle, ScrollHandle.new()),
      work: new Rows(this.filesHandle, ScrollHandle.new()),
      changed: new Rows(this.filesHandle, ScrollHandle.new()),
    };
    this.draws = 0; this.pressed = 0;
    // The keyboard is somewhere else, given away by the panel itself or never here (takeKeys()).
    this.gaveKeys = true;
    this.tasks = [];
    this.cost = 0;
    this.paths = new Map();
    const previousView = (p?.view ?? localStorage.getItem("view")) === "refs" ? "refs" : "graph";
    try { this.folded = JSON.parse(localStorage.getItem("folded") ?? "{}") ?? {}; } catch { this.folded = {}; }
    // Which repository is shown for a folder, when it is not the one the folder is in:
    // { folder's key: top folder }. And who writes commit messages.
    try { this.choice = JSON.parse(localStorage.getItem("choice") ?? "{}") ?? {}; } catch { this.choice = {}; }
    // The custom Changes slot has exactly { bare: true }. Other props have
    // independent storage and must not route PR reads or Branches actions.
    this.shareSelection = p?.bare === true && Object.keys(p).length === 1 && !checking();
    this.standalone = !this.shareSelection || !hasBranches();
    this.view = this.standalone ? previousView : "graph";
    if (this.view !== previousView) this.remember("view", this.view);
    if (this.shareSelection) {
      const choices = shared("git-panel.checkouts");
      if (choices) this.choice = choices;
      else shareChoices(this.choice);
    }
    this.writer = localStorage.getItem("writer");
    // The models each writer's program listed last.
    this.models = write.kept(localStorage.getItem("writerModels"));
    const split = Number(localStorage.getItem("split"));
    this.split = split > 0 && split < 1 ? split : null;
    this.surveys = new Map();
    this.bad = new Set();
    this.drafts = new Map();
    this.writers = new Map();
    try {
      for (const [key, text] of Object.entries(JSON.parse(localStorage.getItem("commitDrafts") ?? "{}"))) {
        if (typeof text === "string" && text) this.drafts.set(key, { text, revision: 0 });
      }
    } catch {}
    this.message = "";
    // Enter is a new line: a message has a body. Cmd+Enter commits (bindCommit()).
    this.input = TextareaState.new({ placeholder: "Commit message" });
    this.input.set_auto_grow(1, 9);
    this.input.on("change", (_e, cx) => {
      if (!this.draftKey) return;
      this.setDraft(this.draftKey, this.input.value());
      cx.notify();
    });
    // The Refs view's filter. `filter` and `hot` (a row's id, drawn as under the pointer) are
    // for a test window and the pictures, as `view` is: neither can be typed or hovered there.
    this.find = InputState.new({ placeholder: "Filter branches, tags and stashes" });
    // "Show all" was said of the list as it was: another filter starts cut again.
    this.find.on("change", (_e, cx) => { this.query = this.find.value(); this.all = {}; cx.notify(); });
    this.given = typeof p?.filter === "string" ? p.filter : "";
    this.filter(this.given);
    this.reset();
    if (typeof p?.hot === "string") this.hot = p.hot;
    if (checking()) return;
    bindCommit(cx);
    // Preferences survive an uninstall. Only offer actions if the mod is present.
    cx.spawn(async cx => {
      try {
        this.hasIDE = (await readTextFile(`${appHome()}/mods/ide-integration/mod.json`)) != null;
        if (this.hasIDE) cx.notify();
      } catch { /* optional mod */ }
    });
    this.checkWriters(cx);
    cx.timer.every(TICK, (cx) => this.tick(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "refresh") { this.checkWriters(cx, true); this.stale = true; this.refresh(cx); }
        else if (c === "fetch") this.ask({ op: "fetch" }, cx);
        else if (c === "pull") this.pull(cx);
        else if (c === "push") this.push(cx);
        else if (c === "write") this.generate(cx);
        else if (c === "branches") this.branches();
        else if (c === "focus") this.takeKeys();
        else if (c === "commit" && C.hasKeyboard(this.input)) this.commit(cx);
        cx.notify();
      }
    });
  }

  // localStorage belongs to the mod AND its props. Keep the old store intact.
  // Re-enter this copy through a timer after the async read: the current host
  // scope may have changed, and render cannot create text inputs or timers.
  loadLegacy(cx) {
    if (checking() || localStorage.getItem("imported-v1")) {
      this.mountSecondary(cx);
      return;
    }
    const old = this.secondary === "prs" ? "pr-panel" : "branches-panel";
    const path = `${appHome()}/data/${old}/store.json`;
    cx.spawn(async (cx) => {
      try {
        const store = JSON.parse((await readTextFile(path)) ?? "{}");
        if (!store || typeof store !== "object" || Array.isArray(store)) throw new Error("Invalid store");
        cx.timer.after(1, cx => { this.mountSecondary(cx, store); cx.notify(); });
      } catch {
        this.importError = `Cannot read ${old} data. Check ${path} and reload.`;
        cx.notify();
      }
    });
  }

  mountSecondary(cx, store) {
    const prs = this.secondary === "prs";
    if (store && !localStorage.getItem("imported-v1")) {
      for (const key of prs ? ["state", "drafts"] : ["deleted"]) {
        const value = store[key];
        if (typeof value === "string" && localStorage.getItem(key) == null) localStorage.setItem(key, value);
      }
      localStorage.setItem("imported-v1", "1");
    }
    this.child = prs ? new PullRequests() : new BranchesPanel();
    this.handle = cx.focus_handle?.();
    this.child.pickRepo = cx => this.pickRepo(cx);
    this.child.init(props(), cx);
  }

  // Discover on demand. Never open an old menu in a different tab or checkout.
  pickRepo(cx) {
    const target = pickerTarget(this.secondary);
    if (!target || this.picking || this.child.busy || this.child.writing) return;
    const { cwd, on } = location(), root = panelPlace()?.folder;
    this.picking = true;
    cx.spawn(async cx => {
      const current = () => JSON.stringify(target) === JSON.stringify(pickerTarget(this.secondary));
      try {
        const { repos, base } = await this.repositories(cwd, on);
        if (!current()) return;
        if (!repos.length) throw new Error("No repositories here.");
        const menu = { kind: "repos", repos, base, target, root, on };
        openOverlay({ mod: MOD, kind: "popup", width: 381, height: height(menu), props: { menu } });
      } catch (error) {
        if (current()) this.child.error = String(error?.message ?? error);
      } finally { this.picking = false; cx.notify(); }
    });
  }

  // A menu or a dialog goes. What M opened (`refocus`) gives the keyboard back to the list, a dialog
  // that the menu opened too. Not the menu after a click beside it, when the keyboard is for what was
  // clicked, or after a choice that opened something, when it is for that (`back`, menu.js). With the
  // panel off the screen no copy hears the command, and Herdr shows an error.
  close() {
    this.child?.close?.();
    over.delete(this);
    if (this.refocus) {
      const back = this.other.back !== false;
      passedAt = back ? 0 : Date.now();
      if (back && onScreen()) run(`${MOD}.focus`);
    }
    if (this.pending?.commitDrafts !== undefined) localStorage.setItem("commitDrafts", this.pending.commitDrafts);
  }

  where() { return this.pin ?? location(); }

  // Whether this copy is on screen. One pinned to a folder is a test window, which is not in
  // the layout: without this it read only while the layout's own panel was shown.
  shows() { return Boolean(this.pin) || visible(); }

  // The folder the pane is in, and the repository chosen for it when one was.
  folder() { return JSON.stringify(this.where()); }

  choices() {
    if (this.shareSelection) this.choice = shared("git-panel.checkouts") ?? this.choice;
    return this.choice;
  }

  selectedFolder() { return this.choices()[this.folder()] ?? this.where().cwd; }

  key() { const at = this.folder(); return `${at}|${this.choices()[at] ?? ""}`; }

  // Something to remember, written at the next draw (see `pin` in init for why not here).
  remember(name, value) {
    this.pending[name] = value;
    if (name === "choice" && this.shareSelection) shareChoices(this.choice);
  }

  get writing() { return this.writers.get(this.draftKey); }

  showDraft(key) {
    this.draftKey = key;
    const text = this.drafts.get(key)?.text ?? "";
    if (text !== this.input.value()) this.input.set_value(text);
    this.message = text;
  }

  setDraft(key, text) {
    const draft = this.drafts.get(key) ?? { text: "", revision: 0 };
    if (text !== draft.text) {
      draft.text = text;
      draft.revision++;
      this.drafts.set(key, draft);
      const saved = {};
      for (const [id, entry] of this.drafts) if (entry.text) saved[id] = entry.text;
      this.remember("commitDrafts", JSON.stringify(saved));
    }
    if (key === this.draftKey) this.showDraft(key);
  }

  useGenerated() {
    const draft = this.drafts.get(this.draftKey);
    if (!draft?.suggestion) return;
    const text = draft.suggestion;
    delete draft.suggestion;
    this.setDraft(this.draftKey, text);
  }

  // Nothing is known about the repository shown: another one is, or none.
  reset() {
    this.ideMenuRoot = null;
    this.context = null; this.root = null; this.on = null; this.common = null; this.state = null;
    this.status = git.parseStatus(""); this.heads = []; this.remotes = []; this.tags = []; this.stashes = []; this.remoteNames = [];
    // The branches whose commits are all in HEAD.
    this.merged = new Map();
    this.stats = { staged: {}, unstaged: {} };
    this.commits = []; this.rows = []; this.width = 1; this.index = new Map(); this.pills = new Map();
    this.limit = PAGE; this.more = false; this.paged = null; this.stamp = null;
    this.sel = null; this.details = new Map(); this.empty = null; this.offer = null; this.wanted = null;
    this.job = null;
    this.error = null; this.note = null; this.busy = null; this.stale = true; this.last = 0;
    this.turn = (this.turn ?? 0) + 1;
    this.hub = null; this.hubAt = 0; this.hubRoot = null; this.hubRemotes = null;
    for (const w of this.watches ?? []) w?.cancel?.();
    this.watches = []; this.watching = null;
  }

  // A task begun while the panel is drawn. Its first step would run inside the draw itself,
  // where asking for another draw is refused, and that ends the task: so it waits one step.
  // A sleep, not `await null`: that continuation waits in the job queue every mod shares and
  // can run under another mod, which would then own what it makes. A sleep resumes as this one.
  // Not in a check: it ends before the sleep does, and would warn of a stranded task.
  after(cx, body) {
    if (checking()) return;
    cx.spawn(async (cx) => { await cx.sleep(0); await body(cx); });
  }

  tick(cx) {
    const now = Date.now();
    if (this.busy && now - this.busyAt > BUSY_MOST) { this.busy = null; cx.notify(); }
    for (const [key, job] of this.writers) {
      if (now - job.at > BUSY_MOST * 1.5) { this.writers.delete(key); cx.notify(); }
    }
    // While Herdr is not the active app nothing is read or asked of GitHub or GitLab: a watch only marks
    // the panel stale, and the first tick with Herdr active again reads at once. A request or a
    // command still runs, and reads after it (`act()`, `refresh`): it doesn't wait for a tick.
    // `app` is Herdr's `window()`: the name `window` is the drawing one (`paint_path`).
    if (app()?.active === false) { this.away = true; return; }
    if (this.away) { this.away = false; this.stale = true; }
    if (!this.shows()) return;
    // Scrolled to the end with the scrollbar, which says nothing as it moves: the wheel does
    // (`graph()`), and this is for the rest.
    if (this.view === "graph" && !this.folded.history && this.nearEnd()) this.loadMore(cx);
    // A read that took long is not started again at once: in a big repository an agent at
    // work changes files all the time, and the reads would run back to back.
    if (now - this.last < this.cost * 4) return;
    if (this.stale || now - this.last > (this.on ? THERE_EVERY : HERE_EVERY)) this.refresh(cx);
    this.peek(now, cx);
    if (this.root && now - this.hubAt > (!this.hub?.repo ? HUB_AGAIN : this.hub.running ? HUB_RUNNING : HUB_EVERY)) this.readHub(cx);
    if (this.note && !this.note.error && now - this.note.at > NOTE_FOR) { this.note = null; cx.notify(); }
  }

  // Changes under the folder make the next tick read again. Only on this machine: another
  // one's folder can't be watched, and is read on a timer.
  watch(cx) {
    if (this.on || !this.root || this.watching === this.root) return;
    const root = this.root, dirs = [root];
    // A worktree keeps its refs in its repository's folder, which is somewhere else.
    if (this.common && !this.common.startsWith(`${root}/`)) dirs.push(this.common);
    // `turn` ends the loops of an earlier watch of the same folder: left alone, coming back
    // to a repository would add a loop every time.
    const turn = (this.turn = (this.turn ?? 0) + 1);
    this.watching = root;
    dirs.forEach((dir, i) => cx.spawn(async () => {
      try {
        while (this.turn === turn) {
          this.watches[i] = watchFolder(dir);
          await this.watches[i];
          if (this.turn === turn) this.stale = true;
        }
      } catch { if (this.turn === turn) this.watching = null; }
    }));
  }

  refresh(cx) {
    if (this.loading) { this.again = true; return; }
    const { cwd, on } = this.where(), context = this.key();
    const request = this.shareSelection && this.shows() ? takeBranchAction(this.selectedFolder(), on) : null;
    if (context !== this.context) {
      if (this.context) {
        this.positions.set(this.context, {
          folded: this.folded, scroll: this.scroll, tree: this.tree, inFiles: this.inFiles,
          sel: this.sel, limit: this.limit, query: this.query,
        });
        if (this.positions.size > 20) this.positions.delete(this.positions.keys().next().value);
      }
      const saved = this.positions.get(context);
      this.positions.delete(context);
      if (this.context) {
        this.folded = saved?.folded ?? {};
        this.scroll = saved?.scroll ?? VirtualListScrollHandle.new();
        this.tree = saved?.tree ?? new FileTree();
        this.inFiles = saved?.inFiles ?? false;
        this.graphKeys = false;
      }
      this.reset();
      if (saved) {
        this.limit = saved.limit;
        this.sel = saved.sel;
      }
      this.restoredQuery = saved?.query;
      this.context = context;
      this.showDraft(null);
    }
    if (!cwd) { this.error = NO_FOLDER; return; }
    this.loading = true; this.stale = false; this.last = Date.now();
    cx.spawn(async (cx) => {
      try { await this.read(cwd, on, context); }
      catch (e) { if (this.key() === context) this.error = String(e?.message ?? e); }
      this.loading = false; this.cost = Date.now() - this.last;
      if (this.again) { this.again = false; this.stale = true; }
      cx.notify();
      if (this.key() === context) {
        this.watch(cx);
        if (request && this.root && !this.error) {
          await this.runBranchAction(request, cx);
          cx.notify();
        }
      }
    });
  }

  async read(cwd, on, context) {
    const folder = this.folder(), chosen = this.choice[folder];
    const at = await ops.probe(chosen ?? cwd, on);
    if (this.key() !== context) return;
    if (!at) {
      // The repository chosen is gone: back to the folder's own. Or the folder is in none:
      // the first one under it is shown, and the others are in the header's list.
      const under = chosen ? [] : (await ops.below(cwd, on, DEPTH)).filter((d) => !this.bad.has(d));
      if (this.key() !== context) return;
      // One that can't be read is not tried again: it would be chosen, fail, and be chosen.
      if (chosen) { this.bad.add(chosen); delete this.choice[folder]; } else if (under.length) this.choice[folder] = under[0];
      if (chosen || under.length) { this.remember("choice", JSON.stringify(this.choice)); this.stale = true; return; }
      const was = this.context; this.reset(); this.context = was; this.stale = false; this.last = Date.now(); this.error = NO_REPO; return;
    }
    this.survey(cwd, on, folder);
    const ask = (args) => exec("git", [...git.READ, ...args], { cwd: at.root, on });
    const [status, refs, stashes, remotes, unstaged, staged] = await Promise.all([
      ask(git.statusArgs), ask(git.refArgs), ask(git.stashArgs), ask(["remote", "-v"]),
      ask(["diff", "--numstat", "-z", "--no-renames"]), ask(["diff", "--cached", "--numstat", "-z", "--no-renames"]),
    ]);
    if (status.code !== 0) throw new Error(status.stderr.trim() || "git status failed");
    if (this.key() !== context) return;
    const st = git.parseStatus(status.stdout), dirty = st.staged.length + st.unstaged.length > 0;
    // The page asked for when this read began: "Load more" may ask for the next one meanwhile.
    const limit = this.limit;
    const stamp = `${git.hash(refs.stdout)}:${git.hash(stashes.stdout)}:${st.oid}:${st.branch}:${dirty}:${limit}`;
    let log = null;
    let merged = null;
    if (stamp !== this.stamp || at.root !== this.root) {
      // With the log, since both change only when a ref or HEAD moves. Merged into the commit
      // the status named, not into `HEAD`, which may have moved since. Before the first commit
      // there is none: no branch is marked then.
      [log, merged] = await Promise.all([ask(git.logArgs(limit, Boolean(st.oid))), git.oid(st.oid) ? ask(git.mergedArgs(st.oid)) : null]);
      if (this.key() !== context) return;
    }
    // Another repository's Refs list starts with no filter and its long sections cut. Not in
    // `reset()`: that runs for every other folder of the same repository too, and a `cd` in a
    // terminal would empty what was typed. A test window's filter (`given`) comes back.
    const listed = JSON.stringify([on ?? null, at.root]);
    if (listed !== this.listed) {
      this.listed = listed;
      this.filter(this.restoredQuery ?? this.given ?? "");
    }
    this.restoredQuery = null;
    this.root = at.root; this.on = on; this.common = at.common; this.state = at.state; this.error = null;
    this.showDraft(JSON.stringify([on ?? null, at.root]));
    this.status = st;
    this.stats = { unstaged: git.parseNumstat(unstaged.stdout), staged: git.parseNumstat(staged.stdout) };
    this.remoteNames = [...new Set(remotes.stdout.split("\n").filter(Boolean).map((line) => line.split("\t")[0]))];
    // A remote's address that changed may name another project: the marks and links of the one
    // before go now, and are read again.
    const remoteKey = git.hash(remotes.stdout);
    if (remoteKey !== this.remoteKey) { this.remoteKey = remoteKey; this.hub = null; this.hubAt = 0; }
    if (log) {
      const r = git.parseRefs(refs.stdout, this.remoteNames);
      this.heads = r.heads; this.remotes = r.remotes; this.tags = r.tags.sort((a, b) => b.time - a.time);
      this.stashes = git.parseStashes(stashes.stdout);
      this.merged = merged?.code === 0 ? git.parseMerged(merged.stdout) : new Map();
      this.history(log.code === 0 ? git.parseLog(log.stdout) : [], dirty, limit);
      this.stamp = stamp;
    }
    // What was selected may be gone: a commit rewritten, the last change committed.
    if (this.offer && this.offer.branch !== st.branch) this.offer = null;
    if (this.sel?.kind === "work" && !dirty && !this.offer) this.sel = null;
    // Of two commits compared, the one still there stays selected by itself.
    if (this.sel?.kind === "commit" && this.sel.other && !this.index.has(this.sel.other)) this.sel = { kind: "commit", sha: this.sel.sha };
    if (this.sel?.kind === "commit" && !this.index.has(this.sel.sha)) this.sel = this.sel.other ? { kind: "commit", sha: this.sel.other } : null;
    if (this.sel?.kind === "stash" && !this.stashes.some((s) => s.sha === this.sel.sha)) this.sel = null;
    if (this.folded?.history && this.view === "graph" && this.sel?.kind !== "stash") this.sel = { kind: "work" };
    if (this.sel?.kind === "stash") this.load(this.sel.sha, true);
    if (!this.sel) this.sel = dirty ? { kind: "work" } : st.oid && this.index.has(st.oid) ? { kind: "commit", sha: st.oid } : null;
    if (this.sel?.kind === "commit") this.load(this.sel.sha);
    this.between();
  }

  // The repositories there are to choose from, for the folder the pane is in: the one it is
  // in, those that one is inside of, and those under it. Looked for once in a while, apart
  // from the reading of the one shown.
  async repositories(cwd, on) {
    const here = (await ops.probe(cwd, on))?.root ?? null, base = here ?? cwd;
    const [outside, inside] = await Promise.all([here ? ops.around(here, on) : [], ops.below(base, on, DEPTH)]);
    return { base, repos: [
      ...outside.map(root => ({ root, kind: "around" })),
      ...(here ? [{ root: here, kind: "here" }] : []),
      ...inside.map(root => ({ root, kind: "inside" })),
    ] };
  }

  survey(cwd, on, folder) {
    const had = this.surveys.get(folder);
    if (had && Date.now() - had.at < SURVEY_EVERY) return;
    const entry = had ?? { repos: [] };
    entry.at = Date.now(); entry.on = on;
    this.surveys.set(folder, entry);
    if (this.surveys.size > 30) this.surveys.delete(this.surveys.keys().next().value);
    this.spawn(async (cx) => {
      try {
        Object.assign(entry, await this.repositories(cwd, on));
      } catch { /* the list stays as it was */ }
      cx.notify();
    });
  }

  // How each of the folder's repositories stands, for the strip and the list: { root: { branch,
  // changes, ahead, behind } }. The one shown is read with the panel; the others here, once in
  // a while and only while the panel is on screen (`tick()`).
  peek(now, cx) {
    const survey = this.surveys.get(this.folder());
    if (!survey || survey.repos.length < 2 || survey.peeking) return;
    if (now - (survey.peekedAt ?? 0) < Math.max(PEEK_EVERY, (survey.peekCost ?? 0) * 10)) return;
    survey.peeking = true;
    const on = survey.on ?? null, roots = survey.repos.slice(0, PEEK_MOST).map((r) => r.root);
    cx.spawn(async (cx) => {
      const began = Date.now(), states = {};
      try {
        for (let i = 0; i < roots.length; i += PEEK_AT_ONCE) {
          await Promise.all(roots.slice(i, i + PEEK_AT_ONCE).map(async (root) => {
            try {
              const r = await exec("git", [...git.READ, ...git.statusArgs], { cwd: root, on, timeout: 10000 });
              if (r.code === 0) states[root] = stands(git.parseStatus(r.stdout));
            } catch { /* left out: the list shows it without */ }
          }));
        }
      } finally {
        survey.states = states; survey.peekedAt = Date.now(); survey.peekCost = Date.now() - began; survey.peeking = false;
      }
      cx.notify();
    });
  }

  // What is known of how the folder's repositories stand, the one shown as read just now.
  states(survey) {
    const out = { ...(survey?.states ?? {}) };
    if (this.root) out[this.root] = stands(this.status);
    return out;
  }

  // Shows another of the folder's repositories (`to`: its top folder).
  choose(to) {
    const folder = this.folder(), survey = this.surveys.get(folder);
    // The folder's own is the default: choosing it is choosing nothing.
    if (survey?.repos.some((r) => r.kind === "here" && r.root === to)) delete this.choice[folder]; else this.choice[folder] = to;
    this.remember("choice", JSON.stringify(this.choice));
    this.stale = true;
  }

  // The rows of the graph, from the commits read (`limit`: as many as were asked for). What is
  // not committed yet is a row of its own on top, hanging from HEAD.
  history(commits, dirty, limit) {
    const head = this.status.oid;
    this.more = commits.length >= limit && limit < MOST;
    this.paged = limit;
    if (dirty && head) commits.unshift({ sha: WORK, parents: [head], loose: true, subject: "Uncommitted changes", time: 0, author: "" });
    const placed = lanes(commits);
    this.commits = commits; this.rows = placed.rows; this.width = Math.max(1, Math.min(placed.width, LANES));
    this.index = new Map(commits.map((c, i) => [c.sha, i]));
    // What points at each commit: a local branch and its remote one in the same place are one.
    const pills = new Map(), add = (sha, pill) => { if (!pills.has(sha)) pills.set(sha, []); pills.get(sha).push(pill); };
    const synced = new Set();
    for (const h of this.heads) {
      const same = h.upstream && Boolean(this.remoteIndex().shas.get(h.upstream)?.has(h.sha));
      if (same) synced.add(h.upstream);
      add(h.sha, { kind: "head", name: h.name, current: h.name === this.status.branch, synced: Boolean(same) });
    }
    for (const r of this.remotes) if (!synced.has(r.name)) add(r.sha, { kind: "remote", name: r.name });
    for (const t of this.tags) add(t.sha, { kind: "tag", name: t.name });
    if (head && !this.status.branch) add(head, { kind: "detached", name: "HEAD", current: true });
    for (const list of pills.values()) list.sort((a, b) => Number(Boolean(b.current)) - Number(Boolean(a.current)));
    this.pills = pills;
  }

  // A commit's message and files (a stash is a commit too), read once. `base`: the files
  // that differ between that commit and this one instead, kept under both their names.
  load(sha, stash, base) {
    const key = base ? `${base}..${sha}` : sha;
    if (this.details.has(key)) return;
    const root = this.root, on = this.on, entry = { loading: true };
    this.details.set(key, entry);
    if (this.details.size > 60) this.details.delete(this.details.keys().next().value);
    const ask = (args) => exec("git", [...git.READ, ...args], { cwd: root, on });
    this.spawn(async (cx) => {
      try {
        const parents = base ? [base] : stash ? [`${sha}^1`] : this.commits[this.index.get(sha)]?.parents ?? [];
        let from = parents[0];
        if (!from) {
          // A first commit is compared with nothing: git's empty tree.
          this.empty ??= (await ask(["hash-object", "-t", "tree", "/dev/null"])).stdout.trim();
          from = this.empty;
        }
        const [body, names, stats, line] = await Promise.all([
          base ? null : ask(["show", "-s", "--format=%B", sha]),
          ask(["diff", "--name-status", "-z", "--no-renames", from, sha]),
          ask(["diff", "--numstat", "-z", "--no-renames", from, sha]),
          base ? ask(["merge-base", "--is-ancestor", base, sha]) : null,
        ]);
        if (base && names.code !== 0) throw new Error(names.stderr.trim() || "git diff failed");
        // Git answers 1 when the older commit is not behind the newer one: the two are on
        // separate lines of history, and the diff also undoes what only the older one has.
        entry.apart = line?.code === 1;
        const counts = git.parseNumstat(stats.stdout);
        entry.files = git.parseNameStatus(names.stdout).map((f) => ({ ...f, ...(counts[f.path] ?? {}) }));
        entry.body = body?.stdout.trim() ?? "";
        if (stash) {
          // The files git didn't have yet are in a commit of their own, when there were any.
          const extra = await ask(["rev-parse", "-q", "--verify", `${sha}^3`]);
          if (extra.code === 0) {
            const list = await ask(["ls-tree", "-r", "-z", "--name-only", `${sha}^3`]);
            for (const path of list.stdout.split("\0").filter(Boolean)) entry.files.push({ path, mark: "A", untracked: true });
          }
        }
      } catch (e) { entry.error = String(e?.message ?? e); }
      entry.loading = false;
      if (this.wanted?.key === key) this.first();
      cx.notify();
    });
  }

  // Starts a task from where there is no cx to start one with: the next draw does (every
  // caller asks for one).
  spawn(body) { this.tasks.push(body); }

  readHub(cx) {
    if (this.hubBusy || !this.root) return;
    const root = this.root, on = this.on, remotes = this.remoteKey;
    this.hubBusy = true; this.hubAt = Date.now();
    cx.spawn(async (cx) => {
      try {
        // Which project it is, read again when the remotes changed.
        const repo = this.hubRoot === root && this.hubRemotes === remotes && this.hub?.repo ? this.hub.repo : await repoAt(root, on);
        const data = repo ? await forgeOf(repo.forge).read(root, on, repo) : {};
        if (this.root === root && (this.on ?? null) === (on ?? null) && this.remoteKey === remotes) { this.hub = { repo, ...data }; this.hubRoot = root; this.hubRemotes = remotes; cx.notify(); }
      } catch { /* no marks */ }
      this.hubBusy = false;
    });
  }

  // What the repository's service calls things: "#" and "workflow run", or "!" and "pipeline".
  get words() { return forgeOf(this.hub?.repo?.forge).WORDS; }

  // The open pull request of a branch. One from a fork (the person's own, when this
  // repository is a fork) counts only when it is of the commit the branch, or its upstream,
  // is at: a branch of the same name somewhere else is not this one.
  // Remote branches and pull requests by name, built once for each list read: `pullOf()` runs for
  // every local branch on every render, and a scan per branch of thousands of remote branches and
  // pull requests outlasts the render's time limit ("interrupted").
  remoteIndex() {
    if (this._remoteIdx?.src !== this.remotes) {
      const first = new Map(), shas = new Map();
      for (const r of this.remotes) {
        if (!first.has(r.name)) first.set(r.name, r.sha);
        if (!shas.has(r.name)) shas.set(r.name, new Set());
        shas.get(r.name).add(r.sha);
      }
      this._remoteIdx = { src: this.remotes, first, shas };
    }
    return this._remoteIdx;
  }

  prIndex() {
    const prs = this.hub?.prs ?? [];
    if (this._prIdx?.src !== prs) {
      const map = new Map();
      for (const p of prs) { if (!map.has(p.branch)) map.set(p.branch, []); map.get(p.branch).push(p); }
      this._prIdx = { src: prs, map };
    }
    return this._prIdx.map;
  }

  pullOf(h) {
    const upstream = h.upstream ? this.remoteIndex().first.get(h.upstream) : null;
    return (this.prIndex().get(h.name) ?? []).find((p) => !p.cross || p.oid === h.sha || (upstream && p.oid === upstream)) ?? null;
  }

  // What every request and menu needs to know about the repository as it is shown.
  about() {
    return { root: this.root, on: this.on, branch: this.status.branch, head: this.status.oid, remotes: this.remoteNames, hub: this.hub?.repo?.url ?? null, hubOrigin: this.hub?.repo?.origin ?? null, forge: this.hub?.repo?.forge ?? null };
  }

  // Runs a request, from a button here or left by a menu or a dialog.
  ask(r, cx) {
    if (!this.root) return;
    const request = { root: this.root, on: this.on, ...r };
    cx.spawn(async (cx) => { await this.act(request, cx); cx.notify(); });
  }

  async act(r, cx) {
    if (r.op === "failure") {
      const forge = this.hub?.repo?.forge ?? null, repo = forgeOf(forge).runRepo(r.run, this.hub?.repo);
      if (repo) openOverlay({ mod: MOD, kind: "window", key: "git-graph.failure", width: 0.65, height: 0.67,
        props: { failure: { root: r.root, on: r.on, forge, repo, run: r.run } } });
      else if (/^https?:\/\//.test(r.run?.url || "")) cx.open_url(r.run.url);
      return;
    }
    if (r.op === "copy") { cx.write_to_clipboard(String(r.text ?? "")); this.say("Copied"); return; }
    if (r.op === "url") { if (/^https?:\/\//.test(r.url ?? "")) cx.open_url(r.url); return; }
    if (r.op === "edit") { this.edit(r.path); return; }
    if (r.op === "history") { this.fileHistory(r.path, r.tab); return; }
    if (r.op === "choose-review-base") { this.branches(r); return; }
    if (r.op === "review-branch") {
      this.pane(DIFF, { root: this.root, source: { kind: "branch", branch: r.branch, base: r.base } }, r.tab);
      return;
    }
    if (r.op === "show") { this.go(r.sha, true); return; }
    if (r.op === "compare") {
      // From a menu that M opened: the graph has the keyboard until Git Diff takes it. When no file
      // differs, nothing opens, and it stays here.
      if (r.refocus) this.keysBack();
      // With the commit that was selected when the menu opened, if both are still shown. The
      // menu's choice is a command, where a click on a row only selects: Git Diff opens on
      // the first file that differs, in the tab the menu was opened in.
      if (!this.index.has(r.sha) || !this.index.has(r.with) || r.sha === r.with) return;
      this.pick({ kind: "commit", sha: r.with, other: r.sha });
      const p = this.pair();
      this.wanted = { key: `${p.from.sha}..${p.to.sha}`, tab: r.tab ?? null };
      if (this.details.get(this.wanted.key)?.loading === false) this.first();
      return;
    }
    if (r.op === "pick-branch") { await this.pickBranch(r, cx); return; }
    if (r.op === "repo") { this.choose(r.to); this.refresh(cx); return; }
    if (r.op === "open-checkout") { await this.openCheckout(r, cx); return; }
    if (r.op === "writer") {
      if (!write.writer(r.id, null, this.models)) return;
      this.writer = r.id;
      this.remember("writer", r.id);
      if (this.note?.writer) this.note = null;
      return;
    }
    if (this.busy) { this.note = { error: "Something is still running: try again in a moment", at: Date.now() }; return; }
    this.job = r;
    this.busy = r.op; this.busyAt = Date.now(); this.note = null;
    cx.notify();
    const key = JSON.stringify([r.on ?? null, r.root]);
    const draft = this.drafts.get(key);
    const revision = draft?.revision;
    const current = r.branchRequest && (() => this.job === r && matchesBranchAction(r.branchRequest) &&
      this.selectedFolder() === r.branchRequest.folder && this.root === r.root && this.on === r.on);
    const done = await ops.perform(r, current);
    if (!done.error && (r.op === "switch" || r.op === "track" || (r.op === "branch" && r.go))) {
      setShared("git-panel.checkout-changed", { root: r.root, on: r.on ?? null, at: Date.now() });
    }
    if (!done.error && r.op === "commit") {
      this.writers.delete(key);
      if (draft) {
        delete draft.suggestion;
        if (draft.revision === revision && draft.text.trim() === r.message) this.setDraft(key, "");
      }
    }
    if (this.job !== r || key !== this.draftKey) return;
    this.job = null; this.busy = null;
    if (done.unmerged) {
      openOverlay({ mod: MOD, kind: "dialog", width: 440, height: 188, props: { confirm: {
        title: `Delete “${r.name}” anyway?`,
        detail: "This branch isn’t fully merged. You may lose commits that exist only on this branch. Remote branches won’t change.",
        button: "Delete anyway",
        request: { ...r, force: true },
      }, refocus: this.hasKeys() } });
      return;
    }
    if (done.error) this.note = { ...done, at: Date.now() };
    else {
      if (done.note) this.say(done.note);
      // A commit offers its push in the Commit button's place, until something else is chosen.
      if (r.op === "commit") { this.offer = { branch: r.expect?.branch ?? null }; this.sel = { kind: "work" }; }
      if (r.op === "push") this.offer = null;
      // A new branch or tag is somewhere in the graph: show where.
      if ((r.op === "branch" || r.op === "tag") && this.index.has(r.at)) this.pick({ kind: "commit", sha: r.at }, true);
    }
    this.stale = true;
    this.refresh(cx);
    if (!done.error && (r.op === "push" || r.op === "tag-push")) this.hubAt = 0;
  }

  say(text) { this.note = { text, at: Date.now() }; }

  current() { return this.heads.find((h) => h.name === this.status.branch) ?? null; }

  branches(review = null) {
    if (!this.root) return;
    const { root, on, branch } = this.about();
    const local = this.heads.map((h) => ({ ...h, ref: "refs/heads/" + h.name, current: h.name === branch, remote: false }));
    const tracks = new Map(local.filter((h) => h.upstream).map((h) => [h.upstream, h]));
    const remote = this.remotes.map((h) => {
      const tracking = tracks.get(h.name);
      return { ...h, ref: "refs/remotes/" + h.name, remote: true, checkedOut: Boolean(tracking?.checkedOut && !tracking.current), ahead: tracking?.ahead, behind: tracking?.behind };
    });
    const recent = (a, b) => Number(Boolean(b.current)) - Number(Boolean(a.current)) || b.time - a.time || a.name.localeCompare(b.name);
    const refs = [...local.sort(recent), ...remote.sort(recent)];
    const target = { root, on, branch, refs };
    if (review) {
      const preferred = ["refs/remotes/origin/main", "refs/heads/main", "refs/remotes/origin/master", "refs/heads/master"];
      const rank = (ref) => preferred.includes(ref) ? preferred.indexOf(ref) : preferred.length;
      target.refs = refs.sort((a, b) => rank(a.ref) - rank(b.ref));
      target.tab = review.tab;
      target.branch = review.branch;
    }
    openOverlay({ mod: MOD, kind: "dialog", width: 548, height: 454, props: {
      [review ? "reviewBase" : "branchPicker"]: target, refocus: review?.refocus === true,
    } });
  }

  // The local branch that tracks this remote one: the one of the same name first.
  trackingOf(r) {
    return this.heads.find((h) => h.upstream === r.name && h.name === r.branch) ?? this.heads.find((h) => h.upstream === r.name);
  }

  async runBranchAction(r, cx) {
    if (!matchesBranchAction(r) || this.busy || this.on !== r.machine || this.selectedFolder() !== r.folder) {
      this.say("Checkout changed or busy. Select the branch again.");
      return;
    }
    const head = this.status.oid;
    if (r.action === "create") {
      if (!head) return this.say("Commit before creating a branch.");
      return this.name({ what: "branch", at: head, go: true });
    }
    const at = { root: this.root, on: this.on, tab: r.tab };
    if (r.action === "fetch") return this.act({ ...at, op: "fetch", branchRequest: r }, cx);
    if (r.kind === "tree") {
      if (r.action === "show" && git.oid(r.oid)) this.go(r.oid, true);
      return;
    }
    const remote = r.kind === "remote", tag = r.kind === "tag";
    const row = (remote ? this.remotes : tag ? this.tags : this.heads).find(h => h.name === r.name);
    if (!row || row.sha !== r.oid) return this.say("Ref changed. Select it again.");
    const ref = (remote ? "refs/remotes/" : tag ? "refs/tags/" : "refs/heads/") + r.name;
    switch (r.action) {
      case "show": return this.go(row.sha, true);
      case "menu":
        if (tag) return this.menu({ kind: "tag", ...row, release: this.hub?.releases?.[row.name] });
        if (remote) return this.menu({ kind: "remote", name: row.name, sha: row.sha, remote: row.remote,
          short: row.branch, local: this.heads.some(h => h.name === row.branch) });
        return this.menu({ kind: "branch", ...row, pr: this.pullOf(row), managed: true });
      case "open": return this.openCheckout({ ...at, branch: r.name }, cx);
      case "review": return this.branches({ tab: r.tab, branch: ref });
      case "compare":
        if (!head || head === row.sha) return this.say("No other commit to compare with HEAD.");
        return this.pane(DIFF, { root: this.root, source: { kind: "compare", from: head, to: row.sha } }, r.tab);
      case "switch":
        return this.pickBranch({ ...at, branchRequest: r, row: { ...row, ref, remote }, expect: {
          branch: this.status.branch, refs: [["HEAD", head ?? null], [ref, r.oid]],
        } }, cx);
    }
  }

  async pickBranch(r, cx) {
    const row = r.row;
    const local = row.remote
      ? this.trackingOf(row)
      : this.heads.find((h) => h.name === row.name);
    if (local?.name === this.status.branch) return;
    if (local?.checkedOut) {
      await this.openCheckout({ ...r, branch: local.name }, cx);
      return;
    }
    if (row.remote && !local && this.heads.some((h) => h.name === row.branch)) {
      this.note = { error: `Local branch “${row.branch}” already exists with a different upstream.`, at: Date.now() };
      return;
    }
    const expect = local && row.remote ? { ...r.expect, refs: [...r.expect.refs, ["refs/heads/" + local.name, local.sha]] } : r.expect;
    await this.act(row.remote && !local
      ? { ...r, op: "track", name: row.ref, expect }
      : { ...r, op: "switch", branch: local?.name ?? row.name, expect }, cx);
  }

  async openCheckout(r, cx) {
    const tab = focused()?.tab, key = this.key();
    this.checkoutRequest = r;
    this.say("Looking for open checkouts…");
    cx.notify();
    try {
      const places = await checkout.find(r);
      if (this.checkoutRequest !== r || this.key() !== key || focused()?.tab !== tab) return;
      if (!places.length) { this.say("No open terminal is in this branch’s checkout."); return; }
      this.note = null;
      if (places.length > 1) { this.menu({ kind: "checkouts", name: r.branch, places }, this.hasKeys()); return; }
      run("tab.select", { id: places[0].tab });
      run("pane.focus", { pane: places[0].pane });
    } catch (e) {
      if (this.checkoutRequest === r && this.key() === key) this.note = { error: String(e?.message ?? e), at: Date.now() };
    }
  }

  pull(cx) {
    const h = this.current();
    if (h?.upstream && !h.gone) this.ask({ op: "pull", expect: { branch: h.name } }, cx);
  }

  // Where the current branch is pushed: its upstream, or `origin` (and it starts tracking it).
  pushTarget() {
    const h = this.current();
    if (!h) return null;
    if (h.upstream && !h.gone && h.remote && h.remoteBranch) return { remote: h.remote, remoteBranch: h.remoteBranch, track: false, label: h.upstream };
    if (h.upstream) return null;
    const remote = this.remoteNames.includes("origin") ? "origin" : this.remoteNames[0];
    return remote ? { remote, remoteBranch: h.name, track: true, label: `${remote}/${h.name}` } : null;
  }

  push(cx) {
    const h = this.current(), to = this.pushTarget();
    if (h && to) this.ask({ op: "push", branch: h.name, remote: to.remote, remoteBranch: to.remoteBranch, track: to.track, expect: { refs: [[`refs/heads/${h.name}`, h.sha]] } }, cx);
  }

  get chosenWriter() { return write.writer(this.writer, this.writerTools, this.models); }

  // Only a picker selection is saved. A choice made while the check runs still wins. `ask`: then
  // ask the programs found for their models, which starts them.
  checkWriters(cx, ask = false) {
    this.askNext ||= ask;
    if (this.checkingWriters) return;
    this.checkingWriters = true;
    this.displayedWriter = null;
    if (this.note?.writer) this.note = null;
    cx.spawn(async (cx) => {
      try {
        this.writerTools = await write.available();
        this.writerCheckError = null;
      } catch (e) {
        this.writerTools = new Set();
        this.writerCheckError = `Couldn't check local writers. ${e.message ?? e}`;
      }
      this.checkingWriters = false;
      if (this.note?.writer && !this.note.error) this.note = null;
      if (this.askNext) { this.askNext = false; this.askModels(cx); }
      cx.notify();
    });
  }

  // Never on opening the panel: this starts the writers' programs. One that doesn't answer
  // keeps the list it gave before.
  askModels(cx) {
    if (this.askingModels || !this.writerTools?.size) return;
    this.askingModels = true;
    this.askedAt = Date.now();
    cx.spawn(async (cx) => {
      const lists = await write.ask(this.writerTools);
      this.models = { ...this.models, ...lists };
      this.remember("writerModels", JSON.stringify(this.models));
      this.askingModels = false;
      if (this.picking) { this.picking = false; this.showWriters(); }
      cx.notify();
    });
  }

  // Opens the picker. It waits for the lists only while an installed program has given none yet;
  // else it shows the last ones, and newer ones are there the next time.
  chooseWriter(cx) {
    const lacking = [...this.writerTools ?? []].some((tool) => !this.models[tool]);
    if (!(Date.now() - this.askedAt < ASK_AGAIN)) this.askModels(cx);
    if (this.askingModels && lacking) this.picking = true;
    else this.showWriters();
  }

  showWriters() {
    const chosen = this.chosenWriter, tools = this.writerCheckError ? null : this.writerTools ?? null;
    this.menu({ kind: "writer", groups: write.choices(tools, this.models, chosen), writer: chosen?.id });
  }

  writerProblem(who) {
    if (this.checkingWriters) return "Checking local writers…";
    if (this.writerCheckError) return this.writerCheckError;
    if (!who && this.writer) return "The saved writer is no longer supported. Choose another writer.";
    if (!who) return "Install and sign in to Claude Code, Codex or Copilot CLI on this computer, then run Git: Refresh.";
    if (!this.writerTools?.has(who.tool)) return `${who.label} is unavailable. Install ${who.tool} locally and run Git: Refresh, or choose another writer.`;
    return null;
  }

  // Asks the chosen program for the commit message, and puts what it wrote in the field.
  generate(cx) {
    const st = this.status, root = this.root, on = this.on;
    if (this.writing || !root || !(st.staged.length + st.unstaged.length)) return;
    const who = this.chosenWriter, key = this.draftKey;
    const problem = this.writerProblem(who);
    if (problem) {
      this.note = this.checkingWriters ? { text: problem, writer: true, at: Date.now() } : { error: problem, writer: true, at: Date.now() };
      return;
    }
    // The palette can run from Refs, a selected commit or before a new check has drawn.
    if (this.view !== "graph" || this.sel?.kind !== "work" || this.displayedWriter !== who.id) {
      this.setView("graph");
      this.pick({ kind: "work" });
      this.note = { text: `Click the sparkle or repeat the command to send the diff to ${who.label}.`, writer: true, at: Date.now() };
      return;
    }
    const draft = this.drafts.get(key) ?? { text: "", revision: 0 };
    this.drafts.set(key, draft);
    const revision = draft.revision, job = { at: Date.now(), who };
    this.writers.set(key, job); this.note = null;
    cx.spawn(async (cx) => {
      let done;
      try {
        const facts = await write.gather({
          root, on, staged: st.staged.length > 0, head: Boolean(st.oid),
          fresh: st.unstaged.filter((f) => f.untracked).map((f) => f.path),
          read: (path) => readTextFile(path, { on }),
        });
        done = facts.error ? facts : await write.write(who, write.prompt({ ...facts, branch: st.branch }));
      } catch (e) { done = { error: String(e?.message ?? e) }; }
      if (this.writers.get(key) !== job) return;
      this.writers.delete(key);
      if (done.error) {
        if (key === this.draftKey) this.note = { error: done.error, writer: true, at: Date.now() };
      } else if (draft.revision === revision) {
        delete draft.suggestion;
        this.setDraft(key, done.message);
      } else {
        draft.suggestion = done.message;
      }
      cx.notify();
    });
  }

  commit(cx) {
    const message = this.message.trim(), st = this.status;
    if (!message || this.busy || !(st.staged.length + st.unstaged.length)) return;
    // With nothing staged, everything is committed: the common case needs no staging.
    this.ask({ op: "commit", message, all: st.staged.length === 0, expect: { branch: st.branch } }, cx);
  }

  // `reveal`: also scroll the graph to it. Not for a click on a row, which is on screen.
  pick(sel, reveal) {
    this.sel = sel;
    if (sel.kind !== "work") this.offer = null;
    if (sel.kind === "commit") {
      this.load(sel.sha);
      this.between();
      const at = this.index.get(sel.sha);
      if (reveal && at !== undefined) this.center(at);
    } else if (sel.kind === "stash") this.load(sel.sha, true);
  }

  // ---- the keyboard
  // The graph and Refs have it on `handle`, and the files of the lower half on `filesHandle`. A commit
  // that the keyboard comes to is selected, as with a click. In Refs and among the files, the row it is
  // on is marked and nothing more (rows.js).

  // Herdr says `focus`: `pane.go` came to the panel, or a popup closed since then. When that was a menu
  // whose choice opened a dialog, the dialog has the keyboard, and Herdr says it again after it.
  // The list that had the keyboard last gets it. Herdr does not say which of the two it was: when the
  // panel did not give the keyboard away, it counts as coming back (`back`), and no list is scrolled.
  // The `focus` for a menu that M opened and that did not give the keyboard back is not answered: a click
  // beside it gave it to what was clicked, or its choice gives it to what opens.
  takeKeys() {
    const passed = Date.now() - passedAt < PASS_FOR;
    passedAt = 0;
    if (!passed && !over.size) this.keysBack();
  }

  keysBack() {
    (this.inFiles && this.filesDrawn ? this.filesHandle : this.handle).focus();
    this.back = !this.gaveKeys;
    this.gaveKeys = false;
  }

  // A press in the panel, after what is under it heard it: which of the lists the keyboard comes to.
  press() {
    this.inFiles = Boolean(this.filesPressed);
    this.filesPressed = false;
  }

  // Whether one of the lists has the keyboard.
  hasKeys() { return Boolean(this.handle?.is_focused() || this.filesHandle?.is_focused()); }

  // What a row's button does, for a key: nothing while a request runs, as the button.
  byKey(act) { return (cx) => { if (!this.busy) act(cx); }; }

  // Whether a button of the mouse went down in the panel just now.
  justPressed() { return Date.now() - this.pressed < 500; }

  // The row of the graph that is selected: of two compared commits, the one that was added.
  graphAt() {
    const s = this.sel;
    return this.index.get(s?.kind === "work" ? WORK : s?.other ?? s?.sha);
  }

  // Selects the commit above or below, as a click on its row does. Each commit read starts git
  // several times, so while the key is held only the one it stays on is read.
  graphKey(e, cx) {
    if (e.key === "m") {
      const at = this.graphAt();
      if (at === undefined) return false;
      this.scroll.scroll_to_item(at);
      if (!e.is_held) this.rowMenu(this.commits[at].sha, this.pills.get(this.commits[at].sha), true);
      return true;
    }
    const by = e.key === "down" ? 1 : e.key === "up" ? -1 : 0, n = this.commits.length;
    if (!by || !n) return false;
    const at = this.graphAt(), to = at === undefined ? 0 : Math.max(0, Math.min(n - 1, at + by)), { sha } = this.commits[to];
    const sel = sha === WORK ? { kind: "work" } : { kind: "commit", sha };
    if (!e.is_held) this.pick(sel);
    else {
      this.sel = sel;
      if (sel.kind !== "work") this.offer = null;
      cx.timer.after(PASSING, (cx) => { if (this.sel === sel) { this.pick(sel); cx.notify(); } });
    }
    this.scroll.scroll_to_item(to);
    // Near the end, the next page is read, as with the wheel. The handle tells of the last layout, so
    // this goes by the row.
    if ((n - to) * ROW <= Math.max(this.scroll.viewport_size().height, ROW * 20)) this.loadMore(cx);
    return true;
  }

  // A key that no field took. Escape gives the keyboard back, also from a button of the panel.
  listKey(e, cx) {
    if (modified(e)) return false;
    // Not the Escape that closed a dialog or left a field, still held down.
    if (e.key === "escape") { if (!e.is_held) this.leave(); return true; }
    if (!this.root || !this.handle.is_focused()) return false;
    return this.view === "refs" ? this.lists.refs.key(e, cx) : !this.folded.history && this.graphKey(e, cx);
  }

  // Gives the keyboard back to the pane it came from. A pane that is a mod takes it only when it is
  // told to.
  leave() {
    this.gaveKeys = true;
    const f = focused();
    if (f?.pane) {
      run("pane.focus", { pane: f.pane });
      const mod = panes().find((p) => p.pane === f.pane)?.mod;
      if (TAKES[mod]) run(`${mod}.${TAKES[mod]}`);
    } else if (f?.terminal) run("pane.focus", { terminal: f.terminal });
  }

  // The marks of the lists are a part of the drawing, and nothing may draw the panel when the keyboard
  // leaves it. So this looks for that while a list has the keyboard, and draws once.
  watchKeys(cx) {
    const handle = [this.handle, this.filesHandle].find((h) => h.is_focused());
    if (!handle || this.watchingKeys) return;
    this.watchingKeys = true;
    const look = (cx) => {
      if (handle.is_focused()) return cx.timer.after(200, look);
      this.watchingKeys = false;
      cx.notify();
    };
    this.after(cx, async (cx) => { cx.timer.after(200, look); });
  }

  // Puts away what was chosen (a stash, in the Refs view): back to what a read selects by
  // itself, what is not committed or else HEAD's commit.
  unpick() {
    const st = this.status;
    this.sel = this.folded.history || st.staged.length + st.unstaged.length ? { kind: "work" } : st.oid && this.index.has(st.oid) ? { kind: "commit", sha: st.oid } : null;
    if (this.sel?.kind === "commit") this.load(this.sel.sha);
  }

  // A second commit, to compare with the one selected (a Shift-click on its row, or the
  // menu's "Compare with selected commit"): `sel.other`. The first one stays, so another
  // Shift-click changes the second. With no commit selected, or on the selected one itself,
  // it is a plain click.
  compare(sha) {
    const s = this.sel;
    if (s?.kind !== "commit" || s.sha === sha || !this.index.has(sha)) this.pick({ kind: "commit", sha });
    else this.pick({ kind: "commit", sha: s.sha, other: sha });
  }

  // The two commits compared, the older one first: { from, to }, or null with one selected.
  // The older one is the lower row. The log is read with `--date-order`, which shows no
  // commit before its children, so the lower row is never a child of the upper one: whichever
  // was clicked first, the diff reads forward in time.
  pair() {
    const s = this.sel;
    if (s?.kind !== "commit" || !s.other) return null;
    const a = this.index.get(s.sha), b = this.index.get(s.other);
    if (a === undefined || b === undefined || a === b) return null;
    return { from: this.commits[Math.max(a, b)], to: this.commits[Math.min(a, b)] };
  }

  // Reads what the two commits compared differ by, once.
  between() {
    const p = this.pair();
    if (p) this.load(p.to.sha, false, p.from.sha);
  }

  // Opens the first file of the comparison the menu asked for (`wanted`), now that its files
  // are read. Not when something else was selected meanwhile.
  first() {
    const w = this.wanted, p = this.pair();
    this.wanted = null;
    if (!w || !p || w.key !== `${p.from.sha}..${p.to.sha}`) return;
    const file = this.details.get(w.key)?.files?.[0];
    if (file) this.show(file.path, null, w.tab);
  }

  // Whether a press on a commit adds it to the one selected: with Shift, or with the key that
  // adds one item to a selection, Cmd on a Mac and Ctrl elsewhere (on a Mac a Ctrl-click is
  // a right-click).
  adds(m) {
    return Boolean(m?.shift || (app()?.platform === "macos" ? m?.platform : m?.control));
  }

  // Scrolls the graph to a commit and leaves the selection as it is: for the two commits of
  // a comparison, which can be far apart.
  reveal(sha) {
    const at = this.index.get(sha);
    if (at === undefined) return;
    if (this.view !== "graph" || this.folded.history) this.setView("graph");
    this.center(at);
  }

  // Scrolls the graph so that a row is in its middle. Herdr keeps only the last request until the list is
  // drawn: graph() asks for nothing of its own then.
  center(at) {
    this.scroll.scroll_to_item(at, "center");
    this.centered = true;
  }

  // Selects the commit a branch or a tag leads to. `graph`: and goes to it in the graph. A
  // click in the Refs view stays there: a second click must find the same row (it switches).
  // There a commit that was not read is only not selected: nothing was asked to be shown.
  go(sha, graph) {
    if (!this.index.has(sha)) {
      if (graph) this.note = { error: `That commit is not among the ${this.commits.length} read: load more in the graph`, at: Date.now() };
      // The stash that was shown is not what was clicked: its files go, as for any other row.
      else if (this.sel?.kind === "stash") this.unpick();
      return;
    }
    if (graph) this.setView("graph");
    this.pick({ kind: "commit", sha }, true);
  }

  // Whether the graph is shown scrolled to within a screen of its end. The handle tells of the
  // last layout: one of another list (another repository, before a page came) is not believed.
  // A row is drawn a whole number of the screen's pixels tall, so at a zoom the list is up to a
  // pixel a row longer than ROW says (26154 for 1000 rows at 1.3).
  nearEnd() {
    const s = this.scroll, high = s.content_size().height, view = s.viewport_size().height, n = this.commits.length;
    if (!high || !view || Math.abs(high - Math.max(n * ROW, view)) > n + ROW * 2) return false;
    return s.offset().y + view >= high - Math.max(view, ROW * 20);
  }

  // The next page of the log, once: not again until a read has brought this one (`paged`), and
  // nothing when the log was read whole.
  loadMore(cx) {
    if (!this.more || this.paged !== this.limit || this.limit >= MOST) return;
    this.limit = Math.min(MOST, this.limit + PAGE);
    this.stale = true;
    this.refresh(cx);
    cx.notify();
  }

  setView(view) {
    if (view === "graph" && this.folded.history) this.fold("history");
    this.view = view;
    this.hot = null;
    this.remember("view", view);
  }

  fold(name) {
    this.folded[name] = !isFolded(this.folded, name);
    this.remember("folded", JSON.stringify(this.folded));
  }

  // The Refs view's filter, set from here: the field says nothing of a value it was given.
  filter(text) {
    this.query = text;
    this.all = {};
    if (this.find.value() !== text) this.find.set_value(text);
  }

  // Whether the lower half has been there long enough to be clicked on purpose. In the Refs
  // view it comes in under the pointer when a stash is clicked low in the list: the second
  // click of a double-click would land on it, on Apply at worst.
  settled() { return Date.now() - (this.shifted ?? 0) > 500; }

  // `refocus`: opened with M, so the list takes the keyboard back after it (close()). It opens at the
  // pointer then too: Herdr tells a mod where a row is only with an event of the mouse.
  menu(m, refocus = false) {
    const all = { ...this.about(), tab: focused()?.tab, ...m, refocus };
    // The keyboard is only lent: it comes back to the row it was on (takeKeys()).
    if (refocus) this.gaveKeys = false;
    if (m.kind === "work" || (m.kind === "file" && m.work)) {
      const { staged, unstaged } = this.status;
      all.untrackedOnly = !staged.length && unstaged.every((file) => Boolean(file.untracked));
    }
    if (this.root && any(all)) openOverlay({ mod: MOD, kind: "popup", width: m.kind === "repos" ? 381 : 268, height: height(all), props: { menu: all } });
  }

  // What the menu of a commit offers to switch to: { name, checkedOut } for a local branch, and
  // { name, remote } for a remote one, where `name` is the branch it leads to and `remote` its row for
  // pickBranch(). Not the branch HEAD is on, and nothing twice. A remote branch that no local one tracks
  // is left out when its name is taken: Git could not make the local branch.
  switches(pills) {
    const out = [], seen = new Set([this.status.branch]);
    const add = (h, more) => { if (!seen.has(h.name)) { seen.add(h.name); out.push({ name: h.name, checkedOut: Boolean(h.checkedOut), ...more }); } };
    const named = (kind, list) => pills.filter((p) => p.kind === kind).map((p) => list.find((x) => x.name === p.name)).filter(Boolean);
    for (const h of named("head", this.heads)) add(h);
    for (const r of named("remote", this.remotes)) {
      const remote = { name: r.name, branch: r.branch, ref: `refs/remotes/${r.name}`, remote: true }, local = this.trackingOf(r);
      if (local) add(local, { remote });
      else if (!this.heads.some((h) => h.name === r.branch)) add({ name: r.name }, { remote });
    }
    return out;
  }

  // The menu of a row of the graph: on a right-click, and on M while the keyboard is on it. `pills`: what
  // points at the commit, in the list the row is from.
  rowMenu(sha, pills, refocus) {
    if (sha === WORK) return this.menu({ kind: "work", staged: this.status.staged.length, unstaged: this.status.unstaged.length }, refocus);
    const c = this.commits[this.index.get(sha)];
    if (!c) return;
    const branches = (pills ?? []).filter(branchPill).map((p) => p.name);
    // The commit selected, when it is another one: the menu offers to compare the two.
    const selected = this.sel?.kind === "commit" && this.sel.sha !== sha && this.index.has(this.sel.sha) ? this.sel.sha : null;
    this.menu({ kind: "commit", sha, subject: c.subject, branches, switches: this.switches(pills ?? []), selected, run: this.hub?.runs?.[sha] ?? null }, refocus);
  }

  // The pane of `mod` in the focused tab takes what was left for it in shared state, or one
  // is split in beside the focused pane.
  pane(mod, ask, targetTab) {
    if (this.root && showPane(mod, { on: this.on ?? null, ...ask }, targetTab)) this.gaveKeys = true;
  }

  // Shows a file's diff: of what is not committed (`group`: "staged" or "unstaged"), of a
  // commit, of a stash or between two commits.
  // `tab`: only when that tab is still the focused one (a menu's choice, answered later).
  show(path, group, tab) {
    const s = this.sel, pair = this.pair();
    if (!s) return;
    let source;
    if (pair) {
      const { from, to } = pair, apart = this.details.get(`${from.sha}..${to.sha}`)?.apart;
      source = { kind: "compare", from: from.sha, to: to.sha, title: `${short(from.sha)} → ${short(to.sha)}`, sub: `${apart ? "Separate lines of history · " : ""}${from.subject} → ${to.subject}` };
    } else if (s.kind === "work") source = { kind: "work" };
    else if (s.kind === "stash") {
      const stash = this.stashes.find((x) => x.sha === s.sha);
      source = { kind: "stash", sha: s.sha, title: stash?.subject ?? "Stash", sub: stash?.ref ?? "" };
    } else {
      const c = this.commits[this.index.get(s.sha)];
      if (!c) return;
      source = { kind: "commit", sha: c.sha, parent: c.parents[0] ?? null, title: c.subject, sub: `${short(c.sha)} · ${c.author} · ${git.when(c.time)}` };
    }
    this.pane(DIFF, { root: this.root, source, path, group: group ?? null }, tab);
  }

  edit(path) {
    this.pane(EDITOR, { path: `${this.root}/${path}` });
  }

  // Shows the commits that changed a file, in the tab's diff pane. From a commit's file, or
  // one of a comparison, that commit (the newer one) is the one shown first.
  // `tab`: only when that tab is still the focused one (a menu's choice, answered later).
  fileHistory(path, tab) {
    const s = this.sel, pair = this.pair();
    const at = pair ? pair.to.sha : s?.kind === "commit" ? s.sha : null;
    this.pane(DIFF, { root: this.root, source: { kind: "history", path, ...(at ? { at } : {}) } }, tab);
  }

  // ---- drawing

  color(t, n) {
    const palette = [t.ansi4, t.ansi5, t.ansi2, t.ansi3, t.ansi6, t.ansi1, t.ansi12, t.ansi13];
    return palette[n % palette.length];
  }

  // Whose commit a row is: the author's initials in a circle, in a color of the theme that is
  // always the same for a name. So one author among others stands out without being read.
  // The name itself is in the tooltip.
  author({ sha, author: name }, t) {
    const palette = [t.ansi4, t.ansi2, t.ansi5, t.ansi3, t.ansi6, t.ansi1, t.ansi12, t.ansi10, t.ansi13, t.ansi11, t.ansi14, t.ansi9];
    const color = palette[Math.abs(git.hash(name)) % palette.length];
    return div().id(`git-graph-author-${sha}`).flex_none().w(AVATAR).h(AVATAR).rounded(AVATAR / 2).bg(color + "30").flex().items_center().justify_center()
      .when(Boolean(name), (e) => e.tooltip(name).accessibility_label(name)).text_size(8.5).font_semibold().text_color(color).child(git.initials(name));
  }

  // One line of the graph, as a shape. The same few shapes make every row, so each is made
  // once and kept: making them again on every draw fills the memory all mods share.
  path(x1, y1, x2, y2, loose) {
    const id = `${x1},${y1},${x2},${y2},${loose}`;
    let p = this.paths.get(id);
    if (!p) {
      const b = PathBuilder.stroke(1.5).move_to(x1, y1);
      if (x1 === x2) b.line_to(x2, y2);
      // Into a commit from above, the line leaves straight down and arrives level; out of
      // one to below, it leaves level and arrives straight down.
      else if (y1 === 0) b.cubic_bezier_to(x2, y2, x1, y2 * 0.7, x1, y2);
      else b.cubic_bezier_to(x2, y2, x2, y1, x2, y1 + (y2 - y1) * 0.3);
      if (loose) b.dash_array([2, 2]);
      p = b.build();
      if (this.paths.size > 4000) this.paths.clear();
      this.paths.set(id, p);
    }
    return p;
  }

  cell(row, commit, t, head) {
    const x = (lane) => PAD + Math.min(lane, LANES - 1) * LANE, ys = [0, ROW / 2, ROW];
    const color = this.color(t, row.color), cx = x(row.lane);
    const el = div().relative().w(PAD * 2 + (this.width - 1) * LANE).h(ROW).flex_none();
    for (const [a, ay, b, by, c, loose] of row.lines) {
      el.child(window.paint_path(this.path(x(a), ys[ay], x(b), ys[by], loose ? 1 : 0), this.color(t, c)).absolute().top(0).left(0).size_full());
    }
    const work = commit.sha === WORK, merge = commit.parents.length > 1;
    // HEAD is a ring; what is not committed, and a merge, are hollow; the rest are dots.
    if (head) el.child(div().absolute().left(cx - 5).top(ROW / 2 - 5).w(10).h(10).rounded(5).bg(t.background).border(2).border_color(color));
    else if (work || merge) el.child(div().absolute().left(cx - 4).top(ROW / 2 - 4).w(8).h(8).rounded(4).bg(t.background).border(1.5).border_color(color));
    else el.child(div().absolute().left(cx - 3.5).top(ROW / 2 - 3.5).w(7).h(7).rounded(3.5).bg(color));
    return el;
  }

  pill(p, t, color) {
    const el = h_flex().flex_shrink(1).min_w(28).max_w(104).h(17).px(5).gap(3).items_center().rounded(4).text_size(10.5);
    if (p.kind === "tag") el.border_1().border_color(t.border).text_color(t.muted);
    else if (p.current) el.bg(color).text_color(t.background).font_semibold();
    else if (p.kind === "head") el.border_1().border_color(color).text_color(t.foreground);
    else el.border_1().border_color(t.border).text_color(t.muted);
    if (branchPill(p)) el.id(`git-graph-branch-${p.kind}-${p.name}`).tooltip(p.name);
    if (p.kind === "tag") el.child(svg(ICON("tag")).size(9).flex_none());
    el.child(div().min_w(0).truncate().child(p.name));
    if (p.synced) el.child(svg(ICON("remote")).size(9).flex_none().opacity(0.75));
    return el;
  }

  // `end`: "from" or "to" on the two rows of a comparison.
  graphRow(c, row, pills, t, end) {
    const work = c.sha === WORK;
    const selected = work ? this.sel?.kind === "work" : this.sel?.kind === "commit" && (this.sel.sha === c.sha || this.sel.other === c.sha);
    const run = this.hub?.runs?.[c.sha];
    // The virtual list can size rows from their content. Pin them to its viewport so the
    // subject and ref labels can shrink around the lanes and trailing marks.
    const zoom = Number(settings()?.zoom) || 1;
    const wide = this.scroll?.viewport_size?.().width || (this.size?.width ?? 0) / zoom;
    const el = h_flex().w(wide > 0 ? wide : "auto").max_w_full().min_w(0).overflow_hidden().h(ROW).flex_none().pr(10).gap(6).items_center().when(selected, (e) => e.bg(t.selected))
      .child(this.cell(row, c, t, c.sha === this.status.oid));
    // Limit the ref labels to about half the row and let them shrink further on crowded rows.
    if (pills.length) el.child(h_flex().flex_shrink(1).min_w(0).max_w("52%").gap(4).items_center().overflow_hidden()
      .children(pills.slice(0, 2).map((p) => this.pill(p, t, this.color(t, row.color))))
      .when(pills.length > 2, (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child(`+${pills.length - 2}`))));
    if (work) {
      const n = this.status.staged.length + this.status.unstaged.length;
      el.child(h_flex().flex_1().min_w(0).gap(6).items_center().child(div().min_w(0).truncate().text_color(t.muted).child("Uncommitted changes"))
        .child(div().flex_none().text_color(t.dim).child(String(n))));
    } else {
      // The ID wraps out of sight as a whole when the subject needs its room.
      el.child(h_flex().flex_1().min_w(0).h(ROW).flex_wrap().overflow_hidden().items_center().justify_between().gap(6)
        .child(h_flex().h(ROW).flex_shrink(1).min_w(0).items_center()
          .child(div().min_w(0).truncate().text_color(c.parents.length > 1 ? t.muted : t.foreground).child(c.subject)))
        .child(div().flex_none().text_size(11).text_color(t.muted).opacity(0.75)
          .font_family(settings().font_family ?? "JetBrains Mono").child(short(c.sha))));
      // Which end of a comparison the row is: both are selected and look the same.
      if (end) el.child(div().flex_none().text_size(10).text_color(t.accent).child(end));
      if (run?.state) el.child(div().id(`git-graph-run-${c.sha}`).flex_none().w(6).h(6).rounded(3).bg(checkColor(t, run.state)).tooltip([run.name, checkWord(run.state)].filter(Boolean).join(" · ")));
      // The author, then the date in a column of its own width: the circles line up down
      // the list, whatever the dates are.
      el.child(this.author(c, t));
      el.child(div().flex_none().min_w(AGO).flex().justify_end().text_size(11).text_color(t.dim).child(git.ago(c.time)));
    }
    return el;
  }

  graph(t) {
    // A previous list can ask for its rows while a checkout jump loads a shorter history.
    // Its count, keys and lane geometry must all come from the same read.
    const commits = this.commits, rows = this.rows, pills = this.pills, n = commits.length, root = this.root, on = this.on;
    const pair = this.pair(), end = (sha) => (!pair ? null : sha === pair.from.sha ? "from" : sha === pair.to.sha ? "to" : null);
    if (!n) return this.blank(t, "No commits yet");
    // The keyboard came to the graph by a key: the row it is on is brought in sight.
    const keys = this.handle.is_focused(), at = this.graphAt();
    if (keys && !this.graphKeys && !this.back && !this.centered && !this.justPressed() && at !== undefined) this.scroll.scroll_to_item(at);
    this.graphKeys = keys;
    this.centered = false;
    return v_flex().flex_1().min_h(0)
      // The wheel near the end reads the next page; the "Load more" row is there as well.
      // With an id: without one Herdr names an element that has handlers by how many were built before
      // it. The files below are, and a click under way was lost when they arrived.
      .child(div().id("git-graph").flex_1().min_h(0).relative()
        .on_scroll_wheel((_e, cx) => { if (this.nearEnd()) this.loadMore(cx); })
        // A row's click says which row, not which keys were held: the press does, and it
        // comes here first (a row stops nothing). Kept for the click that follows it.
        .on_mouse_down("left", (e) => { this.adding = this.adds(e.modifiers); })
        .child(v_virtual_list("git-panel", n, ROW, (i) => commits[i].sha, (range) => {
          const out = [];
          for (let i = range.start; i < Math.min(n, range.end); i++) {
            const c = commits[i];
            out.push(this.graphRow(c, rows[i], pills.get(c.sha) ?? [], t, end(c.sha)));
          }
          return out;
        }).track_scroll(this.scroll).size_full()
          .on_item_click((sha, cx) => {
            const adding = this.adding;
            this.adding = false;
            if (root !== this.root || on !== this.on || !this.index.has(sha) && sha !== WORK) return;
            if (sha === WORK) this.pick({ kind: "work" });
            else if (adding) this.compare(sha);
            else this.pick({ kind: "commit", sha });
            cx.notify();
          })
          .on_item_secondary_click((sha) => {
            if (root === this.root && on === this.on) this.rowMenu(sha, pills.get(sha));
          }))
        .child(Scrollbar.vertical("git-panel").viewport_from_layout().absolute().inset_0()))
      .when(this.more, (el) => el.child(h_flex().id("git-more").flex_none().h(26).px(12).items_center().border_t(1).border_color(t.border).text_size(11).text_color(t.muted).cursor_pointer()
        .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.loadMore(cx))
        .child(this.paged === this.limit ? `${n} commits shown · Load more` : `${n} commits shown · Loading more…`)));
  }

  // The text in the place of the graph: what failed, what is read, or what there is `none` of.
  blank(t, none) {
    const failed = Boolean(this.error) && this.error !== NO_FOLDER && this.error !== NO_REPO;
    return div().flex_1().min_h(0).p(6).child(C.message(t, this.error ?? (this.loading ? "Loading the repository…" : none), failed));
  }

  // A small button with an icon: `o.label` beside it, `o.spin` while it runs, `o.place` "row" in a
  // row of a list. While a request runs, none of them takes a click and none looks disabled.
  button(t, id, icon, tip, act, o = {}) {
    const run = (cx) => { if (this.settled()) act(cx); };
    const own = { tip, name: o.name, off: o.off, spin: o.spin, place: o.place, still: Boolean(this.busy) };
    return o.label ? C.tool(t, id, o.label, run, { ...own, icon }) : C.icon(t, id, icon, tip, run, own);
  }

  head(t) {
    const st = this.status, h = this.current(), to = this.pushTarget();
    const note = this.note;
    const name = this.root ? base(this.root) : "";
    const pr = h && this.pullOf(h);
    const survey = this.surveys.get(this.folder()), repos = survey?.repos ?? [], many = Boolean(this.root) && repos.length > 1;
    const states = this.root && repos.length ? this.states(survey) : {}, strip = many && repos.length <= STRIP_MOST;
    const target = this.shareSelection ? pickerTarget("changes") : null;
    const branch = st.branch ?? (st.oid ? `detached at ${short(st.oid)}` : this.root ? "no commits yet" : "");
    const pull = h?.upstream ? `Pull from ${h.upstream} (fast-forward only)` : "No upstream branch to pull from", push = to ? `Push to ${to.label}` : "No remote to push to";
    const bare = this.bare;
    return v_flex().flex_none().when(!bare, (e) => e.border_b(1).border_color(t.border))
      .child(C.panelHeader(t, "git", "Changes", name, repos.length ? () => this.menu({
        kind: "repos", repos, base: survey.base, states, target,
      }) : null, cx => this.refresh(cx), this.loading || this.busy)
        .on_mouse_down("right", () => this.menu({ kind: "repo", name })))
      .when(strip, (e) => e.child(h_flex().flex_wrap().px(12).pb(6).gap(4).children(repos.map((r, i) => this.chip(t, r, i, states[r.root])))))
      .when(Boolean(this.root), (e) => e.child(h_flex().h(32).px(12).pb(6).gap(8).items_center()
        .child(h_flex().flex_1().min_w(0).gap(5).items_center()
          .child(C.dropdown(t, "git-branch-picker-button", branch, () => this.branches(), { icon: CHROME("git-branch"), tip: "Switch branch…" }))
          .when(Boolean(h?.gone), (x) => x.child(missingUpstreamBadge(t, h))))
        .when(Boolean(pr && pr.oid === h.sha), e => e.child(this.pr(t, pr, "git-current-pr")))
        .child(this.button(t, "git-fetch", ICON("fetch"), "Fetch every remote", (cx) => this.ask({ op: "fetch" }, cx), { spin: this.busy === "fetch" }))
        .child(this.button(t, "git-pull", ICON("down"), pull, (cx) => this.pull(cx),
          { off: !h?.upstream || h.gone, label: st.behind ? String(st.behind) : null, name: pull, spin: this.busy === "pull" }))
        .child(this.button(t, "git-push", ICON("up"), push, (cx) => this.push(cx),
          { off: !to, label: st.ahead ? String(st.ahead) : null, name: push, spin: this.busy === "push" }))))
      .when(this.standalone && Boolean(this.root), e => e.child(h_flex().px(10).pb(4)
        .child(C.segmented(t, "git-view", [["graph", "History"], ["refs", "Refs"]], this.view, view => this.setView(view), { place: "panel" }))))
      .when(Boolean(this.state), (e) => e.child(div().px(14).py(5).text_size(12).bg(t.blocked + "22").text_color(t.foreground).child(`${this.state} in progress: finish or abort it in a terminal. Actions wait until then.`)))
      .when(Boolean(note), (e) => e.child(h_flex().id("git-note").px(14).py(5).gap(8).items_start().text_size(12)
        .text_color(note.error ? t.ansi1 : t.muted)
        .child(v_flex().flex_1().min_w(0).child(note.error ?? note.text ?? "")
          .when(Boolean(note.checkout), (x) => x.child(this.button(t, "git-note-checkout", ICON("open"), `Find an open terminal on ${note.checkout}`,
            (cx) => { if (this.note === note) this.ask({ op: "open-checkout", branch: note.checkout }, cx); }, { label: "Go to open checkout" }).self_start()))
          .when(Boolean(note.refresh), (x) => x.child(this.button(t, "git-note-refresh", ICON("refresh"), "Refresh this repository",
            (cx) => { if (this.note === note) { this.note = null; this.refresh(cx); } }, { label: "Refresh" }).self_start()))
          .when(Boolean(note.writer && note.error), (x) => x.child(this.button(t, "git-note-writer", ICON("write"), "Choose commit-message writer",
            (cx) => this.chooseWriter(cx), { label: "Choose writer" }).self_start())))
        .when(Boolean(note.error), (x) => x.child(C.icon(t, "git-note-x", CHROME("x"), "Dismiss", () => { this.note = null; }, { place: "row" })))));
  }

  // One of the folder's repositories in the strip: its name, a dot when it has changes, and
  // how far it is ahead of its upstream and behind it. A click shows it.
  chip(t, r, i, st) {
    const shown = r.root === this.root;
    const tip = [r.root, st?.branch ? `on ${st.branch}` : null, st ? (st.changes ? `${st.changes} changed` : "nothing to commit") : null].filter(Boolean).join(" · ");
    return h_flex().id(`git-chip-${i}`).flex_none().max_w(170).h(22).px(7).gap(4).items_center().rounded(6).text_size(12).cursor_pointer().tooltip(tip)
      .when(shown, (e) => e.bg(t.selected).text_color(t.foreground))
      .when(!shown, (e) => e.text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground)))
      .on_click((_e, cx) => { if (!shown) { this.choose(r.root); this.refresh(cx); } cx.notify(); })
      .child(div().min_w(0).truncate().child(base(r.root)))
      .when(Boolean(st?.changes), (e) => e.child(div().flex_none().w(6).h(6).rounded(3).bg(t.blocked)))
      .when(Boolean(st?.ahead), (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child(`↑${st.ahead}`)))
      .when(Boolean(st?.behind), (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child(`↓${st.behind}`)));
  }

  // A heading of the Refs view: a line above every one but the first, then what the section
  // is and how many it has. A click folds it, but not while a filter holds every section open.
  // `on`: the keyboard is on it.
  section(t, s, first, filtering, on, fold) {
    const count = s.count === s.total ? String(s.total) : `${s.count} of ${s.total}`;
    // A remote's name as it is written: names differ by their case.
    const head = C.heading(t, `git-sec-${s.name}`, s.label, count, { title: s.title, fold, open: s.open, still: filtering });
    if (on) head.bg(t.selected);
    if (s.kind === "heads" && this.status.oid) {
      head.child(this.button(t, "git-new-branch", CHROME("plus"), "New branch from the current commit…", () => this.name({ what: "branch", at: this.status.oid, go: true })));
    }
    return v_flex().flex_none().when(!first, (e) => e.mt(6).pt(6).border_t(1).border_color(t.border)).child(head);
  }

  // One line of the Refs view: an icon, a name, what is said of it in a dimmer hand, and its
  // marks. `o.keep` stays while the pointer is on the row; `o.after` gives way to `o.acts()`,
  // the row's buttons. `flex_none()`: a row that clips its text has no least height, and
  // without it a long list was squeezed into the room there was, with nothing to scroll.
  line(t, id, o) {
    const hot = this.hot === id && Boolean(o.acts);
    return h_flex().id(id).flex_none().w_full().min_w(0).overflow_hidden().h(ROW).pl(27).pr(8).gap(7).items_center().rounded(7).cursor_pointer()
      .when(Boolean(o.selected), (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_click((e, cx) => { (e.click_count > 1 && o.twice ? o.twice : o.click)?.(cx); cx.notify(); })
      .on_mouse_down("right", () => o.menu?.())
      .on_hover((hovered, cx) => { if (hovered) this.hot = id; else if (this.hot === id) this.hot = null; cx.notify(); })
      .child(svg(o.icon).size(12).flex_none().text_color(o.tint ?? t.dim))
      .child(div().flex_shrink(1).min_w(0).truncate().when(Boolean(o.strong), (e) => e.font_medium()).child(o.name))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(o.sub?.(hot) ?? ""))
      .children(o.keep ?? [])
      .children(hot ? o.acts() : o.after ?? []);
  }

  // A pull request's number, with the state of its checks.
  pr(t, pr, id = "pr-" + pr.number) {
    const { root, on } = this;
    const current = () => this.root === root && this.on === on;
    return pullBadge(t, id, pr, {
      sign: this.words.sign,
      open: pr.url && (cx => { if (current()) openPull(pr, cx); }),
      tip: pr.failure?.id ? `Show ${this.words.step}…` : "Open failed check",
      failure: pr.failure && (cx => {
        if (current()) this.ask({ op: "failure", run: { ...pr.failure, url: pr.failure.url || pr.url } }, cx);
      }),
    });
  }

  finder(t) {
    return h_flex().flex_none().px(12).pt(this.bare ? 0 : 8).pb(6)
      .child(C.filter(t, this.find, { clear: () => this.filter("") }));
  }

  // The dialog that names a new branch or tag (naming.js).
  name(n) {
    openOverlay({ mod: MOD, kind: "dialog", width: 440, height: 214, props: { naming: { root: this.root, on: this.on, ...n } } });
  }

  stashSection(t, tall) {
    const open = this.folded.stashes === false;
    const list = v_flex().flex_none().min_h(0).px(6)
      .child(C.heading(t, "git-stashes", "Stashes", this.stashes.length, {
        sentence: true, open, fold: () => {
          this.folded.stashes = open;
          this.remember("folded", JSON.stringify(this.folded));
          if (open && this.sel?.kind === "stash") this.unpick();
        },
      }));
    if (!open) return list;
    const root = this.root, on = this.on;
    return list.child(v_flex().id("git-stash-list").h(Math.min(tall * 0.18, this.stashes.length * 26))
      .overflow_y_scrollbar().mode("hover").children(this.stashes.map(stash => {
        const { sha, ref, subject } = stash, id = "git-stash-" + sha;
        const current = () => this.root === root && this.on === on && this.stashes.includes(stash);
        const menu = () => { if (current()) this.menu({ kind: "stash", ref, sha, subject }); };
        const selected = this.sel?.kind === "stash" && this.sel.sha === sha;
        return h_flex().flex_none().h(26).items_center()
          .child(C.control(t, id, () => {
            if (!current()) return;
            this.shifted = Date.now();
            if (selected) this.unpick(); else this.pick({ kind: "stash", sha });
          }, { name: subject || ref, tip: ref, hover: s => s.bg(t.hover) })
            .flex_1().min_w(0).px(7).h(24).rounded(6).justify_start()
            .when(selected, el => el.bg(t.selected))
            .on_mouse_down("right", menu).child(div().min_w(0).truncate().child(subject || ref)))
          .child(this.button(t, id + "-menu", ICON("more"), "Stash actions", menu, { place: "row" }));
      })));
  }

  refs(t) {
    const st = this.status, filtering = Boolean(this.query.trim());
    // Built first, since Tab goes through the controls in the order they are built.
    const finder = this.finder(t);
    const list = sections(
      { heads: this.heads, remotes: this.remotes, remoteNames: this.remoteNames, tags: this.tags, stashes: this.stashes, branch: st.branch, head: st.oid, merged: this.merged },
      { query: this.query, folded: this.folded, all: this.all });
    const zoom = Number(settings()?.zoom) || 1, wide = (this.size?.width ?? 0) / zoom;
    const small = (text, color, tip) => { const el = div().flex_none().text_size(11).text_color(color ?? t.dim).child(text); return tip ? el.tooltip(tip) : el; };
    // The date in a column of its own width, as in the graph: the marks before it line up.
    const ago = (time) => div().flex_none().min_w(AGO).flex().justify_end().text_size(11).text_color(t.dim).child(git.ago(time));
    // What is said after a name is left out where only a few letters of it would fit: with the
    // row's marks, and with its buttons while the pointer is on it. Widths are guessed from
    // the number of letters: `marks` is the text of what follows, `kept` of what stays.
    const width = (texts) => texts.reduce((n, m) => n + m.length * 5.9 + 7, 0);
    const sub = (text, name, marks = [], kept = []) => (hot) => {
      const room = wide - 80 - name.length * 6.8 - width(kept) - (hot ? ACTS : AGO + width(marks));
      // A short one is said whole or not at all; of a long one, a good part or nothing.
      return text && room >= Math.min(100, text.length * 5.8 + 4) ? text : "";
    };
    const selected = (row) => (row.key.startsWith("s-") ? this.sel?.kind === "stash" && this.sel.sha === row.item.sha
      : this.sel?.kind === "commit" && (this.sel.sha === row.item.sha || this.sel.other === row.item.sha));
    const more = (id, menu) => this.button(t, `${id}-more`, ICON("more"), "More actions (M)", () => menu(), { place: "row" });
    const out = [], keys = this.lists.refs, idOf = (row) => `git-${row.key}`, headOf = (s) => `git-sec-${s.name}`;
    keys.begin(this.listed ?? "refs", list.flatMap((s) => [headOf(s), ...s.rows.map(idOf)]), list.flatMap((s) => s.rows.filter(selected).map(idOf)), this.back);
    list.forEach((s, i) => {
      const head = keys.rows.length;
      const fold = keys.add({ id: headOf(s), child: out.length, open: s.open, fold: filtering ? undefined : () => this.fold(s.name) });
      out.push(this.section(t, s, i === 0, filtering, keys.lit(headOf(s)), fold));
      // One row, for the pointer and for the keys.
      const line = (id, o) => {
        const click = keys.add({ id, child: out.length, head, click: o.click, acts: { m: () => o.menu(true), ...o.keys } });
        out.push(this.line(t, id, { ...o, click, selected: keys.lit(id) }));
      };
      for (const row of s.rows) {
        const id = idOf(row);
        if (s.kind === "heads") {
          const h = row.item, pr = this.pullOf(h), tip = [[`refs/heads/${h.name}`, h.sha]];
          const marks = [], after = [];
          const mark = (text, el) => { marks.push(text); after.push(el); };
          if (row.merged) mark("merged", small("merged", t.dim, `Its commits are all in ${st.branch ?? "the commit checked out"}`));
          if (h.gone) mark("Upstream missing", missingUpstreamBadge(t, h));
          else if (!h.upstream && !row.merged) mark("local", small("local", t.dim, "It has no upstream branch"));
          if (h.ahead) mark(`↑${h.ahead}`, small(`↑${h.ahead}`, t.muted));
          if (h.behind) mark(`↓${h.behind}`, small(`↓${h.behind}`, t.muted));
          after.push(ago(h.time));
          const menu = (refocus) => this.menu({ kind: "branch", ...h, pr: pr ?? null }, refocus);
          const to = (cx) => this.ask({ op: "switch", branch: h.name, expect: { refs: tip } }, cx);
          const there = (cx) => this.ask({ op: "open-checkout", branch: h.name }, cx);
          line(id, {
            icon: CHROME(row.current ? "check" : "git-branch"), tint: row.current ? t.accent : null, name: h.name, strong: row.current,
            sub: sub(h.subject, h.name, marks, pr ? [`${this.words.sign}${pr.number} `] : []), keep: pr ? [this.pr(t, pr, id + "-pr")] : [], after,
            click: () => this.go(h.sha), twice: row.current ? null : to, menu, keys: row.current ? {} : { s: this.byKey(h.checkedOut ? there : to) },
            acts: () => [
              ...(row.current ? [] : [h.checkedOut
                ? this.button(t, `${id}-open`, ICON("open"), "Go to the checkout that has it open (S)", there, { label: "Go to" })
                : this.button(t, `${id}-switch`, CHROME("check"), `Switch to ${h.name} (S)`, to, { label: "Switch" })]),
              more(id, menu)],
          });
        } else if (s.kind === "remote") {
          const r = row.item;
          const menu = (refocus) => this.menu({ kind: "remote", name: r.name, sha: r.sha, remote: r.remote, short: r.branch, local: row.local }, refocus);
          // As the branch picker switches to one (`pickBranch()`): to the local branch that
          // tracks this very ref, or to a new one; a local branch of that name tracking
          // something else is said, not switched to. Checked against the tip that was shown.
          const ref = `refs/remotes/${r.name}`;
          const to = (cx) => this.ask({ op: "pick-branch", row: { ...r, ref, remote: true }, expect: { branch: st.branch, refs: [[ref, r.sha]] } }, cx);
          // Looked for when it is asked: a repository can have thousands of these rows.
          const local = () => this.trackingOf(r);
          // Its local branch is the one checked out: there is nowhere to switch to.
          const here = (tracking) => Boolean(tracking && tracking.name === st.branch);
          line(id, {
            icon: ICON("remote"), name: r.branch, sub: sub(r.subject, r.branch), after: [ago(r.time)],
            click: () => this.go(r.sha), menu, keys: { s: this.byKey((cx) => { if (!here(local())) to(cx); }) },
            acts: () => {
              const tracking = local();
              return [...(here(tracking) ? [] : [this.button(t, `${id}-switch`, CHROME("check"), tracking ? `Switch to ${tracking.name} (S)` : `Switch to it as ${r.branch} (S)`, to, { label: "Switch" })]), more(id, menu)];
            },
          });
        } else if (s.kind === "tags") {
          const tag = row.item, release = this.hub?.releases?.[tag.name];
          const after = [];
          if (release) after.push(small(release.draft ? "draft" : release.pre ? "pre-release" : release.upcoming ? "upcoming release" : release.latest ? "latest release" : "release", release.latest ? t.ansi2 : t.muted));
          after.push(ago(tag.time));
          const menu = (refocus) => this.menu({ kind: "tag", name: tag.name, sha: tag.sha, release: release ?? null }, refocus);
          line(id, {
            icon: ICON("tag"), name: tag.name, after,
            click: () => this.go(tag.sha), menu,
            acts: () => [this.button(t, `${id}-show`, ICON("graph"), "Show in graph", () => this.go(tag.sha, true), { place: "row" }), more(id, menu)],
          });
        } else {
          const x = row.item, same = { refs: [[x.ref, x.sha]] }, on = selected(row);
          const menu = (refocus) => this.menu({ kind: "stash", ref: x.ref, sha: x.sha, subject: x.subject }, refocus);
          const apply = (cx) => this.ask({ op: "stash-apply", ref: x.ref, expect: same }, cx);
          line(id, {
            icon: ICON("stash"), name: row.text || x.ref, sub: sub(row.note, row.text || x.ref), after: [ago(x.time)],
            // Its files are in the lower half, which is there only for a stash: a second click
            // puts it away again.
            click: () => { if (on) this.unpick(); else { this.shifted = Date.now(); this.pick({ kind: "stash", sha: x.sha }); } },
            twice: () => {}, menu, keys: { a: this.byKey(apply) },
            acts: () => [this.button(t, `${id}-apply`, ICON("down"), "Apply, and keep the stash (A)", apply, { label: "Apply" }), more(id, menu)],
          });
        }
      }
      if (s.more) out.push(div().id(`git-all-${s.name}`).flex_none().h(24).pl(46).flex().items_center().text_size(11).text_color(t.dim).cursor_pointer().hover((x) => x.text_color(t.foreground))
        .on_click((_e, cx) => { this.all[s.name] = true; cx.notify(); }).child(`Show all ${s.count}`));
    });
    keys.end(this.draws, this.justPressed());
    if (!list.length) out.push(C.message(t, filtering ? `No branch, tag or stash matches “${this.query.trim()}”` : this.loading ? "Loading the repository…" : "No branches yet").flex_none());
    // The mouse's back button goes back to the graph.
    return v_flex().id("git-refs-view").flex_1().min_h(0)
      .on_mouse_down("back", (_e, cx) => { this.setView("graph"); cx.notify(); })
      .child(finder)
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("git-refs").absolute().inset_0().overflow_y_scroll().track_scroll(keys.scroll).px(6).pb(6).children(out))
        .child(Scrollbar.vertical("git-refs").absolute().inset_0()));
  }

  // One file of a list in the detail: its mark, its name, its folder, and how much changed.
  // `o.act` is a button shown while the pointer is on the row. `o.on`: the row is marked.
  file(t, id, f, o) {
    const action = this.hot === id && o.act
      ? this.button(t, id + "-act", o.act.icon, o.act.tip, o.act.run, { place: "row" }) : null;
    return fileRow(t, id, this.tree, f, {
      depth: o.depth, selected: o.on, action, menu: o.menu,
      click: cx => { if (this.settled()) o.click(cx); },
      hover: (hovered, cx) => { if (hovered) this.hot = id; else if (this.hot === id) this.hot = null; cx.notify(); },
    });
  }

  // Keyboard rows and rendered rows must agree, including folder headings.
  openFiles(keys, name, groups) {
    const shown = this.shownFile(name);
    this.tree.begin([this.on, this.root, name], shown?.replace(/^untracked:/, "files:"));
    const ids = [], lists = {};
    for (const [group, files] of Object.entries(groups)) {
      const offset = ids.length;
      lists[group] = this.tree.rows(group, files.slice(0, FILES));
      for (const row of lists[group]) {
        if (row.file) {
          const source = group === "files" && row.file.untracked ? "untracked" : group;
          row.id = source + ":" + row.file.path;
        }
        if (row.head !== undefined) row.head += offset;
        ids.push(row.id);
      }
    }
    keys.begin(name, ids, shown ? [shown] : [], this.back);
    if (ids.length) C.listStop(keys.handle);
    return lists;
  }

  folderRow(t, keys, row, child, act) {
    const { id, head, open, fold } = row;
    const acts = act && { space: this.byKey(act.run) };
    const click = keys.add({ id, head, child, open, fold, acts });
    const folder = this.tree.folder(t, row, click, keys.lit(id));
    if (!act) return folder;
    const control = "git-folder-" + id;
    return folder.pr(8)
      .on_hover((hovered, cx) => { if (hovered) this.hot = control; else if (this.hot === control) this.hot = null; cx.notify(); })
      .when(this.hot === control, e => e.child(this.button(t, control + "-act", act.icon, act.tip, act.run, { place: "row" })));
  }

  // Ends it: `el`, the element around the list, has the keyboard for it. Not while there is no file:
  // the keyboard then goes to the graph or to Refs (tabbed() in controls.js). `id`: its name, also
  // then, so that a click under way is not lost when the files arrive (graph()).
  closeFiles(keys, id, el) {
    el.id(id);
    keys.end(this.draws, this.justPressed());
    if (!keys.rows.length) return el;
    this.filesDrawn = true;
    const pressed = () => { this.filesPressed = true; };
    return el.track_focus(keys.handle).on_mouse_down("left", pressed).on_mouse_down("right", pressed).on_key_down((e, cx) => {
      if (!keys.handle.is_focused() || modified(e)) return;
      // As for a click: not in the first moment of the lower half.
      if (e.key === "enter" && !this.settled()) return cx.stop_propagation();
      if (keys.key(e, cx)) { cx.stop_propagation(); cx.notify(); }
    });
  }

  // The file of the list `name` that the tab's diff pane shows, as `<group>:<path>`, or null. The pane
  // tells it in shared state (`git-diff.shown`), with a source named as the lists are here.
  shownFile(name) {
    const tab = focused()?.tab, s = tab ? shared(`${DIFF}.shown`)?.[tab] : null;
    if (!s || s.source !== name || s.root !== this.root || (s.on ?? null) !== (this.on ?? null)) return null;
    // A pane that went without a word (a crash) left its file behind.
    return panes().some((p) => p.tab === tab && p.mod === DIFF) ? `${s.group}:${s.path}` : null;
  }

  writerButton(t, total) {
    const who = this.writing?.who ?? this.chosenWriter;
    this.displayedWriter = this.checkingWriters ? null : who?.id;
    const problem = this.writing ? null : this.writerProblem(who);
    const label = this.checkingWriters && !this.writing ? "Checking writers…" : who?.label ?? "Set up writer";
    const tip = this.writing ? `${who.label} is writing…` : problem ?? `Send the diff to ${who.label}. Right-click to choose who writes`;
    return h_flex().min_w(0).items_center()
      .child(C.tool(t, "git-write", h_flex().min_w(0).gap(5).items_center()
        .when(Boolean(who), (e) => e.child(svg(who.icon ?? ICON(who.tool)).size(11).flex_none()
          .when(Boolean(who.color), (icon) => icon.text_color(who.color))))
        .child(div().min_w(0).truncate().child(label)), (cx) => this.generate(cx),
      { icon: ICON("write"), spin: Boolean(this.writing), tip, off: !total && !this.writing, still: Boolean(this.writing || this.checkingWriters) })
        .min_w(0).flex_shrink(1).when(Boolean(this.writing), (e) => e.text_color(t.accent))
        .on_mouse_down("right", (_e, cx) => { this.chooseWriter(cx); cx.notify(); }))
      .child(this.button(t, "git-choose-writer", CHROME("chevron-down"), this.picking ? "Asking for models…" : "Choose commit-message writer", (cx) => this.chooseWriter(cx), { spin: this.picking }));
  }

  work(t) {
    const st = this.status, here = { branch: st.branch };
    const total = st.staged.length + st.unstaged.length;
    const count = st.staged.length || st.unstaged.length;
    const commitLabel = st.staged.length ? `Commit ${count} file${count === 1 ? "" : "s"}` : count > 1 ? `Commit all ${count} files` : count ? "Commit 1 file" : "Commit";
    const enabled = Boolean(this.message.trim() && total && !this.state);
    // Just committed, with no new message typed: the button pushes. Only once the graph shows
    // the commit (the push checks the branch is still on what was read).
    const to = this.pushTarget(), h = this.current();
    const offering = Boolean(this.offer && !this.message.trim() && to && h && h.sha === st.oid && (st.ahead > 0 || to.track) && !this.state);
    const rows = [], keys = this.lists.work;
    const lists = this.openFiles(keys, "work", { staged: st.staged, unstaged: st.unstaged });
    const list = group => lists[group].map((row, i) => {
      const child = rows.length + i, staged = group === "staged";
      // Git accepts a literal directory ending in /, including descendants
      // beyond the display limit. Never build a batch from the visible rows.
      const path = row.file?.path ?? row.path;
      const act = row.file?.mark === "!" ? null : {
        icon: CHROME(staged ? "minus" : "plus"),
        tip: (staged ? "Unstage" : "Stage") + (row.file ? "" : " folder") + " (Space)",
        run: cx => this.ask({ op: staged ? "unstage" : "stage", paths: [path], expect: here }, cx),
      };
      if (!row.file) return this.folderRow(t, keys, row, child, act);
      const { file: f, index, id, head, depth } = row;
      const menu = (refocus) => this.menu({ kind: "file", path: f.path, mark: f.mark, untracked: Boolean(f.untracked), staged: group === "staged", work: true, both: st.staged.some((x) => x.path === f.path) && st.unstaged.some((x) => x.path === f.path) }, refocus);
      return this.file(t, `git-w-${group}-${index}`, { ...f, ...(this.stats[group][f.path] ?? {}) }, {
        depth, on: keys.lit(id),
        click: keys.add({ id, head, child, click: () => this.show(f.path, group), acts: { m: () => menu(true), ...(act && { space: this.byKey(act.run) }) } }),
        menu, act,
      });
    });
    const more = (files) => (files.length > FILES ? [div().px(8).h(22).text_size(11).text_color(t.dim).child(`and ${files.length - FILES} more`)] : []);
    if (st.staged.length) {
      rows.push(C.heading(t, "git-staged", "Staged", st.staged.length)
        .child(this.tree.button(t, MOD))
        .child(this.button(t, "git-unstage-all", CHROME("minus"), "Unstage all", (cx) => this.ask({ op: "unstage", expect: here }, cx))));
      rows.push(...list("staged"), ...more(st.staged));
    }
    if (st.unstaged.length) {
      rows.push(C.heading(t, "git-unstaged", st.staged.length ? "Not staged" : "Changes", st.unstaged.length)
        .when(!st.staged.length, e => e.child(this.tree.button(t, MOD)))
        .child(this.button(t, "git-stash-all", ICON("stash"), "Stash all", (cx) => this.ask({ op: "stash", expect: here }, cx)))
        .child(this.button(t, "git-stage-all", CHROME("plus"), "Stage all", (cx) => this.ask({ op: "stage", expect: here }, cx))));
      rows.push(...list("unstaged"), ...more(st.unstaged));
    }
    if (!total) rows.push(C.message(t, "Committed. Nothing else to commit."));
    return v_flex().size_full().min_h(0)
      .child(this.closeFiles(keys, "git-work-files", div().flex_1().min_h(0).relative())
        .child(v_flex().id("git-work").absolute().inset_0().overflow_y_scroll().track_scroll(keys.scroll).p(6).children(rows))
        .child(Scrollbar.vertical("git-work").absolute().inset_0()))
      .when(Boolean(this.drafts.get(this.draftKey)?.suggestion), el => el.child(
        h_flex().px(10).pt(4).child(this.button(t, "git-use-generated", ICON("write"), "Replace the draft with the generated message",
          () => this.useGenerated(), { label: "Use generated message" }))))
      .child(v_flex().flex_none().px(10).pt(10).border_t(1).border_color(t.border)
        .child(h_flex().id("git-message").key_context("GitCommitMessage").min_w(0).min_h(32).px(10).py(6).items_start().rounded(8).border_1().border_color(C.hasKeyboard(this.input) ? t.accent : t.border).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(div().flex_1().min_w(0).child(Textarea.new(this.input).w_full().text_size(12).text_color(t.foreground)))))
      .child(h_flex().flex_none().px(10).py(8).gap(6).items_center().justify_between()
        .child(this.writerButton(t, total))
        .child(offering
          ? C.button(t, "git-offer-push", this.busy === "push" ? "Pushing…" : st.ahead ? `Push ↑${st.ahead}` : "Push", (cx) => this.push(cx),
            { kind: "primary", tip: `Push to ${to.label}`, still: Boolean(this.busy) })
          : C.button(t, "git-commit", this.busy === "commit" ? "Committing…" : commitLabel, (cx) => this.commit(cx),
            { kind: "primary", tip: `Commit (${app()?.platform === "macos" ? "Cmd" : "Ctrl"}+Enter in the message)`, off: !enabled, still: Boolean(this.busy) })));
  }

  // The files of a commit or a stash, under what is said about it.
  changed(t, sha, top) {
    const d = this.details.get(sha);
    const files = d?.files ?? [], keys = this.lists.changed;
    const lists = this.openFiles(keys, sha, { files });
    // Above the first file are what is said of the commit and the heading.
    const rows = lists.files.map((row, i) => {
      if (!row.file) return this.folderRow(t, keys, row, i + 2);
      const { file: f, index, id, head, depth } = row;
      const menu = (refocus) => this.menu({ kind: "file", path: f.path, mark: f.mark, untracked: Boolean(f.untracked), staged: false, work: false }, refocus);
      return this.file(t, `git-c-${index}`, f, {
        depth, on: keys.lit(id),
        click: keys.add({ id, head, child: i + 2, click: () => this.show(f.path, f.untracked ? "untracked" : null), acts: { m: () => menu(true) } }),
        menu,
      });
    });
    if (files.length > FILES) rows.push(div().px(8).h(22).text_size(11).text_color(t.dim).child(`and ${files.length - FILES} more`));
    const add = files.reduce((n, f) => n + (f.add || 0), 0), del = files.reduce((n, f) => n + (f.del || 0), 0);
    return this.closeFiles(keys, "git-changed-files", div().size_full().relative())
      .child(v_flex().id("git-changed").absolute().inset_0().overflow_y_scroll().track_scroll(keys.scroll).p(6)
        .child(top(d))
        .child(d?.loading || !d ? C.message(t, "Loading files…") : d.error ? C.message(t, `The files could not be read. ${d.error}`, true)
          : !files.length ? C.message(t, "No files") : C.heading(t, "git-files", "Files", files.length)
            .child(this.tree.button(t, MOD))
            .child(div().text_color(t.ansi2).child(add ? `+${add}` : "")).child(div().text_color(t.ansi1).child(del ? `−${del}` : "")))
        .children(rows))
      .child(Scrollbar.vertical("git-changed").absolute().inset_0());
  }

  detail(t) {
    const s = this.sel;
    if (!s) return div().p(6).child(C.message(t, this.root ? "Select a commit to see what it changed" : ""));
    if (s.kind === "work") return this.work(t);
    if (s.kind === "stash") {
      const stash = this.stashes.find((x) => x.sha === s.sha);
      if (!stash) return div();
      const same = { refs: [[stash.ref, stash.sha]] };
      const put = () => { this.shifted = Date.now(); this.unpick(); };
      return this.changed(t, s.sha, () => v_flex().px(8).pt(4).pb(6).gap(6)
        .child(h_flex().gap(6).items_start()
          .child(div().flex_1().min_w(0).text_color(t.foreground).child(stash.subject || stash.ref))
          .child(C.icon(t, "git-stash-close", CHROME("x"), "Close preview", put)))
        .child(h_flex().gap(4).items_center().text_size(11).text_color(t.dim)
          .child(div().flex_1().child(`${stash.ref} · ${git.when(stash.time)}`))
          .child(this.button(t, "git-stash-apply", ICON("down"), "Apply, and keep the stash", (cx) => this.ask({ op: "stash-apply", ref: stash.ref, expect: same }, cx), { label: "Apply" }))
          .child(this.button(t, "git-stash-pop", ICON("down"), "Apply, and drop the stash", (cx) => this.ask({ op: "stash-pop", ref: stash.ref, expect: same }, cx), { label: "Pop" }))));
    }
    const pair = this.pair();
    if (pair) return this.changed(t, `${pair.from.sha}..${pair.to.sha}`, (d) => this.compared(t, pair, d));
    const c = this.commits[this.index.get(s.sha)];
    if (!c) return div();
    const runInfo = this.hub?.runs?.[c.sha];
    return this.changed(t, c.sha, (d) => {
      const body = (d?.body ?? c.subject).split("\n"), rest = unwrap(body.slice(1).join("\n").trim());
      return v_flex().px(8).pt(4).pb(6).gap(5)
        .child(div().text_color(t.foreground).font_medium().child(body[0] || c.subject))
        .when(Boolean(rest), (e) => e.child(div().text_size(12).text_color(t.muted).child(rest.length > 1200 ? `${rest.slice(0, 1200)}…` : rest)))
        .child(h_flex().gap(6).items_center().text_size(11).text_color(t.dim)
          .child(div().flex_1().min_w(0).truncate().child(`${c.author} · ${git.when(c.time)}`))
          .when(Boolean(runInfo), (e) => e.child(h_flex().id("git-run").flex_none().gap(4).items_center().cursor_pointer().hover((x) => x.text_color(t.foreground)).tooltip([runInfo?.name, runInfo?.state === "fail" ? `Show ${this.words.step}…` : `${checkWord(runInfo?.state)} · Open ${this.words.run}`].filter(Boolean).join(" · "))
            .on_click((_e, cx) => this.ask(runInfo.state === "fail" ? { op: "failure", run: runInfo } : { op: "url", url: runInfo.url }, cx))
            .child(div().w(6).h(6).rounded(3).bg(checkColor(t, runInfo?.state)))
            .child(div().child(checkWord(runInfo?.state)))))
          .child(h_flex().id("git-sha").flex_none().gap(3).items_center().cursor_pointer().hover((x) => x.text_color(t.foreground)).tooltip("Copy the commit ID")
            .on_click((_e, cx) => this.ask({ op: "copy", text: c.sha }, cx))
            .child(div().font_family(settings().font_family ?? "JetBrains Mono").child(short(c.sha)))
            .child(svg(ICON("copy")).size(10))));
    });
  }

  // Above the files two commits differ by: the two of them, the older one first. A click on
  // one scrolls the graph to its row. `d`: what was read of them.
  compared(t, pair, d) {
    const mono = settings().font_family ?? "JetBrains Mono";
    const end = (label, c) => h_flex().id(`git-end-${label}`).h(20).mx(-4).px(4).gap(6).items_center().rounded(5).text_size(12).cursor_pointer()
      .hover((s) => s.bg(t.hover)).tooltip("Show in the graph")
      .on_click((_e, cx) => { this.reveal(c.sha); cx.notify(); })
      .child(div().flex_none().w(28).text_size(10).text_color(t.accent).child(label))
      .child(div().flex_none().text_size(11).text_color(t.dim).font_family(mono).child(short(c.sha)))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(c.subject))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(git.ago(c.time)));
    return v_flex().px(8).pt(4).pb(6).gap(5)
      .child(div().text_color(t.foreground).font_medium().child("Changes between two commits"))
      .child(v_flex().gap(1).child(end("from", pair.from)).child(end("to", pair.to)))
      // Not one after the other: the diff is of one commit's files with the other's.
      .when(Boolean(d?.apart), (e) => e.child(div().text_size(11).text_color(t.muted)
        .child("Separate lines of history: what only the first commit has shows as removed.")));
  }

  ideEditors() {
    if (!this.root || this.on || !this.hasIDE) return [];
    const entries = shared("ide-integration.v1");
    return Array.isArray(entries)
      ? entries.filter(e => e?.enabled === true && typeof e.name === "string" && e.name && e.executable && Array.isArray(e.args))
      : [];
  }

  ideFooter(t, editors) {
    const root = this.root, label = `Open in ${editors[0].name}`;
    const open = i => {
      this.ideMenuRoot = null;
      if (root !== this.root || this.on || !editors[i]) return;
      openOverlay({ mod: "ide-integration", kind: "popup", width: 240, height: 48,
        props: { target: { root }, editor: editors[i].name } });
    };
    const bar = h_flex().id("git-ide-footer").h(IDE_FOOTER).flex_none().px(10).gap(4).items_center().border_t(1).border_color(t.border)
      .child(C.button(t, "git-ide", div().min_w(0).truncate().child(label), () => open(0),
        { place: "panel", icon: ICON("open"), name: label, tip: `${label}: ${root}` }).flex_1().min_w(0));
    if (editors.length === 1) return bar;

    const shown = this.ideMenuRoot === root;
    const picker = Popover.new("git-ide-picker").anchor("bottom_right").open(shown).track_focus(this.ideFocus)
      .on_open_change((on, cx) => {
        this.ideMenuRoot = on ? root : null;
        this.ideAt = 0;
        cx.notify();
      })
      .trigger(C.icon(t, "git-ide-choose", ICON("chevron-up"), "Choose IDE", null, { open: shown }));
    if (shown) {
      const items = editors.map((e, i) => [i, e.name]);
      picker.content(C.choices(t, "git-ide-options", items, 0, open, { at: this.ideAt })
        .w(220).max_h(320).overflow_y_scrollbar().track_focus(this.ideFocus)
        .on_key_down((e, cx) => {
          if (e.key === "escape") this.ideMenuRoot = null;
          else if (e.key === "enter") open(this.ideAt);
          else if (e.key === "up" || e.key === "down") this.ideAt = (this.ideAt + (e.key === "up" ? -1 : 1) + items.length) % items.length;
          else return;
          cx.stop_propagation();
          cx.notify();
        }));
    }
    return bar.child(picker);
  }

  // The lower half's height, from `split`: before it was ever dragged, 42% of the panel
  // between 170 and 460 px, as it always was.
  lower(tall) {
    const want = this.split === null ? Math.max(170, Math.min(460, tall * SPLIT)) : tall * this.split;
    return Math.round(Math.max(SPLIT_LEAST, Math.min(tall - SPLIT_LEAST - 80, want)));
  }

  // The line between the graph and the lower half: dragged, it moves; a double-click puts it
  // back where it was at first. It reaches 3 px above the line, over the graph's last row.
  splitter(t, lower) {
    return div().id("git-split").absolute().left(0).right(0).top(-4).h(7).cursor_row_resize()
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        if (e.click_count > 1) { this.split = null; this.remember("split", ""); this.dragging = null; cx.notify(); return; }
        // The next frame draws the window's observers: the drag follows the pointer from there.
        this.dragging = { y: e.position.y, from: lower };
        cx.notify();
      });
  }

  // The pointer moved with the line held. Positions come in the window's pixels.
  drag(m, zoom, tall, cx) {
    const d = this.dragging;
    if (!d) return;
    // Its release went outside the window and was never seen.
    if (m.pressed_button !== "left") { this.drop(cx); return; }
    // Kept inside lower()'s limits, so dragging back past one moves the line at once.
    const to = Math.max(SPLIT_LEAST, Math.min(tall - SPLIT_LEAST - 80, d.from + (d.y - m.position.y) / zoom));
    this.split = to / tall;
    cx.notify();
  }

  drop(cx) {
    if (!this.dragging) return;
    this.dragging = null;
    if (this.split !== null) this.remember("split", String(this.split));
    cx.notify();
  }

  // The failed run's window stays open under other dialogs: Tab goes around in it as in the panel.
  render(cx) {
    if (this.secondary) {
      if (!this.child) return div().p(12).child(this.importError ?? "Loading…");
      if (!this.handle) return this.child.render(cx);
      return C.tabbed(this, cx, this.handle, () => this.child.render(cx).track_focus(this.handle));
    }
    const failed = this.other instanceof Failure;
    return C.tabbed(this, cx, failed ? this.other.handle : this.handle, () => this.draw(cx), failed);
  }

  draw(cx) {
    if (this.other) return this.other.render(cx);
    for (const [name, value] of Object.entries(this.pending)) localStorage.setItem(name, value);
    this.pending = {};
    const shown = this.shows();
    if (keysMoved()) this.after(cx, async (cx) => bindCommit(cx));
    const needsRead = () => this.key() !== this.context || (this.shareSelection && branchPending(this.selectedFolder(), this.where().on));
    if (shown && needsRead()) this.after(cx, async (cx) => { if (this.shows() && needsRead()) this.refresh(cx); });
    const index = shown && shared("git-panel.index-changed");
    if (index && index.at !== this.indexChange && index.root === this.root && (index.on ?? null) === this.on) {
      this.indexChange = index.at;
      this.after(cx, async (cx) => { this.stale = true; this.refresh(cx); });
    }
    // A menu or a dialog left something to do. Taken in a task: only one copy gets it.
    if (ops.waiting()) this.after(cx, async (cx) => {
      const r = ops.take((r) => r.root === this.root && (r.on ?? null) === (this.on ?? null));
      if (r) { await this.act(r, cx); cx.notify(); }
    });
    const t = theme();
    // The size comes in the window's pixels: at a zoom, more of them than the panel's own.
    const zoom = Number(settings()?.zoom) || 1;
    const editors = this.ideEditors();
    const tall = Math.max(1, (this.size?.height ?? 700) / zoom - (editors.length ? IDE_FOOTER : 0));
    const lower = this.lower(tall);
    // Bare in the sheet, as Herdr's own Changes: no frame of its own, a 32 px header with no
    // line. A window (`props().overlay`, a pinned folder) is never in the sheet; `props().bare`
    // says so outright.
    const p = props(), bare = this.bare = p?.bare === true || (!p?.overlay && !this.pin && inSheet());
    this.draws++;
    if (this.filesHandle.is_focused()) this.inFiles = true;
    else if (this.handle.is_focused()) this.inFiles = false;
    this.filesDrawn = false;
    if (this.view !== "graph" || this.folded.history) this.graphKeys = false;
    // Under the Refs list only for a stash, whose files the list can't show: a branch's row says what
    // its commit is, and the list has the panel's height for itself. Built before the rest: Tab goes
    // through the controls in the order they are built, and from the upper list it goes to this one.
    const under = this.root && (this.view !== "refs" || this.sel?.kind === "stash") ? this.detail(t) : null;
    const el = v_flex().id("git-panel").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(12.5)
      .when(!bare, (e) => e.rounded(10).bg(t.background).border_1().border_color(t.border))
      .track_focus(this.handle)
      .on_size_change((size, cx) => { this.size = size; cx.notify(); })
      // The keyboard comes to the list that is pressed.
      .on_mouse_down("left", (_e, cx) => { this.press(); this.pressed = Date.now(); cx.notify(); })
      .on_mouse_down("right", () => this.press())
      .on_key_down((e, cx) => {
        if (e.key === "escape" && C.hasKeyboard(this.input)) { this.handle.focus(); cx.stop_propagation(); cx.notify(); }
        // In the filter, Escape empties it, and with nothing in it gives the keyboard back.
        else if (e.key === "escape" && C.hasKeyboard(this.find)) {
          if (this.query) this.filter(""); else this.handle.focus();
          cx.stop_propagation(); cx.notify();
        } else if (this.listKey(e, cx)) { cx.stop_propagation(); cx.notify(); }
      })
      .when(Boolean(this.dragging), (e) => e
        .on_window_mouse_move((m, cx) => this.drag(m, zoom, tall, cx))
        .on_window_mouse_up("left", (_m, cx) => this.drop(cx)))
      .child(this.head(t));
    if (!this.root) el.child(this.blank(t, NO_FOLDER));
    else {
      const folded = this.view === "graph" && this.folded.history;
      if (this.view === "refs") el.child(this.refs(t));
      else {
        el.child(div().flex_none().px(6).child(C.heading(t, "git-history", "History", null, {
          sentence: true, open: !folded, fold: () => {
            this.fold("history");
            if (this.folded.history && this.sel?.kind !== "stash") this.pick({ kind: "work" });
          },
        })));
        if (!folded) el.child(this.graph(t));
        if (this.stashes.length) el.child(this.stashSection(t, tall));
      }
      if (under) {
        const detail = div().relative().min_h(0).border_t(1).border_color(this.dragging ? t.accent : t.border);
        if (folded) detail.flex_1().child(under);
        else detail.flex_none().h(lower).child(under).child(this.splitter(t, lower));
        el.child(detail);
      }
    }
    if (editors.length) el.child(this.ideFooter(t, editors));
    const tasks = this.tasks;
    this.tasks = [];
    for (const body of tasks) this.after(cx, body);
    this.back = false;
    this.watchKeys(cx);
    return el;
  }
}
