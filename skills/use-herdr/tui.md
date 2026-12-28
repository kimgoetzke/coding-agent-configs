# Herdr TUI

Run `herdr --skill` and follow the installed guide. Verify the caller with `herdr pane current --current`. Use the returned pane ID, not the focused pane. A move can leave `$HERDR_PANE_ID` stale.

- A request to work in another repository counts as a request for a different location. Use `herdr tab create --cwd <repo path> --no-focus`.
- Pass `--timeout 60000` to `herdr agent start` (milliseconds). For a new Pi worker, put Pi's arguments after `--`: `herdr agent start "$name" --kind pi --pane "$pane" --timeout 60000 -- --name "$name"`.

## Windows

Pass Windows paths (`C:\Users\<user>\projects\<repo>`) to `--cwd`. Git Bash's `pwd -W` prints this form. Parse JSON with `jq` rather than matching escaped backslashes.

In Git Bash, prefix `herdr` with `MSYS_NO_PATHCONV=1` for prompts starting with `/`, including slash commands. Otherwise Git Bash rewrites them as paths. PowerShell needs no prefix.

WSL may not inherit the Herdr variables unless `WSLENV` lists them. Keep the caller check; never infer the session from a Windows installation.

## Windows Terminal fallback

Only outside Herdr, for a requested Windows tab. `wt.exe` cannot send follow-ups, wait or read output. It is not an orchestration backend.

```bash
wt.exe -w 0 new-tab --title "<label>" -d "<repo path>" pwsh -NoExit -Command "<agent> '<prompt>'"
```

For a new Pi worker replace `<agent>` with `pi --name '<label>'`. Escape `;` as `\;` inside the prompt because `wt` treats it as a command separator.
