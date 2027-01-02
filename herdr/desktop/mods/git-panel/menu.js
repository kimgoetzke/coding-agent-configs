// The panel's right-click menu, opened as a popup with props { menu: { root, on, branch, head,
// remotes, hub, forge, kind, … } }. `branch` is the one HEAD is on (null: detached) and `head` its
// commit, as the panel showed them; `remotes` the remotes' names; `hub` the repository's
// address on GitHub or GitLab, or null, and `forge` which of them (forge.js). `kind` says what was clicked, and what else is there:
//   "commit": { sha, subject, branches?, switches?, selected?, run? }  run: its workflow run or pipeline;
//                                               switches: the branches to switch to (main.js, switches());
//                                               selected: the other commit selected in the graph
//   "branch": { name, sha, upstream, remote, remoteBranch, ahead, behind, gone, pr? }
//   "remote": { name ("origin/x"), sha, remote, short, local }   local: a local branch has that name
//   "tag":    { name, sha, release? }
//   "stash":  { ref, sha, subject }
//   "file":   { path, mark, untracked, staged, work, both, untrackedOnly }  untracked: git doesn't have it yet;
//                                               work: an uncommitted one (else a commit's);
//                                               both: it has staged changes and others
//   "work":   { staged, unstaged, untrackedOnly }  the counts; untrackedOnly describes the whole list
//   "repo":   {}                                the header
//   "repos":  { repos: [{ root, kind }], base, states }  the repositories to choose from; kind
//                                               is "around", "here" or "inside" (of `base`);
//                                               states: { root: how it stands } (main.js `stands`)
//   "writer": { groups, writer }   who writes commit messages: choices() in write.js, and the chosen id
//   "checkouts": { name, places }   choose a space using this local branch
// `refocus` in it: M opened it, and the list takes the keyboard back when it closes, or when the dialog
// it opened does, but not after a click beside it (main.js, close()).
// ↑/↓ move, Enter runs, Esc closes. Drawn like Herdr's own menu.
//
// Nothing is run here (ops.js): a choice leaves a request for the panel, or opens a dialog
// that will.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { props, closeOverlay, openOverlay, theme } from "herdr";
import { selectRepo } from "./panels.js";
import * as ops from "./ops.js";
import { forgeOf } from "./forge.js";

const MOD = "git-panel";
const ROW = 31;
const ICON = {
  copy: `mods/${MOD}/copy.svg`, open: `mods/${MOD}/open.svg`, trash: `mods/${MOD}/trash.svg`, fetch: `mods/${MOD}/fetch.svg`,
  up: `mods/${MOD}/up.svg`, down: `mods/${MOD}/down.svg`, tag: `mods/${MOD}/tag.svg`, stash: `mods/${MOD}/stash.svg`,
  discard: `mods/${MOD}/discard.svg`, edit: "mods/workspace-chrome/square-pen.svg", branch: "mods/workspace-chrome/git-branch.svg",
  history: "mods/workspace-chrome/clock.svg", graph: `mods/${MOD}/graph.svg`, write: `mods/${MOD}/write.svg`, folder: "mods/workspace-chrome/folder.svg", plus: "mods/workspace-chrome/plus.svg", minus: "mods/workspace-chrome/minus.svg", check: "mods/workspace-chrome/check.svg",
};
const short = (sha) => sha.slice(0, 7);

// How a repository of the "repos" list stands: its branch, a dot and the number of files
// changed, and how far it is ahead of its upstream and behind it.
const stands = (t, s) => h_flex().flex_none().gap(5).items_center().text_size(11).text_color(t.dim)
  .when(Boolean(s.branch), (e) => e.child(div().max_w(110).truncate().child(s.branch)))
  .when(Boolean(s.changes), (e) => e.child(h_flex().gap(3).items_center().text_color(t.blocked).child(div().w(6).h(6).rounded(3).bg(t.blocked)).child(String(s.changes))))
  .when(Boolean(s.ahead), (e) => e.child(div().child(`↑${s.ahead}`)))
  .when(Boolean(s.behind), (e) => e.child(div().child(`↓${s.behind}`)));

