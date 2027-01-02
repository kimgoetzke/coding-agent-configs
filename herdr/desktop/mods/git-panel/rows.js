// A list that takes the arrow keys, Enter and the keys of its rows: the Refs view, and the files of the
// lower half. It knows which row the keyboard is on, by the row's ID, so a list that is read again keeps it there.
//
// Each draw of the list calls begin() with the IDs of all its rows, lit() to know which row to mark,
// add() for each row in the same order, and end(). `handle` is the focus handle that has the keyboard
// for the list, and `scroll` the ScrollHandle of the element the rows are in.
//
// Nothing here touches the app, so it runs under `node` (rows.test.mjs).

export class Rows {
  constructor(handle, scroll) {
    Object.assign(this, { handle, scroll, name: null, at: null, last: null, rows: [], marked: [], keys: false, moved: false, back: false, had: false, draw: -1 });
  }

  // `name` tells one list from another that is drawn in the same place, such as the files of another
  // commit: the keyboard starts anew in it. `marked`: the rows that are marked while the keyboard is
  // elsewhere. The keyboard comes back to one of those. `back`: it only comes back after a menu or a
  // dialog, and so to the row it was on, while the same rows are marked as then.
  begin(name, ids, marked, back = false) {
    const keys = this.keys = this.handle.is_focused();
    this.moved = name !== this.name;
    if (this.moved) { this.name = name; this.at = null; }
    this.marked = marked.filter((id) => ids.includes(id));
    let i = this.at ? ids.indexOf(this.at.id) : -1;
    const last = this.last, same = last && last.marked === JSON.stringify(this.marked) ? ids.indexOf(last.id) : -1;
    this.back = back && keys && !this.had && !this.moved && same >= 0;
    if (this.back) i = same;
    else if (this.marked.length && (!keys || !this.at) && !this.marked.includes(this.at?.id)) i = ids.indexOf(this.marked[0]);
    // The row is gone: the one in its place.
    if (i < 0) i = Math.min(this.at?.i ?? 0, ids.length - 1);
    this.at = i < 0 ? null : { id: ids[i], i };
    this.rows = [];
  }

  // Whether a row is marked now.
  lit(id) { return this.keys ? id === this.at?.id : this.marked.includes(id); }

  // The next row: { id, child, click, acts?, fold?, open?, head? }. `child` is its place among the
  // children of the element that scrolls, and `click(cx)` what a click does. `acts` is what more keys do
  // on it, { m: (cx) => … }. A heading has `open` and, when it can be folded now, `fold(cx)`. A row under
  // a heading has `head`, the heading's place among the rows.
  // Answers the click for the row's element: the keys go on from the row that was clicked.
  add(row) {
    const i = this.rows.push(row) - 1;
    return (cx) => { this.at = { id: row.id, i }; (row.fold ?? row.click)?.(cx); };
  }

  // After the last row. `draw`: the number of this draw of the panel. `pressed`: a button of the mouse
  // went down just now. A press is on the row it means, so nothing may scroll under it. When the
  // keyboard came by a key, its row is brought in sight. When it only came back, the list may have been
  // scrolled since, and stays where it is.
  end(draw, pressed) {
    const fresh = this.draw !== draw - 1;
    this.draw = draw;
    // Not drawn the last time: it starts at its top.
    if (fresh) this.scroll.scroll_to_item(0);
    if (this.keys && (fresh || this.moved || (!this.had && !this.back)) && !pressed) this.go(this.at?.i ?? 0);
    this.had = this.keys;
    if (this.keys) this.last = this.at && { id: this.at.id, marked: JSON.stringify(this.marked) };
  }

  go(i) {
    const to = Math.max(0, Math.min(this.rows.length - 1, i)), row = this.rows[to];
    if (!row) return;
    this.at = { id: row.id, i: to };
    this.scroll.scroll_to_item(row.child);
  }

  // A key for the list, with no modifier: true when it is one of the list's own. Left and Right are
  // only for a list with headings: they fold and unfold, and Left on a row goes to its heading.
  key(e, cx) {
    const i = this.at?.i, row = this.rows[i];
    if (!row) return false;
    const heading = row.open !== undefined;
    if (e.key === "up") this.go(i - 1);
    else if (e.key === "down") this.go(i + 1);
    // Once a press: held, it would fold and unfold.
    else if (e.key === "enter") { if (!e.is_held) (heading ? row.fold : row.click)?.(cx); }
    else if (e.key === "left" && heading) { if (row.open) row.fold?.(cx); }
    else if (e.key === "right" && heading) { if (!row.open) row.fold?.(cx); }
    else if (e.key === "left" && row.head !== undefined) this.go(row.head);
    // Once a press too, and on a row in sight: the wheel may have taken it out.
    else if (row.acts?.[e.key]) { this.go(i); if (!e.is_held) row.acts[e.key](cx); }
    else return false;
    return true;
  }
}
