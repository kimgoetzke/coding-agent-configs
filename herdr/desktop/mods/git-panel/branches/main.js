// Browse refs and worktrees. Only explicit cleanup mode can select deletions.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, ScrollHandle } from "gpui-base";
import { checking, panes, spaces, theme } from "herdr";
import { panelPlace, panelShown, openPull, branchAction, placeKey } from "../panels.js";
import { pullBadge } from "../panel-rows.js";
import { sections, words } from "../refs.js";
import { forgeOf, repoAt } from "../forge.js";
import { tool, panelHeader, message, control, filter, heading } from "../controls.js";
import {
  ago,
  askGitHub,
  blocked,
  deleteBranch,
  inside,
  markBehind,
  readLocal,
  readRefs,
  removeWorktree,
  restoreBranch,
  verdict,
} from "./git.js";

const REFRESH_MS = 300000;
const TEXT = { caption: 11, small: 12, body: 13 };

const Icon = (name, size = 14) => svg(`mods/git-panel/branches/icons/${name}.svg`).size(size).flex_none();

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const branchCount = (n) => count(n, "branch", "branches");

// All copies share the last deletion. Never interleave a batch or undo with another writer.
let owner = null, retryAfter = 0;
const changing = () => owner !== null || Date.now() < retryAfter;

export default class BranchesPanel {
  init(_props, cx) {
    // An async completion can run after another slot has rendered.
    this.storage = localStorage;
    this.place = null; // selected checkout, not necessarily the main worktree
    this.key = null;
    this.at = null; // main worktree and forge identity for recovery
    this.local = null;
    this.facts = null; // what GitHub said, or null
    this.reason = null;
    this.error = null;
    this.warning = null;
    this.loading = false;
    this.token = 0; // a newer read makes an older one's answer void
    this.read = 0;
    this.cleanup = false;
    this.ticked = new Set(); // "branch:<name>" or "tree:<path>"
    this.asking = false;
    this.busy = null; // what is being done, in words
    this.result = null; // { text, problems }
    this.open = { use: false };
    this.views = new Map();
    this.folded = {};
    this.all = {};
    this.scroll = ScrollHandle.new();
    this.cleanupScroll = ScrollHandle.new();
    this.find = InputState.new({ placeholder: "Find branch, tag or worktree" });
    this.find.on("change", (_e, cx) => { this.actionsFor = null; this.all = {}; cx.notify(); });
    this.actionsFor = null;
    if (checking()) return;
    this.look(cx);
    cx.timer.every(1000, (cx) => this.look(cx));
  }

  // ── Reading ───────────────────────────────────────────────────────────────

  close() {
    this.token++;
    if (owner !== this) return;
    // Herdr cancels callbacks on close, but an issued git branch -D may
    // continue until its 30s timeout. Don't reconcile while it can still run.
    retryAfter = this.deletingUntil ?? 0;
    owner = null;
  }

  current(token) {
    return token === this.token && panelShown("branches") && this.key === placeKey(panelPlace());
  }

  look(cx) {
    if (!panelShown("branches")) {
      if (this.key !== null) {
        this.token++;
        this.key = null;
        this.loading = false;
        this.leave(null);
      }
      return;
    }
    if (this.busy) {
      if (placeKey(panelPlace()) !== this.key && this.at) {
        this.token++;
        this.leave(null);
        cx.notify();
      }
      return;
    }
    if (placeKey(panelPlace()) !== this.key || (!this.loading && !this.asking && Date.now() - this.read > REFRESH_MS))
      this.refresh(cx);
  }

  // Nothing of the previous repository may stay on screen, least of all a tick.
  leave(reason) {
    Object.assign(this, { at: null, local: null, facts: null, reason, warning: null, conflict: null, asking: false, result: null });
    this.cleanup = false;
    this.ticked.clear();
    this.actionsFor = null;
  }

