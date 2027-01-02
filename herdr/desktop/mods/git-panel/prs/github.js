// Everything asked of GitHub, through the `gh` CLI and its login, and what the answers mean.
// `gh` always runs on this computer, also for spaces on other machines. No view state here.
import { invalidateGh, localGh } from "../github-local.js";

export const STATES = {
  open: ["OPEN"],
  merged: ["MERGED"],
  closed: ["CLOSED"],
  all: ["OPEN", "CLOSED", "MERGED"],
};

const CARD = `id number title url state isDraft updatedAt headRefName isCrossRepository reviewDecision author{login}
  commits(last:1){nodes{commit{statusCheckRollup{state}}}}`;
const OLDER = "totalCount pageInfo{hasPreviousPage startCursor}";
// The three places GitHub keeps what people said. Each is read newest page first.
const TALK = {
  comments: `${OLDER} nodes{id body url createdAt author{login}}`,
  reviews: `${OLDER} nodes{id body url state submittedAt author{login}}`,
  reviewThreads: `${OLDER} nodes{id path line originalLine diffSide isResolved isOutdated viewerCanReply viewerCanResolve viewerCanUnresolve
    comments(first:100){totalCount nodes{id body url state createdAt diffHunk author{login}}}}`,
};
const PAGES = 20; // 2,000 of each kind; past that the panel says so.
// Windows caps a whole command line at 32,767 characters, and the reply travels on it.
export const REPLY_LIMIT = 20000;

const listQuery = (state) => `query($owner:String!,$name:String!,$after:String,$branch:String!,$hasBranch:Boolean!){
  repository(owner:$owner,name:$name){
    pullRequests(states:[${STATES[state].join(",")}],first:50,after:$after,orderBy:{field:UPDATED_AT,direction:DESC}){
      totalCount pageInfo{hasNextPage endCursor} nodes{${CARD}}}
    mine:pullRequests(headRefName:$branch,states:[OPEN],first:10) @include(if:$hasBranch){nodes{${CARD}}}}}`;

const DETAIL = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){
  id number title url body state isDraft createdAt updatedAt headRefName baseRefName baseRefOid headRefOid additions deletions changedFiles
  reviewDecision mergeable author{login}
  reviewRequests(first:50){nodes{requestedReviewer{... on User{login} ... on Team{name}}}}
  commits(last:1){nodes{commit{statusCheckRollup{state contexts(first:100){totalCount nodes{__typename
    ... on CheckRun{name status conclusion detailsUrl checkSuite{workflowRun{workflow{name}}}}
    ... on StatusContext{context state targetUrl}}}}}}}
  ${Object.entries(TALK).map(([kind, fields]) => `${kind}(last:100){${fields}}`).join("\n  ")}}}}`;

// Runs one query. `-f` sends a value as plain text, so nothing in a reply is read as a file or a number.
export async function graphql(query, text = {}, typed = {}, { write = false } = {}) {
  const args = ["api", "graphql", "-f", `query=${query}`];
  for (const [key, value] of Object.entries(text)) if (value != null) args.push("-f", `${key}=${value}`);
  for (const [key, value] of Object.entries(typed)) args.push("-F", `${key}=${value}`);
  let result;
  try {
    result = await localGh(args, { write });
  } catch (error) {
    throw new Error(`Couldn't run the GitHub CLI (gh): ${error.message ?? error}`);
  }
  let answer = null;
  try {
    answer = JSON.parse(result.stdout);
  } catch {
    /* Not JSON: stderr says what went wrong. */
  }
  const failed = result.code !== 0 || answer?.errors?.length;
  // A read can come back whole but for a part this login may not see, such as a team's name.
  const usable = !write && (answer?.data?.repository || answer?.data?.node);
  if (!answer?.data || (failed && !usable))
    throw new Error(answer?.errors?.[0]?.message || (result.stderr ?? "").trim() || "GitHub didn't answer");
  return answer.data;
}

const nameOf = (repo) => {
  const [owner, name] = repo.split("/");
  return { owner, name };
};

