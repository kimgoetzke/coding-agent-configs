# Orchestrate on Desktop

Use the terminal and layout commands in `use-herdr`'s Desktop reference.

## Identify and reconcile

- Your address is `$HC_TERMINAL_ID`, your kind is `.status.app` from `hc get`, and your pane and tab come from `herdr-app ls`. Require a matching window for visible orchestration. Leave the user's existing tab names intact.
- Pi orchestrators name their own session as in [Pi](pi.md).
- Start with `hc ls --json` and inspect entries with `.agent`. Match `.address` to the window's `.terminal`, never to `.pane`. Adopt visible coding agents on the same core, excluding yourself, not every shell or hidden helper. Use the tab name, `.foreground.cwd` and `hc read` for inferred goals. Use the terminal name or a registry alias for unnamed agents. Target by address, not alias.
- In `$HOME/.ai/herdr/desktop/` store `session`, for yourself and each worker, as an object with `core` (`$HC_TERMINAL_SOCKET`), `address`, `created_ms`, `app` (`.status.app`) and `pid` (`.foreground.pid`) from `hc get`. Pi workers also need `session.pi_id`. Pause if the core or process identity is uncertain.
- Your `server` is `$HC_TERMINAL_SOCKET`. Reconcile only this core. A missing pane or missing status does not prove exit. Check tracked addresses with `hc get` or `hc ls --all --json`. Keep hidden live workers in the registry. Report replacements and re-adopt them without carrying over `spawned` privileges.

## Orchestrators and ownership

Labels decide liveness, scope and ownership because every client of the core sees them, whatever its home folder. Files hold goals and notes. Label values are plain text, without quotes, so they survive every shell. Keys use `orch.` because the app owns `herdr.`.

- Publish yourself with `hc label "$HC_TERMINAL_ID" orch.orchestrator=<name> orch.pid=<.foreground.pid> orch.started=<started> orch.scope=<scope> orch.repos=<repo>,<repo> orch.shared=<repo>,<repo>`. Update the labels when your scope changes. Unpublish by setting each key to empty, e.g. `orch.orchestrator=`.
- `hc ls --json` omits labels. Read `.labels` and `.foreground.pid` with `hc get <address> --json` for each agent terminal it lists. A terminal with an `orch.orchestrator` label is a live orchestrator while its `orch.pid` matches the terminal's current `.foreground.pid`. Otherwise the label is stale; labels survive the agent's exit.
- After recording a worker, run `hc label <address> orch.owner=<your name>`. An agent with a live orchestrator's `orch.owner` belongs to it, even if you cannot read its file.

## Launch

Choose the space in this order. Never infer it from focus or the space name.

1. Find the caller's space by `$HC_TERMINAL_ID` in `herdr-app ls`. If the caller's `.foreground.cwd` from `hc get "$HC_TERMINAL_ID" --json` matches the requested repository, use that space. This takes priority even if its `.folder` differs or another space matches. A space's `.folder` is its starting directory, not the terminal's current directory.
2. Otherwise match local spaces by `.folder`. If several match, prefer the caller's space if among them, otherwise ask.
3. Only if neither rule finds a space, create a named `space.new` for the repository and use its first tab.

For an existing space use `tab.new --space "$space" --folder "$repo"` with the chosen space ID. Follow the `use-herdr` examples with `--focus false`, an explicit worker name and `--argv` as a JSON array of the interactive command and arguments.

Track the returned address immediately. Verify the agent kind and current folder. Relay any startup dialog.

- New workers: include `--task "$brief"` at launch unless [Pi](pi.md) says otherwise. Record their identity and check delivery as in `use-herdr`.
- Shared repository: Desktop has no worktree command. Have a scout run `git worktree add ../<repo>-<name> -b <name> main` in the repository and report the full path. Choose the space with the repository path as above, then launch the worker with `--folder` set to the worktree path.
- Import: put resume arguments in `--argv` and omit `--task`. Confirm the resumed session from the worker's output or with the user. For Pi see [Pi](pi.md).

For new workers not already named by their launch arguments, set the harness name after the first settled turn if supported.

Between terminals `hc send` can wrap slash commands as chat messages. At a verified idle or done worker prompt with no draft or dialog, use `hc keys` instead, e.g. `hc keys t7 / n a m e space s c - f i x enter` for `/name sc-fix`. Pass each character as one key (`space` for spaces), reject control characters and verify the new title. Never pass a proposed name as a list of key commands.

## Watch and relay

Pi orchestrators watching Pi workers follow [Pi](pi.md). Otherwise send authorised tasks with `hc send --wait <address> "<text>"` as a background job with a completion callback. Without one, pass `--timeout` (seconds) below the harness's command limit. After a timeout, use `hc wait <address> --timeout <seconds>` and never resend. Use `hc wait <address>` for working agents, not as a persistent watch. App tabs need not be your children. Inspect `hc get` and `hc read` on return; initial idle is not completion. Offer later checks for idle workers. Check current identity and state on every return. Report blocks, errors and paused watches. A return does not authorise input.

## Close

Check the current pane mapping and dependent children. Stop if closure could end anything else. Recheck identity immediately before closing. For a visible worker close only its pane with `herdr-app do pane.close --pane <pane_id>`, never the whole space. If hidden, get explicit confirmation before using `hc kill <address>`. Verify the exit with `hc` before removing the entry. Delegate an approved worktree removal to a worker.
