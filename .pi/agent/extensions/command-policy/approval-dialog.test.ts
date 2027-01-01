import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";

import { showCommandApprovalDialog } from "./approval-dialog";

vi.mock("@earendil-works/pi-tui", () => ({
  Key: {
    enter: "\r", escape: "\x1b", ctrl: () => "\x03",
    up: "up", down: "down", pageUp: "pageUp", pageDown: "pageDown", home: "home", end: "end",
  },
  matchesKey: (input: string, key: string) => input === key,
  visibleWidth: (text: string) => text.length,
  truncateToWidth: (text: string, width: number) => text.slice(0, width),
  wrapTextWithAnsi: (text: string, width: number) =>
    text.split("\n").flatMap((line) => line.match(new RegExp(`.{1,${width}}`, "g")) ?? [""]),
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

async function openDialog(fullCommand: string, rows: number, note?: string) {
  const { ctx, custom } = makeContext("tui");
  const terminal = { rows };
  const tui = { terminal, requestRender: vi.fn() } as unknown as TUI;
  const theme = {
    fg: (_colour: string, value: string) => value,
    bg: (_colour: string, value: string) => value,
    bold: (value: string) => value,
  } as Theme;
  const ready = Promise.withResolvers<Component>();
  const done = vi.fn();
  custom.mockImplementation((factory) => new Promise((resolve) => {
    done.mockImplementation(resolve);
    ready.resolve(factory(tui, theme, {} as Parameters<typeof factory>[2], done));
  }));
  const decision = showCommandApprovalDialog(ctx, { ...request, fullCommand, note });
  return { component: await ready.promise, terminal, done, decision };
}

describe("command approval prompt", () => {
  it("keeps a wrapped command and its controls within half the terminal height", async () => {
    const { component } = await openDialog("printf " + "x".repeat(2000), 25);
    const lines = component.render(80);
    expect(lines.length).toBeLessThanOrEqual(12);
    const screen = lines.join("\n");
    expect(screen).toContain("COMMAND APPROVAL REQUIRED");
    expect(screen).toContain("printf");
    expect(screen).toContain("Deny");
    expect(screen).toContain("Approve once");
    expect(screen).toContain("Explain and ask again");
    expect(screen).toContain("↑↓");
  });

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
    const { component, decision } = await openDialog(request.fullCommand, 50);
    const rendered = component.render(100).join("\n");
    expect(rendered).toContain("Explain and ask again");
    expect(rendered).not.toContain("↑↓");
    component.handleInput?.(key);
    await expect(decision).resolves.toBe(response);
  });

  it("scrolls through multiline commands without triggering a decision", async () => {
    const command = Array.from({ length: 30 }, (_, n) => `echo line-${n}`).join("\n");
    const { component, done, decision } = await openDialog(command, 24, "Review before running");
    const screen = () => component.render(80).join("\n");
    const press = (key: string) => {
      component.handleInput?.(key);
      return screen();
    };
    const first = screen();
    expect(first).toContain("Full command");
    expect(component.capturesViewportInput).toBe(true);
    expect(press("up")).toBe(first);
    expect(press("down")).not.toContain("Full command");
    expect(press("up")).toBe(first);
    expect(press("pageDown")).toContain("echo line-10");
    expect(press("pageUp")).toBe(first);
    const last = press("end");
    expect(last).toContain("Review before running");
    expect(last).toContain("Approve once");
    expect(press("down")).toBe(last);
    expect(press("home")).toBe(first);
    expect(done).not.toHaveBeenCalled();
    press("end");
    component.handleInput?.("e");
    await expect(decision).resolves.toBe("explain");
  });

  it("fits narrow panes and clamps the scroll position after resizing", async () => {
    const { component, terminal } = await openDialog("echo " + "z".repeat(450) + " END", 24);
    const render = (width: number) => {
      const lines = component.render(width);
      expect(lines.length).toBeLessThanOrEqual(Math.floor(terminal.rows / 2));
      expect(lines.every((line) => line.length <= width)).toBe(true);
      return lines.join("\n");
    };
    render(40);
    component.handleInput?.("end");
    expect(render(40)).toContain("Atomic command");
    terminal.rows = 32;
    expect(render(40)).toContain("Atomic command");
    terminal.rows = 60;
    expect(render(100)).toContain("Full command");
    expect(render(100)).not.toContain("↑↓");
    expect(component.capturesViewportInput).toBe(false);

    for (const rows of [19, 11, 9, 7, 5, 3, 1]) {
      terminal.rows = rows;
      render(26);
      component.handleInput?.("end");
      if (rows >= 3) expect(render(26)).toContain(request.atomicCommand);
    }
  });

  it("keeps the command readable when there is no room for side padding", async () => {
    const { component } = await openDialog("echo", 24);
    expect(component.render(4).join("\n")).toContain("echo");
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
