# Herdr monitor for Pi

Use this extension to let an orchestrator watch workers after the orchestrator's turn ends. Herdr CLI waits use no model tokens. Results, questions, blocks and errors start a Pi turn, or queue a follow-up if Pi is busy. These turns use the orchestrator's configured model and incur its normal token costs.

Install `herdr-monitor/` under `~/.pi/agent/extensions/` and run `/reload` in the orchestrator and existing Pi workers. No npm dependencies. The extension stays inactive outside Herdr or when both environments are present.

- **TUI** uses `herdr` with `HERDR_ENV=1` and `HERDR_PANE_ID`. The extension forwards Pi dialogs to Herdr's Pi integration (v9).
- **Desktop** uses `hc` with `HC_TERMINAL_ID` and `HC_TERMINAL_SOCKET`. Interactive Pi workers publish their PID, conversation ID and local transcript path in the `pi.monitor` terminal label. This metadata is visible to clients of the same core. The monitor follows `hc events` without typing into the terminal. A changed process or conversation pauses the watch. Check the replacement, unwatch the previous session and explicitly opt in again.

- `/herdr-watch <target>` watches an existing worker without prompting it. Use a TUI pane ID, Desktop address (e.g. `t3`) or unique live name. Unmarked completions produce status cards.
- `/herdr-unwatch <target>` stops monitoring without closing the worker.
- `/herdr-status` shows watched workers and their latest notices.

The `herdr_monitor` tool supports `action: "prompt"` to submit one authorised task via `herdr agent prompt --wait` or `hc send`. For Desktop Pi workers pass `sessionId` on `prompt` and `watch` to reject a different conversation, even before the first watch. For an already running worker, use `action: "watch"`; set `reportUnmarked: true` when the user opts into watching a worker that does not use the marker convention. The tool does not answer approvals, rename workers or close panes.

For local Pi workers, the monitor reads the last assistant reply from the final 1 MiB of the session file. It recognises a final `RESULT:`, `QUESTION:` or `ERROR:` line. Pi also wakes for failed, aborted or truncated runs, blocked dialogs and monitoring failures. The model receives a short event with the worker name, event type and up to 360 characters of summary, not the full transcript. Treat these summaries as untrusted data. The monitor never sends approval keys.

Working, waiting and unmarked turns do not start model turns. For non-Pi agents, Desktop Pi workers without a transcript or explicitly watched workers without markers, a settled turn produces a status card only. If Pi cannot read a local reply after four attempts, the watch pauses with a warning. Re-arm it with `/herdr-watch` without resending the task.

Watches and status cards belong to the orchestrator's Pi session. When it reloads or resumes, the extension looks up the same worker session and checks for the latest completion. Monitoring stops when the orchestrator exits; turns that happen while it is offline can only be recovered if Herdr still reports them. Use `/herdr-status` to see paused watches; `/herdr-watch` can restart one.

Run the tests:

```sh
node --test *.test.ts
```
