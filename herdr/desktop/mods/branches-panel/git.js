// What is in the repository, what GitHub knows about it, and the only commands that change it:
// removing a clean worktree, deleting a branch, and putting a deleted branch back.
import { exec } from "herdr";

const PER_QUESTION = 40; // Windows caps a command line at 32,767 characters.
const PER_DELETE = 50;

export async function git(at, args, { cwd = at.folder, timeout = 30000 } = {}) {
  const result = await exec("git", args, { cwd, on: at.machine, timeout });
  if (result.code !== 0) throw new Error((result.stderr || result.stdout || "").trim() || `git ${args[0]} failed`);
  return result.stdout;
}

const lines = (text) => text.split(/\r?\n/).filter(Boolean);

export function parseWorktrees(text) {
  return text
    .split(/\r?\n\r?\n/)
    .filter((block) => block.trim())
    .map((block, i) => {
      const value = (key) => new RegExp(`^${key} (.+)$`, "m").exec(block)?.[1] ?? null;
      const has = (key) => new RegExp(`^${key}( |$)`, "m").test(block);
      return {
        path: value("worktree"),
        head: value("HEAD"),
        branch: value("branch")?.replace(/^refs\/heads\//, "") ?? null,
        main: i === 0, // Git lists the main folder first.
        locked: has("locked"),
        missing: has("prunable"),
      };
    });
}

const BRANCH = [
  "%(refname:lstrip=2)",
  "%(objectname)",
  "%(committerdate:unix)",
  "%(upstream:remotename)",
  "%(upstream:remoteref)",
  "%(upstream:track)",
  "%(worktreepath)",
].join("%09");
const BASES = ["refs/remotes/origin/main", "refs/remotes/origin/master", "refs/heads/main", "refs/heads/master"];

// Branches and worktrees as they are now. Reads only.
export async function readLocal(at) {
  const [refs, trees, bases, remotes] = await Promise.all([
    git(at, ["for-each-ref", "refs/heads", `--format=${BRANCH}`]),
    git(at, ["worktree", "list", "--porcelain"]),
    git(at, ["for-each-ref", "--format=%(refname)%09%(symref)", "refs/remotes/origin/HEAD", ...BASES]),
    git(at, ["remote", "-v"]),
  ]);
  const known = new Map(lines(bases).map((line) => line.split("\t")));
  const base = known.get("refs/remotes/origin/HEAD") || BASES.find((ref) => known.has(ref)) || null;
  const merged = new Set(
    base ? lines(await git(at, ["for-each-ref", "refs/heads", `--merged=${base}`, "--format=%(refname:lstrip=2)"])) : [],
  );
  const worktrees = parseWorktrees(trees);
  await Promise.all(worktrees.filter((tree) => !tree.main && !tree.missing).map((tree) => inspect(at, tree)));
  return {
    root: worktrees[0].path,
    base: base?.replace(/^refs\/(?:heads|remotes\/origin)\//, "") ?? null,
    repo: repositoryOf(remotes),
    worktrees,
    branches: lines(refs).map((line) => {
      const [name, oid, time, remote, remoteRef, track, worktree] = line.split("\t");
      return { name, oid, time: Number(time) * 1000, remote, remoteRef, track, worktree: worktree || null, merged: merged.has(name) };
    }),
  };
}

// `changes`: how many files would be lost, or null when it can't be told.
async function inspect(at, tree) {
  try {
    const status = ["--no-optional-locks", "status", "--porcelain", "--untracked-files=normal"];
    tree.changes = lines(await git(at, status, { cwd: tree.path })).length;
    if (!tree.branch) {
      const holding = ["for-each-ref", "--count=1", `--contains=${tree.head}`, "refs/heads", "refs/remotes", "refs/tags"];
      tree.loose = !(await git(at, holding)).trim();
    }
  } catch {
    tree.changes = null;
  }
}

// The same rule as the PRs panel: where a fork's PRs go first, then origin.
export function repositoryOf(remotes) {
  const found = new Map();
  for (const line of lines(remotes)) {
    const [, name, url] = /^(\S+)\s+(\S+)\s+\(fetch\)/.exec(line) ?? [];
    const repo = /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url ?? "")?.[1];
    if (repo) found.set(name, repo);
  }
  return found.get("upstream") ?? found.get("origin") ?? [...found.values()][0] ?? null;
}

// Each branch's PRs, and where GitHub's own copy of it stands. A squash or rebase merge leaves
// no trace in Git's history, so only the PR can say that a branch is done with.
export async function askGitHub(repo, branches) {
  const [owner, name] = repo.split("/");
  const parts = [];
  for (let i = 0; i < branches.length; i += PER_QUESTION) parts.push(branches.slice(i, i + PER_QUESTION));
  const facts = new Map();
  await Promise.all(
    parts.map(async (part) => {
      const variables = part.map((_branch, i) => `$b${i}:String!,$r${i}:String!`).join(",");
      const fields = part.map(
        (_branch, i) =>
          `p${i}:pullRequests(headRefName:$b${i},first:10,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number url state headRefOid}} ` +
          `r${i}:ref(qualifiedName:$r${i}){target{oid}}`,
      );
      const query = `query($owner:String!,$name:String!,${variables}){repository(owner:$owner,name:$name){${fields.join(" ")}}}`;
      const args = ["api", "graphql", "-f", `query=${query}`, "-f", `owner=${owner}`, "-f", `name=${name}`];
      part.forEach((branch, i) => {
        // A branch cut from origin/main may track main itself: that says nothing about this branch.
        const ref = tracksOwn(branch) ? branch.remoteRef : `refs/heads/${branch.name}`;
        args.push("-f", `b${i}=${ref.replace(/^refs\/heads\//, "")}`, "-f", `r${i}=${ref}`);
      });
      const result = await exec("gh", args);
      let answer = null;
      try {
        answer = JSON.parse(result.stdout);
      } catch {
        /* Not JSON: stderr says what went wrong. */
      }
      const data = answer?.data?.repository;
      if (result.code !== 0 || !data)
        throw new Error(answer?.errors?.[0]?.message || (result.stderr ?? "").trim() || "GitHub didn't answer");
      part.forEach((branch, i) =>
        facts.set(branch.name, { prs: data[`p${i}`].nodes, remoteOid: data[`r${i}`]?.target?.oid ?? null }),
      );
    }),
  );
  return facts;
}

const tracksOwn = (branch) => Boolean(branch.remoteRef) && !/^refs\/heads\/(main|master)$/.test(branch.remoteRef);

// Merged PRs whose last commit isn't the branch's: is the branch only behind it? Git can tell
// where it has the PR's commit; elsewhere the branch stays one to check.
export async function markBehind(at, branches, facts) {
  await Promise.all(
    branches.map(async (branch) => {
      const merged = facts.get(branch.name)?.prs.filter((pr) => pr.state === "MERGED") ?? [];
      if (branch.merged || !merged.length || merged.some((pr) => pr.headRefOid === branch.oid)) return;
      for (const pr of merged) {
        const args = ["merge-base", "--is-ancestor", branch.oid, pr.headRefOid];
        const result = await exec("git", args, { cwd: at.folder, on: at.machine });
        if (result.code === 0) pr.contains = branch.oid;
      }
    }),
  );
}

// ── Judgement ─────────────────────────────────────────────────────────────

// "use": can't be deleted. "safe": everything in it was merged. "check": may hold work of its own.
export function verdict(branch, fact, base) {
  const prs = fact?.prs ?? [];
  const holds = (pr) => pr.headRefOid === branch.oid || pr.contains === branch.oid;
  const open = prs.find((pr) => pr.state === "OPEN");
  const done = prs.find((pr) => pr.state === "MERGED" && holds(pr));
  const merged = prs.find((pr) => pr.state === "MERGED");
  const closed = prs.find((pr) => pr.state === "CLOSED");
  const pushed = fact
    ? fact.remoteOid === branch.oid || prs.some(holds)
    : Boolean(branch.remoteRef) && !/gone|ahead/.test(branch.track);
  const say = (group, why, pr = null) => ({ group, why, pr, pushed: pushed || branch.merged });
  if (branch.worktree) return say("use", `Checked out in ${branch.worktree.split("/").pop()}`, open ?? done);
  if ([base, "main", "master"].includes(branch.name)) return say("use", "Main branch");
  if (open) return say("check", "PR open", open);
  if (branch.merged) return say("safe", `In ${base}`, merged);
  if (done) return say("safe", "PR merged", done);
  if (merged) return say("check", "PR merged, but this copy differs", merged);
  if (closed) return say("check", "PR closed unmerged", closed);
  return say("check", "No PR");
}

const plain = (path) => {
  const slashed = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return /^[a-z]:/i.test(slashed) ? slashed.toLowerCase() : slashed;
};
export const inside = (path, folder) => plain(path) === plain(folder) || plain(path).startsWith(`${plain(folder)}/`);

// Why a worktree can't be removed here, or null when it can.
export function blocked(tree, openIn) {
  if (openIn) return `Open in ${openIn}`;
  if (tree.locked) return "Locked";
  if (tree.missing) return null;
  if (tree.changes === null) return "Couldn't read its state";
  if (tree.changes) return `${tree.changes} uncommitted ${tree.changes === 1 ? "file" : "files"}`;
  return null;
}

// ── Changes ───────────────────────────────────────────────────────────────

// Never forced: Git refuses if anything uncommitted turned up since.
export const removeWorktree = (at, path) => git(at, ["worktree", "remove", "--", path], { timeout: 300000 });

// -D, since Git's own check can't see squash merges. Callers compare each branch's commit first.
export async function deleteBranches(at, names) {
  const problems = [];
  for (let i = 0; i < names.length; i += PER_DELETE) {
    try {
      await git(at, ["branch", "-D", "--", ...names.slice(i, i + PER_DELETE)]);
    } catch (error) {
      problems.push(error.message); // Git still deletes the others it was given.
    }
  }
  return problems;
}

export async function restoreBranch(at, { name, oid, remote, remoteRef }) {
  await git(at, ["branch", "--no-track", "--", name, oid]);
  if (!remote || !remoteRef) return;
  await git(at, ["config", `branch.${name}.remote`, remote]);
  await git(at, ["config", `branch.${name}.merge`, remoteRef]);
}

export function ago(time, now = Date.now()) {
  const days = Math.floor((now - time) / 86400000);
  if (!(days >= 1)) return "today";
  if (days < 60) return `${days}d`;
  return days < 730 ? `${Math.floor(days / 30)}mo` : `${Math.floor(days / 365)}y`;
}