export async function readList(repo, state, branch, after = null) {
  const data = await graphql(
    listQuery(state),
    { ...nameOf(repo), after, branch: branch ?? "" },
    { hasBranch: Boolean(branch) && !after },
  );
  const { nodes, totalCount, pageInfo } = data.repository.pullRequests;
  return {
    items: nodes.map(card),
    total: totalCount,
    next: pageInfo.hasNextPage ? pageInfo.endCursor : null,
    // A fork's branch can share the name; only this repository's own counts as yours.
    mine: (data.repository.mine?.nodes ?? []).filter((pr) => !pr.isCrossRepository).map(card),
  };
}

const card = (pr) => ({ ...pr, checks: rollup(pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state) });

export async function readPR(repo, number, current = () => true) {
  const data = await graphql(DETAIL, nameOf(repo), { number });
  const pr = data.repository.pullRequest;
  if (!pr) throw new Error(`#${number} wasn't found`);
  const missing = [];
  for (const [kind, fields] of Object.entries(TALK)) {
    let page = pr[kind];
    let nodes = page.nodes;
    for (let i = 1; page.pageInfo.hasPreviousPage && i < PAGES; i++) {
      if (!current()) return null;
      const more = await graphql(
        `query($id:ID!,$before:String!){node(id:$id){... on PullRequest{${kind}(last:100,before:$before){${fields}}}}}`,
        { id: pr.id, before: page.pageInfo.startCursor },
      );
      page = more.node[kind];
      nodes = [...page.nodes, ...nodes];
    }
    if (page.pageInfo.hasPreviousPage) missing.push(kind);
    pr[kind] = nodes.filter(Boolean);
  }
  if (pr.reviewThreads.some((t) => t.comments.totalCount > t.comments.nodes.length)) missing.push("replies");
  const contexts = pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts;
  return {
    ...pr,
    threads: pr.reviewThreads.map((t) => ({ ...t, comments: t.comments.nodes })),
    checks: (contexts?.nodes ?? []).filter(Boolean).map(check).sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state)),
    checksTotal: contexts?.totalCount ?? 0,
    waitingFor: pr.reviewRequests.nodes.map((r) => r?.requestedReviewer?.login ?? r?.requestedReviewer?.name).filter(Boolean),
    missing,
  };
}

// Positions can move between reading the conversation and clicking a path.
export async function reviewIsCurrent(repo, pr, thread) {
  const position = thread ? "node(id:$thread){... on PullRequestReviewThread{id path line diffSide isOutdated}}" : "";
  invalidateGh();
  try {
    const data = await graphql(
      `query($owner:String!,$name:String!,$number:Int!${thread ? ",$thread:ID!" : ""}){
        repository(owner:$owner,name:$name){pullRequest(number:$number){id baseRefOid headRefOid}} ${position}}`,
      { ...nameOf(repo), thread: thread?.id }, { number: pr.number },
    );
    const latest = data.repository?.pullRequest;
    if (latest?.id !== pr.id || latest.baseRefOid !== pr.baseRefOid || latest.headRefOid !== pr.headRefOid) return false;
    return !thread || ["id", "path", "line", "diffSide", "isOutdated"].every((key) => data.node?.[key] === thread[key]);
  } catch {
    return false;
  }
}

// Says whether the reply is out, or waits in a review this person has started but not submitted.
export async function replyToThread(id, body) {
  const data = await graphql(
    `mutation($id:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){comment{id state}}}`,
    { id, body },
    {},
    { write: true },
  );
  const comment = data.addPullRequestReviewThreadReply?.comment;
  if (!comment?.id) throw new Error("No reply confirmation. Check GitHub before retrying.");
  return { pending: comment.state === "PENDING" };
}

export async function setResolved(id, resolved) {
  const name = resolved ? "resolveReviewThread" : "unresolveReviewThread";
  const data = await graphql(`mutation($id:ID!){${name}(input:{threadId:$id}){thread{id isResolved}}}`, { id }, {}, { write: true });
  const thread = data[name]?.thread;
  if (thread?.id !== id || thread.isResolved !== resolved) throw new Error("No thread confirmation. Check GitHub before retrying.");
  return thread.isResolved;
}

