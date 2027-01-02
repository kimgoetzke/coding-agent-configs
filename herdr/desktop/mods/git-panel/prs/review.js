import { exec } from "herdr";
import { READ, oid, parseNameStatus, parseNumstat } from "../git.js";
import { repositoryOf } from "../github-local.js";

export function checkoutGit(place, ...args) {
  return exec("git", [...READ, ...args], { cwd: place.folder, on: place.machine, timeout: 10000 });
}

// The checkout supplies objects, never the endpoints. A partial clone must not fetch on a read.
export async function comparison(place, repo, pr, current, withStats = true) {
  const { baseRefOid: base, headRefOid: to } = pr;
  if (!place?.folder || ![base, to].every((sha) => typeof sha === "string" && oid(sha)) || !current()) return null;
  const on = place.machine;
  const git = (...args) => checkoutGit(place, "--no-lazy-fetch", "--no-replace-objects", ...args);
  try {
    const [remotes, top] = await Promise.all([git("remote", "-v"), git("rev-parse", "--show-toplevel")]);
    if (remotes.code || top.code || !current() || repositoryOf(remotes.stdout)?.toLowerCase() !== repo.toLowerCase()) return null;
    const root = top.stdout.replace(/\r?\n$/, "");
    const merge = await git("merge-base", "--all", base, to);
    const from = merge.stdout.trim();
    if (!root || merge.code || !oid(from) || !current()) return null;
    const read = format => git("diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-relative", format, "-z", from, to, "--");
    const diff = await read("--name-status");
    if (diff.code || !current() || (diff.stdout && !diff.stdout.endsWith("\0"))) return null;
    const files = parseNameStatus(diff.stdout);
    if (withStats && files.length) {
      const stats = await read("--numstat").catch(() => null);
      if (!current()) return null;
      if (stats?.code === 0 && stats.stdout?.endsWith("\0")) {
        const counts = parseNumstat(stats.stdout);
        for (const file of files) if (Object.hasOwn(counts, file.path)) Object.assign(file, counts[file.path]);
      }
    }
    return { root, on, from, to, files };
  } catch {
    return null;
  }
}
