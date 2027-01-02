// The controls of docs/agents/design.md ("Controls"), one builder for each: its sizes, its colors
// and its states. Only the commit message has none: one mod draws it. Below them, what every mod
// draws around its controls: "Esc", the count badge, the section heading and the text in the place
// of a list.
//
// The same file is in every mod that draws one of them, since a mod imports only from its own
// folder. The source is the copy in database-explorer. Change that one, then copy it to the
// others with `python3 docs/check-shared.py --sync-controls`.
//
// Every builder takes the theme's colors first (`t`, from theme()) and returns the element, so a
// caller can add to it: a width, a margin, one more child. `action(cx, event)` runs on a click and
// on Enter and Space, and then the view is drawn again. The options `o` that mean the same in all:
//   place  where the control is, when its size depends on that
//   icon   the path of an SVG before the words (chrome() for one of Herdr's)
//   spin   a spinner in the place of the icon
//   tip    the tooltip. It stays when the control is disabled
//   name   what a screen reader says, when the words on the control are not enough ("Aa")
//   on     it is switched on
//   off    disabled: dimmed, no pointer, no hover, no click, and Tab does not stop at it
//   still  it does nothing for now, while a request runs, and does not look disabled
//   press  `press(cx)` also runs when the left button goes down on it (see keyed()), but not on a
//          disabled Button in a dialog
//
// A control is a tab stop only in a dialog or a popup. In a side panel or a pane, tabbed() takes
// Tab through the controls. It says why. untabbed() leaves out what is not in use, such as the
// other side of a split pane. viewHasKeyboard() says whether the view has the keyboard.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Button, Checkbox, Input, Radio, Textarea } from "gpui-base";
import { checking, keys, props, window } from "herdr";

const NONE = "#00000000";

// The path of an icon Herdr ships.
export const chrome = (name) => `mods/workspace-chrome/${name}.svg`;
const glyph = (path, size) => svg(path).size(size).flex_none();
const spinner = (size = 13) => glyph(chrome("spinner"), size).spin(900);
const mark = (o, size) => (o.spin ? spinner(size) : glyph(o.icon, size));
// Puts the words in a control, after its icon or its spinner.
const fill = (el, label, o) => (o.icon || o.spin ? el.child(mark(o, 13)) : el).child(label);

// A tooltip as a label for a screen reader: without the keys in brackets at its end, "(⌘S)" or
// "(Ctrl K, Ctrl S)". Other words in brackets stay, "(old)".
const KEY = "(?:(?:[⌃⌥⇧⌘]|Fn|Ctrl|Alt|Shift|Cmd|Super|Win)[ +]?)*(?:Page Up|Page Down|Esc|Enter|Space|Tab|Backspace|Delete|Insert|Home|End|Up|Down|Left|Right|F\\d+|\\S)";
const BRACKETS = new RegExp(` \\(${KEY}(?:, ${KEY})*\\)$`);
export const spoken = (tip) => String(tip ?? "").replace(BRACKETS, "");

const ready = (o) => !o.off && !o.still;

