import { describe, expect, it } from "vitest";
import { createTypeScriptPatchSupport } from "../../../src/languages/typescript/public.js";
import {
  resolveEffectiveBlastRadiusPolicy,
  serializePatchPlanForFingerprint,
  validatePatchPolicyAndBlastRadius,
} from "../../../src/modules/patching/domain/patchPolicy.js";
import {
  ABSOLUTE_MAX_PATCH_CHANGED_LINES,
  ABSOLUTE_MAX_PATCH_FILES,
  DEFAULT_PATCH_BLAST_RADIUS_POLICY,
} from "../../../src/modules/patching/domain/patchTypes.js";
import type { PatchFileOperation } from "../../../src/modules/patching/domain/patchTypes.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

const tsPatchSupport = createTypeScriptPatchSupport();
const isTsTestFile = (filePath: WorkspacePath): boolean =>
  tsPatchSupport.isTestFilePath(filePath, ".");

function wp(raw: string) {
  const result = createWorkspacePath(raw);
  if (!result.ok) {
    throw new Error(`Invalid workspace path in test: ${raw}`);
  }
  return result.value;
}

describe("patchPolicy", () => {
  it("classifies TypeScript test file paths deterministically via injected syntax support", () => {
    expect(isTsTestFile(wp("tests/unit/a.ts"))).toBe(true);
    expect(isTsTestFile(wp("__tests__/a.ts"))).toBe(true);
    expect(isTsTestFile(wp("src/__tests__/a.ts"))).toBe(true);
    expect(isTsTestFile(wp("src/foo.test.ts"))).toBe(true);
    expect(isTsTestFile(wp("src/foo.spec.tsx"))).toBe(true);
    expect(isTsTestFile(wp("src/foo.test.mjs"))).toBe(true);
    expect(isTsTestFile(wp("src/foo.spec.cts"))).toBe(true);
    expect(isTsTestFile(wp("src/service.ts"))).toBe(false);
    expect(isTsTestFile(wp("src/testingHelper.ts"))).toBe(false);
    expect(isTsTestFile(wp("src/testData.json"))).toBe(false);
  });

  it("enforces blast radius caps (maxFiles, maxTotalChangedLines, and absolute hard ceilings)", () => {
    expect(
      resolveEffectiveBlastRadiusPolicy("refactor", { maxFiles: ABSOLUTE_MAX_PATCH_FILES + 1 }).ok,
    ).toBe(false);
    expect(
      resolveEffectiveBlastRadiusPolicy("refactor", {
        maxTotalChangedLines: ABSOLUTE_MAX_PATCH_CHANGED_LINES + 1,
      }).ok,
    ).toBe(false);

    const tooManyFiles: PatchFileOperation[] = Array.from({ length: 13 }, (_, index) => ({
      kind: "create",
      path: wp(`src/file${String(index)}.ts`),
      content: "export const x = 1;\n",
    }));
    const filesResult = validatePatchPolicyAndBlastRadius(
      {
        mode: "refactor",
        intent: "split_module",
        operations: tooManyFiles,
        isTestFilePath: isTsTestFile,
      },
      DEFAULT_PATCH_BLAST_RADIUS_POLICY,
    );
    expect(filesResult.ok).toBe(false);
    if (!filesResult.ok) {
      expect(filesResult.error.code).toBe("BLAST_RADIUS_EXCEEDED");
    }

    const linesResult = validatePatchPolicyAndBlastRadius(
      {
        mode: "refactor",
        intent: "general_refactor",
        operations: [{ kind: "create", path: wp("src/a.ts"), content: "export const a = 1;\n" }],
        isTestFilePath: isTsTestFile,
        totalChangedLines: DEFAULT_PATCH_BLAST_RADIUS_POLICY.maxTotalChangedLines + 1,
      },
      DEFAULT_PATCH_BLAST_RADIUS_POLICY,
    );
    expect(linesResult.ok).toBe(false);
    if (!linesResult.ok) {
      expect(linesResult.error.code).toBe("BLAST_RADIUS_EXCEEDED");
    }
  });

  it("forbids non-test files and non-characterization intents in lock_behavior mode", () => {
    const policyRes = resolveEffectiveBlastRadiusPolicy("lock_behavior", {
      allowTestFileEdits: false,
    });
    expect(policyRes.ok).toBe(true);
    if (!policyRes.ok) {
      return;
    }
    expect(policyRes.value.allowTestFileEdits).toBe(true);

    const nonTestResult = validatePatchPolicyAndBlastRadius(
      {
        mode: "lock_behavior",
        intent: "add_characterization_tests",
        operations: [{ kind: "create", path: wp("src/service.ts"), content: "export const x = 1;\n" }],
        isTestFilePath: isTsTestFile,
      },
      policyRes.value,
    );
    expect(nonTestResult.ok).toBe(false);
    if (!nonTestResult.ok) {
      expect(nonTestResult.error.code).toBe("LOCK_BEHAVIOR_NON_TEST_FILE_FORBIDDEN");
    }

    const wrongIntentResult = validatePatchPolicyAndBlastRadius(
      {
        mode: "lock_behavior",
        intent: "general_refactor",
        operations: [
          { kind: "create", path: wp("tests/lock.test.ts"), content: "export const t = 1;\n" },
        ],
        isTestFilePath: isTsTestFile,
      },
      policyRes.value,
    );
    expect(wrongIntentResult.ok).toBe(false);
    if (!wrongIntentResult.ok) {
      expect(wrongIntentResult.error.code).toBe("LOCK_BEHAVIOR_NON_TEST_FILE_FORBIDDEN");
    }
  });

  it("forbids test edits by default in refactor mode and forbids delete unless allowed", () => {
    const testEditResult = validatePatchPolicyAndBlastRadius(
      {
        mode: "refactor",
        intent: "general_refactor",
        operations: [{ kind: "create", path: wp("tests/foo.test.ts"), content: "" }],
        isTestFilePath: isTsTestFile,
      },
      DEFAULT_PATCH_BLAST_RADIUS_POLICY,
    );
    expect(testEditResult.ok).toBe(false);
    if (!testEditResult.ok) {
      expect(testEditResult.error.code).toBe("TEST_FILE_EDIT_FORBIDDEN");
    }

    const deleteResult = validatePatchPolicyAndBlastRadius(
      {
        mode: "refactor",
        intent: "split_module",
        operations: [{ kind: "delete", path: wp("src/old.ts"), expectedBeforeFingerprint: "abc" }],
        isTestFilePath: isTsTestFile,
      },
      DEFAULT_PATCH_BLAST_RADIUS_POLICY,
    );
    expect(deleteResult.ok).toBe(false);
    if (!deleteResult.ok) {
      expect(deleteResult.error.code).toBe("FILE_DELETE_FORBIDDEN");
    }
  });

  it("rejects exact and case-insensitive duplicate paths with DUPLICATE_PATCH_PATH", () => {
    const result = validatePatchPolicyAndBlastRadius(
      {
        mode: "refactor",
        intent: "split_module",
        operations: [
          { kind: "create", path: wp("src/Service.ts"), content: "export const a = 1;\n" },
          { kind: "create", path: wp("src/service.ts"), content: "export const b = 2;\n" },
        ],
        isTestFilePath: isTsTestFile,
      },
      DEFAULT_PATCH_BLAST_RADIUS_POLICY,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("DUPLICATE_PATCH_PATH");
    }
  });

  it("serializes full operation payload deterministically so equal-line content changes alter fingerprint", () => {
    const base = {
      tsconfigPath: wp("tsconfig.json"),
      mode: "refactor" as const,
      intent: "general_refactor" as const,
      effectivePolicy: DEFAULT_PATCH_BLAST_RADIUS_POLICY,
    };
    const first = serializePatchPlanForFingerprint({
      ...base,
      operations: [{ kind: "create", path: wp("src/a.ts"), content: "export const x = 1;\n" }],
    });
    const second = serializePatchPlanForFingerprint({
      ...base,
      operations: [{ kind: "create", path: wp("src/a.ts"), content: "export const x = 2;\n" }],
    });
    expect(first).not.toBe(second);
  });
});
