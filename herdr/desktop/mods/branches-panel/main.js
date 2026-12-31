// The active space's local branches and worktrees, sorted by whether they can go. Ticking marks
// them; nothing is removed before a second click on a list of what goes.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, layout, panes, spaces, theme } from "herdr";
import {
  ago,
  askGitHub,
  blocked,
  deleteBranches,
  inside,
  markBehind,
  readLocal,
  removeWorktree,
  restoreBranch,
  verdict,
} from "./git.js";

const REFRESH_MS = 300000;
const TEXT = { caption: 11, small: 12, body: 13 };

const Icon = (name, size = 14) => svg(`mods/branches-panel/icons/${name}.svg`).size(size).flex_none();

export function shown(node, mod) {
  if (!node || node.hidden) return false;
  if (node.content?.mod === mod) return true;
  const children = node.children ?? [];
  if (node.type !== "stack") return children.some((child) => shown(child, mod));
  return shown(children.find((child) => child.id === node.active) ?? children[0], mod);
}

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const branchCount = (n) => count(n, "branch", "branches");

export default class BranchesPanel extends View {
  init(_props, cx) {
    this.folders = new Map(); // space -> its last terminal's folder, kept while a tab without one shows
    this.key = null;
    this.at = null; // { machine, folder } of the repository on screen
    this.local = null;
    this.facts = null; // what GitHub said, or null
    this.reason = null;
    this.error = null;
    this.warning = null;
    this.loading = false;
    this.token = 0; // a newer read makes an older one's answer void
    this.read = 0;
    this.ticked = new Set(); // "branch:<name>" or "tree:<path>"
    this.asking = false;
    this.busy = null; // what is being done, in words
    this.result = null; // { text, problems }
    this.open = { use: false };
    try {
      this.deleted = JSON.parse(localStorage.getItem("deleted") ?? "null"); // { machine, folder, branches }
    } catch {
      this.deleted = null;
    }
    if (checking()) return;
    this.look(cx);
    cx.timer.every(1000, (cx) => this.look(cx));
  }

  // ── Reading ───────────────────────────────────────────────────────────────

  place() {
    const space = spaces().find((s) => s.active);
    if (!space) return null;
    const tab = space.tabs?.find((t) => t.active)?.id;
    const here = panes().filter((p) => p.tab === tab && p.cwd);
    const pane = here.find((p) => p.focused) ?? here[0];
    if (pane) this.folders.set(space.id, pane.cwd);
    return { machine: space.machine ?? null, folder: this.folders.get(space.id) ?? space.folder };
  }

  look(cx) {
    if (!shown(layout(), "branches-panel") || this.busy) return;
    const key = JSON.stringify(this.place());
    if (key !== this.key) {
      this.key = key;
      this.refresh(cx);
    } else if (!this.loading && !this.asking && Date.now() - this.read > REFRESH_MS) this.refresh(cx);
  }

  // Nothing of the previous repository may stay on screen, least of all a tick.
  leave(reason) {
    Object.assign(this, { at: null, local: null, facts: null, reason, warning: null, asking: false, result: null });
    this.ticked.clear();
  }