// ── What the answers mean ─────────────────────────────────────────────────

const ORDER = ["failed", "running", "passed", "skipped"];

export function rollup(state) {
  if (!state) return null;
  if (state === "SUCCESS") return "passed";
  return state === "PENDING" || state === "EXPECTED" ? "running" : "failed";
}

export function check(c) {
  if (c.__typename === "StatusContext") return { name: c.context, group: null, url: c.targetUrl, state: rollup(c.state) };
  const state =
    c.status !== "COMPLETED"
      ? "running"
      : c.conclusion === "SUCCESS"
        ? "passed"
        : ["SKIPPED", "NEUTRAL"].includes(c.conclusion)
          ? "skipped"
          : "failed";
  return { name: c.name, group: c.checkSuite?.workflowRun?.workflow?.name ?? null, url: c.detailsUrl, state };
}

// Everything said on the PR, oldest first: comments, reviews that say something, and code threads.
export function timeline(pr, unresolvedOnly = false) {
  const threads = pr.threads
    .filter((t) => t.comments.length && (!unresolvedOnly || !t.isResolved))
    .map((thread) => ({ id: thread.id, kind: "thread", at: thread.comments[0].createdAt, thread }));
  if (unresolvedOnly) return threads.sort((a, b) => a.at.localeCompare(b.at));
  const comments = pr.comments.map((c) => ({ id: c.id, kind: "comment", at: c.createdAt, comment: c }));
  // An empty "commented" review only wraps code comments, which show as threads.
  const reviews = pr.reviews
    .filter((r) => r.submittedAt && (r.body?.trim() || r.state !== "COMMENTED"))
    .map((r) => ({ id: r.id, kind: "review", at: r.submittedAt, comment: { ...r, createdAt: r.submittedAt } }));
  return [...comments, ...reviews, ...threads].sort((a, b) => a.at.localeCompare(b.at));
}

// A comment as Markdown that loads nothing from the web: pictures become links, since fetching
// one tells its server who is reading. Code is left exactly as written.
export function readable(body) {
  return (body ?? "")
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]+`)/)
    .map((part, i) =>
      i % 2
        ? part
        : part
            .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
            .replace(/<img\b[^>]*?\bsrc\s*=\s*["']?([^"'\s>]+)[^>]*>/gi, "[image]($1)")
            .replace(/<a\b[^>]*?\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, url, label) => {
              // Markdown links can't hold blank lines or other links, such as a picture made one above.
              const plain = label.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
              return `[${plain || "link"}](${url})`;
            })
            .replace(/<summary[^>]*>([\s\S]*?)<\/summary>/gi, "\n**$1**\n")
            .replace(/<br\s*\/?>/gi, "\n")
            .replace(/<\/?(?:details|sub|sup|p|div|span|picture|source|img|h[1-6]|b|i|em|strong|kbd)\b[^>]*>/gi, "")
            .replace(/\[!\[([^\]]*)\]\([^)]*\)\]\(/g, (_m, alt) => `[${alt || "image"}](`)
            .replace(/!\[([^\]]*)\]/g, (_m, alt) => `[${alt || "image"}]`)
            // GitHub's bots write link texts over several lines, which Markdown doesn't take as a link.
            .replace(/\[([^[\]]*\n[^[\]]*)\](?=\(https?:)/g, (_m, label) => `[${label.replace(/\s+/g, " ").trim() || "link"}]`),
    )
    .join("")
    .trim();
}

export function ago(iso, now = Date.now()) {
  const minutes = Math.floor((now - Date.parse(iso)) / 60000);
  if (!(minutes >= 1)) return "now";
  if (minutes < 60) return `${minutes}m`;
  return minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
}

// Deleted accounts come back without an author; GitHub calls them ghost.
export const who = (item) => item.author?.login ?? "ghost";
