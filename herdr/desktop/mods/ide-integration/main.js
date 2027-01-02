import { View, div } from "gpui-kit";
import { Button, Input, InputState, Textarea, TextareaState, h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, exec, notify, openOverlay, pickFiles, props, run, settings, shared, setShared, theme, window } from "herdr";
import { discover, launch, validExecutable } from "./ide.js";

// The first enabled entry is the default. A request names an entry, never a command.
const KEY = "ide-integration.v1";
function configured() {
  const entries = shared(KEY);
  return Array.isArray(entries) ? entries.filter(e => typeof e?.name === "string" && e.name.trim()
    && typeof e.executable === "string" && e.executable.trim()
    && Array.isArray(e.args) && e.args.every(a => typeof a === "string")) : [];
}

function button(t, id, label, action, primary = false) {
  return Button.new(id).accessibility_label(label).tab_stop(true).h(29).px(9).rounded(6)
    .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
    .text_color(primary ? t.solid_foreground : t.foreground).text_size(12).cursor_pointer()
    .focus(s => s.border_color(t.accent)).hover(s => s.opacity(0.82))
    .on_click((_e, cx) => { action(cx); cx.notify(); }).child(label);
}

const caption = (t, text) => div().text_size(11.5).text_color(t.muted).child(text);

export default class Integration extends View {
  init(_given, cx) {
    this.request = props() ?? {};
    this.platform = settings()?.wsl ? "linux" : window()?.platform;
    this.editors = configured();
    this.error = "";
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (this.request.target) {
      this.at = 0;
      if (this.request.editor && !checking()) this.open(this.request.editor, cx);
    } else if (!checking()) this.scan(cx);
  }

  dismiss() {
    closeOverlay(this.request.overlay);
  }

  open(name, cx) {
    if (this.opening) return;
    this.opening = name;
    const editor = this.editors.find(e => e.enabled && e.name === name);
    cx.spawn(async () => {
      try {
        if (!editor) throw new Error("Check your IDE settings.");
        await launch(exec, this.platform, editor, this.request.target);
      } catch (e) {
        notify({ title: `Cannot open ${name}`, level: "error", body: String(e.message ?? e) });
      }
      this.dismiss();
    });
  }