// What every control is made of. `Kind`: the element of gpui-base for it, which a screen reader
// hears. `say`: its label, its role when the Kind has another one, whether it is `checked`, and
// `ring`, the color of the border while it has the keyboard. `act(event, cx)`: what a click does.
//
// In a dialog or a popup the control is that element. Elsewhere it is a plain box with the element
// in it, which has no size: GPUI gives the keyboard to an element that can have it when any button
// is pressed on it, and a press never meets this one. So a press on the control takes the keyboard
// from nobody. When Tab brings the keyboard, it goes to the element (tabbed()), and the box shows
// the ring. The box alone has no label: Herdr 0.1.21 drops the accessibility_label() of a div, an
// h_flex and a v_flex.
//
// A press of the left button stops here: a row or a window behind the control does not get it.
// Herdr does not hear of it either, so it does not make a pane the focused one: a mod that is a pane
// passes a `press` that runs `pane.focus`. The other buttons go on, to the menu of a row or a header
// around the control, and to a panel around it that takes the keyboard on a press.
//
// Enter and Space stop here too, also at a control that is disabled now. A dialog or a list around
// the control would act on them as well. In a dialog or a popup they stop with a modifier too: many
// a dialog takes any Enter for its yes. In a panel or a pane, one with a modifier is a shortcut, and
// goes on.
//
// With no `act` the press goes on: for the trigger() of a Popover, which takes it, Enter and Space.
function keyed(Kind, id, o, act, say) {
  const overlay = Boolean(props()?.overlay), dialog = overlay && !walk;
  const at = Boolean(walk?.handle) && id === walk.at, run = ready(o) && act;
  if (walk && (!o.off || id === walk.at)) walk.stops.add(id);
  const said = Kind.new(id).accessibility_label(say.label).tab_index(0).tab_stop(dialog);
  if (o.off) said.disabled(true);
  if (say.role) said.role(say.role);
  if (say.checked !== undefined) said.checked(say.checked);
  if (run) said[say.checked === undefined ? "on_click" : "on_change"](run);
  if (at) said.track_focus(walk.handle);
  if (at || dialog) {
    said.on_key_down((e, cx) => {
      const modified = Object.values(e.modifiers ?? {}).some(Boolean);
      if ((e.key === "enter" || e.key === "space") && (overlay || !modified)) cx.stop_propagation();
    });
  }
  const el = dialog ? said : h_flex().id(id).justify_center().child(said.absolute().size(0));
  if (run && !dialog) el.on_click(run);
  if (act || !ready(o)) {
    el.on_mouse_down("left", (_e, cx) => {
      cx.stop_propagation();
      o.press?.(cx);
    });
  }
  if (o.off) el.opacity(0.4);
  // The border is always there, see-through without the keyboard, so nothing moves when it shows.
  el.border_1().border_color(NONE);
  if (dialog) el.focus((s) => s.border_color(say.ring));
  if (walk && o.open) walk.list = true;
  if (at && walk.handle.is_focused()) {
    walk.ring = true;
    el.border_color(say.ring).border_color = () => el; // it stays, whatever border the caller sets
  }
  return ready(o) ? el.cursor_pointer() : el.cursor_default();
}

// Tab in a side panel or a pane. Tab and Shift+Tab go around through the controls and the fields
// that draw() draws, and `home`: the focus handle that has the keyboard in it otherwise, its list's.
// In the mod: `render(cx) { return C.tabbed(this, cx, this.handle, () => this.draw(cx)); }`. In a
// dialog or a popup it only calls draw(), so one render() can serve both. An overlay of the kind
// "window" stays open under dialogs, as a panel does: pass `true` as the last argument for it.
//
// Herdr's own Tab goes through the tab stops of the whole window, also from a dialog. Under its
// "Rename space", Enter would then press a button nobody sees. So a control is a tab stop only in a
// dialog or a popup. In a panel or a pane one focus handle goes from control to control, by keys
// that are bound in that view only. In the sidebar and the status row Tab reaches no control.
// A field is a tab stop everywhere, whatever a mod does. When Tab came to one from elsewhere, maybe
// from a dialog, the view leaves the next Tab to Herdr, which goes on to the next field.
const walks = new WeakMap();
let walk = null, bound = null, look = 0, pressed = 0;
export function tabbed(view, cx, home, draw, stays = false) {
  if (props()?.overlay && !stays) return draw();
  const own = walks.get(view) ?? {}, listed = own.list;
  walks.set(view, own);
  Object.assign(own, { home, stops: new Set(), passed: new Set(), ring: false, list: false });
  walk = own;
  let el;
  try { el = draw(); } finally { walk = null; }
  bindTab(cx);
  // With an id, always the same one: without it Herdr names an element by how many come before it,
  // and with one row more all that is under it would be new. A click under way would be lost.
  const root = div().id("controls").size_full().child(el)
    // Hears each press in the window, before anything can stop it. A field knows by it that it was clicked.
    .child(div().absolute().size(0).on_mouse_down_out(() => { pressed = Date.now(); }));
  // The ring is a part of the drawing. When the keyboard leaves the control by a press, a key or a
  // dialog, nothing may draw the view again: this looks for it while a ring shows, and draws once.
  if (own.ring && !own.watched) {
    own.watched = true;
    const look = (cx) => {
      if (own.handle.is_focused()) return cx.timer.after(200, look);
      own.watched = false;
      cx.notify();
    };
    cx.spawn(async (cx) => { await cx.sleep(0); cx.timer.after(200, look); });
  }
  // The list of a dropdown button closed: its Popover gives the keyboard back after this drawing.
  if (listed && !own.list) cx.spawn(async (cx) => { await cx.sleep(0); cx.notify(); });
  // The control or the list of listStop() that has the keyboard is not drawn any more: the view holds
  // it, then gives it to `home`. With nobody to hold it, Herdr would give it to a terminal. A dialog
  // that took it keeps it.
  const lists = own.lists ??= new Set();
  for (const s of own.stops) if (s.is_focused) lists.add(s);
  const lost = () => (own.handle?.is_focused() && !own.stops.has(own.at) ? own.handle : [...lists].find((s) => !own.stops.has(s) && s.is_focused()));
  const held = lost();
  if (held) {
    root.track_focus(held);
    cx.spawn(async (cx) => {
      await cx.sleep(0);
      if (!lost()) return;
      home.focus();
      if (!lost()) cx.notify();
    });
  }
  if (strayed(own)) return root;
  const step = (by) => (_e, cx) => {
    const on = standing(own);
    if (on >= 0) return go(own, on + by, cx);
    // Something has the keyboard that is no stop: to the first or the last one. It may be a field that
    // Herdr's Tab came to just now, which is known a moment later.
    cx.spawn(async (cx) => {
      await cx.sleep(50);
      const on = standing(own);
      if (!strayed(own)) go(own, on >= 0 ? on + by : by > 0 ? 0 : -1, cx);
    });
  };
  return root.key_context("Controls").on_action("controls.tab", step(1)).on_action("controls.shift-tab", step(-1));
}

