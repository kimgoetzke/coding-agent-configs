# Orchestrate in the TUI

## Identify and reconcile

Use the caller's current pane ID from `use-herdr`. In `herdr agent get <self>` read `.result.agent.agent` for your kind, not `.agent_session.kind`. If `.result.agent.name` is empty, use `herdr agent rename <self> <repo abbreviation>-herdr`. Send your harness rename command with that name to your own pane.

Use `herdr agent list` and `~/.ai/session-ledger.jsonl`. Match `session` to `.agent_session.value`, which survives pane moves. Resolve live pane and tab IDs each time. If identity is missing, keep the entry pending rather than guessing.

For adoption read `terminal_title_stripped` and `herdr agent read <pane_id> --source recent-unwrapped --lines 120`. Give unnamed agents a Herdr target with `herdr agent rename <pane_id> <name>`. Leave their harness session names alone.

## Launch

1. Find the repository folder name in `herdr workspace list` by `label`. For duplicate labels prefer the workspace already hosting an agent in that repository. If ambiguous, ask.
2. For an existing workspace use `herdr tab create --workspace <id> --cwd <repo path> --label <name> --no-focus`. Otherwise use `herdr workspace create --cwd <repo path> --label <repo> --no-focus` and reuse its first tab.
3. Run `herdr agent start <name> --kind <kind> --pane <returned pane_id> --timeout 60000`. For new Pi workers append `-- --name <name>`. For imports append instead `-- --session <path|id>` (Pi) or `-- --resume <id>` (Claude Code). Check `.agent_session.kind`: compare IDs with IDs and paths with paths. If Pi reports a path for a requested ID, verify the full ID in the transcript filename or ask the user to confirm.
4. Only new non-Pi workers need an initial harness rename if supported. For later renames and the orchestrator's own session use `herdr agent prompt <target> "<command>"` **without** `--wait`; renames start no turn. Record the worker, then send new work as a watched prompt below.

## Watch and relay

For a user-approved dialog answer use `herdr agent send-keys <target> <key>`. For results read recent unwrapped output as above. Check `SESSION_NAME:` separately from the final marker.

### Pi

Use `herdr_monitor` from the `herdr-monitor` extension. Only local Pi transcripts support reply markers. Other agents' completions can show a status card without waking Pi; offer a foreground wait instead.

- `action: "prompt"`, `target`, `prompt` sends once and watches in the background. End the turn. Marked replies, blocks and monitoring failures wake Pi or queue a follow-up. Do not poll or start a second watcher.
- `action: "status"` shows current watches and the last notice. Reloading or resuming the same session restores watches. Recover missing ones with `action: "watch"`, `target`.
- For an explicitly requested adopted watch, confirm the ledger entry and use `action: "watch"`, `target`, `reportUnmarked: true`. Unmarked replies give a status card only. Users can also run `/herdr-watch <target>`.
- `action: "unwatch"`, `target` or `/herdr-unwatch <target>` stops watching without closing.

If unavailable, suggest installing the extension and running `/reload`. Offer a foreground wait or a later status check. A detached shell cannot wake Pi.

### Claude Code or another completion callback

Run `herdr agent prompt <target> "<text>" --wait` in the background (`run_in_background` in Claude Code). On return inspect the worker. Do not wait for `done` alone: viewing the pane can turn it straight to `idle`. Waiting for `idle` alone can race submission.

For a spawned worker between background jobs with no final marker, re-arm without reporting routine activity:

```bash
herdr agent wait <target> --until working --until blocked && herdr agent wait <target> --until idle --until done --until blocked
```

When restoring a watch or observing an adopted worker by request, check `herdr agent get <target>` first. If already working, use just the second wait. Never send a prompt to arm a watch.

## Close

Resolve the worker again in `herdr agent list`. Check `herdr tab get <tab_id>` and stop any Pi watch. If the worker is the only pane, use `herdr tab close <tab_id>`; otherwise `herdr pane close <pane_id>`. Confirm it has gone from the inventory.
