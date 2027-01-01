import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";
import { Key, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

import { formatConfirmPrompt, type CommandApprovalDecision, type CommandApprovalRequest } from "./hook";

const approvalLabels = {
  deny: "Deny",
  approve: "Approve once",
  explain: "Explain and ask again",
};

export async function showCommandApprovalDialog(
  ctx: Pick<ExtensionContext, "mode" | "ui">,
  request: CommandApprovalRequest,
): Promise<CommandApprovalDecision> {
  if (ctx.mode === "tui") {
    try {
      return await ctx.ui.custom<CommandApprovalDecision>(
        (tui, theme, _keybindings, done) => new CommandApprovalDialog(tui, theme, request, done),
        { blocked: { kind: "permission", message: "Command approval required" } },
      );
    } catch {
      // Use the standard selector if the custom component cannot open.
    }
  }

  const choice = await ctx.ui.select(
    formatConfirmPrompt(request.fullCommand, request.ruleMatch, request.atomicCommand, request.note),
    Object.values(approvalLabels),
    { blockedKind: "permission" },
  );
  if (choice === approvalLabels.approve) return "approve";
  if (choice === approvalLabels.explain) return "explain";
  return "deny";
}

class CommandApprovalDialog implements Component {
  private offset = 0;
  private pageSize = 0;
  private maxOffset = 0;
  private cachedBody?: { width: number; lines: string[] };

  constructor(
    private readonly tui: TUI,
    private readonly theme: Theme,
    private readonly request: CommandApprovalRequest,
    private readonly done: (decision: CommandApprovalDecision) => void,
  ) {}

  get capturesViewportInput(): boolean {
    return this.maxOffset > 0;
  }

  handleInput(data: string): void {
    if (matchesKey(data, Key.enter) || data === "y" || data === "Y") {
      this.done("approve");
      return;
    }

    if (data === "e" || data === "E") {
      this.done("explain");
      return;
    }

    if (
      matchesKey(data, Key.escape) ||
      matchesKey(data, Key.ctrl("c")) ||
      data === "n" ||
      data === "N"
    ) {
      this.done("deny");
      return;
    }

    if (!this.capturesViewportInput) return;
    let next = this.offset;
    if (matchesKey(data, Key.up)) next--;
    else if (matchesKey(data, Key.down)) next++;
    else if (matchesKey(data, Key.pageUp)) next -= this.pageSize;
    else if (matchesKey(data, Key.pageDown)) next += this.pageSize;
    else if (matchesKey(data, Key.home)) next = 0;
    else if (matchesKey(data, Key.end)) next = this.maxOffset;

    next = Math.max(0, Math.min(next, this.maxOffset));
    if (next !== this.offset) {
      this.offset = next;
      this.tui.requestRender();
    }
  }

  render(width: number): string[] {
    const height = Math.floor(this.tui.terminal.rows / 2);
    if (height < 1 || width < 1) return [];

    const framed = width >= 6;
    const innerWidth = framed ? width - 2 : width;
    const body = this.renderBody(innerWidth);
    const header = framed ? this.renderTopBorder(innerWidth) : this.theme.fg("error", "⚠");
    const bottom = this.renderBottomBorder(innerWidth);
    const actions = this.renderActions();
    const intro = this.renderParagraph(
      "This command matched a policy rule and needs approval before it can run.",
      innerWidth,
    );
    const note = this.renderParagraph("This approval applies only to this tool call.", innerWidth, "dim");
    const frame = (line: string) =>
      framed ? this.frameLine(line, innerWidth) : truncateToWidth(line, width);

    // Keep the original layout when it fits, including two borders and three blank lines.
    if (
      body.length + intro.length + actions.length + note.length + 5 <= height &&
      actions.every((line) => visibleWidth(line) <= innerWidth)
    ) {
      this.offset = 0;
      this.maxOffset = 0;
      const lines = [...intro, "", ...body, "", ...actions, "", ...note];
      return [header, ...lines.map(frame), bottom];
    }

    // On short terminals reserve at least one row for the command itself.
    const top = height >= 3 ? [header] : [];
    const footer = height >= 2 ? [frame(this.compactActions(actions, innerWidth))] : [];
    if (framed && height >= 5) footer.push(bottom);
    const available = height - top.length - footer.length;
    const showHint = body.length > available && available > 1;
    this.pageSize = available - (showHint ? 1 : 0);
    this.maxOffset = Math.max(0, body.length - this.pageSize);
    this.offset = Math.min(this.offset, this.maxOffset);

    const end = this.offset + this.pageSize;
    const lines = body.slice(this.offset, end).map(frame);
    if (showHint) lines.push(frame(this.scrollHint(end, body.length, innerWidth)));
    return [...top, ...lines, ...footer];
  }

  private compactActions(actions: string[], width: number): string {
    const full = actions.join("   ");
    if (visibleWidth(full) <= width) return full;
    const short = "n Deny   y Approve once   e Explain";
    return visibleWidth(short) <= width ? short : "n Deny y Allow e Explain";
  }

  private scrollHint(end: number, total: number, width: number): string {
    const range = `${this.offset ? "↑ " : ""}${this.offset + 1}–${end}/${total}${end < total ? " ↓" : ""}`;
    const full = `↑↓ Scroll  PgUp/PgDn Page  Home/End Jump   Lines ${range}`;
    return this.theme.fg("dim", visibleWidth(full) <= width ? full : `↑↓ ${range}`);
  }

  invalidate(): void {
    this.cachedBody = undefined;
  }

  private renderBody(width: number): string[] {
    if (this.cachedBody?.width === width) return this.cachedBody.lines;
    const lines = [
      ...this.renderSection("Full command", this.request.fullCommand, width, "text"),
      "",
      ...this.renderSection("Matched rule", this.request.ruleMatch, width, "warning"),
      "",
      ...this.renderSection("Atomic command", this.request.atomicCommand, width, "text"),
      ...(this.request.note
        ? ["", ...this.renderSection("Approval hint", this.request.note, width, "warning")]
        : []),
    ];
    this.cachedBody = { width, lines };
    return lines;
  }

  private renderTopBorder(innerWidth: number): string {
    const title = this.theme.fg("error", this.theme.bold("⚠ COMMAND APPROVAL REQUIRED"));
    const visible = visibleWidth(title);
    if (innerWidth < visible + 4) {
      return this.frameLine(this.theme.fg("error", "⚠ Command approval"), innerWidth);
    }
    const leftWidth = Math.max(1, Math.floor((innerWidth - visible - 2) / 2));
    const rightWidth = Math.max(1, innerWidth - visible - 2 - leftWidth);

    return [
      this.theme.fg("error", "╭"),
      this.theme.fg("error", "─".repeat(leftWidth)),
      this.theme.fg("error", " "),
      title,
      this.theme.fg("error", " "),
      this.theme.fg("error", "─".repeat(rightWidth)),
      this.theme.fg("error", "╮"),
    ].join("");
  }

  private renderBottomBorder(innerWidth: number): string {
    return this.theme.fg("error", `╰${"─".repeat(innerWidth)}╯`);
  }

  private frameLine(content: string, innerWidth: number): string {
    const border = this.theme.fg("error", "│");
    return border + this.pad(truncateToWidth(content, innerWidth), innerWidth) + border;
  }

  private renderParagraph(text: string, width: number, color: "text" | "dim" = "text"): string[] {
    return wrapTextWithAnsi(this.theme.fg(color, text), width);
  }

  private renderSection(
    label: string,
    value: string,
    width: number,
    color: "text" | "warning",
  ): string[] {
    const padding = width >= 6 ? " " : "";
    const contentWidth = width - 2 * padding.length;
    const styledValue = this.theme.fg(color, value);
    const wrapped = wrapTextWithAnsi(styledValue, contentWidth);

    return [
      this.theme.fg("muted", label),
      ...wrapped.map((line) => this.theme.bg("toolPendingBg", padding + this.pad(line, contentWidth) + padding)),
    ];
  }

  private renderActions(): string[] {
    return [
      `${this.theme.bold("Esc / n")}  ${this.theme.fg("error", approvalLabels.deny)}`,
      `${this.theme.bold("Enter / y")}  ${this.theme.fg("warning", approvalLabels.approve)}`,
      `${this.theme.bold("e")}  ${this.theme.fg("text", approvalLabels.explain)}`,
    ];
  }

  private pad(text: string, width: number): string {
    return text + " ".repeat(Math.max(0, width - visibleWidth(text)));
  }
}
