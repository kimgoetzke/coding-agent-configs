import { describe, expect, it, vi } from "vitest";

import { handleBashCommandPolicy, type CommandPolicyDeps } from "./hook";
import type { PolicyLoadResult } from "./policy";

describe("handleBashCommandPolicy", () => {
  it("returns a non-retry block reason for blocked commands", async () => {
    const result = await handleBashCommandPolicy(
      "git push --force origin main",
      { cwd: "/tmp/project", hasUI: true },
      {
        loadPolicy: () => ({
          kind: "loaded",
          sourcePath: "/tmp/project/.pi/command-policy.json5",
          policy: {
            resolved: true,
            version: 1,
            downgrade: { confirm: [], allow: [] },
            block: [
              {
                kind: "block",
                source: "project",
                match: "git push --force*",
                note: "Force-pushes are never allowed here. Create a new branch or use a normal push.",
                pattern: /^git push --force.*$/,
              },
            ],
            confirm: [],
          },
        }),
      },
    );

    expect(result).toEqual({
      block: true,
      reason:
        'Blocked by command policy: matched block rule "git push --force*" for atomic command "git push --force origin main". Retrying the same command unchanged will fail again. Use a different approach. Guidance: Force-pushes are never allowed here. Create a new branch or use a normal push.',
    });
  });

  it("prompts for confirm rules and allows execution when approved", async () => {
    const confirm = vi.fn<NonNullable<CommandPolicyDeps["confirm"]>>().mockResolvedValue("approve");

    const result = await handleBashCommandPolicy(
      "kubectl delete pod api-123",
      { cwd: "/tmp/project", hasUI: true },
      {
        loadPolicy: () => ({
          kind: "loaded",
          sourcePath: "/tmp/project/.pi/command-policy.json5",
          policy: {
            resolved: true,
            version: 1,
            downgrade: { confirm: [], allow: [] },
            block: [],
            confirm: [
              {
                kind: "confirm",
                source: "project",
                match: "kubectl delete *",
                note: "Double-check cluster, namespace, and target before continuing.",
                pattern: /^kubectl delete .*$/,
              },
            ],
          },
        }),
        confirm,
      },
    );

    expect(result).toBeUndefined();
    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.calls[0]?.[0]).toEqual({
      fullCommand: "kubectl delete pod api-123",
      ruleMatch: "kubectl delete *",
      atomicCommand: "kubectl delete pod api-123",
      note: "Double-check cluster, namespace, and target before continuing.",
    });
  });

  it("blocks an explanation request and requires fresh approval to retry the full command", async () => {
    const command = "printf 'preview\\n' && rm build/output.log";
    const ctx = { cwd: "/tmp/project", hasUI: true };
    const confirm = vi.fn<NonNullable<CommandPolicyDeps["confirm"]>>()
      .mockResolvedValueOnce("explain")
      .mockResolvedValueOnce("deny")
      .mockResolvedValueOnce("approve");
    const deps = {
      loadPolicy: (): PolicyLoadResult => ({
        kind: "loaded",
        sourcePath: "/tmp/project/.pi/command-policy.json5",
        policy: {
          resolved: true,
          version: 1,
          downgrade: { confirm: [], allow: [] },
          block: [],
          confirm: [{ kind: "confirm", source: "project", match: "rm *", pattern: /^rm .*$/ }],
        },
      }),
      confirm,
    };

    const explanation = await handleBashCommandPolicy(command, ctx, deps);
    expect(explanation).toEqual({
      block: true,
      reason: expect.stringContaining(
        "Explain in chat what the full command does, why it is needed now, and what it may change. " +
          "Then resubmit the exact same command in a new bash tool call to ask for approval again. Do not wait for a chat reply.",
      ),
    });

    const denial = await handleBashCommandPolicy(command, ctx, deps);
    expect(denial).toEqual({
      block: true,
      reason: expect.stringContaining("Do not retry the same command unchanged unless the user explicitly approves it."),
    });

    expect(await handleBashCommandPolicy(command, ctx, deps)).toBeUndefined();
    expect(confirm.mock.calls.map(([request]) => request.fullCommand)).toEqual([command, command, command]);
  });

  it("blocks confirm rules when no UI is available", async () => {
    const result = await handleBashCommandPolicy(
      "sudo systemctl restart nginx",
      { cwd: "/tmp/project", hasUI: false },
      {
        loadPolicy: () => ({
          kind: "loaded",
          sourcePath: "/tmp/project/.pi/command-policy.json5",
          policy: {
            resolved: true,
            version: 1,
            downgrade: { confirm: [], allow: [] },
            block: [],
            confirm: [
              {
                kind: "confirm",
                source: "project",
                match: "sudo *",
                note: "Check whether elevated privileges are truly necessary.",
                pattern: /^sudo .*$/,
              },
            ],
          },
        }),
      },
    );

    expect(result).toEqual({
      block: true,
      reason:
        'Command requires approval by command policy: matched confirm rule "sudo *" for atomic command "sudo systemctl restart nginx", but approval UI is unavailable in this mode. Do not retry the same command unchanged. Approval hint: Check whether elevated privileges are truly necessary.',
    });
  });

  it("prompts for approval when a global block is downgraded to confirm by project policy", async () => {
    const confirm = vi.fn<NonNullable<CommandPolicyDeps["confirm"]>>().mockResolvedValue("approve");

    const result = await handleBashCommandPolicy(
      "pnpm add zod",
      { cwd: "/tmp/project", hasUI: true },
      {
        loadPolicy: () => ({
          kind: "loaded",
          sourcePath: "/tmp/project/.pi/command-policy.json5",
          policy: {
            resolved: true,
            version: 1,
            block: [
              {
                kind: "block",
                source: "global",
                match: "pnpm add *",
                note: "Global dependency additions require scrutiny.",
                pattern: /^pnpm add .*$/,
              },
            ],
            confirm: [],
            downgrade: {
              confirm: [
                {
                  level: "confirm",
                  source: "project",
                  match: "pnpm add *",
                  pattern: /^pnpm add .*$/,
                },
              ],
              allow: [],
            },
          },
        }),
        confirm,
      },
    );

    expect(result).toBeUndefined();
    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.calls[0]?.[0]).toEqual({
      fullCommand: "pnpm add zod",
      ruleMatch: "pnpm add *",
      atomicCommand: "pnpm add zod",
      note: "Global dependency additions require scrutiny.",
    });
  });
});
