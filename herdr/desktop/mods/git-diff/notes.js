// The editor and the list of saved feedback both belong to the branch comparison
// that opened them. Clipboard output always identifies that comparison's pinned tip.
import { div } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Scrollbar } from "gpui-base";
import { closeOverlay, shared, setShared, theme } from "herdr";
import * as C from "./controls.js";
import * as diff from "./diff.js";
import * as review from "./review.js";

const read = (key) => shared(key) ?? {};
const notesOf = (key) => read(key).notes ?? [];

export default class ReviewNotes {
  init(p, git, cx) {
    this.id = p.overlay;
    this.info = p.reviewNotes;
    this.git = git;
    this.excluded = new Set();
    this.checked = new Map(); this.inflight = new Set();
    this.handle = cx.focus_handle();
    if (this.info.choices?.length) {
      this.anchor = this.info.choices[this.info.choices.length - 1];
      this.input = TextareaState.new({ placeholder: "Feedback on this line" });
      this.input.on("change", (_e, cx) => cx.notify());
      this.input.on("submit", (e) => { if (e.secondary) this.save(); });
      this.input.focus();
    } else {
      this.handle.focus();
      this.checkNew(notesOf(this.info.key), cx);
    }
  }

  checkNew(notes, cx) {
    const pending = notes.filter((n) => !this.checked.has(n.id) && !this.inflight.has(n.id));
    if (!pending.length) return;
    for (const n of pending) this.inflight.add(n.id);
    cx.spawn(async (cx) => {
      await cx.sleep(0);
      await this.verify(pending);
      for (const n of pending) this.inflight.delete(n.id);
      cx.notify();
    });
  }

  save() {
    const i = this.info, body = this.input.value().trim();
    if (!body) return;
    const state = read(i.key);
    const note = { id: Date.now().toString(36) + Math.random().toString(36).slice(2), body,
      anchor: this.anchor, path: i.path, signature: i.signature, revision: i.tip, fork: i.fork, from: i.from };
    setShared(i.key, { ...state, notes: [...(state.notes ?? []), note] });
    closeOverlay(this.id);
  }

  // Edits in another file do not invalidate a note. When the blob pair changes, the
  // original context must identify one changed line on the same side of the diff.
  async verify(notes) {
    const i = this.info, files = new Map(), ancestors = new Map();
    for (const n of notes) {
      if (n.revision === i.tip && n.fork === i.fork) { this.checked.set(n.id, { line: n.anchor.line }); continue; }
      if (n.fork !== i.fork) { this.checked.set(n.id, { stale: true }); continue; }
      try {
        if (!ancestors.has(n.revision)) {
          const result = await this.git(["merge-base", "--is-ancestor", n.revision, i.tip]);
          if (result.code !== 0 && result.code !== 1) throw new Error("The original revision could not be read.");
          ancestors.set(n.revision, result.code === 0);
        }
        if (!ancestors.get(n.revision)) { this.checked.set(n.id, { stale: true }); continue; }
        const key = JSON.stringify([n.from, n.path]);
        if (!files.has(key)) {
          const raw = await this.git(["diff", "--raw", "--no-renames", "--no-abbrev", "-z", n.from, i.tip, "--", n.path]);
          if (raw.code) throw new Error(raw.stderr.trim() || "The file could not be compared.");
          files.set(key, { signature: review.rawFiles(raw.stdout).get(n.path)?.signature });
        }
        const file = files.get(key);
        if (file.signature === n.signature) { this.checked.set(n.id, { line: n.anchor.line }); continue; }
        if (!file.signature) { this.checked.set(n.id, { stale: true }); continue; }
        if (!file.anchors) {
          const patch = await this.git(review.patchArgs(n.from, i.tip, n.path));
          if (patch.code) throw new Error(patch.stderr.trim() || "The diff could not be read.");
          const parsed = diff.parse(patch.stdout, true);
          // A duplicate anchor might lie in the omitted part.
          file.anchors = parsed.cut ? new Map() : review.anchors(parsed);
        }
        const line = review.relocate(n.anchor, file.anchors);
        this.checked.set(n.id, line ? { line: line.line } : { stale: true });
      } catch (e) { this.checked.set(n.id, { error: String(e?.message ?? e) }); }
    }
  }

