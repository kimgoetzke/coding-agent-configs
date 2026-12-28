# Orchestrate on Desktop

Use the terminal and layout commands in `use-herdr`'s Desktop reference. Do not use the TUI's `herdr_monitor`, even if installed.

## Identify and reconcile

- Your address is `$HC_TERMINAL_ID`, your kind is `.status.app` from `hc get`, and your pane and tab come from `herdr-app ls`. Require a matching window for visible orchestration. Leave the user's existing tab names intact.
- Start with `hc ls --json` and inspect entries with `.agent`. Match `.address` to the window's `.terminal`, never to `.pane`. Adopt visible coding agents on the same core, excluding yourself, not every shell or hidden helper. Use the tab name, `.foreground.cwd` and `hc read` for inferred goals. Use the terminal name or a ledger alias for unnamed agents. Target by address, not alias.
- In `~/.ai/session-ledger.desktop.jsonl` store `session` as an object with `core` (`$HC_TERMINAL_SOCKET`), `address`, `created_ms`, `app` (`.status.app`) and `pid` (`.foreground.pid`) from `hc get`. For Pi also store `session.pi_id` as described below. Pause if the core or process identity is uncertain.
- Reconcile only this core. A missing pane or missing status does not prove exit. Check tracked addresses with `hc get` or `hc ls --all --json`. Keep hidden live workers in the ledger. Report replacements and re-adopt them without carrying over `spawned` privileges.

## Verify the Pi conversation

`/new` and `/resume` can change conversations without changing the PID. Verify `session.pi_id` before attributing a reply and immediately before each task, rename or closure, even after approval.

1. Require matching process fields and an `idle` or `done` Pi prompt without a draft or dialog. Never probe on passive adoption. Treat legacy entries without `pi_id` as unverified, not `spawned`. For adopted or unverified workers get permission to check and confirm the intended conversation before binding its ID.
2. Compare `hc read <address> --lines 120` before and after `hc send <address> /session` (no `--wait`; `started: false` is normal). Use only the full `ID:` from a **new** `Session Info` block. Stop if missing, stale or ambiguous.
3. If the ID differs, cancel pending actions and watches. Report the switch and record the replacement as `adopted` without carrying over goals, approvals or auto-close rights.

## Launch

Match a local space by `.folder` in `herdr-app ls`, not the selected tab. If several match, prefer the caller's space, otherwise ask. Use `tab.new` there. If none matches, create a named `space.new` for the repository and use its first tab. Use the `use-herdr` examples with `--focus false`, an explicit worker name and `--argv` as a JSON array of the interactive command and arguments.

Track the returned address immediately. Verify the agent kind and current folder. Relay any startup dialog.

- New Pi worker: use `--argv '["pi"]'` **without** `--task`. At the first idle prompt, record the process fields and fresh `/session` ID as `session.pi_id`, then send the brief once with `hc send --if idle <address> "$brief"`. Never infer the original ID from a later reply.
- Other new workers: include `--task "$brief"` at launch. Record their identity and check delivery as in `use-herdr`.
- Import: put resume arguments in `--argv` and omit `--task`. For Pi use `--session <path|id>` and verify the requested path or ID against fresh `Session Info` before saving the full ID as `adopted`. For other agents confirm the resumed session from their output or with the user.

Use the tab name immediately. After the first settled turn, send the harness rename with `hc send <address> "<command>"` without `--wait`, unless the worker supplied a different `SESSION_NAME:` (use that instead). Never rename a busy or blocked session.

## Watch and relay

Desktop tabs launched by the app need not be your children. Do not rely on parent notifications or `hc wait --children` for them.

- Give spawned workers your **literal** address, app and foreground PID, not the worker's `$HC_TERMINAL_ID`. Include: “Before finishing, check `hc get <orchestrator-address>`. Only if the app and foreground PID still match and the state is idle or working, send a short report with `hc send --if <observed-state> <orchestrator-address> "<report>"`. Pass the report as one quoted argument. Otherwise leave it in your reply. Never retry a failed notification.” A report is a cue to check the worker, not proof of completion.
- Use `hc wait <address>` for a `working` agent, not as a persistent watch. For idle agents offer a later status check. Use `hc send --wait <address> "<text>"` for authorised follow-ups. Run waits in the background with a completion callback, otherwise in the foreground. Don't promise automatic wake-ups.
- On return inspect `hc get` and `hc read`. Verify a new turn or actual reply: initial `idle` is not completion. Handle `blocked`, `error` and unexpected exit explicitly. Do not send an adopted worker a reporting instruction just to watch it.

## Close

Check the current pane mapping and dependent children. Stop if closure could end anything else. Recheck identity, including a fresh `/session` match for Pi, immediately before closing. For a visible worker close only its pane with `herdr-app do pane.close --pane <pane_id>`, never the whole space. If hidden, get explicit confirmation before using `hc kill <address>`. Verify the exit with `hc` before removing the entry.