// Rows: { label, icon?, act, state?, chosen? (of a list that has one), rule? (a line above) } and { section, rule? } (a heading, not a choice).
// `key`: the key that does the same on the row the menu is of. `away`: the choice takes the keyboard
// elsewhere, to a pane, a window or a dialog.
function rows(m) {
  const out = [];
  const at = { root: m.root, on: m.on };
  const { WORDS, links } = forgeOf(m.forge);
  const ask = (r) => () => ops.request({ ...at, ...r });
  const copy = (label, text, rule) => ({ label, icon: "copy", rule, act: ask({ op: "copy", text }) });
  const web = (label, url, rule) => ({ label, icon: "open", rule, act: ask({ op: "url", url }) });
  const naming = (n) => () => openOverlay({ mod: MOD, kind: "dialog", width: 440, height: 214, props: { naming: { ...at, ...n }, refocus: m.refocus === true } });
  const confirm = (c) => () => openOverlay({ mod: MOD, kind: "dialog", width: 440, height: c.request.op === "discard-all" ? 220 : 188, props: { confirm: c, refocus: m.refocus === true } });
  const review = (branch) => ({ label: "Review branch…", icon: "graph", away: true, act: ask({ op: "choose-review-base", branch, tab: m.tab, refocus: m.refocus === true }) });
  const origin = m.remotes?.includes("origin") ? "origin" : m.remotes?.[0] ?? null;
  const here = { branch: m.branch ?? null };
  const inGraph = (rule) => ({ label: "Show in graph", icon: "graph", rule, act: ask({ op: "show", sha: m.sha }) });
  const discardAll = (rule) => ({
    label: "Discard all…", icon: "discard", rule, away: true,
    act: confirm({
      title: "Discard all changes in this repository?",
      detail: m.untrackedOnly
        ? "Only untracked files are present. If included, they can be recovered from Stashes. Ignored files stay untouched."
        : "Staged and unstaged changes go into one recovery stash. Untracked files stay unless included below. Ignored files stay untouched.",
      button: "Discard all",
      untrackedOnly: m.untrackedOnly,
      request: { ...at, op: "discard-all", expect: { ...here, refs: [["HEAD", m.head ?? null]] } },
    }),
  });

  if (m.kind === "commit") {
    out.push({ section: `${short(m.sha)}  ${m.subject ?? ""}` });
    out.push(copy("Copy commit ID", m.sha), copy("Copy subject", m.subject ?? ""));
    const branches = [...new Set(m.branches)];
    if (branches.length === 1) out.push(copy("Copy branch name", branches[0]));
    else for (const name of branches) out.push({ ...copy(`Copy ${name}`, name), tip: name });
    // What changed between the commit selected in the graph and this one, opened in Git Diff.
    if (m.selected && m.selected !== m.sha) out.push({ label: "Compare with selected commit", icon: "graph", rule: true, away: true, act: ask({ op: "compare", sha: m.sha, with: m.selected, tab: m.tab, refocus: m.refocus === true }) });
    // The commit is the tip that was shown: a branch that moved since is not switched to. A branch open in
    // another worktree can't be switched to here, so its checkout is offered in that place.
    const switches = m.switches ?? [];
    switches.forEach((b, i) => {
      const named = branches.length > 1 || b.remote, row = named ? { rule: i === 0, tip: b.name } : { rule: i === 0 };
      if (b.checkedOut) out.push({ ...row, label: named ? `Go to open checkout of ${b.name}` : "Go to open checkout", icon: "open", act: ask({ op: "open-checkout", branch: b.name }) });
      else out.push({
        ...row, label: named ? `Switch to ${b.name}` : "Switch to branch", icon: "check",
        act: ask(b.remote
          ? { op: "pick-branch", row: b.remote, expect: { ...here, refs: [[b.remote.ref, m.sha]] } }
          : { op: "switch", branch: b.name, expect: { refs: [[`refs/heads/${b.name}`, m.sha]] } }),
      });
    });
    // At the commit HEAD is on, a new branch can be switched to without touching a file.
    out.push({ label: "New branch here…", icon: "branch", rule: !switches.length, away: true, act: naming({ what: "branch", at: m.sha, go: m.sha === m.head }) });
    out.push({ label: "New tag here…", icon: "tag", away: true, act: naming({ what: "tag", at: m.sha }) });
    if (m.hub) out.push(web(`Open commit on ${WORDS.name}`, links.commit(m.hub, m.sha), true));
    if (m.run?.state === "fail" && m.run.id) out.push({ label: `Show ${WORDS.step}…`, icon: "graph", away: true, act: ask({ op: "failure", run: m.run }) });
    // A pipeline has no name but its number: "Pipeline #7".
    const own = m.run?.name?.toLowerCase().startsWith(`${WORDS.run} #`);
    if (m.run) out.push(web(`Open ${WORDS.run}${own ? m.run.name.slice(WORDS.run.length) : ` (${m.run.name})`}`, m.run.url, !m.hub));
  } else if (m.kind === "branch") {
    const current = m.name === m.branch, tip = [[`refs/heads/${m.name}`, m.sha]];
    out.push({ section: m.name });
    if (m.checkedOut) out.push({ label: "Go to open checkout", icon: "open", key: current ? null : "S", act: ask({ op: "open-checkout", branch: m.name }) });
    if (!current) out.push({ label: "Switch to branch", icon: "check", key: m.checkedOut ? null : "S", act: ask({ op: "switch", branch: m.name, expect: { refs: tip } }) });
    if (m.upstream && !m.gone) {
      if (current) out.push({ label: `Pull from ${m.upstream}`, icon: "down", act: ask({ op: "pull", expect: here }) });
      else if (m.behind > 0 && m.ahead === 0 && m.remote && m.remoteBranch) {
        out.push({ label: `Fast-forward to ${m.upstream}`, icon: "down", act: ask({ op: "forward", branch: m.name, remote: m.remote, remoteBranch: m.remoteBranch, expect: { refs: tip } }) });
      }
    }
    if (m.upstream && !m.gone && m.remote && m.remoteBranch) {
      out.push({ label: `Push to ${m.upstream}`, icon: "up", act: ask({ op: "push", branch: m.name, remote: m.remote, remoteBranch: m.remoteBranch, track: false, expect: { refs: tip } }) });
    } else if (!m.upstream && origin) {
      out.push({ label: `Push to ${origin} and track`, icon: "up", act: ask({ op: "push", branch: m.name, remote: origin, track: true, expect: { refs: tip } }) });
    }
    out.push(inGraph(true), review("refs/heads/" + m.name));
    out.push({ label: "New branch from here…", icon: "branch", away: true, act: naming({ what: "branch", at: m.sha, go: current }) });
    out.push(copy("Copy name", m.name));
    if (m.pr) out.push(web(`Open ${WORDS.pull} ${WORDS.sign}${m.pr.number}`, m.pr.url, true));
    if (m.pr?.failure?.id) out.push({ label: `Show ${WORDS.step}…`, icon: "graph", away: true, act: ask({ op: "failure", run: m.pr.failure }) });
    if (!current && !m.managed) out.push({
      label: "Delete branch…", icon: "trash", rule: true, away: true,
      act: confirm({
        title: `Delete the branch “${m.name}”?`,
        detail: "This deletes only the local branch. If Git finds unmerged commits, you’ll be asked again.",
        button: "Delete branch",
        request: { ...at, op: "branch-delete", name: m.name, expect: { ...here, refs: [["HEAD", m.head ?? null], ...tip] } },
      }),
    });
  } else if (m.kind === "remote") {
    out.push({ section: m.name });
    const ref = "refs/remotes/" + m.name;
    out.push({ label: "Switch or track…", icon: "check", act: ask({ op: "pick-branch",
      row: { name: m.name, branch: m.short, remote: true, ref }, expect: { ...here, refs: [[ref, m.sha]] } }) });
    out.push(inGraph(true), review("refs/remotes/" + m.name));
    out.push(copy("Copy name", m.name));
    // A fork's branch is in the fork, also when the marks come from its project.
    if (m.hub && m.remote === "origin") out.push(web(`Open branch on ${WORDS.name}`, links.branch(m.hubOrigin ?? m.hub, m.short.split("/").map(encodeURIComponent).join("/")), true));
  } else if (m.kind === "tag") {
    out.push({ section: m.name });
    out.push(inGraph());
    out.push(copy("Copy name", m.name));
    out.push({ label: "New branch here…", icon: "branch", away: true, act: naming({ what: "branch", at: m.sha, go: m.sha === m.head }) });
    if (origin) out.push({ label: `Push tag to ${origin}`, icon: "up", act: ask({ op: "tag-push", name: m.name, remote: origin }) });
    if (m.hub && m.release) out.push(web(`Open release on ${WORDS.name}`, links.release(m.hub, encodeURIComponent(m.name)), true));
    out.push({
      label: "Delete tag…", icon: "trash", rule: true, away: true,
      act: confirm({
        title: `Delete the tag “${m.name}”?`,
        detail: "It is deleted here only: a tag already pushed stays on the remote.",
        button: "Delete tag",
        request: { ...at, op: "tag-delete", name: m.name, expect: { refs: [[`refs/tags/${m.name}^{commit}`, m.sha]] } },
      }),
    });
  } else if (m.kind === "stash") {
    const same = { refs: [[m.ref, m.sha]] };
    out.push({ section: m.subject || m.ref });
    out.push({ label: "Apply", icon: "down", key: "A", act: ask({ op: "stash-apply", ref: m.ref, expect: same }) });
    out.push({ label: "Apply and drop", icon: "down", act: ask({ op: "stash-pop", ref: m.ref, expect: same }) });
    out.push({
      label: "Drop stash…", icon: "trash", rule: true, away: true,
      act: confirm({
        title: "Drop this stash?",
        detail: `“${m.subject || m.ref}” is deleted without being applied. This can't be undone from here.`,
        button: "Drop stash",
        request: { ...at, op: "stash-drop", ref: m.ref, expect: same },
      }),
    });
  } else if (m.kind === "file") {
    const name = m.path.slice(m.path.lastIndexOf("/") + 1);
    out.push({ section: name });
    if (m.work) {
      // A file in conflict has no button on its row, and no key.
      const key = m.mark === "!" ? null : "Space";
      out.push(m.staged
        ? { label: "Unstage", icon: "minus", key, act: ask({ op: "unstage", paths: [m.path], expect: here }) }
        : { label: "Stage", icon: "plus", key, act: ask({ op: "stage", paths: [m.path], expect: here }) });
    }
    if (m.mark !== "D") out.push({ label: "Open in File Editor", icon: "edit", away: true, act: ask({ op: "edit", path: m.path }) });
    // The commits that changed the file. One git doesn't have yet has none.
    if (!m.untracked && !(m.work && m.mark === "A")) out.push({ label: "Open history", icon: "history", away: true, act: ask({ op: "history", path: m.path, tab: m.tab }) });
    out.push(copy("Copy path", m.path));
    const discardFile = m.work && !m.staged && m.mark !== "!";
    if (discardFile) out.push({
      label: "Discard changes…", icon: "discard", rule: true, away: true,
      act: confirm({
        title: m.untracked ? `Remove “${name}”?` : `Discard the changes to “${name}”?`,
        detail: m.both
          ? "It also has staged changes: those go too, and the file is as the last commit has it. All of it is kept as a stash, to bring back from the Stashes list."
          : "They are kept as a stash, so they can be brought back from the Stashes list.",
        button: m.untracked ? "Remove" : "Discard",
        request: { ...at, op: "discard", path: m.path, expect: here },
      }),
    });
    if (m.work) out.push(discardAll(!discardFile));
  } else if (m.kind === "work") {
    out.push({ section: "Uncommitted changes" });
    if (m.unstaged) out.push({ label: "Stage all", icon: "plus", act: ask({ op: "stage", expect: here }) });
    if (m.staged) out.push({ label: "Unstage all", icon: "minus", act: ask({ op: "unstage", expect: here }) });
    out.push({ label: "Stash all", icon: "stash", rule: true, act: ask({ op: "stash", expect: here }) });
    if (m.staged || m.unstaged) out.push(discardAll(false));
  } else if (m.kind === "checkouts") {
    out.push({ section: `Open checkout of ${m.name}` });
    for (const place of m.places) out.push({
      label: `${place.index} · ${place.name}`, icon: "folder",
      act: ask({ op: "open-checkout", branch: m.name, space: place.space }),
    });
  } else if (m.kind === "repos") {
    const name = (dir) => dir.slice(dir.lastIndexOf("/") + 1);
    const row = (r, label) => ({ label, icon: "folder", chosen: r.root === m.root, state: m.states?.[r.root], act: m.target ? () => selectRepo(m.target, r) : ask({ op: "repo", to: r.root }) });
    const outside = m.repos.filter((r) => r.kind === "around"), here = m.repos.filter((r) => r.kind === "here"), inside = m.repos.filter((r) => r.kind === "inside");
    if (outside.length) out.push({ section: "Around this one" }, ...outside.map((r) => row(r, name(r.root))));
    if (here.length) out.push({ section: "The pane's own", rule: out.length > 0 }, ...here.map((r) => row(r, name(r.root))));
    // Under the folder: by their path from it, which tells two of the same name apart.
    if (inside.length) out.push({ section: `Inside ${name(m.base ?? "")}`, rule: out.length > 0 }, ...inside.map((r) => row(r, r.root.startsWith(`${m.base}/`) ? r.root.slice(m.base.length + 1) : r.root)));
  } else if (m.kind === "writer") {
    out.push({ section: "Commit messages are written by" });
    (m.groups ?? []).forEach((g, i) => {
      out.push({ section: g.missing ? `${g.name} (missing)` : g.name, rule: i > 0 });
      for (const w of g.writers) out.push({ label: w.title, chosen: w.id === m.writer, act: ask({ op: "writer", id: w.id }) });
    });
  } else if (m.kind === "repo") {
    out.push({ section: m.name ?? "Repository" });
    out.push({ label: "Fetch", icon: "fetch", act: ask({ op: "fetch" }) });
    if (m.branch) out.push(review("refs/heads/" + m.branch));
    if (m.head) out.push({ label: "New branch…", icon: "branch", away: true, act: naming({ what: "branch", at: m.head, go: true }) });
    if (m.hub) out.push(web(`Open on ${WORDS.name}`, m.hub, true));
  }
  return out;
}

