import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";

import { showCommandApprovalDialog } from "./approval-dialog";

vi.mock("@earendil-works/pi-tui", () => ({
  Key: { enter: "\r", escape: "\x1b", ctrl: () => "\x03" },
  matchesKey: (input: string, key: string) => input === key,
  visibleWidth: (text: string) => text.length,
  wrapTextWithAnsi: (text: string) => [text],
}));

const request = {
  fullCommand: "printf 'preview\\n' && rm build/output.log",
  ruleMatch: "rm *",
  atomicCommand: "rm build/output.log",
};

function makeContext(mode: ExtensionContext["mode"]) {
  const custom = vi.fn<ExtensionContext["ui"]["custom"]>();
  const select = vi.fn<ExtensionContext["ui"]["select"]>();
  const ctx = { mode, ui: { custom, select } as unknown as ExtensionContext["ui"] };
  return { ctx, custom, select };
}

describe("command approval prompt", () => {
  it("reports a pending permission without exposing the command in terminal status", async () => {
    const { ctx, custom } = makeContext("tui");
    custom.mockResolvedValue("deny");

    await showCommandApprovalDialog(ctx, request);

    expect(custom).toHaveBeenCalledWith(expect.any(Function), {
      blocked: { kind: "permission", message: "Command approval required" },
    });
  });

  it.each([
    ["e", "explain"],
    ["E", "explain"],
    ["\r", "approve"],
    ["\x1b", "deny"],
  ])("returns %j's response %j in the terminal", async (key, response) => {
    const { ctx, custom } = makeContext("tui");
    const theme = {
      fg: (_colour: string, value: string) => value,
      bg: (_colour: string, value: string) => value,
      bold: (value: string) => value,
    } as Theme;

    let rendered = "";
    custom.mockImplementation((factory) => new Promise((resolve, reject) => {
      const tui = { requestRender: vi.fn() } as unknown as TUI;
      void Promise.resolve(factory(tui, theme, {} as Parameters<typeof factory>[2], resolve)).then((component) => {
        rendered = component.render(100).join("\n");
        component.handleInput?.(key);
        resolve(undefined); // Fail the assertion, not by timeout, for an unhandled key.
      }).catch(reject);
    }));

    await expect(showCommandApprovalDialog(ctx, request)).resolves.toBe(response);
    expect(rendered).toContain("Explain and ask again");
  });

  it("offers all three responses in RPC without opening a terminal component", async () => {
    const { ctx, custom, select } = makeContext("rpc");
    select.mockResolvedValue("Explain and ask again");

    await expect(showCommandApprovalDialog(ctx, request)).resolves.toBe("explain");
    expect(custom).not.toHaveBeenCalled();
    expect(select).toHaveBeenCalledWith(
      expect.stringContaining(request.fullCommand),
      ["Deny", "Approve once", "Explain and ask again"],
      expect.anything(),
    );
  });

  it("treats cancellation as denial if the terminal component fails to open", async () => {
    const { ctx, custom, select } = makeContext("tui");
    custom.mockRejectedValue(new Error("Terminal UI unavailable"));
    select.mockResolvedValue(undefined);

    await expect(showCommandApprovalDialog(ctx, request)).resolves.toBe("deny");
  });
});
