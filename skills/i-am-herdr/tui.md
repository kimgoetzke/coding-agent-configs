# Orchestrate in the TUI

## Identify and reconcile

Use the caller's current pane ID from `use-herdr`. In `herdr agent get <self>` read `.result.agent.agent` for your kind, not `.agent_session.kind`. Your `session` is `.agent_session.value`. Your `server` is `.socket` from `herdr status server --json`.

Use `herdr agent list` and `$HOME/.ai/herdr/tui/`. Match `session` to `.agent_session.value`, which survives pane moves. Resolve live pane and tab IDs each time. If identity is missing, keep the entry pending rather than guessing.

An orchestrator is live if its header `session` is in `herdr agent list` or a live agent has its name. A live agent named `herdr` or `herdr-*` that no readable file names or lists as a worker is a live orchestrator with unknown scope. Ownership lives only in registry files.

Publish yourself with `herdr agent rename <self> <orchestrator name>`. Skip this if `herdr agent get <self>` already shows that name. Otherwise note its `.result.agent.name` first. Herdr keeps live agent names unique and clears a name when its agent exits, so a rename that fails because the name is taken means your name is live: refuse. Unpublish by renaming yourself back to the noted name, or with `herdr agent rename <self> --clear` if there was none or it is now taken. Once reconcile step 2 has passed, send your harness rename command with your orchestrator name to your own pane, unless the user or a launch argument named the harness session. An automatically generated title does not count. If unsure, rename.

For adoption read `terminal_title_stripped` and `herdr agent read <pane_id> --source recent-unwrapped --lines 120`. Give unnamed agents a Herdr target with `herdr agent rename <pane_id> <name>`. Leave their harness session names alone.

## Launch

1. Find the repository folder name in `herdr workspace list` by `label`. For duplicate labels prefer the workspace already hosting an agent in that repository. If ambiguous, ask.
2. For an existing workspace use `herdr tab create --workspace <id> --cwd <repo path> --label <name> --no-focus`. Otherwise use `herdr workspace create --cwd <repo path> --label <repo> --no-focus` and reuse its first tab. For a worker in a shared repository use `herdr worktree create --cwd <repo path> --branch <name> --base main --label <name> --no-focus` instead, record the returned workspace ID as `workspace` and reuse its first tab. Never add `--trust-repository` without the user's approval.
3. Run `herdr agent start <name> --kind <kind> --pane <returned pane_id> --timeout 60000`. For imports append `-- --resume <id>` (Claude Code) or see [Pi](pi.md). Check `.agent_session.kind`: compare IDs with IDs and paths with paths.
4. New workers not already named by their launch arguments need an initial harness rename if supported. For later renames and the orchestrator's own session use `herdr agent prompt <target> "<command>"` **without** `--wait`; renames start no turn. Record the worker, then send new work as a watched prompt below.

## Watch and relay

For a user-approved dialog answer use `herdr agent send-keys <target> <key>`. For results read recent unwrapped output as above. Check `SESSION_NAME:` separately from the final marker. Pi orchestrators follow [Pi](pi.md).

Otherwise run `herdr agent prompt <target> "<text>" --wait` as a background job with a completion callback (`run_in_background` in Claude Code). Without a callback, for example in Codex, run it in the foreground with `--timeout` (milliseconds) below the harness's command limit. After a timeout, re-arm with the waits below, each with `--timeout` too, and never resend. On return inspect the worker. Do not wait for `done` alone: viewing the pane can turn it straight to `idle`. Waiting for `idle` alone can race submission.

For a spawned worker between background jobs with no final marker, re-arm without reporting routine activity:

```bash
herdr agent wait <target> --until working --until blocked && herdr agent wait <target> --until idle --until done --until blocked
```

When restoring a watch or observing an adopted worker by request, check `herdr agent get <target>` first. If already working, use just the second wait. Never send a prompt to arm a watch.

## Close

Resolve the worker again in `herdr agent list`. Check `herdr tab get <tab_id>` and stop any watch. If the worker is the only pane, use `herdr tab close <tab_id>`; otherwise `herdr pane close <pane_id>`. Confirm it has gone from the inventory. For an approved worktree removal, run `herdr worktree remove --workspace <workspace>` if that workspace still exists in `herdr workspace list`, never with `--force`. If it has gone, delegate removal to a worker.
