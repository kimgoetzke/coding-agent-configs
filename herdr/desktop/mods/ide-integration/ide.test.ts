import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { realpathSync, chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discover, launch } from "./ide.js";

const windows = process.platform === "win32";
function fixture(t: import("node:test").TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "IDE's & tests "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("scan suggests one disabled IDE per tool without starting it or replacing preferences", { skip: windows }, async t => {
  const dir = fixture(t);
  for (const name of ["idea", "zed", "zeditor"]) {
    const file = join(dir, name);
    writeFileSync(file, "#!/bin/sh\necho started > launched\n");
    chmodSync(file, 0o755);
  }
  const exec = async (cmd: string, args: string[]) => {
    assert.equal(cmd, "sh");
    const shell = execFileSync("sh", ["-c", "command -v sh"], { encoding: "utf8" }).trim();
    return { code: 0, stdout: execFileSync(shell, args, { cwd: dir, env: { PATH: dir }, encoding: "utf8" }) };
  };
  const custom = { name: "My IDEA", executable: "idea", enabled: true, args: ["--new"] };
  const found = await discover(exec, "linux", [custom]);
  assert.deepEqual(found, [
    custom, { name: "Zed", executable: "zed", enabled: false, args: [] },
  ]);
  assert.throws(() => readFileSync(join(dir, "launched")), { code: "ENOENT" });
});

const exec = async (cmd: string, args: string[], options: object) => {
  const r = spawnSync(cmd, args, { ...options, encoding: "utf8" });
  if (r.error) throw r.error;
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};

test("a session in a linked checkout opens its own root, with literal arguments", { skip: windows }, async t => {
  const base = fixture(t), root = join(base, "feat $(false)"), cwd = join(root, "src");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: base });
  git("init", "-q");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgsign=false", "commit", "-qm", "base", "--allow-empty");
  git("worktree", "add", "-q", "--detach", root);
  mkdirSync(cwd);
  const executable = join(base, "fake IDE"), log = join(base, "args");
  writeFileSync(executable, '#!/bin/sh\nlog=$1; shift; printf "%s\\n" "$@" > "$log"\n', { mode: 0o755 });
  await launch(exec, "linux", { executable, args: [log, "--new window", "{project}", "$HOME"] }, { cwd });
  for (let i = 0; i < 50; i++) {
    try {
      const actual = readFileSync(log, "utf8");
      if (actual) return assert.equal(actual, `--new window\n${realpathSync(root)}\n$HOME\n`);
    } catch (err) { if (err.code !== "ENOENT") throw err; }
    await wait(10);
  }
  assert.fail("launcher did not run");
});

test("a macOS bundle opens the folder outside Git; Git panel roots need no lookup", async () => {
  const calls: unknown[] = [];
  const run = async (cmd, args) => {
    calls.push([cmd, ...args]);
    return cmd === "git" ? { code: 128, stderr: "fatal: not a git repository" } : { code: 0 };
  };
  const app = { executable: "/Applications/IntelliJ IDEA.app", args: [] };
  await launch(run, "macos", app, { cwd: "/My Folder" });
  await launch(run, "macos", app, { root: "/other" });
  assert.deepEqual(calls, [
    ["git", "rev-parse", "--show-toplevel"],
    ["open", "-a", app.executable, "/My Folder"],
    ["open", "-a", app.executable, "/other"],
  ]);
});

test("Windows uses a native launcher and passes quoted paths as data, not script", async () => {
  const root = "C:\\Dev\\A & B's $(bad)";
  const executable = "C:\\Program Files\\My IDE.exe";
  let invocation;
  await launch(async (cmd, args) => { invocation = [cmd, ...args]; return { code: 0 }; },
    "windows", { executable, args: ["--new"] }, { root });
  assert.equal(invocation[0], "powershell.exe");
  const script = invocation.at(-1);
  assert.match(script, /Start-Process/);
  assert.ok(!script.includes("$(bad)"));
  const decoded = decodeURIComponent(script);
  assert.ok(decoded.includes(executable));
  assert.ok(decoded.includes(`"--new" "${root}"`));
});

test("unavailable launchers and remote folders never silently succeed", { skip: windows }, async () => {
  const editor = { executable: "nonexistent-ide-for-test", args: [] };
  await assert.rejects(launch(exec, "linux", editor, { root: "/" }), /nonexistent-ide/);
  await assert.rejects(launch(assert.fail, "linux", editor, { root: "/repo", on: "ssh" }), /local/);
});
