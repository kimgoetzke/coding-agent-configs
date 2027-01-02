// Herdr isolates mod imports. Ship this module unchanged in git-panel and git-diff.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { shared, setShared } from "herdr";
import * as C from "./controls.js";

const TREE_KEY = "git.file-tree";

// Only the view mode is global. Folds belong to one list, checkout and revision.
export class FileTree {
  folded = new Set();

  get enabled() { return shared(TREE_KEY) === true; }

  button(t, mod, press) {
    const on = this.enabled;
    return C.icon(t, "git-file-tree", `mods/${mod}/file-tree.svg`,
      on ? "Show flat file list" : "Show folder tree",
      () => setShared(TREE_KEY, !on), { on, press });
  }

  begin(scope, shown) {
    const key = JSON.stringify(scope);
    if (this.scope !== key) {
      this.scope = key;
      this.folded.clear();
    }
    // Reveal a newly selected file, but let the user fold it away afterwards.
    if (shown && shown !== this.shown) {
      for (const id of this.folded) if (shown.startsWith(id)) this.folded.delete(id);
    }
    this.shown = shown;
  }

  // The diff's next/previous and mark-viewed actions follow tree order, even
  // through closed folders. A refresh supplies new file arrays.
  ordered = new WeakMap();

  order(files, limit) {
    if (limit < 2 || !this.enabled) return files;
    const cached = this.ordered.get(files);
    if (cached?.limit === limit) return cached.order;
    const rows = this.rows("", files.slice(0, limit), true);
    const order = rows.filter(r => r.file).map(r => r.file).concat(files.slice(limit));
    this.ordered.set(files, { limit, order });
    return order;
  }

  // Keep original indices for the file controls. Folder IDs end in a slash,
  // which cannot be the last character of a Git file name.
  rows(group, files, expandAll = false) {
    if (!this.enabled) return files.map((file, index) => ({ file, index }));
    const dir = () => ({ dirs: new Map(), files: [] });
    const root = dir();
    files.forEach((file, index) => {
      let node = root;
      const parts = file.path.split("/");
      parts.pop();
      for (const name of parts) {
        if (!node.dirs.has(name)) node.dirs.set(name, dir());
        node = node.dirs.get(name);
      }
      node.files.push({ file, index });
    });

    const rows = [];
    const visit = (node, prefix, depth, head) => {
      for (let [name, child] of node.dirs) {
        while (!child.files.length && child.dirs.size === 1) {
          const [next, only] = child.dirs.entries().next().value;
          name += "/" + next;
          child = only;
        }
        const path = prefix + name + "/", id = group + ":" + path;
        const open = expandAll || !this.folded.has(id);
        const fold = () => { if (open) this.folded.add(id); else this.folded.delete(id); };
        const at = rows.push({ id, name, path, depth, head, open, fold }) - 1;
        if (open) visit(child, path, depth + 1, at);
      }
      for (const f of node.files) rows.push({ ...f, depth, head });
    };
    visit(root, "", 0);
    return rows;
  }

  indent(depth) { return 8 + Math.min(depth, 6) * 12; }

  folder(t, row, click = row.fold, selected = false) {
    // The whole row owns the highlight. Only the label folds the folder,
    // so Git Panel can append an independently clickable stage button.
    const label = h_flex().id("git-dir-" + row.id).h_full().flex_1().min_w(0)
      .pl(this.indent(row.depth)).pr(8).gap(5).items_center().cursor_pointer().tooltip(row.path)
      .on_click((_e, cx) => { click(cx); cx.notify(); })
      .child(C.chevron(t, row.open))
      .child(svg("mods/workspace-chrome/folder.svg").size(13).flex_none().text_color(t.muted))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(row.name));
    return h_flex().id("git-folder-" + row.id).h(25).flex_none().items_center().rounded(7)
      .when(selected, e => e.bg(t.selected)).hover(s => s.bg(t.hover))
      .child(label);
  }
}