// Whether there is anything to offer: a menu of nothing isn't opened.
export const any = (m) => rows(m).some((r) => r.act);
// How tall the popup is, so it is no taller than its rows. A long list (of repositories)
// scrolls inside the most it may be.
const TALLEST = 520;
const tall = (list) => list.reduce((h, r) => h + (r.rule ? 9 : 0) + (r.section ? 24 : ROW), 12);
export const height = (m) => Math.min(TALLEST, tall(rows(m)));

export default class Menu {
  init(cx) {
    this.at = 0;
    this.back = true; // whether the list takes the keyboard back when this closes
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.handle.focus();
    // The writers can be many: the list opens at the chosen one.
    const m = props()?.menu, list = m?.kind === "writer" ? rows(m) : [], chosen = list.findIndex((r) => r.chosen);
    if (chosen > 0) { this.at = list.filter((r) => r.act).indexOf(list[chosen]); this.scroll.scroll_to_item(chosen); }
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    const list = rows(p.menu ?? {});
    const choices = list.filter((r) => r.act);
    const choose = (r) => {
      this.back = !r.away;
      closeOverlay(p.overlay);
      r.act();
    };
    // The popup is as tall as its rows, so nothing here may scroll by itself: a list too long
    // for it is given the height it may have, and scrolls in that.
    const long = tall(list) > TALLEST;
    return v_flex()
      .id("menu")
      .track_focus(this.handle)
      .w_full()
      .when(long, (el) => el.h(TALLEST).track_scroll(this.scroll).overflow_y_scroll())
      .when(!long, (el) => el.min_h(0))
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      // A click beside the menu, which then closes: the keyboard is for what was clicked. Escape and
      // Cmd+W close it too, and Herdr tells the menu of neither. When the menu is still there a step
      // later, the press was for something above it, such as a notification.
      .on_mouse_down_out((_e, cx) => {
        this.back = false;
        cx.timer.after(0, () => { this.back = true; });
      })
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % choices.length;
        else if (e.key === "up") this.at = (this.at + choices.length - 1) % choices.length;
        // Chosen when the key is let go. Held down, what the choice opens would get it too: the branch
        // picker would take its first row.
        else if (e.key === "enter") this.enter ||= !e.is_held;
        else if (e.key === "escape") closeOverlay(p.overlay);
        else return;
        if (long && choices[this.at]) this.scroll.scroll_to_item(list.indexOf(choices[this.at]));
        cx.notify();
      })
      .on_key_up((e) => {
        if (e.key !== "enter" || !this.enter) return;
        this.enter = false;
        if (choices[this.at]) choose(choices[this.at]);
      })
      .children(list.map((r, i) =>
        v_flex()
          .flex_none()
          .when(Boolean(r.rule), (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
          .child(r.section
            ? div().px(8).pt(3).pb(4).text_size(11).text_color(t.dim).truncate().child(r.section)
            : h_flex()
              .id(`mi-${i}`)
              .h(ROW)
              .px(8)
              .gap(9)
              .rounded(7)
              .items_center()
              .text_color(t.foreground)
              .when(choices[this.at] === r, (el) => el.bg(t.selected))
              .hover((s) => s.bg(t.hover))
              .on_click(() => choose(r))
              .when(Boolean(r.icon), (el) => el.child(svg(ICON[r.icon]).size(14).flex_none().text_color(t.muted)))
              .child(div().flex_1().min_w(0).truncate().when(Boolean(r.tip), (el) => el.tooltip(r.tip)).child(r.label))
              .when(Boolean(r.key), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(r.key)))
              .when(Boolean(r.state), (el) => el.child(stands(t, r.state)))
              // The rows without the check keep its room: what is said of each lines up.
              .when(r.chosen !== undefined, (el) => el.child(r.chosen ? svg(ICON.check).size(12).flex_none().text_color(t.accent) : div().w(12).flex_none())))));
  }
}
