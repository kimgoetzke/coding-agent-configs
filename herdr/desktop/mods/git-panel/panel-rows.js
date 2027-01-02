// Common Git file presentation. Only Changes supplies staging or context actions.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import * as C from "./controls.js";

export function reviewStatus(t, pr) {
  return {
    APPROVED: { label: "Approved", color: t.ansi2 },
    CHANGES_REQUESTED: { label: "Changes requested", color: t.ansi1 },
    REVIEW_REQUIRED: { label: "Review required", color: t.dim },
  }[pr.reviewDecision];
}

export function pullBadge(t, id, pr, { sign = "#", open, failure, tip, review } = {}) {
  const draft = pr.draft || pr.isDraft;
  const label = (draft ? "Draft " : "") + sign + pr.number;
  const badge = h_flex().flex_none().gap(4).items_center().text_size(11).text_color(draft ? t.dim : t.muted);
  const button = (key, name, press) => C.control(t, key, (cx, e) => {
    cx.stop_propagation();
    press(cx);
  }, { name, hover: s => s.bg(t.hover).text_color(t.foreground) }).rounded(4).px(3).h(20);
  badge.child((open ? button(id, "Open " + label, open) : div()).child(label));
  const rollup = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state;
  const state = pr.checks ?? ({ SUCCESS: "passed", FAILURE: "failed", ERROR: "failed", PENDING: "running", EXPECTED: "running" })[rollup];
  if (state) {
    const failed = state === "fail" || state === "failed";
    const word = failed ? "failed" : state === "pass" ? "passed" : state;
    const color = failed ? t.ansi1 : state === "running" ? t.working : state === "waiting" ? t.ansi4 : t.ansi2;
    const key = "ci-" + id;
    const dot = div().w(6).h(6).rounded(3).bg(color);
    badge.child(failed && failure
      ? button(key, tip, failure).tooltip(tip).w(20).child(dot)
      : dot.id(key).tooltip("Checks " + word));
  }
  const status = review && reviewStatus(t, pr);
  if (status) badge.child(div().text_color(status.color).child(status.label));
  return badge;
}

export function fileRow(t, id, tree, f, { depth, selected, click, action, menu, hover }) {
  const slash = f.path.lastIndexOf("/");
  const tint = f.mark === "A" ? t.ansi2 : f.mark === "D" || f.mark === "!" ? t.ansi1 : t.blocked;
  const el = h_flex().id(id).h(26).flex_none().pl(tree.indent(depth ?? 0)).pr(8).gap(7)
    .items_center().rounded(7).cursor_pointer().tooltip(f.path)
    .when(Boolean(selected), row => row.bg(t.selected)).hover(s => s.bg(t.hover))
    .on_click((_e, cx) => { click(cx); cx.notify(); })
    .child(div().w(10).flex_none().text_size(11).text_color(tint).child(f.mark))
    .child(div().flex_shrink(1).min_w(0).truncate().child(f.path.slice(slash + 1)))
    .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim)
      .child(depth === undefined && slash >= 0 ? f.path.slice(0, slash) : ""));
  if (menu) el.on_mouse_down("right", () => menu());
  if (hover) el.on_hover(hover);
  if (action) return el.child(action);
  if (f.add > 0) el.child(div().flex_none().text_size(11).text_color(t.ansi2).child(`+${f.add}`));
  if (f.del > 0) el.child(div().flex_none().text_size(11).text_color(t.ansi1).child(`−${f.del}`));
  return el;
}
