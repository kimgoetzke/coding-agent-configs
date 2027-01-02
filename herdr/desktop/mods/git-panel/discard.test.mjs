import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Modified for this fork: use the local Herdr test harness.
import { functionsFrom, view } from "./tests/mod-view.mjs";
import { READ, parseStatus } from "./git.js";

const source = name => new URL(`./${name}.js`, import.meta.url);
const fixture = (t) => {
  let root = realpathSync(mkdtempSync(join(tmpdir(), "git-panel-discard-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // Without Git's own variables. A hook in a linked worktree gets GIT_DIR, and with it these
  // commands would run against the checkout the tests are in, not the folder made for them.
  const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  const env = { ...own, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const exec = (command, args, { cwd }) => {
    const r = spawnSync(command, args, { cwd, env, encoding: "utf8" });
    if (r.error) throw r.error;
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const git = (...args) => {
    const r = exec("git", args, { cwd: root });
    assert.equal(r.code, 0, r.stderr);
    return r.stdout.trim();
  };
  const put = (path, contents) => writeFileSync(join(root, path), contents + "\n");
  git("init", "-b", "main");
  // The checkout as Git names it. On Windows that is not the path the folder was made under
  // (forward slashes, no short names), and the guard compares with Git's.
  root = git("rev-parse", "--show-toplevel");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  put(".gitignore", "ignored.txt\ntracked.txt/ignored-replacement");
  put("tracked.txt", "original");
  git("add", ".");
  git("commit", "-m", "Initial");
  const expect = { branch: "main", refs: [["HEAD", git("rev-parse", "HEAD")]] };
  // sh.js's `sh`, as the modules import it: here `sh` is on the PATH of the shell running the tests.
  const sh = (args, options) => exec("sh", args, options);
  const { guard, probe } = functionsFrom(source("git-guard"), { exec, sh }, ["guard", "probe"]);
  const { perform } = functionsFrom(source("ops"), { exec, sh, READ, parseStatus, guard, probe }, ["perform"]);
  return {
    root, git, put, perform,
    discard: includeUntracked => perform({ op: "discard-all", root, on: null, expect, includeUntracked }),
  };
};

test("folder stage and unstage are recursive, literal and leave siblings alone", async t => {
  const { root, git, put, perform } = fixture(t);
  const folder = "src [app]/";
  mkdirSync(join(root, folder, "nested"), { recursive: true });
  mkdirSync(join(root, "src a"));
  put(folder + "old", "original");
  git("add", ".");
  git("commit", "-m", "Base");
  rmSync(join(root, folder, "old"));
  put(folder + "nested/new", "new");
  put(folder + "ignored.txt", "ignored");
  put("src a/sibling", "outside");
  put("tracked.txt", "staged");
  git("add", "tracked.txt");
  const apply = op => perform({ op, root, paths: [folder], expect: { branch: "main" } });
  assert.equal((await apply("stage")).error, undefined);
  assert.equal(git("diff", "--cached", "--no-renames", "--name-only"), "src [app]/nested/new\nsrc [app]/old\ntracked.txt");
  put(folder + "nested/new", "newer");
  assert.equal((await apply("unstage")).error, undefined);
  assert.equal(git("diff", "--cached", "--name-only"), "tracked.txt");
  assert.equal(readFileSync(join(root, folder, "nested/new"), "utf8"), "newer\n");
});

test("a new conflict blocks both folder actions without blocking other folders", async t => {
  const { root, git, put, perform } = fixture(t);
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "src-other"));
  put("src/a", "base");
  git("add", ".");
  git("commit", "-m", "Base");
  put("src/a", "stashed");
  git("stash", "push");
  put("src/a", "committed");
  git("commit", "-am", "Conflict");
  assert.throws(() => git("stash", "apply"));
  const unmerged = git("ls-files", "--unmerged");
  assert.ok(unmerged);
  put("src/other", "not staged");
  put("src-other/file", "unrelated");
  for (const op of ["stage", "unstage"]) {
    const r = await perform({ op, root, paths: ["src/"] });
    assert.match(r.error, /conflict/);
    assert.equal(git("ls-files", "--unmerged"), unmerged);
    assert.equal(git("ls-files", "src/other"), "");
  }
  assert.equal((await perform({ op: "stage", root, paths: ["src-other/"] })).error, undefined);
  assert.equal(git("ls-files", "src-other/file"), "src-other/file");
});

test("Delete anyway needs a second confirmation and rechecks the original branch tip", async (t) => {
  const { root, git, perform } = fixture(t);
  const name = "feat/preview";
  git("switch", "-c", name);
  git("commit", "--allow-empty", "-m", "Unmerged work");
  const sha = git("rev-parse", "HEAD");
  git("switch", "main");
  const head = git("rev-parse", "HEAD");
  let overlay, requested, keydown, click, kind;
  const make = () => {
    const el = new Proxy({}, { get: (_, method) => (...args) => {
      if (method === "when" && args[0]) args[1](el);
      if (method === "on_key_down") keydown = args[0];
      return el;
    } });
    return el;
  };
  const cx = { focus_handle: () => ({ focus() {} }), stop_propagation() {}, notify() {} };
  const host = {
    div: make, h_flex: make, v_flex: make, svg: make, Checkbox: { new: make }, theme: () => ({}), props: () => overlay.props,
    openOverlay: data => { overlay = data; }, closeOverlay() { overlay = null; },
    ops: { perform, request: data => { requested = data; } }, forgeOf: () => ({}),
    C: { esc: make, button: (_t, id, _label, action, o) => {
      if (id === "yes") { click = e => action(cx, e); kind = o.kind; }
      return make();
    } },
  };
  const open = () => {
    const dialog = view(source("confirm"), host);
    dialog.init(cx);
    dialog.render();
  };
  const { rows } = functionsFrom(source("menu"), host, ["rows"]);
  const panel = view(source("main"), host);
  Object.assign(panel, { drafts: new Map(), draftKey: JSON.stringify([null, root]), refresh() {} });
  rows({ kind: "branch", root, on: null, name, sha, branch: "main", head })
    .find(row => row.label === "Delete branch…").act();
  open();
  assert.equal(kind, "primary");
  keydown({ key: "enter" }, cx);
  assert.equal(requested.force, undefined);
  await panel.act(requested, cx);
  requested = undefined;
  assert.equal(panel.busy, null);
  assert.equal(overlay.props.confirm.button, "Delete anyway");
  assert.match(overlay.props.confirm.detail, /may lose commits/);
  const warning = overlay;
  open();
  assert.equal(kind, "red");
  keydown({ key: "enter", is_held: true }, cx);
  click({ click_count: 2 });
  keydown({ key: "escape" }, cx);
  assert.equal(overlay, null);
  assert.equal(requested, undefined);
  assert.equal(git("rev-parse", name), sha);

  overlay = warning;
  open();
  click({ click_count: 1 });
  assert.equal(requested.force, true);
  git("branch", "-f", name, head);
  const moved = await perform(requested);
  assert.ok(moved.error);
  assert.equal(moved.refresh, true);
  assert.equal(git("rev-parse", name), head);
  git("branch", "-f", name, sha);
  await panel.act(requested, cx);
  assert.equal(panel.note, null);
  assert.equal(git("branch", "--list", name), "");
  assert.equal(git("rev-parse", "HEAD"), head);

  // A dropped stash is gone too. What a discard takes is kept as one.
  for (const [menu, label, color] of [[{ kind: "stash", ref: "stash@{0}", sha }, "Drop stash…", "red"], [{ kind: "work", staged: 1 }, "Discard all…", "primary"]]) {
    rows({ root, on: null, branch: "main", head, ...menu }).find(row => row.label === label).act();
    open();
    assert.equal(kind, color, label);
  }
});

test("merged branches delete normally and a checked-out branch gets no override", async (t) => {
  const { root, git, perform } = fixture(t);
  const head = git("rev-parse", "HEAD");
  const remove = name => perform({ op: "branch-delete", root, name, expect: { refs: [[`refs/heads/${name}`, head]] } });
  git("branch", "merged");
  assert.equal((await remove("merged")).error, undefined);
  assert.equal(git("branch", "--list", "merged"), "");
  const result = await remove("main");
  assert.ok(result.error);
  assert.equal(result.unmerged, undefined);
});

for (const includeUntracked of [false, true]) {
  test(`Discard all is recoverable with untracked files ${includeUntracked ? "included" : "excluded"}`, async (t) => {
    const { root, git, put, discard } = fixture(t);
    put("tracked.txt", "staged");
    git("add", "tracked.txt");
    put("tracked.txt", "unstaged");
    put("added.txt", "new staged file");
    git("add", "added.txt");
    put("untracked.txt", "untracked contents");
    put("ignored.txt", "ignored contents");

    assert.equal((await discard(includeUntracked)).note, "Kept as a stash");
    assert.match(git("stash", "list", "--format=%s"), /^On main: Discarded: all changes$/);
    assert.equal(git("status", "--short"), includeUntracked ? "" : "?? untracked.txt");
    assert.equal(readFileSync(join(root, "tracked.txt"), "utf8"), "original\n");
    assert.equal(readFileSync(join(root, "ignored.txt"), "utf8"), "ignored contents\n");
    assert.equal(existsSync(join(root, "untracked.txt")), !includeUntracked);

    git("stash", "apply", "--index");
    assert.equal(git("show", ":tracked.txt"), "staged");
    assert.equal(readFileSync(join(root, "tracked.txt"), "utf8"), "unstaged\n");
    assert.equal(git("show", ":added.txt"), "new staged file");
    assert.equal(readFileSync(join(root, "untracked.txt"), "utf8"), "untracked contents\n");
  });
}

test("the untracked-only case is a no-op until explicitly included", async (t) => {
  const { git, put, discard } = fixture(t);
  put("untracked.txt", "keep me");
  assert.equal((await discard(false)).note, "No changes to discard");
  assert.equal(git("stash", "list"), "");
  assert.equal(git("status", "--short"), "?? untracked.txt");
  assert.equal((await discard(true)).note, "Kept as a stash");
  assert.equal(git("status", "--short"), "");
  git("stash", "apply");
  assert.equal(git("status", "--short"), "?? untracked.txt");
});

test("Discard all refuses a moved HEAD on the same branch", async (t) => {
  const { git, put, discard } = fixture(t);
  git("commit", "--allow-empty", "-m", "New tip");
  put("tracked.txt", "keep me");
  assert.match((await discard(true)).error, /HEAD is not what it was/);
  assert.equal(git("stash", "list"), "");
  assert.match(git("diff"), /\+keep me/);
});

test("Discard all protects a replacement for a staged deletion", async (t) => {
  const { root, git, put, discard } = fixture(t);
  git("rm", "tracked.txt");
  put("tracked.txt", "untracked replacement");
  for (const includeUntracked of [false, true]) {
    assert.match((await discard(includeUntracked)).error, /would overwrite “tracked.txt”/);
    assert.equal(readFileSync(join(root, "tracked.txt"), "utf8"), "untracked replacement\n");
    assert.equal(git("stash", "list"), "");
  }
});

test("Discard all protects ignored files under a deleted tracked path", async (t) => {
  const { root, git, put, discard } = fixture(t);
  rmSync(join(root, "tracked.txt"));
  mkdirSync(join(root, "tracked.txt"));
  put("tracked.txt/ignored-replacement", "ignored contents");
  assert.match((await discard(true)).error, /would overwrite “tracked.txt\/ignored-replacement”/);
  assert.equal(readFileSync(join(root, "tracked.txt/ignored-replacement"), "utf8"), "ignored contents\n");
  assert.equal(git("stash", "list"), "");
});

test("Discard all uses the same repository-wide confirmation from each changed file", () => {
  let overlay;
  const openOverlay = data => { overlay = data; };
  const { rows, any, height } = functionsFrom(source("menu"), { openOverlay, forgeOf: () => ({}) }, ["rows", "any", "height"]);
  const panel = view(source("main"), { openOverlay, any, height, focused: () => ({ tab: "test" }) });
  Object.assign(panel, {
    root: "/repo", on: "machine", status: {
      branch: "main", oid: "tip", staged: [{ mark: "M" }], unstaged: [{ mark: "M" }, { mark: "A", untracked: true }],
    },
  });
  const file = (attrs = {}) => ({ kind: "file", path: "file.txt", mark: "M", work: true, ...attrs });
  const options = (data) => {
    panel.menu(data);
    return rows(overlay.props.menu);
  };
  const action = (rows, label) => rows.find(row => row.label === label);
  const unstaged = options(file());
  assert.ok(action(unstaged, "Discard changes…"));
  const staged = options(file({ staged: true }));
  assert.ok(action(staged, "Unstage"));
  assert.ok(!action(staged, "Discard changes…"));

  for (const choices of [unstaged, staged, options(file({ mark: "A", untracked: true }))]) {
    action(choices, "Discard all…").act();
    const { request, title, untrackedOnly } = overlay.props.confirm;
    assert.match(title, /all changes in this repository/);
    assert.equal(request.op, "discard-all");
    assert.equal(request.root, "/repo");
    assert.equal(request.on, "machine");
    assert.equal(request.path, undefined);
    assert.equal(request.expect.refs[0][1], "tip");
    assert.equal(untrackedOnly, false);
  }
  assert.ok(!action(options(file({ work: false })), "Discard all…"));

  panel.status.staged = [];
  panel.status.unstaged = [{ mark: "A" }];
  action(options(file({ mark: "A" })), "Discard all…").act();
  assert.equal(overlay.props.confirm.untrackedOnly, false, "a file that git was told of has the same letter");
  panel.status.unstaged = [{ mark: "A", untracked: true }];
  action(options(file({ mark: "A", untracked: true })), "Discard all…").act();
  assert.equal(overlay.props.confirm.untrackedOnly, true);

  // A file git doesn't have yet is removed, and any other one is as it was before.
  for (const [untracked, title, button] of [[true, "Remove “file.txt”?", "Remove"], [false, "Discard the changes to “file.txt”?", "Discard"]]) {
    action(options(file({ mark: "A", untracked })), "Discard changes…").act();
    assert.deepEqual([overlay.props.confirm.title, overlay.props.confirm.button, overlay.props.confirm.request.op], [title, button, "discard"]);
  }
});

test("the work menu opens a confirmation that opts into untracked files per request", () => {
  let overlay, toggle, keydown, keyup, requested;
  const make = () => {
    const el = new Proxy({}, { get: (_target, method) => (...args) => {
      if (method === "when" && args[0]) args[1](el);
      if (method === "on_key_down") keydown = args[0];
      if (method === "on_key_up") keyup = args[0];
      if (method === "on_change") toggle = args[0];
      return el;
    } });
    return el;
  };
  const cx = { focus_handle: () => ({ focus() {} }), stop_propagation() {}, notify() {} };
  const host = { ScrollHandle: { new: () => ({ scroll_to_item() {} }) }, div: make, h_flex: make, v_flex: make, svg: make, Checkbox: { new: make }, C: { esc: make, button: make },
    theme: () => ({}), closeOverlay() {}, openOverlay: data => { overlay = data; },
    ops: { request: data => { requested = data; } }, forgeOf: () => ({}) };
  const menu = view(source("menu"), { ...host, props: () => ({ menu: {
    kind: "work", root: "/repo", on: "machine", branch: "main", head: "tip", staged: 1, unstaged: 1,
  } }) });
  menu.init(cx);
  menu.render();
  keydown({ key: "up" }, cx);
  // Chosen when the key is let go, so what opens does not get it too. A key pressed elsewhere is no choice.
  keyup({ key: "enter" }, cx);
  keydown({ key: "enter", is_held: true }, cx);
  keyup({ key: "enter" }, cx);
  keydown({ key: "enter" }, cx);
  keydown({ key: "enter", is_held: true }, cx);
  assert.equal(overlay, undefined);
  keyup({ key: "enter" }, cx);
  assert.equal(overlay.kind, "dialog");
  assert.equal(overlay.props.confirm.button, "Discard all");
  assert.equal(requested, undefined);

  const open = (extra = {}) => {
    const confirm = view(source("confirm"), { ...host, props: () => ({ confirm: { ...overlay.props.confirm, ...extra } }) });
    confirm.init(cx);
    confirm.render();
  };
  open();
  keydown({ key: "enter" }, cx);
  assert.equal(requested.root, "/repo");
  assert.equal(requested.on, "machine");
  assert.equal(requested.op, "discard-all");
  assert.equal(requested.includeUntracked, false);

  open();
  toggle(true, cx);
  keydown({ key: "enter" }, cx);
  assert.equal(requested.includeUntracked, true);

  requested = undefined;
  open({ untrackedOnly: true });
  keydown({ key: "enter" }, cx);
  assert.equal(requested, undefined);
  toggle(true, cx);
  keydown({ key: "enter" }, cx);
  assert.equal(requested.includeUntracked, true);
});
