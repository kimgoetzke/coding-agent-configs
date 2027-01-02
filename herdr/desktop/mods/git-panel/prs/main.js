// Pull requests of the active space's repository: a list, and for one of them its state, its
// checks and everything said on it. Two things write to GitHub, each on a click only:
// replying to a code thread, and resolving or reopening one.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle, Textarea, TextareaState, TextView } from "gpui-base";
import { appHome, checking, readTextFile, settings, shared, spaces, theme } from "herdr";
import * as C from "../controls.js";
import { fileRow, pullBadge, reviewStatus } from "../panel-rows.js";
import { FileTree } from "../file-tree.js";
import { checkoutGit, comparison } from "./review.js";
import { openReview, panelPlace, panelShown, placeKey } from "../panels.js";
import { repositoryOf, invalidateGh } from "../github-local.js";
import {
  REPLY_LIMIT,
  STATES,
  ago,
  readList,
  readPR,
  readable,
  replyToThread,
  reviewIsCurrent,
  setResolved,
  timeline,
  who,
} from "./github.js";

const REFRESH_MS = 60000;
const ASK_MS = 5000; // A request older than this is over, as after a restart.
const HUNK_LINES = 6; // A comment is about the end of its hunk, which can be very long.
const TEXT = { caption: 11, small: 12, body: 13 };

const iconPath = (name) => `mods/git-panel/prs/icons/${name}.svg`;
const Icon = (name, size = 14) => svg(iconPath(name)).size(size).flex_none();
const activeSpace = () => spaces().find((s) => s.active);
const activeTab = () => activeSpace()?.tabs?.find((t) => t.active)?.id;
const targetKey = () => JSON.stringify([activeSpace()?.id, activeTab(), placeKey(panelPlace())]);