  drop(id, cx) {
    const key = this.info.key, state = read(key);
    this.copied = false;
    setShared(key, { ...state, notes: (state.notes ?? []).filter((n) => n.id !== id) });
    // The button is gone with its note: the dialog keeps the keyboard.
    this.handle.focus();
    cx.notify();
  }

  render(cx) {
    const t = theme(), i = this.info;
    const panel = v_flex().id("review-notes").track_focus(this.handle).w_full().h_full().min_h(0).p(18).gap(12)
      .bg(t.popover).text_color(t.foreground).text_size(12.5);
    const title = (s) => h_flex().flex_none().gap(8).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child(s)).child(C.esc(t, () => closeOverlay(this.id)));
    if (this.input) {
      const a = this.anchor;
      return panel.child(title("Add review note"))
        .child(h_flex().gap(6).items_center().child(div().flex_1().truncate().child(i.path))
          .children(i.choices.map((at) => {
            const label = (at.side === "old" ? "Old" : "New") + " line " + at.line;
            return C.button(t, "side-" + at.side, label, () => { this.anchor = at; this.input.focus(); },
              a === at ? { icon: C.chrome("check"), name: label + ", chosen" } : {});
          })))
        .child(div().truncate().text_color(t.dim).child(a.text || "(empty line)"))
        .child(C.field(t, this.input).flex_none().h(56))
        .child(h_flex().gap(8).justify_end().child(C.button(t, "cancel", "Cancel", () => closeOverlay(this.id)))
          .child(C.button(t, "save", "Save note", () => this.save(), { kind: "primary", off: !this.input.value().trim() })));
    }
    const notes = notesOf(i.key), chosen = notes.filter((n) => this.checked.get(n.id)?.line && !this.excluded.has(n.id));
    this.checkNew(notes, cx);
    return panel.child(title("Review notes · " + review.branchName(i.source.branch)))
      .child(div().text_color(t.dim).child("Reviewed revision " + i.tip.slice(0, 12)))
      .child(div().flex_1().min_h(0).relative().child(v_flex().id("review-note-list").absolute().inset_0().overflow_y_scroll().gap(8)
        .when(!notes.length, (e) => e.child(C.message(t, "Click a changed line to add a note")))
        .children(notes.map((n) => {
          const c = this.checked.get(n.id), loc = c?.line || n.anchor.line;
          const status = c?.stale ? "Outdated" : c?.error ? "Couldn't verify" : c?.line ? "" : "Checking…";
          const at = n.path + ":" + loc + " (" + n.anchor.side + ")", ready = Boolean(c?.line), path = div().truncate().child(at);
          // The path is the checkbox's label, cut at the room it has in this dialog. A disabled
          // checkbox is dimmed: there the path is beside it, and stays readable.
          const pick = C.checkbox(t, "pick-" + n.id, ready ? path.flex_none().max_w(360) : "", ready && !this.excluded.has(n.id), (_cx, yes) => {
            if (yes) this.excluded.delete(n.id); else this.excluded.add(n.id);
            this.copied = false;
          }, { off: !ready, name: "Copy the note on " + at });
          return v_flex().flex_none().p(7).gap(4).rounded(5).bg(t.surface)
            .child(h_flex().items_center().gap(5)
              .child(h_flex().flex_1().min_w(0).gap(5).items_center().child(pick).when(!ready, (e) => e.child(path.flex_1().min_w(0))))
              .when(Boolean(status), (e) => e.child(div().text_color(c?.error ? t.ansi1 : t.blocked).tooltip(c?.error || status).child(status)))
              .child(C.button(t, "remove-" + n.id, "Remove", (cx) => this.drop(n.id, cx))))
            .child(div().text_color(t.dim).truncate().child(n.anchor.text || "(empty line)")).child(div().child(n.body));
        }))).child(Scrollbar.vertical("review-note-list").absolute().inset_0()))
      .child(h_flex().justify_end().gap(8)
        .child(C.button(t, "copy", this.copied ? "Copied" : `Copy review notes (${chosen.length})`, (cx) => {
          cx.write_to_clipboard(review.feedback(i.source, i.tip, chosen.map((note) => ({ note, line: this.checked.get(note.id).line }))));
          this.copied = true;
        }, { off: !chosen.length || !notes.every((n) => this.checked.has(n.id)) })));
  }
}
