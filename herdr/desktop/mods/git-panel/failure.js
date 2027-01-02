// A read-only window for one GitHub Actions run or GitLab pipeline. Its pinned repository and machine
// stay with it when the user moves to another space.
import { div } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState } from "gpui-base";
import { closeOverlay, props, settings, theme } from "herdr";
import * as C from "./controls.js";
import { forgeOf } from "./forge.js";

export default class Failure {
  init(cx) {
    const p = props();
    this.target = p.failure;
    this.forge = forgeOf(p.failure.forge);
    const service = this.forge.WORDS.name;
    this.overlay = p.overlay;
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.jobs = [];
    this.message = "Loading failed jobs…";
    this.output = EditorState.new({ readonly: true, language: "txt", folding: false, line_numbers: false, soft_wrap: true });
    cx.spawn(async (cx) => {
      const { run, root, on, repo } = this.target;
      try {
        this.jobs = await this.forge.failedJobs(run, root, on, repo);
        const job = this.jobs.find((j) => j.id === run.job) ?? this.jobs[0];
        if (job) return this.select(job, cx);
        this.message = `${service} reported no failed jobs for this run`;
      } catch (e) { this.message = String(e.message || e); this.failed = true; }
      cx.notify();
    });
  }

  select(job, cx) {
    const { root, on, repo } = this.target;
    this.job = job;
    this.log = "";
    this.copied = false;
    this.message = "Loading failed steps…";
    this.failed = false;
    const request = this.request = (this.request ?? 0) + 1;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const text = await this.forge.failedLog(job.id, root, on, repo);
        if (request !== this.request) return;
        this.log = text;
        this.output.set_value(text);
        this.message = text ? "" : `${this.forge.WORDS.name} returned no log of the failure for this job`;
      } catch (e) {
        if (request !== this.request) return;
        this.message = String(e.message || e);
        this.failed = true;
      }
      cx.notify();
    });
  }

  // The log. Asking whether it has the keyboard makes it a stop of Tab (C.tabbed()). It then keeps
  // Tab for itself, and the arrows and Page Up and Page Down move through it.
  text() {
    C.hasKeyboard(this.output);
    return Editor.new(this.output).flex_1().min_h(0).font_family(settings().font_family).text_size(12);
  }

  render() {
    const t = theme(), { run } = this.target, job = this.job;
    return v_flex().id("ci-window").size_full().min_h(0).p(18).gap(12).bg(t.popover)
      .text_size(12).text_color(t.foreground)
      .track_focus(this.handle).on_key_down((e, cx) => {
        if (e.key === "escape") { cx.stop_propagation(); closeOverlay(this.overlay); }
      })
      .child(h_flex().items_center().gap(8)
        .child(div().flex_1().truncate().font_semibold().text_size(15).child(run.name || "Failed workflow"))
        .child(C.esc(t, () => closeOverlay(this.overlay))))
      .when(this.jobs.length > 0, (el) => el.child(v_flex().id("ci-jobs").flex_none().h(Math.min(112, 26 * this.jobs.length)).overflow_y_scrollbar()
        .children(this.jobs.map((j) => h_flex().id(`ci-job-${j.id}`).h(26).flex_none().items_center().px(8).gap(7).text_size(12.5)
          .rounded(7).cursor_pointer().when(j.id === job?.id, (row) => row.bg(t.selected)).hover((row) => row.bg(t.hover))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => this.select(j, cx))
          .child(div().w(6).h(6).rounded(3).bg(t.ansi1))
          .child(div().flex_1().truncate().child(j.name))
          .child(div().flex_none().text_color(t.muted).child(j.conclusion))))))
      .when(Boolean(job), (el) => el.child(div().flex_none().truncate().tooltip(job.steps.join("\n") || job.name).font_medium()
        .child(job.steps.join(" · ") || job.name)))
      .child(this.message ? C.message(t, this.message, this.failed).flex_1().min_h(0)
        : this.text())
      .child(h_flex().flex_none().justify_end().gap(8)
        .when(Boolean(this.log), (row) => row.child(C.button(t, "ci-copy", this.copied ? "Copied" : "Copy log", (cx) => {
          cx.write_to_clipboard(this.log);
          this.copied = true;
        })))
        .child(C.button(t, "ci-web", `Open on ${this.forge.WORDS.name}`, (cx) => cx.open_url(run.url), { icon: "mods/git-panel/open.svg" })));
  }
}
