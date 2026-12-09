---
name: use-herdr
description: Opens Herdr tabs or panes for this or another repository, starts another coding agent in them, sends it a prompt, waits for it and reads its reply through the herdr CLI. Use when the user asks to open a new tab or terminal, start or spawn an agent, run agents side by side, or mentions Herdr.
---

# Use Herdr

Herdr (https://herdr.dev) is a terminal multiplexer for coding agents. It arranges terminals into workspaces, tabs and panes, and it knows when a pane is running an agent. Its CLI talks to the session the current agent runs in.

For anything not covered here, ask the installed binary. `herdr --skill` prints the full agent guide. `herdr <group>` with no subcommand (for example `herdr tab`) prints that group's commands and exits with status 2. Never run bare `herdr`: it attaches the TUI (terminal UI).

## Check first

```bash
test "${HERDR_ENV:-}" = 1
```

If this fails, you are not inside Herdr. Say so, and do not control Herdr from outside it. On Windows, see [Windows Terminal fallback](#windows-terminal-fallback).

Herdr sets the caller's IDs in `HERDR_WORKSPACE_ID`, `HERDR_TAB_ID` and `HERDR_PANE_ID`. IDs look like `w1`, `w1:t1`, `w1:p1`. Read them from JSON responses; never guess them.

## Start an agent in a new tab

1. Create the tab. `--cwd` sets the repository it opens in:

   ```bash
   herdr tab create --workspace "$HERDR_WORKSPACE_ID" --cwd <repo path> --label <label> --no-focus
   ```

   Take the pane ID from `.result.root_pane.pane_id`.

2. Start the agent. The name must match `[a-z][a-z0-9_-]{0,31}` and be unique among live agents:

   ```bash
   herdr agent start <name> --kind <agent> --pane <pane_id> --timeout 60000
   ```

   It returns once the agent is ready for input. `agent_not_ready` means the agent is stuck at a startup prompt (folder trust, for example). Inspect it with `herdr agent read <name>` and ask the user before answering it. Arguments for the agent CLI itself go after `--`. Run `herdr agent` to list agents, such as `claude`, `codex` or `gemini`.

3. Send the prompt and wait:

   ```bash
   herdr agent prompt <name> "<text>" --wait --timeout 120000
   ```

   `--wait` returns when the agent's status is `idle`, `done` or `blocked`. `blocked` means it is waiting at an approval or question dialog. Read it and ask the user before you send keys. A timeout does not prove the prompt was never delivered, so read the pane before you send the prompt again.

4. Read the reply:

   ```bash
   herdr agent read <name> --source recent-unwrapped --lines 120
   ```

   Use at least 120 lines. A 30-line read returned only blank rows and the input box, and missed the reply.

Run `herdr agent get <name>` to see an agent's status. Run `herdr agent send-keys <name> esc` (or `ctrl+c`) to work its UI.

## Tab or pane

Open a tab when the user asks for one or the work is in another repository. Otherwise Herdr's default is a sibling pane in the current tab:

```bash
herdr pane layout --pane "$HERDR_PANE_ID"
herdr pane split --current --direction right --cwd <repo path> --no-focus
```

Split right if the pane is wide and down if it is tall. The new pane ID is in `.result.pane.pane_id`. For a plain command rather than an agent, use `herdr pane run <pane_id> "<command>"`, then `herdr pane wait-output <pane_id> --match "<text>" --timeout 120000` and `herdr pane read`.

## Rules

- Keep `--no-focus` unless the user asks to switch to the new tab or pane.
- Close only the tabs and panes you created, and only when the user asks. `herdr tab close <tab_id>` closes a tab without asking for confirmation.
- Never run `herdr server stop`, and never kill the Herdr process.

## Windows and WSL

### Windows (Git Bash or PowerShell)

Tested on Windows 11 with Git Bash.

- `herdr.exe` is on `PATH` under `~/.herdr/packages/standalone/releases/<version>-x86_64-pc-windows-msvc/`. The socket is `%APPDATA%\herdr\herdr.sock` and the config is `%APPDATA%\herdr\config.toml`.
- Give `--cwd` a Windows path, such as `C:\Users\<user>\projects\<repo>`. That form works. In Git Bash, `pwd -W` prints the current directory in Windows form. Passing `$PWD` (`/c/...`) is untested.
- JSON responses contain Windows paths with escaped backslashes (`"C:\\Users\\..."`). Parse them with `jq`, not string matching.
- For Codex on Windows, Herdr sends a paste boundary before Enter, so `agent prompt` works whatever the prompt length.
- In Git Bash, prefix `herdr` with `MSYS_NO_PATHCONV=1` when a prompt starts with `/` (for example a slash command). Without it, Git Bash treats the whole argument as a Unix path list before `herdr.exe` sees it. `/monitor-pr-for-feedback https://...` arrived as `C:\Program Files\Git\monitor-pr-for-feedback https;\\...`, with every `/` turned into `\` and every `:` into `;`. PowerShell does not do this.

### Windows Terminal fallback

Use this only when `HERDR_ENV` is not set. `wt.exe` opens a tab, but it cannot send further prompts, wait for the agent or read its output:

```bash
wt.exe -w 0 new-tab --title "<label>" -d "<repo path>" pwsh -NoExit -Command "<agent> '<prompt>'"
```

`wt` treats `;` as its own command separator, so escape it as `\;` inside the prompt.

### WSL

Not tested. WSL only passes Windows environment variables through when `WSLENV` lists them, so `HERDR_ENV` and the `HERDR_*` IDs are likely missing inside a WSL shell. Run the `HERDR_ENV` check first, and tell the user if it fails rather than guessing the socket path.