// The stops of a view: the id of a control, the state of a field, the focus handle of a list. The place of the
// one that has the keyboard, or -1. Then the step to another place, around both ends.
const stopsOf = (own) => [...own.stops, own.home];
const standing = (own) => stopsOf(own).findIndex((s) => (typeof s === "string" ? s === own.at && own.handle?.is_focused() : s.is_focused ? s.is_focused() : fields.get(s)?.on));
function go(own, place, cx) {
  const stops = stopsOf(own), next = stops.at(place % stops.length);
  if (typeof next === "string") own.at = next;
  (typeof next === "string" ? (own.handle ??= cx.focus_handle()) : next).focus();
  cx.notify();
}

// Whether Tab is Herdr's here: in a field that it came to from elsewhere, and in one that untabbed() drew.
const strayed = (own) => [...own.stops].some((s) => fields.get(s)?.on === false) || [...own.passed].some((s) => !own.stops.has(s) && fields.get(s)?.on !== undefined);

// Whether something in a view that tabbed() drew last has the keyboard: a control that Tab reached, a
// field, also one that untabbed() drew, a list of listStop(), or `home`. What the mod draws and focuses by
// itself, such as the text of an editor, it has to add.
export function viewHasKeyboard(view) {
  const own = walks.get(view);
  return Boolean(own) && (Boolean(own.handle?.is_focused()) || Boolean(own.home.is_focused?.()) || [...own.stops, ...own.passed].some((s) => holds(fields.get(s)) || Boolean(s.is_focused?.())));
}

// One more list with keys of its own, beside the one that is `home`: Tab stops at it, in the order it is
// drawn in. `handle` is a focus handle of the mod. Inside the draw() of tabbed(), on the element around
// the list: `.track_focus(C.listStop(this.files)).on_key_down(…)`.
export function listStop(handle) {
  walk?.stops.add(handle);
  return handle;
}

// The keys of tabbed(). Herdr drops them when keys.json is saved. They are bound again when keys()
// says something else: read once a second at most, since it is slow, and not in render(), which may
// not bind. A save that changes nothing keys() shows drops them until the mod is loaded again.
function bindTab(cx) {
  if (Date.now() < look || checking()) return;
  look = Date.now() + 1000;
  cx.spawn(async (cx) => {
    await cx.sleep(bound === null ? 0 : 1000);
    const all = JSON.stringify(keys());
    if (all === bound) return;
    bound = all;
    cx.bind_keys(["tab", "shift-tab"].map((key) => ({ keystroke: key, action: `controls.${key}`, context: "Controls" })));
  });
}

// Inside the draw() of tabbed(): Tab passes the controls and the fields that `draw` draws. They keep
// everything else. `side === this.cur ? this.sideView(side) : C.untabbed(() => this.sideView(side))`.
export function untabbed(draw) {
  const around = walk;
  if (around) walk = { stops: around.passed };
  try { return draw(); } finally { walk = around; }
}

