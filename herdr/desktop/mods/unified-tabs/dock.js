import { appHome, panes, readTextFile, shared, spaces, writeTextFile } from "herdr";
import { findNode } from "./sidebar.js";

// A second view of a live terminal. Its original tab, pane and process stay put.
export function dockSource(space, owner, tab) {
  if (!tab || tab === owner || shared("layout") !== "custom") return null;
  const current = spaces().find(s => s.active && s.id === space);
  if (!current?.tabs.some(t => t.active && t.id === owner) || !current.tabs.some(t => t.id === tab)) return null;
  const all = panes(), source = all.filter(p => p.tab === tab);
  if (source.length !== 1 || !source[0].terminal || !all.some(p => p.tab === owner && p.terminal)) return null;
  return { space, owner, tab, terminal: source[0].terminal };
}

// The top bar spans the work area, excluding the left sidebar. Its window
// mouse events use pixels, whereas the panel and margins use layout units.
export function dockTarget(e, height, zoom, panel, margin = 0, occupied = false) {
  if (!e.local_position || !e.bounds) return null;
  const { x, y } = e.local_position, bar = e.bounds;
  const right = bar.width - (panel + 8) * zoom, bottom = height - bar.y - 8 * zoom;
  if (x < margin * zoom || x > right || y < bar.height || y > bottom) return null;

  // The overlay starts at the window origin and draws in layout units.
  const left = bar.x / zoom + margin, top = (bar.y + bar.height) / zoom;
  const w = right / zoom - margin, h = (bottom - bar.height) / zoom;
  if (occupied) return { edge: "blocked", box: { left, top, width: w, height: h } };

  const dx = right - x, dy = bottom - y;
  // Leave the middle clear even when the workspace is short or narrow.
  const depth = Math.min(324, (dx <= dy ? w : h) * 0.3);
  if (Math.min(dx, dy) > depth * zoom) return null;
  if (dx <= dy && w >= 520)
    return { edge: "right", box: { left: left + w / 2, top, width: w / 2, height: h } };
  if (dy < dx && h >= 320)
    return { edge: "down", box: { left, top: top + h / 2, width: w, height: h / 2 } };
  return null;
}

function pair(main, { space, owner, tab, terminal }, direction) {
  const dock = { space, owner, tab, terminal };
  // Only the temporary wrappers take the divider's saved sizes.
  return {
    id: "ut-pair", type: direction === "right" ? "row" : "column", resizable: true,
    divider: { width: 2, color: "border", hover: "accent" },
    children: [
      { id: "ut-original", type: "column", size: { weight: 1 }, children: [main] },
      { id: "ut-side", type: "column", size: { weight: 1 }, resizable: false, children: [
        { id: "ut-header", type: "block", size: { px: 32 }, content: { mod: "unified-tabs", props: { dock } } },
        { id: "ut-terminal", type: "block", content: { terminal: dock.terminal } },
      ] },
    ],
  };
}

// layout.set would bake the user's saved clicks into custom.json. Instead
// wrap only the original main block, with an atomic, conditional file write.
export async function changeDock(spec, direction) {
  const path = appHome() + "/layouts/custom.json";
  const before = await readTextFile(path);
  if (!before || shared("layout") !== "custom") throw Error("Custom layout is not active");
  const root = JSON.parse(before);
  const sheet = findNode(root, "sheet");
  if (sheet?.type !== "row" || !Array.isArray(sheet.children)) throw Error("Expected the custom workspace");
  const children = sheet.children;
  const index = children.findIndex(c => c.id === (direction ? "main" : "ut-pair"));
  const current = children[index];
  const main = direction ? current : current?.children?.[0]?.children?.[0];
  if (main?.id !== "main" || main.content?.tab !== "active") throw Error("Workspace changed");
  const encode = value => JSON.stringify(value, null, 2) + (before.endsWith("\n") ? "\n" : "");
  if (direction) {
    if (encode(root) !== before) throw Error("Cannot guarantee an exact layout restore");
    const reserved = ["ut-pair", "ut-original", "ut-side", "ut-header", "ut-terminal"];
    if (!["right", "down"].includes(direction) || reserved.some(id => findNode(root, id))) throw Error("Unexpected split");
    const source = dockSource(spec.space, spec.owner, spec.tab);
    if (!source || source.terminal !== spec.terminal) throw Error("The dragged terminal changed");
    children[index] = pair(main, source, direction);
  } else {
    const expected = pair(main, spec, current.type === "row" ? "right" : "down");
    if (JSON.stringify(current) !== JSON.stringify(expected)) throw Error("Split edited externally; refusing to remove it");
    children[index] = main;
  }
  await writeTextFile(path, encode(root), before);
}
