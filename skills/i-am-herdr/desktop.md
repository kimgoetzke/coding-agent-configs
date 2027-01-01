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

Check scope and ownership before every launch, including scouts and imports. Set `SKILL_DIR` to the absolute directory containing this reference, `repo` to the absolute main checkout root and `folder` to the worker's actual directory (normally `repo`). Run the read-only resolver for the host OS:

- Linux/macOS: `sh "$SKILL_DIR/scripts/resolve-space.sh" "$repo"` (keep `herdr-json.awk` beside the script).
- Windows, from PowerShell: `powershell.exe -NoProfile -NonInteractive -File "$SKILL_DIR\scripts\resolve-space.ps1" "$repo"`.

Both use Herdr's `hc` and `herdr-app`, plus system tools. They read `.git` and linked worktree pointers without running Git.

The resolver matches the caller by terminal ID. **Same repository, including subdirectories and linked worktrees: always reuse the caller's space. Never create another.** For a different repository it prefers a space's first live terminal, then other live terminals. Skip only confirmed finished or exited terminals. Names, focus and `.folder` (the starting directory) do not decide placement.

The resolver checks the decision twice and compares space membership before and after. It stops on an unknown caller checkout, broken worktree metadata, incomplete inventory or changed routing. Use the result immediately. If the layout changes or you pause before launching, resolve again.

- `action: "tab"`: use the returned `space` ID.
- `action: "ask", reason: "ambiguous"`: show only the candidate spaces and ask which to use. Do not create a space.
- `action: "ask", reason: "unmatched"`: ask for an existing local space or explicit permission to create one. Only this result for a confirmed different repository permits `space.new`, and only with approval. Use its first tab.
- Missing helper, failed lookup, empty or unexpected output: stop and report.

After a user choice, rerun the resolver and recheck the live layout. If the result or chosen destination changed, don't act on stale approval.

Use `tab.new --space "$space" --folder "$folder"` for an existing space or `space.new --name "$project" --folder "$folder" --tab "$name"` for an approved new one. Follow `use-herdr` for `--focus false`, the worker name and `--argv`. If launch fails or delivery is uncertain, inspect the live layout and report. Never fall back to `space.new` or repeat the launch.

Track the returned address immediately. Verify its space, agent kind and current folder. Relay any startup dialog.

- New workers: include `--task "$brief"` at launch unless [Pi](pi.md) says otherwise. Record their identity and check delivery as in `use-herdr`.
- Shared repository: Desktop has no worktree command. Have a scout run `git worktree add ../<repo>-<name> -b <name> main` in the repository and report the full path. Keep `repo` set to the main checkout. Set `folder` to the reported worktree path.
- Import: put resume arguments in `--argv` and omit `--task`. Confirm the resumed session from the worker's output or with the user. For Pi see [Pi](pi.md).

For new workers not already named by their launch arguments, set the harness name after the first settled turn if supported.

Between terminals `hc send` can wrap slash commands as chat messages. At a verified idle or done worker prompt with no draft or dialog, use `hc keys` instead, e.g. `hc keys t7 / n a m e space s c - f i x enter` for `/name sc-fix`. Pass each character as one key (`space` for spaces), reject control characters and verify the new title. Never pass a proposed name as a list of key commands.

## Watch and relay

Pi orchestrators watching Pi workers follow [Pi](pi.md). Otherwise send authorised tasks with `hc send --wait <address> "<text>"` as a background job with a completion callback. Without one, pass `--timeout` (seconds) below the harness's command limit. After a timeout, use `hc wait <address> --timeout <seconds>` and never resend. Use `hc wait <address>` for working agents, not as a persistent watch. App tabs need not be your children. Inspect `hc get` and `hc read` on return; initial idle is not completion. Offer later checks for idle workers. Check current identity and state on every return. Report blocks, errors and paused watches. A return does not authorise input.

## Close

Check the current pane mapping and dependent children. Stop if closure could end anything else. Recheck identity immediately before closing. For a visible worker close only its pane with `herdr-app do pane.close --pane <pane_id>`, never the whole space. If hidden, get explicit confirmation before using `hc kill <address>`. Verify the exit with `hc` before removing the entry. Delegate an approved worktree removal to a worker.
