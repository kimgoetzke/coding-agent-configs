# message-timestamps

Shows local times in Pi's interactive transcript. Timestamps are separate session entries, so they survive reopening a chat without changing prompts, model context or Up-arrow history.

```text
Can you fix this bug?
Sent · 02 Jan 2027 · 10:15:14

Question asked · 02 Jan 2027 · 10:15:32
Answered · 02 Jan 2027 · 10:16:12 · Waited 40s

Approval requested · 02 Jan 2027 · 10:16:30
Approved · 02 Jan 2027 · 10:16:38 · Waited 8s

Fixed the bug. All tests pass.
Received · 02 Jan 2027 · 10:17:32 · Took 2m 18s
```

- **Sent** appears immediately below each delivered interactive prompt. Queued messages show their submission time, not their delivery time.
- **Received** appears when Pi settles after a final text reply, including any retries and queued follow-ups. Aborted, failed and tool-only runs get no receipt. **Took** counts elapsed time since the last delivered user submission, including time spent waiting for you.
- **Waited** covers one complete questionnaire or command approval. Both times appear together when the dialogue closes. Switching to chat, declining and asking for an explanation have distinct labels. Automatic policy decisions produce no timestamps.

Use the matching `ask-user-question` and `command-policy` extensions for dialogue timings. They publish only the start time and outcome on `message-timestamps:dialog`, not the command, questions or answers.

Tested with Pi 1.10.0. Requires `registerEntryRenderer` and `agent_settled`. Older custom timestamps still render. This extension does not rewrite timestamps embedded in old prompts or recover past response times that were never saved.
