---
name: use-herdr
description: Controls Herdr TUI and Desktop tabs, panes and coding agents. Use when the user mentions Herdr, asks to open a tab or terminal, or wants to start or coordinate agents.
---

# Use Herdr

Identify the calling terminal from its environment, not installed binaries, the focused window or `TERM_PROGRAM`. Check both markers before running any Herdr command:

```bash
case "${HERDR_ENV:-}:${HC_TERMINAL_ID:+set}" in
  1:set) echo ambiguous ;;
  1:)    echo tui ;;
  *:set) echo desktop ;;
  *)     echo outside ;;
esac
```

In PowerShell inspect `$env:HERDR_ENV` and `$env:HC_TERMINAL_ID`.

- `tui` (only `HERDR_ENV=1`): read [tui.md](tui.md).
- `desktop` (only a non-empty `HC_TERMINAL_ID`): read [desktop.md](desktop.md).
- `ambiguous` (both): stop and ask which enclosing session the user wants. Verify that caller before acting.
- `outside` (neither): report that you cannot identify a Herdr session and stop. For a Windows tab outside Herdr only, see the [Windows Terminal fallback](tui.md#windows-terminal-fallback).

Launch the agent the user names. Otherwise launch the same kind as yourself (Claude Code `claude`, Pi `pi`, Codex `codex`).

For every **new** Pi worker, pass `--name <worker-name>` to Pi itself at launch. A Herdr name or tab title does not name the Pi session. Match the worker name, e.g. `cac-monitor-test`. Preserve adopted and resumed session names.

Use only the selected backend. If verification fails, stop rather than trying the other backend or guessing a socket. Use explicit IDs from live responses. Never answer approval prompts without the user's decision, resend on an uncertain delivery, or stop a server to fix a failed command.
