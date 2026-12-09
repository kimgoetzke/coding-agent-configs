---
name: use-herdr
description: Opens Herdr tabs or panes for this or another repository, starts another coding agent in them, sends it a prompt, waits for it and reads its reply through the herdr CLI. Use when the user asks to open a new tab or terminal, start or spawn an agent, run agents side by side, or mentions Herdr.
---

# Use Herdr

Herdr (https://herdr.dev) is a terminal multiplexer for coding agents.

1. Run `test "${HERDR_ENV:-}" = 1`. If it fails, you are not inside Herdr. Say so, and do not control Herdr from outside it. On Windows, see [Windows Terminal fallback](#windows-terminal-fallback).
2. Run `herdr --skill` and follow the guide it prints. It matches the installed version and covers commands, IDs, agent states, waiting and safety rules.
3. Apply the additions below, which the guide does not cover.

## Additions to the Herdr guide

- Work in another repository counts as the user asking for a different location: open a tab there with `herdr tab create --cwd <repo path>`.
- Pass `--timeout 60000` to `herdr agent start`. Its default is 30 seconds.

## Windows (Git Bash or PowerShell)

- Give `--cwd` a Windows path, such as `C:\Users\<user>\projects\<repo>`. In Git Bash, `pwd -W` prints the current directory in that form. Passing `$PWD` (`/c/...`) is untested.
- JSON responses contain Windows paths with escaped backslashes (`"C:\\Users\\..."`). Parse them with `jq`, not string matching.
- In Git Bash, prefix `herdr` with `MSYS_NO_PATHCONV=1` when a prompt starts with `/` (for example a slash command). Without it, Git Bash rewrites the argument as a path list: `/monitor-pr-for-feedback https://...` arrives as `C:\Program Files\Git\monitor-pr-for-feedback https;\\...`. PowerShell does not do this.

### Windows Terminal fallback

Use this only when `HERDR_ENV` is not set. `wt.exe` opens a tab, but it cannot send further prompts, wait for the agent or read its output:

```bash
wt.exe -w 0 new-tab --title "<label>" -d "<repo path>" pwsh -NoExit -Command "<agent> '<prompt>'"
```

`wt` treats `;` as its own command separator, so escape it as `\;` inside the prompt.

## WSL

Not tested. WSL only passes Windows environment variables through when `WSLENV` lists them, so `HERDR_ENV` and the `HERDR_*` IDs are likely missing inside a WSL shell. Run the `HERDR_ENV` check first, and tell the user if it fails rather than guessing the socket path.
