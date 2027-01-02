import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
// Modified for this fork: use the local Herdr test harness.
import { functionsFrom } from "./tests/mod-view.mjs";

const source = name => new URL(`./${name}.js`, import.meta.url);
const ops = host => functionsFrom(source("ops"), { guard() {}, probe() {}, ...host }, ["perform"]).perform;
const branch = "topic/it's-$new", remoteBranch = "review/a&b", name = "release/v1;$tag";

test("network commands pass literal arguments, checkout, machine and timeout to sh", async () => {
  const root = "a checkout", remote = "origin;$remote";
  const script = 'GIT_TERMINAL_PROMPT=0; export GIT_TERMINAL_PROMPT; exec git "$@"';
  const cases = [
    [{ op: "fetch" }, ["fetch", "--all", "--prune"]],
    [{ op: "pull" }, ["pull", "--ff-only"]],
    [{ op: "push", branch, remote }, ["push", remote, `refs/heads/${branch}:refs/heads/${branch}`]],
    [{ op: "push", branch, remote, track: true, remoteBranch },
      ["push", "--set-upstream", remote, `refs/heads/${branch}:refs/heads/${remoteBranch}`]],
    [{ op: "forward", branch, remote, remoteBranch }, ["fetch", remote, `refs/heads/${remoteBranch}:refs/heads/${branch}`]],
    [{ op: "tag-push", remote, name }, ["push", remote, `refs/tags/${name}:refs/tags/${name}`]],
  ];
  for (const on of [null, "remote"]) for (const [request, args] of cases) {
    const calls = [];
    const perform = ops({
      exec(command) { calls.push(command); return { code: 0 }; },
      sh(argv, options) { calls.push({ argv: [...argv], options: { ...options } }); return { code: 0 }; },
    });
    assert.deepEqual(structuredClone(await perform({ ...request, root, on })), {});
    assert.deepEqual(calls, [{ argv: ["-c", script, "git-net", ...args], options: { cwd: root, on, timeout: 120000 } }], request.op);
  }
});

// Exercise sh.js itself, including BOOT and windowsArgs on native Windows.
function gitShell(t, extra = {}) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "git panel net ")));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  // A hook's GIT_DIR (and friends) must never redirect writes to the caller's checkout.
  const own = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const env = { ...own, GIT_CONFIG_GLOBAL: join(dir, "empty.config"), GIT_CONFIG_NOSYSTEM: "1", ...extra };
  const windows = process.platform === "win32";
  const exec = (command, args, { cwd = dir, timeout } = {}) => {
    assert.notEqual(command, "env");
    if (windows) assert.notEqual(command, "sh", "expected Git for Windows' sh.exe");
    const r = spawnSync(command, args, { cwd, env, timeout, encoding: "utf8" });
    if (r.error) throw r.error;
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const git = (cwd, ...args) => {
    const r = exec("git", args, { cwd });
    assert.equal(r.code, 0, r.stderr);
    return r.stdout.trim();
  };
  if (windows) {
    // CI starts in Git Bash. Keep git.exe on PATH without its usr/bin or mingw64.
    const cmd = resolve(git(dir, "--exec-path"), "..", "..", "..", "cmd");
    for (const key of Object.keys(env)) if (/^(path|msystem)$/i.test(key)) delete env[key];
    env.Path = [cmd, join(process.env.SystemRoot, "System32"), process.env.SystemRoot].join(delimiter);
  }
  const { sh } = functionsFrom(source("sh"), {
    exec, window: () => ({ platform: windows ? "windows" : process.platform }), settings: () => ({}),
  }, ["sh"]);
  return { dir, git, exec, sh };
}

test("Git sees prompts disabled and the caller's SSH command unchanged", async t => {
  const { NET } = functionsFrom(source("ops"), { probe() {} }, ["NET"]);
  assert.doesNotMatch(NET, /GIT_SSH_COMMAND/);
  const { sh } = gitShell(t, { GIT_TERMINAL_PROMPT: "1", GIT_SSH_COMMAND: "ssh -v" });
  const alias = 'alias.showenv=!printf "%s\\n" "$GIT_TERMINAL_PROMPT" "$GIT_SSH_COMMAND"';
  const r = await sh(["-c", NET, "git-net", "-c", alias, "showenv"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split(/\r?\n/), ["0", "ssh -v"]);
});

test("push, tag-push, fetch, forward and pull update the intended refs", async t => {
  const { dir, git, exec, sh } = gitShell(t);
  const { READ } = functionsFrom(source("git"), {}, ["READ"]);
  const { guard, probe } = functionsFrom(source("git-guard"), { exec, sh }, ["guard", "probe"]);
  const perform = ops({ exec, sh, READ, guard, probe });
  const run = async (root, request) => {
    const result = await perform({ root, on: null, remote: "origin", ...request });
    assert.deepEqual(structuredClone(result), {}, request.op);
  };
  const commit = (cwd, message) => {
    git(cwd, "-c", "user.name=test", "-c", "user.email=test", "commit", "--allow-empty", "-m", message);
    return git(cwd, "rev-parse", "HEAD");
  };
  const bare = join(dir, "remote.git");
  git(dir, "init", "--bare", "-b", remoteBranch, bare);
  git(dir, "init", "-b", branch, "checkout");
  // The guard compares Git's spelling of the path, including on Windows.
  const root = git(join(dir, "checkout"), "rev-parse", "--show-toplevel");
  git(root, "remote", "add", "origin", bare);
  const first = commit(root, "first");
  await run(root, { op: "push", branch, remoteBranch, track: true });
  assert.equal(git(bare, "rev-parse", `refs/heads/${remoteBranch}`), first);
  const upstream = `refs/remotes/origin/${remoteBranch}`;
  assert.equal(git(root, "rev-parse", "--symbolic-full-name", "@{upstream}"), upstream);
  git(root, "tag", name);
  await run(root, { op: "tag-push", name });
  assert.equal(git(bare, "rev-parse", `refs/tags/${name}`), first);

  git(root, "branch", "other");
  git(dir, "clone", bare, "peer");
  const peer = git(join(dir, "peer"), "rev-parse", "--show-toplevel");
  const second = commit(peer, "second");
  await run(peer, { op: "push", branch: remoteBranch });
  assert.equal(git(bare, "rev-parse", `refs/heads/${remoteBranch}`), second);
  assert.equal(git(root, "rev-parse", upstream), first);
  await run(root, { op: "fetch" });
  assert.equal(git(root, "rev-parse", upstream), second);
  assert.equal(git(root, "rev-parse", "refs/heads/other"), first);
  await run(root, { op: "forward", branch: "other", remoteBranch });
  assert.equal(git(root, "rev-parse", "refs/heads/other"), second);
  assert.equal(git(root, "rev-parse", "HEAD"), first);
  await run(root, { op: "pull" });
  assert.equal(git(root, "rev-parse", "HEAD"), second);
});

test("a non-zero exit and a rejected shell call both report an error", async () => {
  const exec = command => assert.fail(`unexpected exec(${command})`);
  const fetch = async sh => structuredClone(await ops({ sh, exec })({ op: "fetch", root: "checkout" }));
  assert.deepEqual(await fetch(async () => ({ code: 1, stderr: "fatal: fetch failed\n", stdout: "" })), { error: "fetch failed" });
  assert.deepEqual(await fetch(async () => { throw new Error("shell unavailable"); }), { error: "shell unavailable" });
});