  // A space menu keeps the shipped menu's actions. A terminal menu only lists IDEs.
  menu(t) {
    const { space, checkout } = this.request;
    const items = this.editors.filter(e => e.enabled).map(e => [`Open in ${e.name}`, cx => this.open(e.name, cx)]);
    if (space) {
      const command = name => () => { this.dismiss(); run(name, { id: space }); };
      const worktree = action => () => {
        this.dismiss();
        openOverlay({ mod: "worktree", kind: "dialog", width: action === "open" ? 560 : 440,
          height: action === "open" ? 480 : 260, props: { space, action } });
      };
      items.push(["Rename", command("space.rename")]);
      if (checkout) items.push(["New worktree", worktree("new")], ["Open worktree", worktree("open")]);
      if (checkout === "linked") items.push(["Remove worktree", worktree("remove")]);
      items.push(["Close", command("space.close")]);
    }
    const choose = (i, cx) => { items[i]?.[1](cx); cx.notify(); };
    return v_flex().id("ide-menu").p(5).max_h(340).overflow_y_scrollbar().bg(t.popover)
      .track_focus(this.handle).on_key_down((e, cx) => {
        if (e.key === "escape") this.dismiss();
        else if (e.key === "enter") choose(this.at, cx);
        else if (e.key === "up" || e.key === "down") this.at = (this.at + (e.key === "up" ? -1 : 1) + items.length) % items.length;
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(items.map(([label], i) => h_flex().id(`ide-${i}`).h(29).px(9).flex_none().items_center()
        .rounded(5).text_size(12.5).text_color(t.foreground).cursor_pointer()
        .when(i === this.at, el => el.bg(t.selected))
        .on_hover((on, cx) => { if (on) { this.at = i; cx.notify(); } })
        .on_click((_e, cx) => choose(i, cx)).child(div().min_w(0).truncate().child(label))));
  }

  scan(cx) {
    if (this.scanning) return;
    this.scanning = true;
    this.error = "";
    cx.spawn(async cx => {
      try {
        this.editors = await discover(exec, this.platform, this.editors);
      } catch (e) { this.error = `Detection failed: ${e.message}`; }
      this.scanning = false;
      cx.notify();
    });
  }

  edit(entry) {
    this.error = "";
    this.editing = entry ?? {};
    this.name = InputState.new({ value: entry?.name ?? "", placeholder: "IntelliJ IDEA" });
    this.exe = InputState.new({ value: entry?.executable ?? "", placeholder: "Command on PATH or absolute path" });
    this.args = TextareaState.new({ value: entry?.args.join("\n") ?? "", placeholder: "{project}" });
    this.name.focus();
  }

  apply() {
    const name = this.name.value().trim(), executable = this.exe.value().trim();
    if (!name || !executable) { this.error = "Enter a name and an executable."; return; }
    if (!validExecutable(this.platform, executable)) {
      this.error = "Choose a command on PATH or an absolute path.";
      return;
    }
    if (this.editors.some(e => e !== this.editing && e.name === name)) {
      this.error = "Choose a different name for each IDE.";
      return;
    }
    const args = this.args.value().split(/\r?\n/).filter(Boolean);
    const entry = { name, executable, args, enabled: this.editing.enabled ?? true };
    const i = this.editors.indexOf(this.editing);
    if (i < 0) this.editors.push(entry);
    else this.editors[i] = entry;
    this.editing = null;
    this.error = "";
  }

  browse(cx) {
    const field = this.exe;
    cx.spawn(async cx => {
      try {
        const files = await pickFiles({ prompt: "Choose executable" });
        if (files?.length && field === this.exe) field.set_value(files[0]);
      } catch (e) { this.error = e.message; }
      cx.notify();
    });
  }

  form(t) {
    const input = field => Input.new(field).flex_1().min_w(0).h(32).px(9).rounded(6)
      .border_1().border_color(t.input).bg(t.background).focus(s => s.border_color(t.accent));
    return v_flex().gap(7)
      .child(caption(t, "Name")).child(h_flex().child(input(this.name)))
      .child(caption(t, this.platform === "macos" ? "Executable or .app path" : "Executable"))
      .child(h_flex().gap(8).items_center().child(input(this.exe))
        .child(button(t, "browse", "Browse…", cx => this.browse(cx))))
      .child(caption(t, "Arguments · one per line, without quotes. The project folder goes last unless you use {project}."))
      .child(Textarea.new(this.args).h(72).p(8).rounded(6).border_1().border_color(t.input).bg(t.background))
      .child(h_flex().pt(8).gap(7)
        .when(this.editors.includes(this.editing), el => el.child(button(t, "remove", "Remove", () => {
          this.editors.splice(this.editors.indexOf(this.editing), 1);
          this.editing = null;
          this.error = "";
        })))
        .child(div().flex_1())
        .child(button(t, "back", "Cancel", () => { this.editing = null; this.error = ""; }))
        .child(button(t, "apply", "Apply", () => this.apply(), true)));
  }

  list(t) {
    const preferred = this.editors.find(e => e.enabled);
    return v_flex().gap(12)
      .child(caption(t, "Enable the IDEs you want in the sidebar and Git panel."))
      .child(v_flex().id("ide-list").max_h(324).min_h(0).overflow_y_scrollbar()
        .when(!this.editors.length, el => el.child(div().py(12).child(this.scanning ? "Checking installed IDEs…" : "No IDEs found. Add an executable below.")))
        .children(this.editors.map((entry, i) => h_flex().id(`entry-${i}`).h(54).flex_none().items_center()
          .border_b(1).border_color(t.border).gap(8)
          .child(button(t, `enable-${i}`, entry.enabled ? "On" : "Off", () => { entry.enabled = !entry.enabled; }, entry.enabled)
            .w(48).accessibility_label(`Enable ${entry.name}`))
          .child(v_flex().flex_1().min_w(0).gap(3)
            .child(div().font_medium().truncate().child(entry.name))
            .child(caption(t, entry.executable).truncate().tooltip(entry.executable)))
          .when(entry === preferred, el => el.child(caption(t, "Default").text_color(t.accent).px(8)))
          .when(entry.enabled && entry !== preferred, el => el.child(button(t, `default-${i}`, "Set default", () => {
            this.editors.splice(i, 1);
            this.editors.unshift(entry);
          })))
          .child(button(t, `edit-${i}`, "Edit", () => this.edit(entry))))))
      .child(h_flex().gap(7)
        .child(button(t, "add", "Add IDE", () => this.edit()))
        .child(button(t, "detect", this.scanning ? "Checking…" : "Detect IDEs", cx => this.scan(cx)))
        .child(div().flex_1())
        .child(button(t, "cancel", "Cancel", () => this.dismiss()))
        .child(button(t, "save", "Save", () => { setShared(KEY, this.editors); this.dismiss(); }, true)));
  }

  render() {
    const t = theme();
    if (this.opening) return div().p(10).text_size(12).text_color(t.muted).child(`Opening ${this.opening}…`);
    if (this.request.target) return this.menu(t);
    return v_flex().w_full().min_h(0).p(18).gap(12).bg(t.popover).text_color(t.foreground).text_size(13)
      .track_focus(this.handle)
      .child(div().font_semibold().text_size(16).child(this.editing ? "Configure IDE" : "IDE integrations"))
      .child(this.editing ? this.form(t) : this.list(t))
      .when(Boolean(this.error), el => el.child(div().text_color(t.ansi1).child(this.error)));
  }
}