// Links come from GitHub's users and from CI: only web pages open.
const openWeb = (url, cx) => {
  if (/^https?:\/\//i.test(url ?? "")) cx.open_url(url);
};

export default class PullRequests {
  init(_props, cx) {
    // An async completion can run after another slot has rendered.
    this.storage = localStorage;
    this.state = STATES[this.storage.getItem("state")] ? this.storage.getItem("state") : "open";
    this.tree = new FileTree();
    this.views = new Map();
    this.defaultState = this.state;
    this.listScroll = ScrollHandle.new();
    this.key = null;
    this.repo = null;
    this.branch = null;
    this.reason = null; // why there is no repository to show
    this.list = null;
    this.pr = null;
    this.opening = null;
    this.openRepo = null; // the open PR's repository, where it was asked for by name
    this.asked = 0;
    this.error = null;
    this.loading = false;
    this.token = 0; // a newer read makes an older one's answer void
    this.read = 0;
    this.open = {}; // section or entry -> unfolded, where it differs from the default
    this.unresolvedOnly = false;
    this.replyTo = null;
    this.writing = null; // the thread being changed on GitHub
    this.note = null; // { thread, text, error }
    try {
      this.drafts = JSON.parse(this.storage.getItem("drafts") ?? "{}") ?? {};
    } catch {
      this.drafts = {};
    }
    this.editor = TextareaState.new({ placeholder: "Write a reply…", rows: 4 });
    this.editor.on("change", (_e, cx) => {
      if (this.replyTo) this.saveDraft(this.replyTo, this.editor.value());
      cx.notify();
    });
    if (checking()) return;
    this.look(cx);
    cx.timer.every(1000, (cx) => this.look(cx));
    cx.timer.every(150, (cx) => this.takeAsk(cx));
  }

  // Unified Sidebar's request to show a PR: shared "pr-panel.open", { space, repo, number, at }.
  // It waits for its space to be the shown one, and for a reply that is being sent.
  takeAsk(cx) {
    const ask = shared("pr-panel.open");
    if (!ask || ask.at === this.asked || Date.now() - ask.at > ASK_MS || this.writing || !panelShown("prs")) return;
    if (activeSpace()?.id !== ask.space || !Number.isSafeInteger(ask.number) || ask.number < 1 || !/^[\w.-]+\/[\w.-]+$/.test(ask.repo)) return;
    this.asked = ask.at;
    this.restoreList();
    this.key = targetKey();
    this.turnTo(ask.number, ask.repo);
    this.refresh(cx);
  }

  // Never cache GitHub answers or pending actions with navigation state.
  position(key) {
    const saved = this.views.get(key) ?? { scroll: ScrollHandle.new() };
    this.views.delete(key);
    this.views.set(key, saved);
    if (this.views.size > 40) this.views.delete(this.views.keys().next().value);
    return saved;
  }

  restoreList() {
    const place = panelPlace();
    this.scope = JSON.stringify([place?.machine, place?.folder]);
    const list = this.position(this.scope);
    this.state = list.state ?? this.defaultState;
    this.listScroll = list.scroll;
  }

  restoreDetail(repo, number) {
    const saved = this.position(JSON.stringify([this.scope, repo, number]));
    this.detailScroll = saved.scroll;
    this.tree = saved.tree ??= new FileTree();
    this.open = saved.open ??= {};
    this.unresolvedOnly = saved.unresolvedOnly ?? false;
    this.detailState = saved;
  }

  // Shows this PR, as loading until it's read.
  turnTo(number, repo = null) {
    Object.assign(this, { opening: number, openRepo: repo, pr: null, error: null, replyTo: null, note: null });
    this.restoreDetail(repo ?? this.repo, number);
  }

  saveDraft(thread, text) {
    if (text) this.drafts[thread] = text;
    else delete this.drafts[thread];
    this.storage.setItem("drafts", JSON.stringify(this.drafts));
  }

  // ── Reading ───────────────────────────────────────────────────────────────

  look(cx) {
    // No parallel discovery read may overwrite a completed mutation.
    if (this.writing || !panelShown("prs")) return;
    const key = targetKey();
    if (key !== this.key) {
      this.key = key;
      this.restoreList();
      // Explicit links can target another fork, but only in the original context.
      if (!this.opening || this.openRepo) this.leave(null);
      else this.restoreDetail(this.repo, this.opening);
      this.list = this.pr = null;
      this.refresh(cx);
    } else if (!this.loading && Date.now() - this.read > REFRESH_MS) this.refresh(cx);
  }

  // Finds the repository again, then reads what is on screen: the open PR, or the list.
  refresh(cx) {
    const place = panelPlace();
    this.load(cx, async (current) => {
      if (this.openRepo) return this.readOne(this.opening, current);
      if (!place?.folder) return this.leave("No checkout selected.");
      const [remotes, head] = await Promise.all([checkoutGit(place, "remote", "-v"), checkoutGit(place, "branch", "--show-current")]);
      if (!current()) return;
      if (remotes.code !== 0) {
        if (/not a git repository/i.test(remotes.stderr ?? "")) return this.leave("This space isn't in a Git repository.");
        throw new Error((remotes.stderr ?? "").trim() || "Couldn't read this folder's Git remotes");
      }
      const repo = repositoryOf(remotes.stdout);
      if (!repo) return this.leave("This repository has no github.com remote.");
      if (repo !== this.repo) this.leave(null);
      this.repo = repo;
      this.branch = head.code === 0 ? head.stdout.trim() || null : null;
      await (this.opening ? this.readOne(this.opening, current) : this.readAll(current));
    });
  }

  // Nothing of the previous repository may stay on screen.
  leave(reason) {
    Object.assign(this, { repo: null, branch: null, reason, list: null, pr: null, opening: null, openRepo: null, replyTo: null, note: null });
  }

  current() {
    return panelShown("prs") && this.key === targetKey();
  }

  load(cx, job) {
    if (!this.current()) return;
    const token = ++this.token;
    const current = () => token === this.token && this.current();
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (current()) await job(current);
        if (current()) this.error = null;
      } catch (error) {
        if (current()) this.error = String(error?.message ?? error);
      }
      if (token !== this.token) return;
      this.loading = false;
      this.read = current() ? Date.now() : 0;
      cx.notify();
    });
  }

  async readAll(current) {
    const list = await readList(this.repo, this.state, this.branch);
    if (current()) this.list = list;
  }

  async readOne(number, current) {
    const repo = this.openRepo ?? this.repo;
    const pr = await readPR(repo, number, current);
    if (!pr || !current()) return;
    if (this.open.files) pr.range = await comparison(panelPlace(), repo, pr, current);
    if (!current()) return;
    this.pr = pr;
    if (this.replyTo && !pr.threads.some((t) => t.id === this.replyTo && t.viewerCanReply)) this.replyTo = null;
  }

  more(cx) {
    this.load(cx, async (current) => {
      const next = await readList(this.repo, this.state, this.branch, this.list.next);
      if (!current()) return;
      const seen = new Set(this.list.items.map((pr) => pr.id));
      const items = [...this.list.items, ...next.items.filter((pr) => !seen.has(pr.id))];
      this.list = { ...next, items, mine: this.list.mine };
    });
  }

  pick(state, cx) {
    if (!this.current() || !this.repo || this.opening) return;
    this.state = state;
    this.position(this.scope).state = state;
    this.storage.setItem("state", state);
    this.list = null;
    this.refresh(cx);
  }

  show(number, cx) {
    this.turnTo(number);
    this.load(cx, (current) => this.readOne(number, current));
  }

  back(cx) {
    this.leave(null);
    this.error = null;
    this.read = 0;
    if (!this.writing) this.refresh(cx);
  }

  // ── Writing ───────────────────────────────────────────────────────────────

  canWrite(thread) {
    return this.current() && !this.loading && !this.error && this.pr?.threads.includes(thread);
  }

  startReply(thread, cx) {
    if (this.writing || !this.canWrite(thread)) return;
    this.replyTo = thread.id;
    this.note = null;
    this.editor.set_value(this.drafts[thread.id] ?? "");
    this.editor.focus();
    cx.notify();
  }

  // One write at a time, so a double click can't post twice.
  write(thread, cx, job) {
    if (this.writing || !this.canWrite(thread)) return;
    this.writing = thread.id;
    this.note = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (!this.canWrite(thread)) return;
        if (!this.openRepo) {
          const remotes = await checkoutGit(panelPlace(), "remote", "-v");
          if (!this.canWrite(thread)) return;
          if (remotes.code !== 0 || repositoryOf(remotes.stdout) !== this.repo) {
            throw new Error("Cannot verify this checkout. Refresh before retrying.");
          }
        }
        const text = await job();
        if (!this.canWrite(thread)) {
          this.read = 0;
          return;
        }
        this.note = text ? { thread: thread.id, text } : null;
        this.load(cx, (current) => this.readOne(this.opening, current));
      } catch (error) {
        if (this.canWrite(thread)) this.note = { thread: thread.id, error: true, text: String(error?.message ?? error) };
      } finally {
        this.writing = null;
        this.look(cx);
        cx.notify();
      }
    });
  }

  sendReply(thread, cx) {
    if (!thread.viewerCanReply || this.replyTo !== thread.id || !this.canWrite(thread)) return;
    const draft = this.editor.value();
    const body = draft.trim();
    if (!body) return;
    if (body.length > REPLY_LIMIT) {
      this.note = { thread: thread.id, error: true, text: `Replies here can have at most ${REPLY_LIMIT} characters.` };
      cx.notify();
      return;
    }
    this.write(thread, cx, async () => {
      const { pending } = await replyToThread(thread.id, body);
      if (this.drafts[thread.id] === draft) this.saveDraft(thread.id, "");
      if (this.replyTo === thread.id && this.editor.value() === draft) {
        this.replyTo = null;
        this.editor.set_value("");
      }
      return pending ? "Added to your pending review. Submit it on GitHub for others to see it." : null;
    });
  }

  toggleResolved(thread, cx) {
    this.write(thread, cx, async () => {
      const resolved = await setResolved(thread.id, !thread.isResolved);
      if (!this.canWrite(thread)) return;
      thread.isResolved = resolved;
      delete this.open[thread.id];
      return null;
    });
  }

  // ── Drawing ───────────────────────────────────────────────────────────────

  render() {
    const t = theme();
    const one = this.opening !== null;
    return v_flex()
      .id("pr-panel")
      .size_full()
      .min_w(0)
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(TEXT.body)
      .child(C.panelHeader(t, "pr", "Pull requests", this.openRepo ?? panelPlace()?.folder?.split(/[\\/]/).pop() ?? this.repo,
        this.openRepo ? null : this.pickRepo, cx => {
          if (this.writing || this.loading || !this.current()) return;
          invalidateGh();
          this.refresh(cx);
        }, this.loading || this.writing))
      .child(one ? this.detailHeader(t) : this.listHeader(t))
      .when(Boolean(this.error), (el) => el.child(this.message(this.error, t.blocked).id("pr-error")))
      .child(
        v_flex()
          .id(one ? `pr-body-${this.opening}` : "pr-list")
          .flex_1()
          .min_h(0)
          .p(8)
          .gap(2)
          .overflow_y_scrollbar()
          .mode("hover")
          .track_scroll(one ? this.detailScroll : this.listScroll)
          .children(one ? this.detail(t) : this.rows(t)),
      );
  }

  message(text, color) {
    return C.message(theme(), text).flex_none().whitespace_normal().text_color(color);
  }

  iconButton(id, icon, label, onClick, t) {
    return C.icon(t, id, iconPath(icon), label, onClick).size(26);
  }

  textButton(id, label, onClick, t, { on = false, disabled = false } = {}) {
    return C.control(t, id, onClick, { name: label, off: disabled, hover: (s) => s.bg(t.hover).text_color(t.foreground) })
      .px(7)
      .py(2)
      .rounded(6)
      .text_size(TEXT.small)
      .text_color(on ? t.foreground : t.muted)
      .when(on, (el) => el.bg(t.selected))
      .child(label);
  }

  bar(t) {
    return h_flex().flex_none().h(32).px(8).gap(4).items_center().border_b(1).border_color(t.border);
  }

  listHeader(t) {
    return this.bar(t)
      .children(
        Object.keys(STATES).map((state) =>
          this.textButton(`pr-state-${state}`, state[0].toUpperCase() + state.slice(1), (cx) => this.pick(state, cx), t, {
            on: state === this.state,
            disabled: !this.repo,
          }),
        ),
      )
      .child(div().flex_1());
  }

  rows(t) {
    if (!this.repo) return this.reason ? [this.message(this.reason, t.dim)] : this.error ? [] : [this.message("Loading…", t.dim)];
    const heading = (text) => div().flex_none().px(8).pt(6).pb(4).text_size(TEXT.caption).text_color(t.dim).truncate().child(text);
    if (!this.list) return [heading(this.repo), ...(this.error ? [] : [this.message("Loading…", t.dim)])];
    const { items, mine, total, next } = this.list;
    const pinned = new Set(mine.map((pr) => pr.id));
    const rest = items.filter((pr) => !pinned.has(pr.id));
    return [
      ...(mine.length ? [heading("This branch"), ...mine.map((pr) => this.row(pr, t))] : []),
      heading(`${this.repo} · ${total}`),
      ...rest.map((pr) => this.row(pr, t)),
      ...(items.length ? [] : [this.message("No pull requests here.", t.dim)]),
      ...(next ? [this.textButton("pr-more", "Show more", (cx) => this.more(cx), t, { disabled: this.loading })] : []),
    ];
  }

  lookOf(pr, t) {
    if (pr.state === "MERGED") return { icon: "merged", color: t.ansi5, label: "Merged" };
    if (pr.state === "CLOSED") return { icon: "closed", color: t.ansi1, label: "Closed" };
    if (pr.isDraft) return { icon: "draft", color: t.dim, label: "Draft" };
    return { icon: "pull-request", color: t.ansi2, label: "Open" };
  }

  dot(state, t) {
    const color = { failed: t.ansi1, running: t.working, passed: t.ansi2, skipped: t.dim }[state];
    return div().id(`dot-${state}`).size(7).flex_none().rounded(4).bg(color).tooltip(`Checks: ${state}`);
  }

  row(pr, t) {
    const list = this.list;
    const look = this.lookOf(pr, t);
    const badge = pullBadge(t, "pr-list-" + pr.number, pr, {
      review: pr.state === "OPEN", tip: "Open failed checks",
      failure: cx => { if (this.list === list && this.current()) openWeb(pr.url + "/checks", cx); },
    });
    return C.control(t, "pr-row-" + pr.number, cx => {
      if (this.list === list && !this.opening && this.current()) this.show(pr.number, cx);
    }, { name: "#" + pr.number + " " + pr.title, hover: s => s.bg(t.hover) })
      .px(8).py(7).gap(9).items_start().justify_start().rounded(8)
      .child(div().pt(2).flex_none().child(Icon(look.icon, 14).text_color(look.color)))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(2)
          .child(div().min_w(0).truncate().tooltip(pr.title).child(pr.title))
          .child(
            h_flex()
              .min_w(0)
              .gap(5)
              .text_size(TEXT.caption)
              .text_color(t.dim)
              .child(badge)
              .child(div().flex_1().min_w(0).truncate().child(`${who(pr)} · ${ago(pr.updatedAt)}`)),
          ),
      );
  }

  detailHeader(t) {
    return this.bar(t)
      .child(this.iconButton("pr-back", "chevron-left", "All pull requests", (cx) => this.back(cx), t))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(`#${this.opening}`))
      .when(Boolean(this.pr), (el) => el.child(this.textButton("pr-github", "Open on GitHub", (cx) => openWeb(this.pr.url, cx), t)));
  }

  detail(t) {
    const pr = this.pr;
    if (!pr) return this.error ? [] : [this.message("Loading…", t.dim)];
    const failed = pr.checks.filter((c) => c.state === "failed").length;
    const running = pr.checks.filter((c) => c.state === "running").length;
    const passed = pr.checks.filter((c) => c.state === "passed").length;
    const unresolved = pr.threads.filter((thread) => !thread.isResolved).length;
    const checkSummary = failed ? `${failed} failed` : running ? `${running} running` : pr.checks.length ? `${passed} passed` : "none";
    return [
      this.info(pr, t),
      ...this.section("description", "Description", pr.body?.trim() ? "" : "none", false, t, () => [
        this.markdown(`pr-text-${pr.id}`, pr.body?.trim() ? pr.body : "No description.", t),
      ]),
      ...this.section("checks", "Checks", checkSummary, failed > 0, t, () => this.checkRows(pr, t), failed ? t.ansi1 : null),
      ...this.section("files", "Files changed", String(pr.changedFiles), false, t, () => this.fileRows(pr, t)),
      ...this.section(
        "comments",
        "Comments",
        unresolved ? `${unresolved} unresolved` : "",
        true,
        t,
        () => this.conversation(pr, t),
        unresolved ? t.working : null,
      ),
    ];
  }

  info(pr, t) {
    const look = this.lookOf(pr, t);
    const review = reviewStatus(t, pr);
    const fact = (text, color = t.dim) => div().flex_none().text_color(color).child(text);
    return v_flex()
      .id("pr-info")
      .flex_none()
      .min_w(0)
      .px(8)
      .pt(4)
      .pb(10)
      .gap(6)
      .child(div().text_size(15).font_medium().whitespace_normal().child(pr.title))
      .child(
        h_flex()
          .flex_wrap()
          .gap(8)
          .items_center()
          .text_size(TEXT.small)
          .child(h_flex().gap(4).items_center().text_color(look.color).child(Icon(look.icon, 13)).child(look.label))
          .when(Boolean(review), (el) => el.child(fact(review.label, review.color)))
          .when(pr.state === "OPEN" && pr.mergeable === "CONFLICTING", (el) => el.child(fact("Conflicts", t.ansi1)))
          .child(fact(`${who(pr)} · opened ${ago(pr.createdAt)} ago`)),
      )
      .child(
        div()
          .min_w(0)
          .truncate()
          .text_size(TEXT.small)
          .text_color(t.muted)
          .tooltip(`${pr.headRefName} → ${pr.baseRefName}`)
          .child(`${pr.headRefName} → ${pr.baseRefName}`),
      )
      .child(
        h_flex()
          .gap(8)
          .text_size(TEXT.small)
          .child(fact(`${pr.changedFiles} files`))
          .child(fact(`+${pr.additions}`, t.ansi2))
          .child(fact(`-${pr.deletions}`, t.ansi1)),
      )
      .when(pr.waitingFor.length > 0, (el) =>
        el.child(div().text_size(TEXT.small).whitespace_normal().text_color(t.dim).child(`Waiting for ${pr.waitingFor.join(", ")}`)),
      );
  }

  isOpen(id, byDefault) {
    return this.open[id] ?? byDefault;
  }

  fold(id, byDefault, cx) {
    this.open[id] = !this.isOpen(id, byDefault);
    if (id === "files" && this.open.files && this.pr) {
      const pr = this.pr, repo = this.openRepo ?? this.repo;
      const current = () => this.current() && pr === this.pr;
      cx.spawn(async (cx) => {
        const range = await comparison(panelPlace(), repo, pr, current);
        if (current()) pr.range = range;
        else if (this.pr === pr) this.read = 0;
        cx.notify();
      });
    }
    cx.notify();
  }

  section(id, label, detail, byDefault, t, build, color = null) {
    const open = this.isOpen(id, byDefault);
    const header = C.heading(t, "pr-section-" + id, label, null, {
      open, sentence: true, fold: cx => this.fold(id, byDefault, cx),
    }).child(div().text_size(TEXT.small).text_color(color ?? t.dim).child(detail))
      .when(id === "files" && open, el => el.child(this.tree.button(t, "git-panel")));
    return open ? [header, ...build()] : [header];
  }

  review(pr, path, thread, cx) {
    const navigation = this.navigation = {};
    const current = () => this.navigation === navigation && this.pr === pr && this.current();
    if (!current()) return;
    const tab = activeTab(), repo = this.openRepo ?? this.repo;
    const url = thread?.comments[0]?.url || `${pr.url}/files`;
    if (thread && (thread.isOutdated !== false || !Number.isSafeInteger(thread.line) || thread.line < 1 ||
        !["LEFT", "RIGHT"].includes(thread.diffSide))) return openWeb(url, cx);
    cx.spawn(async (cx) => {
      const range = await comparison(panelPlace(), repo, pr, current, false);
      if (!current()) return;
      const file = range?.files.find((f) => f.path === path);
      if (!file || !tab || (pr.range && pr.range.from !== range.from)) return openWeb(url, cx);
      const { root, on, from, to } = range;
      const side = thread ? thread.diffSide.toLowerCase() : file.mark === "D" ? "left" : "right";
      if ((file.mark === "D" && side === "right") || (file.mark === "A" && side === "left")) return openWeb(url, cx);
      const line = thread?.line ?? null;
      const installed = await readTextFile(`${appHome()}/mods/git-diff/mod.json`).catch(() => null);
      if (!current()) return;
      const verified = installed && await reviewIsCurrent(repo, pr, thread);
      if (!current()) return;
      if (!verified || !openReview({ root, on, from, to, path, line, side, tab, url }, cx)) openWeb(url, cx);
    });
  }

  fileRows(pr, t) {
    const range = pr.range;
    if (range === undefined) return [this.message("Loading files…", t.dim)];
    if (!range) return [this.textButton("pr-files-web", "View files on GitHub", (cx) => openWeb(`${pr.url}/files`, cx), t)];
    if (!range.files.length) return [this.message("No changed files.", t.dim)];
    this.tree.begin([range.on, range.root, pr.id, range.from, range.to]);
    return this.tree.rows("prs", range.files).map((row) => {
      if (!row.file) return this.tree.folder(t, row);
      return fileRow(t, "pr-file-" + row.index, this.tree, row.file, {
        depth: row.depth, click: cx => this.review(pr, row.file.path, null, cx),
      });
    });
  }

  checkRows(pr, t) {
    const rows = pr.checks.map((c, i) =>
      h_flex()
        .id(`pr-check-${i}`)
        .flex_none()
        .h(28)
        .px(8)
        .gap(9)
        .items_center()
        .rounded(6)
        .text_size(TEXT.small)
        .when(Boolean(c.url), (el) =>
          el
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .tooltip("Open the run")
            .on_click((_e, cx) => openWeb(c.url, cx)),
        )
        .child(this.dot(c.state, t))
        .child(div().flex_1().min_w(0).truncate().child(c.group ? `${c.group} / ${c.name}` : c.name))
        .child(div().flex_none().text_color(t.dim).child(c.state)),
    );
    if (!rows.length) return [this.message("No checks ran on the latest commit.", t.dim)];
    const hidden = pr.checksTotal - pr.checks.length;
    return hidden > 0 ? [...rows, this.message(`${hidden} more on GitHub.`, t.dim)] : rows;
  }

  conversation(pr, t) {
    const entries = timeline(pr, this.unresolvedOnly);
    return [
      h_flex()
        .flex_none()
        .px(4)
        .pb(6)
        .gap(4)
        .child(this.textButton("pr-all-comments", "All", (cx) => this.filter(false, cx), t, { on: !this.unresolvedOnly }))
        .child(this.textButton("pr-unresolved", "Unresolved only", (cx) => this.filter(true, cx), t, { on: this.unresolvedOnly })),
      ...(pr.missing.length ? [this.message("This PR has more comments than the panel reads. See GitHub for the rest.", t.working)] : []),
      ...entries.map((entry) => (entry.kind === "thread" ? this.thread(entry.thread, t) : this.remark(entry, t))),
      ...(entries.length ? [] : [this.message(this.unresolvedOnly ? "Nothing unresolved." : "No comments yet.", t.dim)]),
    ];
  }

  filter(unresolvedOnly, cx) {
    this.detailState.unresolvedOnly = this.unresolvedOnly = unresolvedOnly;
    cx.notify();
  }

  markdown(id, text, t) {
    return div()
      .flex_none()
      .min_w(0)
      .px(8)
      .pb(4)
      .text_color(t.foreground)
      .child(
        TextView.markdown(id, readable(text))
          .text_size(TEXT.body)
          .w_full()
          .min_w(0)
          .scrollable(false)
          .selectable(true)
          .raw_html(false)
          .on_link_click((url, cx) => openWeb(url, cx)),
      );
  }

  card(id, t) {
    return v_flex()
      .id(id)
      .flex_none()
      .min_w(0)
      .mb(8)
      .py(6)
      .gap(4)
      .rounded(10)
      .border_1()
      .border_color(t.border)
      .bg(t.foreground + "08");
  }

  byline(comment, extra, t) {
    return h_flex()
      .flex_none()
      .px(8)
      .gap(6)
      .items_center()
      .text_size(TEXT.small)
      .child(div().flex_initial().min_w(0).truncate().font_medium().child(who(comment)))
      .when(Boolean(extra), (el) => el.child(div().flex_none().text_color(extra.color).child(extra.label)))
      .child(div().flex_none().text_color(t.dim).child(ago(comment.createdAt)));
  }

  remark({ id, kind, comment }, t) {
    const verdict =
      kind === "review"
        ? {
            APPROVED: { label: "approved", color: t.ansi2 },
            CHANGES_REQUESTED: { label: "requested changes", color: t.ansi1 },
            DISMISSED: { label: "review dismissed", color: t.dim },
          }[comment.state] ?? { label: "reviewed", color: t.dim }
        : null;
    const body = comment.body?.trim();
    return this.card(`pr-entry-${id}`, t)
      .child(this.byline(comment, verdict, t))
      .when(Boolean(body), (el) => el.child(this.markdown(`pr-text-${id}`, body, t)));
  }

  thread(thread, t) {
    const open = this.isOpen(thread.id, !thread.isResolved);
    const pr = this.pr, line = thread.line ?? thread.originalLine;
    const where = `${thread.path}${line ? `:${line}` : ""}`;
    const file = where.split("/").pop();
    const card = this.card(`pr-entry-${thread.id}`, t).child(
      h_flex()
        .id(`pr-thread-${thread.id}`)
        .flex_none()
        .px(8)
        .gap(6)
        .items_center()
        .text_size(TEXT.small)
        .cursor_pointer()
        .tooltip(where)
        .on_click((_e, cx) => this.fold(thread.id, !thread.isResolved, cx))
        .child(Icon(open ? "chevron-down" : "chevron-right", 12).text_color(t.dim))
        .child(div().id(`pr-thread-file-${thread.id}`).flex_1().min_w(0).truncate().text_color(t.accent)
          .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => {
            cx.stop_propagation();
            this.review(pr, thread.path, thread, cx);
          }).child(file))
        .when(thread.isOutdated, (el) => el.child(div().flex_none().text_color(t.dim).child("Outdated")))
        .child(
          div()
            .flex_none()
            .text_color(thread.isResolved ? t.dim : t.working)
            .child(thread.isResolved ? "Resolved" : "Unresolved"),
        ),
    );
    const note = this.note?.thread === thread.id ? this.note : null;
    if (note) card.child(this.message(note.text, note.error ? t.blocked : t.muted));
    if (!open) return card.child(this.byline(thread.comments[0], null, t));
    const hunk = thread.comments[0].diffHunk;
    return card
      .when(Boolean(hunk), (el) => el.child(this.code(hunk, t)))
      .children(
        thread.comments.flatMap((c) => [
          this.byline(c, c.state === "PENDING" ? { label: "pending", color: t.working } : null, t),
          this.markdown(`pr-text-${c.id}`, c.body, t),
        ]),
      )
      .child(this.replyTo === thread.id ? this.composer(thread, t) : this.actions(thread, t));
  }

  code(hunk, t) {
    const lines = hunk.split("\n").slice(-HUNK_LINES);
    return v_flex()
      .flex_none()
      .mx(8)
      .my(2)
      .p(6)
      .rounded(6)
      .bg(t.canvas)
      .overflow_hidden()
      .font_family(settings().font_family ?? "JetBrains Mono")
      .text_size(TEXT.caption)
      .children(
        lines.map((line) =>
          div()
            .min_w(0)
            .truncate()
            .text_color(line.startsWith("+") ? t.ansi2 : line.startsWith("-") ? t.ansi1 : t.muted)
            .child(line || " "),
        ),
      );
  }

  actions(thread, t) {
    const busy = Boolean(this.writing || this.loading || this.error);
    const allowed = thread.isResolved ? thread.viewerCanUnresolve : thread.viewerCanResolve;
    const label = thread.isResolved ? "Reopen" : "Resolve";
    return h_flex()
      .flex_none()
      .px(4)
      .gap(4)
      .when(thread.viewerCanReply, (el) =>
        el.child(
          this.textButton(`pr-reply-${thread.id}`, this.drafts[thread.id] ? "Reply (draft)" : "Reply", (cx) => this.startReply(thread, cx), t, {
            disabled: busy,
          }),
        ),
      )
      .when(allowed, (el) =>
        el.child(
          this.textButton(
            `pr-resolve-${thread.id}`,
            this.writing === thread.id ? "Saving…" : label,
            (cx) => this.toggleResolved(thread, cx),
            t,
            { disabled: busy },
          ),
        ),
      );
  }

  composer(thread, t) {
    const busy = Boolean(this.writing);
    return v_flex()
      .flex_none()
      .px(8)
      .gap(6)
      .child(
        Textarea.new(this.editor)
          .id("pr-reply-text")
          .w_full()
          .h(96)
          .px(10)
          .py(7)
          .rounded(8)
          .border_1()
          .border_color(t.border)
          .bg(t.input)
          .text_size(TEXT.small)
          .text_color(t.foreground)
          .accessibility_label("Reply"),
      )
      .child(
        h_flex()
          .gap(4)
          .justify_end()
          .child(
            this.textButton(
              "pr-reply-close",
              "Close",
              (cx) => {
                this.replyTo = null;
                cx.notify();
              },
              t,
              { disabled: busy },
            ),
          )
          .child(
            this.textButton("pr-reply-send", this.writing === thread.id ? "Sending…" : "Send reply", (cx) => this.sendReply(thread, cx), t, {
              on: true,
              disabled: busy || this.loading || Boolean(this.error) || !this.editor.value().trim(),
            }),
          ),
      );
  }
}
