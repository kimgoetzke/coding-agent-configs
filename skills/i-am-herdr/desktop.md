# Orchestrate on Desktop

Use the terminal and layout commands in `use-herdr`'s Desktop reference.

## Identify and reconcile

- Your address is `$HC_TERMINAL_ID`, your kind is `.status.app` from `hc get`, and your pane and tab come from `herdr-app ls`. Require a matching window for visible orchestration. Leave the user's existing tab names intact.
- On invocation, if your own Pi session is unnamed (`hc get` shows the default title `π - <folder>`), run `hc send "$HC_TERMINAL_ID" "/name <repo abbreviation>-herdr"` once without `--wait`. Preserve existing session names. Verify the new title; `started: false` is normal for slash commands.
- Start with `hc ls --json` and inspect entries with `.agent`. Match `.address` to the window's `.terminal`, never to `.pane`. Adopt visible coding agents on the same core, excluding yourself, not every shell or hidden helper. Use the tab name, `.foreground.cwd` and `hc read` for inferred goals. Use the terminal name or a ledger alias for unnamed agents. Target by address, not alias.
- In `~/.ai/session-ledger.desktop.jsonl` store `session` as an object with `core` (`$HC_TERMINAL_SOCKET`), `address`, `created_ms`, `app` (`.status.app`) and `pid` (`.foreground.pid`) from `hc get`. For Pi also store `session.pi_id` as described below. Pause if the core or process identity is uncertain.
- Reconcile only this core. A missing pane or missing status does not prove exit. Check tracked addresses with `hc get` or `hc ls --all --json`. Keep hidden live workers in the ledger. Report replacements and re-adopt them without carrying over `spawned` privileges.

## Verify the Pi conversation

`/new` and `/resume` can change conversations without changing the PID. Verify `session.pi_id` before attributing a reply and immediately before each task, rename or closure, even after approval.

1. Require matching process fields. Read `hc get <address> --json` and parse the JSON string in `.labels["pi.monitor"]`. Require its `pid` to match `.foreground.pid`. Its `id` is the Pi conversation ID. Never grant spawned privileges to legacy entries without `pi_id`.
2. Only if the worker lacks the extension, use `hc keys <address> / s e s s i o n enter` at an idle or done prompt with no draft or dialog. Require a fresh `Session Info` block in `hc read` and use the full `ID:`. Never send this on passive adoption. Get permission before probing adopted workers. Stop on a stale or ambiguous identity.
3. If the ID differs, cancel pending actions and watches. Report the switch and record the replacement as `adopted` without carrying over goals, approvals or auto-close rights.

## Launch

Choose the space in this order. Never infer it from focus or the space name.

1. Find the caller's space by `$HC_TERMINAL_ID` in `herdr-app ls`. If the caller's `.foreground.cwd` from `hc get "$HC_TERMINAL_ID" --json` matches the requested repository, use that space. This takes priority even if its `.folder` differs or another space matches. A space's `.folder` is its starting directory, not the terminal's current directory.
2. Otherwise match local spaces by `.folder`. If several match, prefer the caller's space if among them, otherwise ask.
3. Only if neither rule finds a space, create a named `space.new` for the repository and use its first tab.

For an existing space use `tab.new --space "$space" --folder "$repo"` with the chosen space ID. Follow the `use-herdr` examples with `--focus false`, an explicit worker name and `--argv` as a JSON array of the interactive command and arguments.

Track the returned address immediately. Verify the agent kind and current folder. Relay any startup dialog.

- New Pi worker: use the named `--argv` from `use-herdr` (e.g. `--argv '["pi","--name","sc-jwt-cache"]'`) **without** `--task`. At the first idle prompt, record the process fields and Pi ID (`session.pi_id`), then send the brief once as below. Never infer the original ID from a later reply.
- Other new workers: include `--task "$brief"` at launch. Record their identity and check delivery as in `use-herdr`.
- Import: put resume arguments in `--argv` and omit `--task`. For Pi use `--session <path|id>` and verify the requested path or ID against the label's `file` or `id`, or fresh `Session Info` before saving the full ID as `adopted`. For other agents confirm the resumed session from their output or with the user.

Pi starts named. Rename it only for a different `SESSION_NAME:`. For other new workers, set the harness name after the first settled turn if supported.

Between terminals `hc send` can wrap slash commands as chat messages. At a verified idle or done worker prompt with no draft or dialog, use `hc keys` instead, e.g. `hc keys t7 / n a m e space s c - f i x enter` for `/name sc-fix`. Pass each character as one key (`space` for spaces), reject control characters and verify the new title. Never pass a proposed name as a list of key commands.

## Watch and relay

For a Pi worker with a verified `pi.monitor` label and transcript, use `herdr_monitor` when available. Target its terminal address, not its tab name or pane. Pass the ledger's `session.pi_id` as `sessionId` for prompts and watches.

- `action: "prompt"`, `target`, `sessionId`, `prompt` submits once and watches. End the turn. Never add a second watcher, a reverse `hc send` report or an automatic retry.
- `action: "status"` shows restored watches. Use `action: "watch"` to recover a missing watch or observe an adopted worker by request (`reportUnmarked: true` for a status card without a marker). Use `action: "unwatch"` before closing or dropping a replaced session.
- Check current identity and state on notifications. Report blocks, errors and paused watches. A notice does not authorise input.

Without the monitor, send authorised tasks with `hc send --wait <address> "<text>"`. Use `hc wait <address>` for working agents, not as a persistent watch. App tabs need not be your children. Inspect `hc get` and `hc read` on return; initial idle is not completion. Offer later checks for idle workers.

## Close

Check the current pane mapping and dependent children. Stop if closure could end anything else. Recheck identity, including a fresh Pi conversation ID match, immediately before closing. For a visible worker close only its pane with `herdr-app do pane.close --pane <pane_id>`, never the whole space. If hidden, get explicit confirmation before using `hc kill <address>`. Verify the exit with `hc` before removing the entry.
