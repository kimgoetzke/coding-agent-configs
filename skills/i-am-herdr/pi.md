# Orchestrate with Pi

Read the section for your backend only.

## TUI

- New Pi workers: append `-- --name <name>` to `herdr agent start`. They start named, so skip the initial harness rename.
- Imports: append `-- --session <path|id>`. If Pi reports a path for a requested ID, verify the full ID in the transcript filename or ask the user to confirm.

A Pi orchestrator uses `herdr_monitor` from the `herdr-monitor` extension. Only local Pi transcripts support reply markers. Other agents' completions can show a status card without waking Pi; offer a foreground wait instead.

- `action: "prompt"`, `target`, `prompt` sends once and watches in the background. End the turn. Marked replies, blocks and monitoring failures wake Pi or queue a follow-up. Do not poll or start a second watcher.
- `action: "status"` shows current watches and the last notice. Reloading or resuming the same session restores watches. Recover missing ones with `action: "watch"`, `target`.
- For an explicitly requested adopted watch, confirm the registry entry and use `action: "watch"`, `target`, `reportUnmarked: true`. Unmarked replies give a status card only. Users can also run `/herdr-watch <target>`.
- `action: "unwatch"`, `target` or `/herdr-unwatch <target>` stops watching without closing. Unwatch before closing.

If unavailable, suggest installing the extension and running `/reload`. Offer a foreground wait or a later status check. A detached shell cannot wake Pi.

## Desktop

Once reconcile step 2 has passed, if your own Pi session is unnamed (`hc get` shows the default title `π - <folder>`), run `hc send "$HC_TERMINAL_ID" "/name <orchestrator name>"` once without `--wait`. Verify the new title; `started: false` is normal for slash commands.

### Verify the Pi conversation

`/new` and `/resume` can change conversations without changing the PID. Verify `session.pi_id` before attributing a reply and immediately before each task, rename or closure, even after approval.

1. Require matching process fields. Read `hc get <address> --json` and parse the JSON string in `.labels["pi.monitor"]`. Require its `pid` to match `.foreground.pid`. Its `id` is the Pi conversation ID. Never grant spawned privileges to entries without `pi_id`.
2. Only if the worker lacks the extension, use `hc keys <address> / s e s s i o n enter` at an idle or done prompt with no draft or dialog. Require a fresh `Session Info` block in `hc read` and use the full `ID:`. Never send this on passive adoption. Get permission before probing adopted workers. Stop on a stale or ambiguous identity.
3. If the ID differs, cancel pending actions and watches. Report the switch and record the replacement as `adopted` without carrying over goals, approvals or auto-close rights.

### Launch

- New Pi worker: use the named `--argv` from `use-herdr` (e.g. `--argv '["pi","--name","sc-jwt-cache"]'`) **without** `--task`. At the first idle prompt, record the process fields and Pi ID (`session.pi_id`), then send the brief once. Never infer the original ID from a later reply. Pi starts named; rename it only for a different `SESSION_NAME:`.
- Import: use `--session <path|id>` and verify the requested path or ID against the label's `file` or `id`, or fresh `Session Info`, before saving the full ID as `adopted`.

### Watch

For a Pi worker with a verified `pi.monitor` label and transcript, use `herdr_monitor` when available. Target its terminal address, not its tab name or pane. Pass the registry's `session.pi_id` as `sessionId` for prompts and watches.

- `action: "prompt"`, `target`, `sessionId`, `prompt` submits once and watches. End the turn. Never add a second watcher, a reverse `hc send` report or an automatic retry.
- `action: "status"` shows restored watches. Use `action: "watch"` to recover a missing watch or observe an adopted worker by request (`reportUnmarked: true` for a status card without a marker). Use `action: "unwatch"` before closing or dropping a replaced session.
- Check current identity and state on notifications. A notice does not authorise input.

Without the monitor, use the generic Desktop watch. Before closing a Pi worker, also require a fresh Pi conversation ID match.