  refresh(cx) {
    const token = ++this.token;
    const current = () => token === this.token;
    const place = this.place();
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (!place?.folder) this.leave("No space is open.");
        else await this.readAll(place, current, cx);
        if (current()) this.error = null;
      } catch (error) {
        if (current()) this.failed(place, String(error?.message ?? error));
      }
      if (!current()) return;
      this.loading = false;
      this.read = Date.now();
      cx.notify();
    });
  }

  failed(place, message) {
    const plainFolder = /not a git repository/i.test(message);
    this.error = plainFolder ? null : message;
    if (plainFolder) this.leave("This space isn't in a Git repository.");
    else if (this.at && (this.at.machine !== place.machine || !inside(place.folder, this.at.folder))) this.leave(null);
  }

  async readAll(place, current, cx) {
    const local = await readLocal(place);
    if (!current()) return;
    if (local.root !== this.at?.folder || place.machine !== this.at?.machine) this.leave(null);
    // From the main folder, since the one in view may be a worktree that is about to go.
    this.at = { machine: place.machine, folder: local.root };
    this.local = local;
    this.dropStaleTicks();
    cx.notify();
    if (!local.repo) {
      this.warning = "No github.com remote, so squash-merged branches can't be recognised.";
      return;
    }
    let facts = null;
    let warning = null;
    try {
      facts = await askGitHub(local.repo, local.branches);
      await markBehind(this.at, local.branches, facts);
    } catch (error) {
      facts = null;
      warning = `Couldn't ask GitHub, so squash-merged branches aren't recognised: ${error?.message ?? error}`;
    }
    if (!current()) return;
    this.facts = facts;
    this.warning = warning;
    this.dropStaleTicks();
  }

  // A tick goes when its item is gone or now in use.
  dropStaleTicks() {
    const can = new Set([
      ...this.judged().filter((b) => b.group !== "use").map((b) => `branch:${b.name}`),
      ...this.trees().filter((tree) => !tree.blocked).map((tree) => `tree:${tree.path}`),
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
    const machine = this.at?.machine ?? null;
    const all = panes();
    return spaces().find((space) => {
      if ((space.machine ?? null) !== machine) return false;
      const cwds = all.filter((p) => space.tabs?.some((t) => t.id === p.tab)).map((p) => p.cwd);
      return [space.folder, ...cwds].some((folder) => folder && inside(folder, path));
    })?.name;
  }

  trees() {
    const branches = new Map((this.local?.branches ?? []).map((b) => [b.name, b]));
    return (this.local?.worktrees ?? [])
      .filter((tree) => !tree.main)
      .map((tree) => {
        const branch = branches.get(tree.branch);
        // Judged as if it weren't checked out: is the work in it done?
        const work = branch && verdict({ ...branch, worktree: null }, this.facts?.get(branch.name), this.local.base);
        return { ...tree, blocked: blocked(tree, this.openIn(tree.path)), work, time: branch?.time };
      });
  }

  // ── Changing ──────────────────────────────────────────────────────────────

  tick(ids, on, cx) {
    if (this.busy) return;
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
    this.busy = words;
    this.token++; // An answer still on its way describes how things were before.
    this.loading = false;
    this.asking = false;
    this.result = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        this.result = await job();
      } catch (error) {
        this.result = { text: "Stopped.", problems: [String(error?.message ?? error)] };
      }
      this.busy = null;
      this.refresh(cx);
    });
  }

  remove(cx) {
    const { branches, trees } = this.chosen();
    const at = this.at;
    if (!at || !(branches.length + trees.length)) return;
    this.work(cx, "Deleting…", async () => {
      // Look again: an agent or a terminal may have moved on since the list was read.
      const now = await readLocal(at);
      const problems = [];
      const removed = await this.removeTrees(at, trees, now, problems);
      const gone = await this.removeBranches(at, branches, now, problems);
      this.ticked.clear();
      const done = [
        ...(removed ? [`Removed ${count(removed, "worktree")}.`] : []),
        ...(gone ? [`Deleted ${branchCount(gone)}.`] : []),
      ];
      return { text: done.join(" ") || "Nothing was deleted.", problems };
    });
  }

  async removeTrees(at, trees, now, problems) {
    let removed = 0;
    for (const tree of trees) {
      const live = now.worktrees.find((other) => other.path === tree.path && !other.main);
      let why = null;
      if (!live) why = "already gone";
      else if (live.head !== tree.head) why = "has new commits";
      else why = blocked(live, this.openIn(tree.path));
      if (why) {
        problems.push(`Kept ${tree.path}: ${why}`);
        continue;
      }
      try {
        await removeWorktree(at, tree.path);
        removed++;
      } catch (error) {
        problems.push(`${tree.path}: ${error.message}`);
      }
    }
    return removed;
  }

  async removeBranches(at, branches, now, problems) {
    const live = new Map(now.branches.map((b) => [b.name, b]));
    const going = [];
    for (const { name, oid, remote, remoteRef } of branches) {
      const found = live.get(name);
      let why = null;
      if (!found) why = "already gone";
      else if (found.oid !== oid) why = "has new commits";
      else if (found.worktree) why = "now checked out";
      if (why) problems.push(`Kept ${name}: ${why}`);
      else going.push({ name, oid, remote, remoteRef });
    }
    if (!going.length) return 0;
    // Noted before deleting, so being cut off halfway can't lose the way back.
    this.remember({ ...at, branches: going });
    problems.push(...(await deleteBranches(at, going.map((b) => b.name))));
    const left = new Set((await readLocal(at)).branches.map((b) => b.name));
    const gone = going.filter((b) => !left.has(b.name));
    this.remember(gone.length ? { ...at, branches: gone } : null);
    return gone.length;
  }

  remember(deleted) {
    this.deleted = deleted;
    localStorage.setItem("deleted", JSON.stringify(deleted));
  }

  // What the last deletion in this repository took, or null.
  undoable() {
    const { deleted, at } = this;
    return deleted && at && deleted.folder === at.folder && deleted.machine === at.machine ? deleted.branches : null;
  }

  undo(cx) {
    const branches = this.undoable();
    const at = this.at;
    if (!branches) return;
    this.work(cx, "Restoring…", async () => {
      const failed = [];
      const problems = [];
      for (const branch of branches) {
        try {
          await restoreBranch(at, branch);
        } catch (error) {
          failed.push(branch);
          problems.push(`${branch.name}: ${error.message}`);
        }
      }
      this.remember(failed.length ? { ...at, branches: failed } : null);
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
      .when(Boolean(this.error), (el) => el.child(this.message(this.error, t.blocked).id("br-error")))
      .when(Boolean(this.warning), (el) => el.child(this.message(this.warning, t.working).id("br-warning")))
      .when(Boolean(this.result || this.undoable()), (el) => el.child(this.outcome(t)))
      .child(
        v_flex()
          .id("br-list")
          .flex_1()
          .min_h(0)
          .p(8)
          .gap(1)
          .overflow_y_scrollbar()
          .mode("hover")
          .children(this.rows(t)),
      )
      .when(this.ticked.size > 0 || Boolean(this.busy), (el) => el.child(this.footer(t)));
  }

  message(text, color) {
    return div().flex_none().px(10).py(4).text_size(TEXT.small).whitespace_normal().text_color(color).child(text);
  }

  button(id, label, onClick, t, { on = false, color = null } = {}) {
    return div()
      .id(id)
      .flex_none()
      .px(8)
      .py(3)
      .rounded(6)
      .text_size(TEXT.small)
      .text_color(color ?? (on ? t.foreground : t.muted))
      .when(on, (el) => el.bg(t.selected))
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        onClick(cx);
      })
      .child(label);
  }

  header(t) {
    const square = () => div().size(26).flex_none().flex().items_center().justify_center();
    return h_flex()
      .flex_none()
      .h(42)
      .pl(14)
      .pr(8)
      .gap(8)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().child(this.at ? this.at.folder.split("/").pop() : "Branches"))
      .when(Boolean(this.local), (el) =>
        el.child(div().flex_none().text_size(TEXT.small).text_color(t.dim).child(branchCount(this.local.branches.length))),
      )
      .child(
        this.loading || this.busy
          ? square().child(Icon("spinner", 13).text_color(t.dim).spin(900))
          : square()
              .id("br-refresh")
              .rounded(6)
              .text_color(t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .accessibility_label("Refresh")
              .tooltip("Refresh")
              .on_click((_e, cx) => this.refresh(cx))
              .child(Icon("refresh", 14)),
      );
  }

  // What the last change did, and the way back.
  outcome(t) {
    const undo = this.busy ? null : this.undoable();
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
            el.child(this.button("br-undo", `Restore ${branchCount(undo.length)}`, (cx) => this.undo(cx), t, { on: true })),
          )
          .child(
            this.button(
              "br-dismiss",
              "Dismiss",
              (cx) => {
                this.result = null;
                if (this.undoable()) this.remember(null);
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
    const header = h_flex()
      .id(`br-section-${id}`)
      .flex_none()
      .h(32)
      .px(6)
      .gap(7)
      .items_center()
      .rounded(6)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        this.open[id] = !open;
        cx.notify();
      })
      .child(Icon(open ? "chevron-down" : "chevron-right", 12).text_color(t.dim))
      .child(div().font_medium().child(label))
      .child(div().flex_1().text_size(TEXT.small).text_color(t.dim).child(String(items.length)))
      .when(ids.length > 0, (el) =>
        el.child(this.button(`br-all-${id}`, all ? "Clear" : `Select ${ids.length} merged`, (cx) => this.tick(ids, !all, cx), t)),
      );
    if (!open) return [header];
    return [header, ...(items.length ? items.map(row) : [this.message(empty, t.dim)])];
  }

  // `id` is null for what can't be ticked.
  row({ key, id, title, tooltip, detail, color, pr }, t) {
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
    return h_flex()
      .id(key)
      .flex_none()
      .px(8)
      .py(5)
      .gap(9)
      .items_center()
      .rounded(8)
      .when(on, (el) => el.bg(t.selected))
      .when(id !== null, (el) =>
        el
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.tick([id], !on, cx)),
      )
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
            (cx) => {
              if (/^https:\/\//.test(pr.url ?? "")) cx.open_url(pr.url);
            },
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
    if (this.busy) return bar.child(this.message(this.busy, t.muted));
    const { branches, trees } = this.chosen();
    const what = [
      ...(trees.length ? [count(trees.length, "worktree")] : []),
      ...(branches.length ? [branchCount(branches.length)] : []),
    ].join(" and ");
    const ask = (asking) => (cx) => {
      this.asking = asking;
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
          .child(this.button("br-confirm", "Delete", (cx) => this.remove(cx), t, { on: true, color: t.ansi1 })),
      );
  }
}
