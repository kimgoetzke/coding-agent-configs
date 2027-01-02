import { isToolCallEventType, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { showCommandApprovalDialog } from "./approval-dialog";
import { handleBashCommandPolicy } from "./hook";

export default function (pi: ExtensionAPI) {
  pi.on("tool_call", async (event, ctx) => {
    if (!isToolCallEventType("bash", event)) {
      return undefined;
    }

    return handleBashCommandPolicy(
      event.input.command,
      {
        cwd: ctx.cwd,
        hasUI: ctx.hasUI,
      },
      {
        confirm: async (request) => {
          const startedAt = Date.now();
          const outcome = await showCommandApprovalDialog(ctx, request);
          if (ctx.mode === "tui") {
            pi.events.emit("message-timestamps:dialog", { startedAt, outcome });
          }
          return outcome;
        },
        notify: ctx.hasUI
          ? (message, level) => {
              ctx.ui.notify(message, level);
            }
          : undefined,
      },
    );
  });
}