const does = (action) => (e, cx) => {
  action(cx, e);
  cx.notify();
};

// A control with no look, for what is not in the set, such as a tab or a chip. The caller adds the
// size, the colors and the children. `o.name` is needed, `o.role` is "button" unless given, and
// `o.hover` is the style under the pointer. The border takes 1 px on each side.
export function control(t, id, action, o = {}) {
  const el = keyed(Button, id, o, action && does(action), { label: o.name ?? spoken(o.tip), role: o.role, ring: t.accent }).flex_none().line_height(1.618);
  if (o.tip) el.tooltip(o.tip);
  if (ready(o) && o.hover) el.hover(o.hover);
  return el;
}

const lit = (t, o) => (s) => s.bg(o.on ? t.selected : t.hover).text_color(t.foreground);
const words = (label, o) => o.name ?? (typeof label === "string" ? label.replace(/ ↗$/, "") : spoken(o.tip));
const switched = (name, o) => name + (o.on ? ", on" : "");

// ---- buttons

// `o.kind`: "primary", "red" (only for what cannot be undone), or none for a secondary button.
// `o.place`: "dialog" (a small dialog), "window" (a large window) or "panel" (a side panel, a
// pane, the sidebar).
// Its hover is an opacity. In a view with such a style, Herdr 0.1.21 draws the whole view again for
// each step of a spinner: keep these out of a list where spinners stay, such as the agents.
const BUTTON = {
  dialog: { h: 32, px: 14, r: 8, text: 12.5 },
  window: { h: 28, px: 11, r: 7, text: 12.5 },
  panel: { h: 24, px: 10, r: 6, text: 12 },
};
export function button(t, id, label, action, o = {}) {
  const z = BUTTON[o.place ?? "dialog"];
  // A disabled primary button has the colors of a secondary one: t.solid is so light on a dark theme
  // that it stands out also when it is dimmed.
  const [paint, ink, line] =
    o.kind === "primary" && !o.off ? [t.solid, t.solid_foreground, NONE] : o.kind === "red" ? [t.ansi1, t.background, NONE] : [t.raised, t.foreground, t.input];
  const el = control(t, id, action, { ...o, name: words(label, o), hover: (s) => s.opacity(0.88) });
  el.h(z.h).px(z.px).gap(6).rounded(z.r).bg(paint).border_color(line).text_color(ink).text_size(z.text).font_medium();
  return fill(el, label, o);
}

// A quiet button of a toolbar: words, or an icon and words.
export function tool(t, id, label, action, o = {}) {
  const el = control(t, id, action, { ...o, name: switched(words(label, o), o), hover: lit(t, o) });
  el.h(24).min_w(24).px(6).gap(5).rounded(6).text_size(12).text_color(o.on ? t.foreground : t.muted);
  if (o.on) el.bg(t.selected);
  return fill(el, label, o);
}

// A button that is only an icon. `tip` says what it does, and has its key when one is bound.
// `o.place`: none for a panel, a pane, a dialog or a large window, "row" (a row of a list, a
// machine header), "sidebar" (outside its rows), "status" (the status row), or "close" (the X of
// a large window). In a row of the sidebar, add `.text_color(t.dim)`.
const ICON = {
  panel: { box: 24, r: 6, icon: 14 },
  row: { box: 20, r: 6, icon: 12 },
  sidebar: { box: 26, r: 7, icon: 15 },
  status: { box: 22, r: 5, icon: 14 },
  close: { box: 26, r: 7, icon: 14 },
};
export function icon(t, id, path, tip, action, o = {}) {
  const place = o.place ?? "panel", z = ICON[place];
  const el = control(t, id, action, { ...o, tip, name: switched(o.name ?? spoken(tip), o), hover: lit(t, o) });
  el.size(z.box).rounded(z.r).text_color(o.on ? t.foreground : place === "sidebar" ? t.dim : t.muted);
  if (o.on) el.bg(t.selected);
  return el.child(mark({ ...o, icon: path }, z.icon));
}

// Words of a text that can be clicked. A link that leaves Herdr ends with " ↗".
export function link(t, id, label, action, o = {}) {
  return control(t, id, action, { role: "link", ...o, name: words(label, o), hover: (s) => s.underline() })
    .min_h(20).m(-1).rounded(4).text_color(t.accent).child(label);
}

// ---- fields

