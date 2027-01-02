// GitHub.com PR conversations and cleanup deliberately use the local login,
// even for a remote checkout. Changes uses the checkout host's forge instead.
import { exec } from "herdr";

// The GitHub repository a folder's remotes point to: where a fork's PRs go first, then origin.
export function repositoryOf(remotes) {
  const found = new Map();
  for (const line of remotes.split(/\r?\n/)) {
    const [, name, url] = /^(\S+)\s+(\S+)\s+\(fetch\)/.exec(line) ?? [];
    const repo = /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url ?? "")?.[1];
    if (repo) found.set(name, repo);
  }
  return found.get("upstream") ?? found.get("origin") ?? [...found.values()][0] ?? null;
}

// Only share identical reads in flight. In particular, a manual refresh or a
// deletion check must never reuse a previous judgement about a branch.
const reads = new Map();
export function invalidateGh() { reads.clear(); }

export async function localGh(args, { write = false } = {}) {
  const run = () => exec("gh", [...args, "--hostname", "github.com"], { timeout: 30000 });
  if (write) {
    invalidateGh();
    try { return await run(); }
    finally { invalidateGh(); }
  }
  const key = JSON.stringify(args);
  if (reads.has(key)) return reads.get(key);
  const pending = run();
  reads.set(key, pending);
  try { return await pending; }
  finally { if (reads.get(key) === pending) reads.delete(key); }
}
