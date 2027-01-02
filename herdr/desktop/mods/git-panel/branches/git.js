// What is in the repository, what GitHub knows about it, and the only commands that change it:
// removing a clean worktree, deleting a branch, and putting a deleted branch back.
import { refArgs, parseRefs } from "../git.js";
import { exec } from "herdr";
import { repositoryOf, localGh } from "../github-local.js";

const PER_QUESTION = 40; // Windows caps a command line at 32,767 characters.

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

// Presentation data only. Destructive operations always re-read readLocal.
export async function readRefs(at) {
  const [raw, names, head] = await Promise.all([
    git(at, refArgs), git(at, ["remote"]), git(at, ["branch", "--show-current"]),
  ]);
  const remoteNames = lines(names);
  return { ...parseRefs(raw, remoteNames), remoteNames, branch: head.trim() };
}

// Branches and worktrees as they are now. Reads only.
export async function readLocal(at, { name, path } = {}) {
  const heads = name ? `refs/heads/${name}` : "refs/heads";
  const [refs, trees, bases, remotes] = await Promise.all([
    git(at, ["for-each-ref", heads, `--format=${BRANCH}`]),
    git(at, ["worktree", "list", "--porcelain"]),
    git(at, ["for-each-ref", "--format=%(refname)%09%(symref)", "refs/remotes/*/HEAD", ...BASES]),
    git(at, ["remote", "-v"]),
  ]);
  const known = new Map(lines(bases).map((line) => line.split("\t")));
  const base = known.get("refs/remotes/origin/HEAD") || BASES.find((ref) => known.has(ref)) || null;
  const protectedNames = new Set(["main", "master"]);
  for (const [ref, target] of known) {
    if (!ref.endsWith("/HEAD")) continue;
    const prefix = ref.slice(0, -"HEAD".length);
    if (target?.startsWith(prefix)) protectedNames.add(target.slice(prefix.length));
  }
  const merged = new Set(
    base ? lines(await git(at, ["for-each-ref", heads, `--merged=${base}`, "--format=%(refname:lstrip=2)"])) : [],
  );
  const repo = repositoryOf(remotes);
  const sources = new Map(lines(remotes)
    .filter((line) => line.endsWith("(fetch)"))
    .map((line) => [line.split(/\s/)[0], repositoryOf(line)]));
  const origin = sources.has("origin") ? sources.get("origin") : repo;
  const worktrees = parseWorktrees(trees);
  if (!name) {
    const check = worktrees.filter((tree) => !tree.main && !tree.missing && (!path || path === tree.path));
    await Promise.all(check.map((tree) => inspect(at, tree)));
  }
  return {
    root: worktrees[0].path,
    base: base?.replace(/^refs\/(?:heads|remotes\/origin)\//, "") ?? null,
    repo,
    protectedNames,
    worktrees,
    branches: lines(refs).map((line) => {
      const [name, oid, time, remote, remoteRef, track, worktree] = line.split("\t");
      const source = remote && tracksOwn(remoteRef) ? sources.get(remote) : origin;
      return {
        name, oid, time: Number(time) * 1000, remote, remoteRef, track, source,
        protected: protectedNames.has(name), worktree: worktree || null, merged: merged.has(name),
      };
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

// Each branch's PRs, and where GitHub's own copy of it stands. A squash or rebase merge leaves
// no trace in Git's history, so only the PR can say that a branch is done with.
export async function askGitHub(repo, branches, current) {
  const parts = [];
  for (let i = 0; i < branches.length; i += PER_QUESTION) parts.push(branches.slice(i, i + PER_QUESTION));
  const facts = new Map();
  await Promise.all(parts.map(async (part) => {
    const data = await page(repo, part);
    for (const [i, branch] of part.entries()) {
      // headRefName also matches identically named branches from unrelated forks.
      const source = branch.source?.toLowerCase();
      if (!source) continue;
      const prs = [];
      let pulls = data[`p${i}`];
      const seen = new Set();
      for (;;) {
        prs.push(...pulls.nodes.filter((pr) => pr.headRepository?.nameWithOwner?.toLowerCase() === source));
        if (!pulls.pageInfo?.hasNextPage || prs.some((pr) => pr.state === "OPEN")) break;
        if (!current()) return;
        const cursor = pulls.pageInfo.endCursor;
        if (!cursor || seen.has(cursor)) throw new Error("GitHub returned an incomplete PR list");
        seen.add(cursor);
        pulls = (await page(repo, [branch], cursor)).p0;
      }
      const remoteOid = source === repo.toLowerCase() ? data[`r${i}`]?.target?.oid ?? null : null;
      facts.set(branch.name, { prs, remoteOid });
    }
  }));
  return facts;
}

async function page(repo, part, after) {
  const [owner, name] = repo.split("/");
  const variables = part.map((_branch, i) => `$b${i}:String!,$r${i}:String!`).join(",");
  const fields = part.map((_branch, i) =>
    `p${i}:pullRequests(headRefName:$b${i},first:40,after:$after,orderBy:{field:UPDATED_AT,direction:DESC})` +
    `{pageInfo{hasNextPage endCursor} nodes{number url state isDraft reviewDecision headRefOid headRepository{nameWithOwner} commits(last:1){nodes{commit{statusCheckRollup{state}}}}}} ` +
    `r${i}:ref(qualifiedName:$r${i}){target{oid}}`,
  );
  const query = `query($owner:String!,$name:String!,$after:String,${variables}){repository(owner:$owner,name:$name){${fields.join(" ")}}}`;
  const args = ["api", "graphql", "-f", `query=${query}`, "-f", `owner=${owner}`, "-f", `name=${name}`];
  if (after) args.push("-f", `after=${after}`);
  part.forEach((branch, i) => {
    // A branch cut from origin/main may track main itself: that says nothing about this branch.
    const ref = tracksOwn(branch.remoteRef) ? branch.remoteRef : `refs/heads/${branch.name}`;
    args.push("-f", `b${i}=${ref.replace(/^refs\/heads\//, "")}`, "-f", `r${i}=${ref}`);
  });
  const result = await localGh(args);
  let answer = null;
  try {
    answer = JSON.parse(result.stdout);
  } catch {
    /* Not JSON: stderr says what went wrong. */
  }
  if (result.code !== 0 || answer?.errors?.length || !answer?.data?.repository)
    throw new Error(answer?.errors?.[0]?.message || (result.stderr ?? "").trim() || "GitHub didn't answer");
  return answer.data.repository;
}

const tracksOwn = (ref) => Boolean(ref) && !/^refs\/heads\/(main|master)$/.test(ref);

// Merged PRs whose last commit isn't the branch's: is the branch only behind it? Git can tell
// where it has the PR's commit; elsewhere the branch stays one to check.
export async function markBehind(at, branches, facts, current) {
  await Promise.all(
    branches.map(async (branch) => {
      const merged = facts.get(branch.name)?.prs.filter((pr) => pr.state === "MERGED") ?? [];
      if (branch.merged || !merged.length || merged.some((pr) => pr.headRefOid === branch.oid)) return;
      for (const pr of merged) {
        if (!current()) return;
        const args = ["merge-base", "--is-ancestor", branch.oid, pr.headRefOid];
        const result = await exec("git", args, { cwd: at.folder, on: at.machine });
        if (result.code === 0) {
          pr.contains = branch.oid;
          break;
        }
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
  if (branch.protected || base === branch.name) return say("use", "Main branch");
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

// Only confirmed cleanup: Git's merge check can't see squash merges. Keep Git's own checkout guard.
export const deleteBranch = (at, name) => git(at, ["branch", "-D", "--", name]);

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