// Whether a field has the keyboard, also while Herdr's window is not the active one. Its frame is
// not what the keyboard is on, so a focus() style on it never shows. The first time a field is
// drawn, this starts to listen to its state, which then draws the view again. For a field of the
// mod's own too, such as the commit message: call it where the field is drawn, and it is a stop of
// tabbed(). Nothing more is needed for a click in it.
//
// `fields` holds what is known of each. `on` while it has the keyboard: true when the mod asked for
// it (state.focus()) or a button was pressed just before, or when it is drawn for the first time,
// else false: then it came by Herdr's Tab (see tabbed()).
//
// Another app that comes to the front takes the keyboard too, and gives it back. Herdr says up to
// half a second late whether its window is active. So `away` holds what `on` was at each "blur",
// and is kept only if the window turns out not to be active (`sure`). When it is active again and
// the field does not get the keyboard, that went elsewhere meanwhile, and `away` is forgotten.
const fields = new WeakMap(), ASKED_MS = 200, SWITCH_MS = 600;
let count = 0;
function away(f) {
  const a = f.away, active = window()?.active;
  if (a && active === false) a.sure = true;
  if (a?.sure && active) a.back ??= Date.now();
  if (a?.back && (!active || Date.now() - a.back > ASKED_MS)) f.away = undefined;
  return f.away?.sure ? f.away.on : undefined;
}
const holds = (f) => Boolean(f) && (f.on !== undefined || (away(f) !== undefined && window()?.active === false));
export function hasKeyboard(state) {
  let f = fields.get(state);
  if (!f) {
    fields.set(state, f = { id: `field-${++count}`, asked: Date.now() });
    const focus = state.focus;
    state.focus = () => { f.asked = Date.now(); focus(); };
    state.on("focus", (_e, cx) => {
      f.on = Date.now() - Math.max(f.asked, pressed) < ASKED_MS || away(f) === true;
      f.away = undefined;
      cx.notify();
    });
    state.on("blur", (_e, cx) => {
      const a = f.away = { on: f.on };
      f.on = undefined;
      cx.timer.after(SWITCH_MS, () => { if (f.away === a && away(f) === undefined && !a.sure) f.away = undefined; });
      cx.notify();
    });
  }
  walk?.stops.add(state);
  return holds(f);
}

// The frame around the text of a field. As wide as there is room, unless the caller says more. A
// click beside the text puts the keyboard in it too: on the click, since after the press it goes to
// what is around the field. A TextareaState has several lines. With set_auto_grow() on the state,
// Tab goes on from it. With a height on the frame, it keeps Tab for itself. Herdr 0.1.21 has no
// label for a field.
function frame(t, state, z, line) {
  const el = h_flex().id(fields.get(state)?.id ?? "field").w_full().min_w(0).min_h(z.h).px(z.px).gap(6).rounded(z.r).border_1().border_color(line).cursor_text()
    .on_click(() => state.focus());
  const text = (input) => input.flex_1().min_w(0).text_size(z.text).text_color(t.foreground);
  if (typeof state.set_auto_grow !== "function") return { el: el.h(z.h).items_center(), text: text(Input.new(state)) };
  return { el: el.py(6).items_start(), text: text(Textarea.new(state)).h_full() };
}

// `o.place`: "dialog" (a small dialog that asks for one name), "form" (every other field of a
// dialog or a large window) or "panel" (a side panel or a pane). `o.error`: its text is wrong.
const FIELD = {
  dialog: { h: 36, px: 10, r: 9, text: 12.8 },
  form: { h: 30, px: 9, r: 7, text: 13 },
  panel: { h: 26, px: 8, r: 6, text: 12.5 },
};
export function field(t, state, o = {}) {
  const on = hasKeyboard(state);
  const { el, text } = frame(t, state, FIELD[o.place ?? "form"], o.error ? t.blocked : on ? t.accent : t.input);
  return el.bg(t.background).child(text);
}

// The field that filters the whole list of a side panel. `o.clear(cx)`: an X while it has text.
export function filter(t, state, o = {}) {
  const on = hasKeyboard(state);
  const { el, text } = frame(t, state, { h: 28, px: 8, r: 8, text: 12 }, on ? t.accent : t.border);
  el.child(glyph(chrome("search"), 13).text_color(t.dim)).child(text);
  if (o.clear && state.value()) el.pr(3).child(icon(t, "filter-clear", chrome("x"), "Clear the filter", o.clear, { place: "row" }));
  return el;
}

