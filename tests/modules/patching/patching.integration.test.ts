import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTypeScriptPatchSupport } from "../../../src/languages/typescript/public.js";
import { applyVerifiedPatch, planVerifiedPatch } from "../../../src/modules/patching/public.js";
import type { PatchFileOperationInput } from "../../../src/modules/patching/public.js";
import { computeContentFingerprint } from "../../../src/platform/fs/atomicWrite.js";
import { err } from "../../../src/shared/result.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";

const tsSyntaxSupport = createTypeScriptPatchSupport();
const tempDirs: string[] = [];

function createTempWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "refact-patch-int-"));
  tempDirs.push(dir);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true } }));
  return dir;
}

function wp(raw: string) {
  const result = createWorkspacePath(raw);
  if (!result.ok) {
    throw new Error(`Invalid workspace path in test: ${raw}`);
  }
  return result.value;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("modules/patching integration", () => {
  it("plans (zero-write) and atomically applies create, edit_hunks, replace_full, and delete with CRLF preservation", async () => {
    const root = createTempWorkspace();
    const editContent = "export function greet(): string {\r\n  return 'hi';\r\n}\r\n";
    const replaceContent = "export const version = 1;\r\n";
    const deleteContent = "export const legacy = true;\n";
    const untouchedContent = "export const keep = 42;\n";

    fs.writeFileSync(path.join(root, "src/edit.ts"), editContent, "utf8");
    fs.writeFileSync(path.join(root, "src/replace.ts"), replaceContent, "utf8");
    fs.writeFileSync(path.join(root, "src/legacy.ts"), deleteContent, "utf8");
    fs.writeFileSync(path.join(root, "src/keep.ts"), untouchedContent, "utf8");

    const operations: PatchFileOperationInput[] = [
      { kind: "create", path: "src/created.ts", content: "export const created = 'ok';\n" },
      {
        kind: "edit_hunks",
        path: "src/edit.ts",
        expectedBeforeFingerprint: computeContentFingerprint(editContent),
        hunks: [{ oldText: "return 'hi';", newText: "return 'hello';" }],
      },
      {
        kind: "replace_full",
        path: "src/replace.ts",
        expectedBeforeFingerprint: computeContentFingerprint(replaceContent),
        content: "export const version = 2;\n",
      },
      {
        kind: "delete",
        path: "src/legacy.ts",
        expectedBeforeFingerprint: computeContentFingerprint(deleteContent),
      },
    ];

    const planRes = planVerifiedPatch({
      workspaceRoot: root,
      tsconfigPath: wp("tsconfig.json"),
      syntaxSupport: tsSyntaxSupport,
      mode: "refactor",
      intent: "split_module",
      operations,
      policy: { allowDeleteFiles: true },
    });

    expect(planRes.ok).toBe(true);
    if (!planRes.ok) {
      return;
    }

    // Zero writes during planning
    expect(fs.existsSync(path.join(root, "src/created.ts"))).toBe(false);
    expect(fs.existsSync(path.join(root, "src/legacy.ts"))).toBe(true);
    // Plan DTO must not contain raw source code
    expect(JSON.stringify(planRes.value)).not.toContain("return 'hello';");

    const applyRes = await applyVerifiedPatch({
      workspaceRoot: root,
      plan: planRes.value,
      operations,
      syntaxSupport: tsSyntaxSupport,
    });
    expect(applyRes.ok).toBe(true);
    if (!applyRes.ok) {
      return;
    }

    expect(applyRes.value.syntaxVerified).toBe(true);
    expect(applyRes.value.untouchedFilesCount).toBe(1);
    expect(fs.readFileSync(path.join(root, "src/created.ts"), "utf8")).toBe("export const created = 'ok';\n");
    expect(fs.readFileSync(path.join(root, "src/edit.ts"), "utf8")).toBe(
      "export function greet(): string {\r\n  return 'hello';\r\n}\r\n",
    );
    expect(fs.readFileSync(path.join(root, "src/replace.ts"), "utf8")).toBe("export const version = 2;\r\n");
    expect(fs.existsSync(path.join(root, "src/legacy.ts"))).toBe(false);
    expect(fs.readFileSync(path.join(root, "src/keep.ts"), "utf8")).toBe(untouchedContent);
    expect(JSON.stringify(applyRes.value)).not.toContain("return 'hello';");
  });

  it("rejects out-of-workspace path and case conflicts on disk", () => {
    const root = createTempWorkspace();
    fs.writeFileSync(path.join(root, "src/Service.ts"), "export const s = 1;\n", "utf8");

    const outside = planVerifiedPatch({
      workspaceRoot: root,
      tsconfigPath: wp("tsconfig.json"),
      syntaxSupport: tsSyntaxSupport,
      mode: "refactor",
      intent: "general_refactor",
      operations: [{ kind: "create", path: "../escape.ts", content: "export const bad = 1;\n" }],
    });
    expect(outside.ok).toBe(false);
    if (!outside.ok) {
      expect(outside.error.code).toBe("PATCH_PATH_OUTSIDE_WORKSPACE");
    }

    const caseConflict = planVerifiedPatch({
      workspaceRoot: root,
      tsconfigPath: wp("tsconfig.json"),
      syntaxSupport: tsSyntaxSupport,
      mode: "refactor",
      intent: "general_refactor",
      operations: [{ kind: "create", path: "src/service.ts", content: "export const dup = 1;\n" }],
    });
    expect(caseConflict.ok).toBe(false);
    if (!caseConflict.ok) {
      expect(caseConflict.error.code).toBe("CASE_CONFLICT_PATH");
    }
  });

  it("rejects existing create target, missing target, stale file fingerprint, and equal-line tampered planFingerprint", async () => {
    const root = createTempWorkspace();
    const initial = "export const a = 1;\n";
    fs.writeFileSync(path.join(root, "src/a.ts"), initial, "utf8");

    const createExisting = planVerifiedPatch({
      workspaceRoot: root,
      tsconfigPath: wp("tsconfig.json"),
      syntaxSupport: tsSyntaxSupport,
      mode: "refactor",
      intent: "general_refactor",
      operations: [{ kind: "create", path: "src/a.ts", content: "export const a = 2;\n" }],
    });
    expect(createExisting.ok).toBe(false);
    if (!createExisting.ok) {
      expect(createExisting.error.code).toBe("CREATE_TARGET_ALREADY_EXISTS");
    }

    const missing = planVerifiedPatch({
      workspaceRoot: root,
      tsconfigPath: wp("tsconfig.json"),
      syntaxSupport: tsSyntaxSupport,
      mode: "refactor",
      intent: "general_refactor",
      operations: [
        {
          kind: "replace_full",
          path: "src/missing.ts",
          expectedBeforeFingerprint: "0".repeat(64),
          content: "export const x = 1;\n",
        },
      ],
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.code).toBe("TARGET_FILE_NOT_FOUND");
    }

    const staleFile = planVerifiedPatch({
      workspaceRoot: root,
      tsconfigPath: wp("tsconfig.json"),
      syntaxSupport: tsSyntaxSupport,
      mode: "refactor",
      intent: "general_refactor",
      operations: [
        {
          kind: "replace_full",
          path: "src/a.ts",
          expectedBeforeFingerprint: "0".repeat(64),
          content: "export const a = 2;\n",
        },
      ],
    });
    expect(staleFile.ok).toBe(false);
    if (!staleFile.ok) {
      expect(staleFile.error.code).toBe("STALE_FILE_FINGERPRINT");
    }

    const fp = computeContentFingerprint(initial);
    const validOps: PatchFileOperationInput[] = [
      {
        kind: "replace_full",
        path: "src/a.ts",
        expectedBeforeFingerprint: fp,
        content: "export const a = 2;\n",
      },
    ];
    const planRes = planVerifiedPatch({
      workspaceRoot: root,
      tsconfigPath: wp("tsconfig.json"),
      syntaxSupport: tsSyntaxSupport,
      mode: "refactor",
      intent: "general_refactor",
      operations: validOps,
    });
    expect(planRes.ok).toBe(true);
    if (!planRes.ok) {
      return;
    }

    // Equal-line tampered payload MUST fail STALE_PLAN_FINGERPRINT before writing anything
    const tamperedOps: PatchFileOperationInput[] = [
      {
        kind: "replace_full",
        path: "src/a.ts",
        expectedBeforeFingerprint: fp,
        content: "export const a = 9;\n",
      },
    ];
    const tamperedRes = await applyVerifiedPatch({
      workspaceRoot: root,
      plan: planRes.value,
      operations: tamperedOps,
      syntaxSupport: tsSyntaxSupport,
    });
    expect(tamperedRes.ok).toBe(false);
    if (!tamperedRes.ok) {
      expect(tamperedRes.error.code).toBe("STALE_PLAN_FINGERPRINT");
    }
    expect(fs.readFileSync(path.join(root, "src/a.ts"), "utf8")).toBe(initial);
  });

  it("reports POST_WRITE_PARSE_FAILED when written TS has syntax errors and FS_WRITE_FAILED on writer failure", async () => {
    const root = createTempWorkspace();
    const brokenOps: PatchFileOperationInput[] = [
      { kind: "create", path: "src/broken.ts", content: "export function broken( { return 1;\n" },
    ];
    const brokenPlan = planVerifiedPatch({
      workspaceRoot: root,
      tsconfigPath: wp("tsconfig.json"),
      syntaxSupport: tsSyntaxSupport,
      mode: "refactor",
      intent: "general_refactor",
      operations: brokenOps,
    });
    expect(brokenPlan.ok).toBe(true);
    if (!brokenPlan.ok) {
      return;
    }
    const brokenApply = await applyVerifiedPatch({
      workspaceRoot: root,
      plan: brokenPlan.value,
      operations: brokenOps,
      syntaxSupport: tsSyntaxSupport,
    });
    expect(brokenApply.ok).toBe(false);
    if (!brokenApply.ok) {
      expect(brokenApply.error.code).toBe("POST_WRITE_PARSE_FAILED");
      expect(brokenApply.error.syntaxDiagnostics?.length).toBeGreaterThan(0);
      expect(brokenApply.error.writtenFilesBeforeFailure).toEqual(["src/broken.ts"]);
    }

    const okOps: PatchFileOperationInput[] = [
      { kind: "create", path: "src/good.ts", content: "export const good = 1;\n" },
    ];
    const okPlan = planVerifiedPatch({
      workspaceRoot: root,
      tsconfigPath: wp("tsconfig.json"),
      syntaxSupport: tsSyntaxSupport,
      mode: "refactor",
      intent: "general_refactor",
      operations: okOps,
    });
    expect(okPlan.ok).toBe(true);
    if (!okPlan.ok) {
      return;
    }
    const writeFailed = await applyVerifiedPatch({
      workspaceRoot: root,
      plan: okPlan.value,
      operations: okOps,
      syntaxSupport: tsSyntaxSupport,
      fileWriter: {
        writeFile: () => err({ code: "EACCES", message: "Simulated disk failure" }),
      },
    });
    expect(writeFailed.ok).toBe(false);
    if (!writeFailed.ok) {
      expect(writeFailed.error.code).toBe("FS_WRITE_FAILED");
      expect(writeFailed.error.writtenFilesBeforeFailure).toEqual([]);
    }
  });

  it("rolls back mixed create/modify/delete operations locally on failure and sanitizes rollback warnings", async () => {
    const root = createTempWorkspace();
    const initialA = "export const a = 1;\r\nexport const keep = 2;\r\n";
    const initialOld = "export const obsolete = true;\n";
    fs.writeFileSync(path.join(root, "src/a.ts"), initialA, "utf8");
    fs.writeFileSync(path.join(root, "src/old.ts"), initialOld, "utf8");
    const fpA = computeContentFingerprint(initialA);
    const fpOld = computeContentFingerprint(initialOld);

    // Case 1: Mixed edit_hunks + create + delete fails on POST_WRITE_PARSE_FAILED -> all 3 restored
    const brokenMixedOps: PatchFileOperationInput[] = [
      {
        kind: "edit_hunks",
        path: "src/a.ts",
        expectedBeforeFingerprint: fpA,
        hunks: [{ oldText: "export const a = 1;", newText: "export const a = 42;" }],
      },
      {
        kind: "create",
        path: "src/nested/newBroken.ts",
        content: "export function broken( { return 1;\n",
      },
      {
        kind: "delete",
        path: "src/old.ts",
        expectedBeforeFingerprint: fpOld,
      },
    ];
    const brokenPlan = planVerifiedPatch({
      workspaceRoot: root,
      tsconfigPath: wp("tsconfig.json"),
      syntaxSupport: tsSyntaxSupport,
      mode: "refactor",
      intent: "split_module",
      operations: brokenMixedOps,
      policy: { allowDeleteFiles: true },
    });
    expect(brokenPlan.ok).toBe(true);
    if (!brokenPlan.ok) {
      return;
    }
    const syntaxRollback = await applyVerifiedPatch({
      workspaceRoot: root,
      plan: brokenPlan.value,
      operations: brokenMixedOps,
      syntaxSupport: tsSyntaxSupport,
    });
    expect(syntaxRollback.ok).toBe(false);
    if (!syntaxRollback.ok) {
      expect(syntaxRollback.error.code).toBe("POST_WRITE_PARSE_FAILED");
      expect(syntaxRollback.error.localRollbackWarnings).toBeUndefined();
    }
    expect(fs.readFileSync(path.join(root, "src/a.ts"), "utf8")).toBe(initialA);
    expect(fs.readFileSync(path.join(root, "src/old.ts"), "utf8")).toBe(initialOld);
    expect(fs.existsSync(path.join(root, "src/nested/newBroken.ts"))).toBe(false);
    expect(fs.existsSync(path.join(root, "src/nested"))).toBe(true);

    // Case 2: Mid-apply delete failure with rollback deleter failure -> primary error preserved & warnings sanitized
    const validMixedOps: PatchFileOperationInput[] = [
      {
        kind: "edit_hunks",
        path: "src/a.ts",
        expectedBeforeFingerprint: fpA,
        hunks: [{ oldText: "export const a = 1;", newText: "export const a = 99;" }],
      },
      {
        kind: "create",
        path: "src/nested/created.ts",
        content: "export const created = 1;\n",
      },
      {
        kind: "delete",
        path: "src/old.ts",
        expectedBeforeFingerprint: fpOld,
      },
    ];
    const validPlan = planVerifiedPatch({
      workspaceRoot: root,
      tsconfigPath: wp("tsconfig.json"),
      syntaxSupport: tsSyntaxSupport,
      mode: "refactor",
      intent: "split_module",
      operations: validMixedOps,
      policy: { allowDeleteFiles: true },
    });
    expect(validPlan.ok).toBe(true);
    if (!validPlan.ok) {
      return;
    }
    const midFail = await applyVerifiedPatch({
      workspaceRoot: root,
      plan: validPlan.value,
      operations: validMixedOps,
      syntaxSupport: tsSyntaxSupport,
      fileDeleter: {
        deleteFile: async (filePath) =>
          err({
            code: "EBUSY",
            message: `EBUSY: resource busy or locked, unlink '${path.join(root, filePath)}'`,
          }),
      },
    });
    expect(midFail.ok).toBe(false);
    if (!midFail.ok) {
      expect(midFail.error.code).toBe("FS_WRITE_FAILED");
      expect(midFail.error.writtenFilesBeforeFailure).toEqual([
        "src/a.ts",
        "src/nested/created.ts",
      ]);
      expect(midFail.error.localRollbackWarnings).toEqual([
        "Local rollback failed to remove newly created 'src/nested/created.ts' [EBUSY].",
      ]);
      expect(midFail.error.localRollbackWarnings?.[0]).not.toContain(root);
    }
    // Even though removing created.ts failed during rollback, src/a.ts was still restored
    expect(fs.readFileSync(path.join(root, "src/a.ts"), "utf8")).toBe(initialA);
    expect(fs.readFileSync(path.join(root, "src/old.ts"), "utf8")).toBe(initialOld);
  });
});