  refresh(cx) {
    if (!panelShown("branches") || this.busy) return;
    const token = ++this.token;
    const current = () => this.current(token);
    const selected = panelPlace();
    const place = selected && { ...selected };
    const key = placeKey(place);
    if (key !== this.key) this.leave(null);
    const scope = JSON.stringify([place?.machine, place?.folder]);
    if (scope !== this.scope) {
      if (this.scope) this.views.set(this.scope, {
        query: this.find.value(), folded: this.folded, all: this.all, scroll: this.scroll,
      });
      const saved = this.views.get(scope);
      this.views.delete(scope);
      if (this.views.size > 20) this.views.delete(this.views.keys().next().value);
      this.scope = scope;
      this.find.set_value(saved?.query ?? "");
      this.folded = saved?.folded ?? {};
      this.all = saved?.all ?? {};
      this.scroll = saved?.scroll ?? ScrollHandle.new();
    }
    this.key = key;
    this.asking = false;
    this.place = place;
    this.error = null;
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (!place?.folder) this.leave("No space is open.");
        else await this.readAll(place, current, cx);
        if (current()) this.error = null;
      } catch (error) {
        if (current()) this.failed(String(error?.message ?? error));
      }
      if (!current()) {
        if (token === this.token) {
          this.key = null;
          this.loading = false;
          this.leave(null);
          cx.notify();
        }
        return;
      }
      this.loading = false;
      this.read = Date.now();
      cx.notify();
    });
  }

  failed(message) {
    const plainFolder = /not a git repository/i.test(message);
    this.error = plainFolder ? null : message;
    if (plainFolder) this.leave("This space isn't in a Git repository.");
    else this.leave(null);
  }

  async readAll(place, current, cx) {
    const saved = this.storage.getItem("deleted");
    const [local, refs] = await Promise.all([readLocal(place), readRefs(place)]);
    if (!current()) return;
    if (local.root !== this.at?.folder || place.machine !== this.at?.machine || local.repo !== this.at?.repo) this.leave(null);
    // Recovery belongs to the repository, even when a linked checkout is selected.
    this.at = { machine: place.machine, folder: local.root, repo: local.repo };
    // A crash or lost connection can leave a pre-deletion record. Only
    // reconcile it from a fresh read of the same repository, never a stale list.
    this.conflict = null;
    if (!changing() && saved === this.storage.getItem("deleted")) {
      const recovery = this.recovery();
      if (recovery?.previous !== undefined && this.belongsHere(recovery)) {
        const { previous, ...batch } = recovery;
        const last = batch.branches[batch.branches.length - 1];
        const live = local.branches.find(b => b.name === last.name);
        if (!live) this.remember(batch);
        else if (live.oid === last.oid) this.saveRecord(previous);
        else this.conflict = last.name + " points to a different commit. Rename it and refresh to restore " + last.oid.slice(0, 10) + ".";
      }
    }
    const previous = this.local;
    this.local = local;
    this.refs = refs;
    this.hub = null;
    if (refs.tags.length || !local.repo) cx.spawn(async cx => {
      try {
        const repo = await repoAt(place.folder, place.machine);
        if (!current() || !repo) return;
        const data = await forgeOf(repo.forge).read(place.folder, place.machine, repo);
        if (current()) { this.hub = { ...data, repo }; cx.notify(); }
      } catch { /* local tags remain available offline */ }
    });
    this.facts = null;
    this.warning = null;
    this.dropStaleTicks(previous);
    cx.notify();
    if (!local.repo) {
      this.warning = "No github.com remote, so squash-merged branches can't be recognised.";
      return;
    }
    let facts = null;
    let warning = null;
    try {
      facts = await askGitHub(local.repo, local.branches, current);
      if (!current()) return;
      await markBehind(place, local.branches, facts, current);
    } catch (error) {
      facts = null;
      warning = `Couldn't ask GitHub, so squash-merged branches aren't recognised: ${error?.message ?? error}`;
    }
    if (!current()) return;
    this.facts = facts;
    this.warning = warning;
    this.dropStaleTicks();
  }

  // A tick belongs to a particular ref or checkout, not just its name.
  dropStaleTicks(previous = this.local) {
    if (!this.ticked.size) return;
    const tips = new Map(previous.branches.map((b) => [b.name, b.oid]));
    const trees = new Map(previous.worktrees.map((tree) => [tree.path, tree]));
    const can = new Set([
      ...this.judged().filter((b) => b.group !== "use" && tips.get(b.name) === b.oid).map((b) => `branch:${b.name}`),
      ...this.trees().filter((tree) => {
        const old = trees.get(tree.path);
        return !tree.blocked && old && old.head === tree.head && old.branch === tree.branch && old.missing === tree.missing;
      }).map((tree) => `tree:${tree.path}`),
    ]);
    for (const id of [...this.ticked]) if (!can.has(id)) this.ticked.delete(id);
    if (!this.ticked.size) this.asking = false;
  }

  // Oldest first.
  judged() {
    return (this.local?.branches ?? [])
      .map((branch) => ({ ...branch, ...verdict(branch, this.facts?.get(branch.name), this.local.base) }))
      .sort((a, b) => a.time - b.time);
  }

  // The space with a terminal inside this folder, or opened on it.
  openIn(path) {
    if (this.place?.folder && inside(this.place.folder, path)) return "the selected checkout";
    const machine = this.at?.machine ?? null;
    const all = panes();
    const open = spaces().find((space) => {
      if ((space.machine ?? null) !== machine) return false;
      const cwds = all.filter((p) => space.tabs?.some((t) => t.id === p.tab)).map((p) => p.cwd);
      return [space.folder, ...cwds].some((folder) => folder && inside(folder, path));
    });
    return open && (open.name || "another space");
  }

  treeBlock(tree, local) {
    return blocked(tree, this.openIn(tree.path)) ?? (local.protectedNames.has(tree.branch) ? "Protected branch" : null);
  }

  trees() {
    const branches = new Map((this.local?.branches ?? []).map((b) => [b.name, b]));
    return (this.local?.worktrees ?? [])
      .filter((tree) => !tree.main)
      .map((tree) => {
        const branch = branches.get(tree.branch);
        // Judged as if it weren't checked out: is the work in it done?
        const work = branch && verdict({ ...branch, worktree: null }, this.facts?.get(branch.name), this.local.base);
        return { ...tree, blocked: this.treeBlock(tree, this.local), work, time: branch?.time };
      });
  }

  // ── Changing ──────────────────────────────────────────────────────────────

  toggleCleanup() {
    if (this.busy) return;
    this.cleanup = !this.cleanup;
    this.actionsFor = null;
    this.ticked.clear();
    this.asking = false;
  }

  tick(ids, on, cx) {
    if (this.busy || !this.cleanup) return;
    for (const id of ids) {
      if (on) this.ticked.add(id);
      else this.ticked.delete(id);
    }
    this.asking = false;
    cx.notify();
  }

  chosen() {
    return {
      branches: this.judged().filter((b) => this.ticked.has(`branch:${b.name}`) && b.group !== "use"),
      trees: this.trees().filter((tree) => this.ticked.has(`tree:${tree.path}`) && !tree.blocked),
    };
  }

  // One change at a time.
  work(cx, words, job) {
    if (this.busy) return;
    if (changing()) {
      this.asking = false;
      this.result = { text: "Another cleanup is in progress.", problems: [] };
      cx.notify();
      return;
    }
    const pending = this.recovery();
    if (pending?.previous !== undefined) {
      this.asking = false;
      this.result = { text: "Refresh " + pending.folder + " to check the last deletion first.", problems: [] };
      cx.notify();
      return;
    }
    owner = this;
    this.busy = words;
    const token = ++this.token;
    const check = () => {
      if (!this.current(token)) throw new Error("The selected checkout changed.");
    };
    this.loading = false;
    this.asking = false;
    this.result = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        check();
        this.result = await job(check);
      } catch (error) {
        this.result = { text: "Stopped.", problems: [String(error?.message ?? error)] };
      }
      if (owner !== this) return;
      owner = null;
      this.busy = null;
      this.refresh(cx);
    });
  }

  async readCurrent(at, check, target) {
    check();
    const now = await readLocal(this.place, target);
    check();
    if (now.root !== at.folder || now.repo !== at.repo) throw new Error("The repository changed.");
    return now;
  }

  remove(cx) {
    if (!this.asking) return;
    const { branches, trees } = this.asking;
    const at = this.at;
    if (!at || !(branches.length + trees.length)) return;
    this.work(cx, "Deleting…", async (check) => {
      // Look again: an agent or a terminal may have moved on since the list was read.
      const problems = [];
      const removed = await this.removeTrees(at, trees, problems, check);
      this.ticked.clear();
      const gone = await this.removeBranches(at, branches, problems, check);
      const done = [
        ...(removed ? [`Removed ${count(removed, "worktree")}.`] : []),
        ...(gone ? [`Deleted ${branchCount(gone)}.`] : []),
      ];
      return { text: done.join(" ") || "Nothing was deleted.", problems };
    });
  }

  async removeTrees(at, trees, problems, check) {
    let removed = 0;
    for (const tree of trees) {
      const now = await this.readCurrent(at, check, { path: tree.path });
      const live = now.worktrees.find((other) => other.path === tree.path && !other.main);
      let why = null;
      if (!live) why = "already gone";
      else if (live.head !== tree.head) why = "has new commits";
      else if (live.branch !== tree.branch || live.missing !== tree.missing || (live.loose && !tree.loose)) why = "checkout changed";
      else why = this.treeBlock(live, now);
      if (why) {
        problems.push(`Kept ${tree.path}: ${why}`);
        continue;
      }
      try {
        await removeWorktree(this.place, tree.path);
        removed++;
      } catch (error) {
        problems.push(`${tree.path}: ${error.message}`);
      }
    }
    return removed;
  }

  async removeBranches(at, branches, problems, check) {
    const gone = [];
    const place = this.place;
    for (const { name, oid, remote, remoteRef, source, group } of branches) {
      check();
      const previous = this.storage.getItem("deleted");
      const branch = { name, oid, remote, remoteRef };
      let now;
      try {
        // Herdr queues setItem in the background. Wait for disk before the final Git checks.
        this.remember({ ...at, branches: [...gone, branch], previous });
        await this.storage.flush();
        now = await this.readCurrent(at, check, { name });
      } catch (error) {
        if (owner === this) this.saveRecord(previous);
        throw error;
      }
      const found = now.branches.find((b) => b.name === name);
      let why = null;
      if (!found) why = "already gone";
      else if (found.oid !== oid) why = "has new commits";
      else if (found.worktree) why = "now checked out";
      else if (found.protected) why = "protected branch";
      else if (found.remote !== remote || found.remoteRef !== remoteRef || found.source !== source) why = "tracking changed";
      else if (group === "safe" && verdict(found, this.facts?.get(name), now.base).group !== "safe") why = "no longer merged";
      if (why) {
        this.saveRecord(previous);
        problems.push(`Kept ${name}: ${why}`);
        continue;
      }
      try {
        this.deletingUntil = Date.now() + 30000;
        await deleteBranch(place, name);
      } catch (error) {
        problems.push(`${name}: ${error.message}`);
        // Reconcile an already-issued write against its original checkout, even if
        // hidden. If this read also fails the provisional record retains both tips.
        const after = await readLocal(place, { name });
        if (owner !== this) return gone.length;
        if (after.root !== at.folder || after.repo !== at.repo) throw new Error("The repository changed.");
        const live = after.branches.find(b => b.name === name);
        if (live && live.oid !== oid) throw new Error(name + " changed during deletion. Check recovery.");
        if (live) {
          this.saveRecord(previous);
          continue;
        }
      } finally {
        this.deletingUntil = 0;
      }
      if (owner !== this) return gone.length;
      gone.push(branch);
      this.remember({ ...at, branches: gone });
    }
    return gone.length;
  }

  remember(deleted) {
    this.saveRecord(JSON.stringify(deleted));
  }

  saveRecord(raw) {
    if (raw === null) this.storage.removeItem("deleted");
    else this.storage.setItem("deleted", raw);
  }

  recovery() {
    let saved;
    try { saved = JSON.parse(this.storage.getItem("deleted")); } catch { return null; }
    return Array.isArray(saved?.branches) && saved.branches.length ? saved : null;
  }

  belongsHere(saved) {
    const at = this.at;
    // Migrated records predate the forge identity.
    return at && saved.folder === at.folder && saved.machine === at.machine &&
      (saved.repo === undefined || saved.repo === at.repo);
  }

  undoable() {
    const saved = this.recovery();
    return !changing() && saved && saved.previous === undefined && this.belongsHere(saved) ? saved.branches : null;
  }

  undo(cx) {
    const branches = this.undoable();
    const at = this.at;
    if (!branches) return;
    this.work(cx, "Restoring…", async (check) => {
      const failed = [];
      const problems = [];
      for (const branch of branches) {
        try {
          await this.readCurrent(at, check, { name: branch.name });
          await restoreBranch(this.place, branch);
        } catch (error) {
          failed.push(branch);
          problems.push(`${branch.name}: ${error.message}`);
        }
      }
      if (owner === this) this.remember(failed.length ? { ...at, branches: failed } : null);
      return { text: `Restored ${branchCount(branches.length - failed.length)}.`, problems };
    });
  }

  // ── Drawing ───────────────────────────────────────────────────────────────

  render() {
    const t = theme();
    return v_flex()
      .id("branches-panel")
      .size_full()
      .min_w(0)
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(TEXT.body)
      .child(this.header(t))
      .when(!this.cleanup && Boolean(this.local), el => el.child(div().flex_none().px(8).child(
        filter(t, this.find, { clear: () => { this.find.set_value(""); this.actionsFor = null; this.all = {}; } }))))
      .when(Boolean(this.error), (el) => el.child(this.message(this.error, t.blocked).id("br-error")))
      .when(Boolean(this.warning), (el) => el.child(this.message(this.warning, t.working).id("br-warning")))
      .when(Boolean(this.conflict), (el) => el.child(this.message(this.conflict, t.blocked)))
      .when(!this.busy && Boolean(this.result || this.undoable()), (el) => el.child(this.outcome(t)))
      .child(
        v_flex()
          .id("br-list")
          .flex_1()
          .min_h(0)
          .p(8)
          .gap(1)
          .overflow_y_scrollbar()
          .mode("hover")
          .track_scroll(this.cleanup ? this.cleanupScroll : this.scroll)
          .children(this.rows(t)),
      )
      .when(this.ticked.size > 0 || Boolean(this.busy), (el) => el.child(this.footer(t)));
  }

  message(text, color) {
    return message(theme(), text).flex_none().whitespace_normal().text_color(color);
  }

  button(id, label, onClick, t, { on = false, color = null } = {}) {
    const token = this.token;
    return control(t, id, cx => {
      cx.stop_propagation();
      if (this.current(token)) onClick(cx);
    }, { name: label, hover: s => s.bg(t.hover) })
      .px(8).py(3).rounded(6).text_size(TEXT.small)
      .text_color(color ?? (on ? t.foreground : t.muted))
      .when(on, el => el.bg(t.selected)).child(label);
  }

  action(t, action, label, tip, branch = null) {
    const token = this.token;
    const name = branch?.name ?? null;
    const oid = branch?.oid ?? null;
    const id = name ? `br:${action}:${branch.key ?? (branch.kind ? branch.kind + ":" + name : name)}` : `br:${action}`;
    return tool(t, id, label, (cx) => {
      if (this.busy || this.cleanup || !this.current(token)) return;
      this.actionsFor = null;
      this.asking = false;
      const { folder, machine } = this.place;
      branchAction({ action, folder, machine, name, oid, ...(branch?.kind ? { kind: branch.kind } : {}) }, cx);
    }, { tip });
  }

  header(t) {
    const folder = this.place?.folder;
    return v_flex().flex_none()
      .child(panelHeader(t, "br", "Branches", folder?.split("/").pop(), this.pickRepo,
        cx => this.refresh(cx), this.loading || this.busy))
      .when(Boolean(this.local), el => el.child(h_flex().h(32).px(10).gap(4).items_center()
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(branchCount(this.local.branches.length)))
        .when(!this.busy && !this.cleanup, bar => bar.child(this.action(t, "fetch", "Fetch", "Fetch every remote"))
          .child(this.action(t, "create", "New", "Create branch from HEAD")))
        .when(!this.busy, bar => bar.child(tool(t, "br-cleanup", this.cleanup ? "Done" : "Clean up…",
          () => this.toggleCleanup(), { on: this.cleanup })))));
  }

  // What the last change did, and the way back.
  outcome(t) {
    const undo = this.busy ? null : this.undoable();
    const current = () => undo && JSON.stringify(undo) === JSON.stringify(this.undoable());
    const problems = this.result?.problems ?? [];
    return v_flex()
      .id("br-outcome")
      .flex_none()
      .py(4)
      .border_b(1)
      .border_color(t.border)
      .child(
        h_flex()
          .pr(8)
          .gap(4)
          .items_center()
          .child(
            div()
              .flex_1()
              .min_w(0)
              .px(10)
              .text_size(TEXT.small)
              .text_color(t.muted)
              .child(this.result?.text ?? "Deleted earlier"),
          )
          .when(Boolean(undo), (el) =>
            el.child(this.button("br-undo", `Restore ${branchCount(undo.length)}`, (cx) => current() && this.undo(cx), t, { on: true })),
          )
          .child(
            this.button(
              "br-dismiss",
              "Dismiss",
              (cx) => {
                this.result = null;
                if (current()) this.remember(null);
                cx.notify();
              },
              t,
            ),
          ),
      )
      .children(problems.slice(0, 6).map((problem) => this.message(problem, t.blocked)))
      .when(problems.length > 6, (el) => el.child(this.message(`And ${problems.length - 6} more.`, t.blocked)));
  }

  rows(t) {
    if (!this.local) return this.error ? [] : [this.message(this.reason ?? "Loading…", t.dim)];
    if (!this.cleanup) return this.browse(t);
    const all = this.judged();
    const trees = this.trees();
    const group = (name) => all.filter((b) => b.group === name);
    const safe = group("safe");
    const asking = this.loading && !this.facts && Boolean(this.local.repo);
    const branch = (b) => this.branchRow(b, t);
    return [
      ...this.section("trees", "Worktrees", trees, t, (tree) => this.treeRow(tree, t), {
        ids: trees.filter((tree) => !tree.blocked && tree.work?.group === "safe").map((tree) => `tree:${tree.path}`),
        empty: "None besides the main folder.",
      }),
      ...this.section("safe", "Merged", safe, t, branch, {
        ids: safe.map((b) => `branch:${b.name}`),
        empty: asking ? "Asking GitHub…" : "Nothing to clean up.",
      }),
      ...this.section("check", "Not merged", group("check"), t, branch, {}),
      ...this.section("use", "In use", group("use"), t, branch, {}),
    ];
  }

  // `ids`: what its "Select" button ticks, only ever finished work.
  section(id, label, items, t, row, { ids = [], empty = "None." }) {
    const open = this.open[id] ?? true;
    const all = ids.length > 0 && ids.every((one) => this.ticked.has(one));
    const header = heading(t, "br-section-" + id, label, items.length, {
      open, sentence: true, fold: () => { this.open[id] = !open; },
    })
      .when(ids.length > 0, (el) =>
        el.child(this.button(`br-all-${id}`, all ? "Clear" : `Select ${ids.length} merged`, (cx) => this.tick(ids, !all, cx), t)),
      );
    if (!open) return [header];
    return [header, ...(items.length ? items.map(row) : [this.message(empty, t.dim)])];
  }

  // `id` is null for what can't be ticked.
  row({ key, id, title, tooltip, detail, color, pr }, t) {
    const token = this.token;
    const on = id !== null && this.ticked.has(id);
    const box = div()
      .size(14)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(4)
      .when(id !== null, (el) => el.border_1().border_color(on ? t.accent : t.dim))
      .when(on, (el) => el.child(Icon("check", 11).text_color(t.accent)));
    const row = id === null ? h_flex().id(key) : control(t, key, cx => {
      if (this.current(token)) this.tick([id], !on, cx);
    }, { name: title, hover: s => s.bg(t.hover) }).justify_start();
    return row.flex_none().px(8).py(5).gap(9).items_center().rounded(8)
      .when(on, el => el.bg(t.selected))
      .child(box)
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(1)
          .child(
            div()
              .min_w(0)
              .truncate()
              .tooltip(tooltip)
              .text_color(id === null ? t.muted : t.foreground)
              .child(title),
          )
          .child(div().min_w(0).truncate().text_size(TEXT.caption).text_color(color).child(detail)),
      )
      .when(Boolean(pr), (el) =>
        el.child(
          this.button(
            `${key}-pr`,
            `#${pr.number}`,
            (cx) => openPull({ url: pr.url, number: pr.number }, cx),
            t,
          ),
        ),
      );
  }

  branchRow(b, t) {
    const risky = b.group === "check" && !b.pushed;
    return this.row(
      {
        key: `br-${b.name}`,
        id: b.group === "use" ? null : `branch:${b.name}`,
        title: b.name,
        tooltip: b.name,
        detail: [b.why, ...(risky ? ["not on GitHub"] : []), ago(b.time)].join(" · "),
        color: risky ? t.working : t.dim,
        pr: b.pr,
      },
      t,
    );
  }

  browse(t) {
    const query = this.find.value(), terms = words(query);
    const groups = sections(this.refs, { query, folded: this.folded, all: this.all });
    const locals = new Map(this.judged().map(b => [b.name, b]));
    const out = [];
    const group = (id, label, n, open, title) => {
      out.push(heading(t, "br-section-" + id, label, n, {
        title, open, sentence: true, fold: terms.length ? null : () => { this.folded[id] = open; },
      }));
    };
    const trees = this.local.worktrees.filter(tree =>
      terms.every(word => (tree.path + " " + (tree.branch ?? "")).toLowerCase().includes(word)));
    if (trees.length) {
      const open = !!terms.length || !this.folded.trees;
      group("trees", "Worktrees", trees.length, open);
      if (open) for (const tree of trees) {
        const label = tree.path.split("/").pop() + " · " + (tree.branch ?? tree.head?.slice(0, 7) ?? "No commit");
        out.push(this.refRow(t, { kind: "tree", name: tree.path, oid: tree.head }, label));
      }
    }
    for (const s of groups) {
      group(s.name, s.kind === "heads" ? "Local branches" : s.label, s.count, s.open, s.title);
      for (const { item, current } of s.rows) {
        if (s.kind === "heads") {
          const b = locals.get(item.name);
          if (b?.oid === item.sha) out.push(this.refRow(t, b, item.name, current ? "Current" : item.upstream));
        } else {
          const kind = s.kind === "tags" ? "tag" : "remote";
          const release = kind === "tag" && Object.hasOwn(this.hub?.releases ?? {}, item.name) && this.hub.releases[item.name];
          const detail = release ? release.draft ? "Draft release" : release.pre ? "Pre-release" :
            release.upcoming ? "Upcoming" : release.latest ? "Latest release" : "Release" : null;
          out.push(this.refRow(t, { kind, name: item.name, oid: item.sha, release }, item.branch ?? item.name, detail));
        }
      }
      if (s.more) out.push(tool(t, "br-all-" + s.name, "Show all " + s.count, () => { this.all[s.name] = true; }));
    }
    return out.length ? out : [this.message("No matching refs or worktrees.", t.dim)];
  }

  refRow(t, b, label, detail) {
    const token = this.token, key = (b.kind ? b.kind + ":" : "") + b.name;
    const row = control(t, "br-" + key, cx => {
      if (this.busy || this.cleanup || !this.current(token)) return;
      const { folder, machine } = this.place;
      branchAction({ action: "show", folder, machine, name: b.name, oid: b.oid, ...(b.kind ? { kind: b.kind } : {}) }, cx);
    }, { name: "Show " + label + " in History", tip: b.name, hover: s => s.bg(t.hover) })
      .justify_start().h(26).rounded(6).px(6).gap(6)
      .child(div().flex_1().min_w(0).truncate().child(label))
      .when(Boolean(detail), el => el.child(div().min_w(0).truncate().text_color(t.dim).text_size(11).child(detail)));
    const line = h_flex().items_center().child(row.flex_1().min_w(0));
    if (b.kind === "tree") {
      const branch = this.local.branches.find(h => h.worktree === b.name);
      if (branch) line.child(this.action(t, "open", "Go to", "Go to " + b.name, { ...branch, key }));
      return line;
    }
    const open = this.actionsFor === key;
    const more = tool(t, "br:actions:" + key, "…", () => {
      this.actionsFor = open ? null : key;
    }, { tip: "Actions for " + label, name: "Actions for " + label, on: open });
    const gitlab = this.hub?.repo?.forge === "gitlab";
    const pr = gitlab ? this.hub.prs?.find(p => !p.cross && p.branch === b.name && p.oid === b.oid)
      : b.pr?.headRefOid === b.oid ? b.pr : null;
    let badge;
    if (pr && !b.kind) {
      badge = pullBadge(t, "br-" + key + "-pr", pr, {
        sign: gitlab ? "!" : "#", review: true,
        open: cx => { if (this.current(token)) openPull({ number: pr.number, url: pr.url }, cx); },
        tip: "Open failed checks",
        failure: cx => {
          const url = gitlab ? pr.failure?.url : pr.url + "/checks";
          if (this.current(token) && /^https?:\/\//i.test(url)) cx.open_url(url);
        },
      });
    }
    return v_flex().flex_none().child(line.child(more))
      .when(Boolean(badge), el => el.child(h_flex().pl(8).child(badge)))
      .when(open, el => el.child(h_flex().flex_wrap().justify_end()
        .when(b.kind !== "tag", bar => bar.child(b.worktree
          ? this.action(t, "open", "Go to", "Go to " + b.worktree, b)
          : this.action(t, "switch", b.kind ? "Switch / track" : "Switch", "Switch to " + b.name, b))
          .child(this.action(t, "review", "Review", "Review " + b.name, b)))
        .when(Boolean(b.release), bar => bar.child(tool(t, "br:release:" + b.name, "Release ↗", cx => {
          const repo = this.hub?.repo;
          if (!this.current(token) || !repo) return;
          const url = forgeOf(repo.forge).links.release(repo.url, encodeURIComponent(b.name));
          if (/^https?:\/\//i.test(url)) cx.open_url(url);
        })))
        .child(this.action(t, "compare", "Compare", "Compare with HEAD", b))
        .child(this.action(t, "menu", "More…", "Open Git menu", b))));
  }

  treeRow(tree, t) {
    const state = tree.blocked ?? (tree.missing ? "Folder is gone" : "Clean");
    const work = tree.work?.why ?? (tree.loose ? "Commits on no branch" : "No branch");
    return this.row(
      {
        key: `tree-${tree.path}`,
        id: tree.blocked ? null : `tree:${tree.path}`,
        title: `${tree.path.split("/").pop()}${tree.branch ? ` (${tree.branch})` : ""}`,
        tooltip: tree.path,
        detail: [state, work, ...(tree.time ? [ago(tree.time)] : [])].join(" · "),
        color: tree.blocked || tree.loose ? t.working : t.dim,
        pr: tree.work?.pr,
      },
      t,
    );
  }

  footer(t) {
    const bar = v_flex().id("br-footer").flex_none().p(8).gap(4).border_t(1).border_color(t.border);
    if (this.busy || this.loading) return bar.child(this.message(this.busy ?? "Checking branches…", t.muted));
    const { branches, trees } = this.asking || this.chosen();
    const what = [
      ...(trees.length ? [count(trees.length, "worktree")] : []),
      ...(branches.length ? [branchCount(branches.length)] : []),
    ].join(" and ");
    const confirmation = this.asking;
    const ask = (asking) => (cx) => {
      this.asking = asking && { branches, trees };
      cx.notify();
    };
    const buttons = h_flex().gap(4).justify_end().items_center();
    if (!this.asking)
      return bar.child(
        buttons
          .child(this.button("br-clear", "Clear", (cx) => this.tick([...this.ticked], false, cx), t))
          .child(this.button("br-delete", `Delete ${what}…`, ask(true), t, { on: true })),
      );
    const unmerged = branches.filter((b) => b.group === "check").map((b) => b.name);
    const only = [
      ...branches.filter((b) => b.group === "check" && !b.pushed).map((b) => b.name),
      ...trees.filter((tree) => tree.loose).map((tree) => tree.path),
    ];
    const names = (list) => `${list.slice(0, 5).join(", ")}${list.length > 5 ? ` and ${list.length - 5} more` : ""}`;
    return bar
      .child(this.message(`Delete ${what} from ${this.at.machine ?? "this computer"}? GitHub isn't changed.`, t.foreground))
      .when(unmerged.length > 0, (el) => el.child(this.message(`Not merged: ${names(unmerged)}`, t.working)))
      .when(only.length > 0, (el) => el.child(this.message(`This may be the only copy of: ${names(only)}`, t.blocked).id("br-only-copy")))
      .when(trees.some((tree) => !tree.missing), (el) =>
        el.child(this.message("Worktree folders go for good, with the files Git ignores in them, such as .env.", t.working)),
      )
      .child(
        buttons
          .child(this.button("br-cancel", "Cancel", ask(false), t))
          .child(this.button("br-confirm", "Delete", (cx) => {
            if (this.asking === confirmation) this.remove(cx);
          }, t, { on: true, color: t.ansi1 })),
      );
  }
}