// The search field of a picker. Without a title row, its "Esc" goes in here: `.child(esc(…))`.
export function picker(t, state) {
  const { el, text } = frame(t, state, { h: 36, px: 10, r: 9, text: 12.8 }, t.accent);
  return el.flex_none().gap(8).bg(t.background).child(glyph(chrome("search"), 15).text_color(t.dim)).child(text);
}

// ---- choices

// A button that shows the current choice and opens a list, a menu or a picker. `o.open`: that is
// open now. It gets narrower when there is no room, and the words are cut. As the trigger() of a
// Popover it has no `action` (null): the Popover takes the press, Enter and Space.
export function dropdown(t, id, label, action, o = {}) {
  const el = control(t, id, action, { ...o, name: words(label, o), hover: lit(t, { on: o.open }) });
  el.h(24).px(7).gap(5).min_w(0).flex_shrink(1).rounded(6).text_size(11.5).text_color(t.foreground).bg(o.open ? t.selected : t.raised);
  return fill(el, div().min_w(0).truncate().child(label), o).child(glyph(chrome("chevron-down"), 11).text_color(t.dim));
}

// The list a dropdown button opens. `items`: [value, label]. `o.at`: the value of the row the
// arrow keys are on. The keys are the caller's: Up, Down and Enter on the element that has the
// keyboard, which this can be (track_focus()). Tab does nothing in it: it would leave the list open
// behind it. A screen reader hears no names in it, since a row is an h_flex (see keyed()).
export function choices(t, id, items, current, pick, o = {}) {
  return v_flex().id(id).role("list_box").p(4).rounded(8).border_1().border_color(t.border).bg(t.popover).shadow_md().text_size(12)
    .on_action("controls.tab", () => {}).on_action("controls.shift-tab", () => {})
    .children(items.map(([value, label]) => {
      const chosen = value === current;
      const row = h_flex().id(`${id}-${value}`).role("list_box_option").aria_selected(chosen).flex_none().px(10).py(6).gap(12)
        .items_center().justify_between().rounded(6).text_color(chosen ? t.foreground : t.muted).cursor_pointer()
        .hover((s) => s.bg(t.hover)).on_click(does((cx) => pick(value, cx))).child(div().min_w(0).truncate().child(label));
      if (value === o.at) row.bg(t.selected).aria_active_descendant();
      return chosen ? row.child(glyph(chrome("check"), 12).text_color(t.accent)) : row;
    }));
}

// One of a few, side by side in one box. `items`: [value, label, { icon, tip, name }], the last
// one optional. `o.place`: "panel" in a side panel or a pane, else a dialog's. `o.again`: the chosen
// one can be picked again. A Radio does nothing then, so each is a Checkbox with that role.
export function segmented(t, id, items, current, pick, o = {}) {
  const small = o.place === "panel";
  const box = h_flex().id(id).flex_none().p(2).gap(2).rounded(8).bg(small ? t.raised : t.background);
  if (!small) box.border_1().border_color(t.border);
  return box.children(items.map(([value, label, more = {}]) => {
    const chosen = value === current;
    const el = keyed(o.again ? Checkbox : Radio, `${id}-${value}`, { press: o.press, still: o.still || (chosen && !o.again) },
      (_e, cx) => { pick(value, cx); cx.notify(); },
      { label: words(label, more), role: o.again ? "radio_button" : undefined, checked: chosen, ring: t.accent })
      .flex_none().rounded(6).text_size(small ? 11.5 : 13).text_color(chosen ? t.foreground : t.muted);
    if (chosen) el.bg(small ? t.selected : t.raised);
    else if (!o.still) el.hover((s) => s.text_color(t.foreground));
    if (chosen && !small) el.border_color(t.border);
    const inner = h_flex().id("item").items_center().justify_center().gap(5);
    if (small) inner.h(20).px(8); else inner.px(12).py(4);
    if (more.tip) inner.tooltip(more.tip);
    return el.child(fill(inner, label, more));
  }));
}

