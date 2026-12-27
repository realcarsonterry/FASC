import { Command } from "commander";
import { describe, expect, it, vi } from "vitest";
import {
  attachCliTestExecutionOptions, parseCliTestExecutionOptions, toWorkflowTestExecutionFields,
} from "../../src/adapters/cli/testExecutionOptions.js";
import { buildTestExecutionInput } from "../../src/adapters/mcp/schemas/common.js";
import {
  applySafeRefactorArgsSchema, applySafeRefactorWireSchema,
  applyVerifiedPatchArgsSchema, applyVerifiedPatchWireSchema,
} from "../../src/adapters/mcp/schemas/index.js";

describe("R4.5 full toolchain selection", () => {
  it.each([true, false])("CLI preserves strictness without authorizing execution (write=%s)", write => {
    const command = attachCliTestExecutionOptions(new Command().exitOverride(), {
      includeAlternativeVerification: write,
    });
    command.configureOutput({ writeErr: vi.fn() }).parse(["--require-full-toolchain"], { from: "user" });
    const parsed = parseCliTestExecutionOptions(command.opts(), undefined, {
      writeStdout: vi.fn(), writeStderr: vi.fn(),
    });
    expect(parsed && toWorkflowTestExecutionFields(parsed)).toEqual({ requireFullToolchain: true });
  });

  for (const [name, wire, strict, fields] of [
    ["patch", applyVerifiedPatchWireSchema, applyVerifiedPatchArgsSchema,
      { operations: [{ kind: "create", path: "src/a.ts", content: "export {};" }] }],
    ["rename", applySafeRefactorWireSchema, applySafeRefactorArgsSchema,
      { operation: "renameSymbol", symbolId: "symbol", newName: "next" }],
  ] as const) {
    it.each([true, false])("MCP " + name + " preserves %s", requireFullToolchain => {
      const input = { workspacePath: ".", ...fields, requireFullToolchain };
      const args = strict.parse(wire.parse(input));
      expect(buildTestExecutionInput(args)).toEqual({ requireFullToolchain });
    });
    it("rejects nonboolean " + name + " options", () => {
      const input = { workspacePath: ".", ...fields, requireFullToolchain: "true" };
      expect(wire.safeParse(input).success).toBe(false);
      expect(strict.safeParse(input).success).toBe(false);
    });
  }
});