// A switch. `label` says what it switches; it is not drawn. `action(cx, on)` gets the new state.
export function toggle(t, id, label, on, action, o = {}) {
  const el = keyed(Checkbox, id, o, (_e, cx) => { action(cx, !on); cx.notify(); },
    { label: label + (on ? ", on" : ", off"), role: "switch", checked: on, ring: t.foreground })
    .flex_none().w(36).h(20).rounded(10).bg(on ? t.accent : t.input);
  const track = h_flex().id("track").size_full().p(1).items_center();
  if (on) track.justify_end();
  if (o.tip) track.tooltip(o.tip);
  return el.child(track.child(div().size(16).flex_none().rounded(8).bg(on ? t.accent_foreground : t.foreground)));
}

// A checkbox and its label, which can be clicked too. With no words ("") it needs `o.name`.
// The square starts 5 px in, for the hover color around it. `action(cx, checked)` gets the new state.
// The words are cut when there is no room: add `.min_w(0)`.
export function checkbox(t, id, label, checked, action, o = {}) {
  const el = keyed(Checkbox, id, o, (_e, cx) => { action(cx, !checked); cx.notify(); }, { label: words(label, o), checked, ring: t.foreground })
    .flex().items_center().justify_start().h(24).rounded(5);
  if (ready(o)) el.hover((s) => s.bg(t.hover));
  const square = h_flex().size(16).flex_none().items_center().justify_center().rounded(4).border_1().border_color(checked ? NONE : t.input);
  if (checked) square.bg(t.accent).text_color(t.accent_foreground).child(glyph(chrome("check"), 12));
  const inner = h_flex().id("box").h_full().min_w(0).px(4).gap(8).items_center().child(square);
  if (o.tip) inner.tooltip(o.tip);
  return el.child(label ? inner.child(div().min_w(0).truncate().child(label)) : inner);
}

// ---- around the controls

// What is folded or open. Files and Search draw their own, which are 12 px.
export const chevron = (t, open) => glyph(chrome(open ? "chevron-down" : "chevron-right"), 11).text_color(t.dim);

// The "Esc" at the top right of a small dialog or a picker, which closes it.
export const esc = (t, action) =>
  control(t, "esc", action, { name: "Close", hover: (s) => s.bg(t.hover).text_color(t.foreground) })
    .px(5).py(1).rounded(5).text_size(11).text_color(t.dim).child("Esc");

export const badge = (t, count) =>
  div().flex_none().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(String(count));

// Keep repository identity visible when the second row changes (filters, Back, branch tools).
export function panelHeader(t, id, title, repo, pick, refresh, busy) {
  return h_flex().id(id + "-head").flex_none().h(34).pl(14).pr(8).gap(4).items_center()
    .child(div().flex_none().font_medium().child(title))
    .child(div().flex_1())
    .when(Boolean(repo), el => el.child(pick
      ? dropdown(t, id + "-repo", repo, pick, { tip: repo + " — choose repository" })
      : div().flex_shrink(1).min_w(0).truncate().tooltip(repo).text_color(t.dim).child(repo)))
    .child(icon(t, id + "-refresh", "mods/git-panel/refresh.svg", "Refresh", refresh, { spin: !!busy, still: !!busy }));
}

// The heading of a section in a side panel or a pane: "STAGED 1". What the caller adds comes at
// the right end. `o.fold(cx)` with `o.open`: a click folds the section. `o.title`: a name that
// belongs to the label and keeps its letters, such as a Git remote's.
export function heading(t, id, label, count, o = {}) {
  const said = [label, o.title, count, o.open ? "open" : "folded"].filter((x) => x != null).join(", ");
  const el = o.fold ? control(t, id, o.fold, { ...o, name: said, hover: (s) => s.text_color(t.foreground) }).justify_start() : h_flex().id(id).items_center();
  el.w_full().h(26).flex_none().px(o.fold ? 7 : 8).gap(6).rounded(6).text_size(11).text_color(t.muted);
  if (o.fold) el.child(chevron(t, o.open));
  el.child(div().min_w(0).truncate().font_medium().child(o.sentence ? label : label.toUpperCase()));
  if (o.title) el.child(div().min_w(0).truncate().child(o.title));
  if (count != null) el.child(div().flex_none().text_color(t.dim).child(String(count)));
  return el.child(div().flex_1());
}

// The text in the place of a list: what is read ("Loading files…"), what there is none of ("No
// files"), or that nothing matches. `error`: what failed, and what to do about it.
export const message = (t, text, error = false) => div().p(8).text_size(12).text_color(error ? t.ansi1 : t.dim).child(text);
