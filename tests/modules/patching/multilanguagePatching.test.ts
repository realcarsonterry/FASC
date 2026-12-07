import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SyntaxAndPatchSupportPort } from "../../../src/languages/contracts/public.js";
import { applyVerifiedPatch, planVerifiedPatch } from "../../../src/modules/patching/public.js";
import type { PatchFileOperationInput } from "../../../src/modules/patching/public.js";
import { computeContentFingerprint } from "../../../src/platform/fs/atomicWrite.js";
import { createLanguageId, formatProjectUnitId } from "../../../src/shared/languageId.js";

const tempDirs: string[] = [];

function createTempPythonRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-py-patch-"));
  tempDirs.push(dir);
  fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
  return dir;
}

function createFakePythonSyntaxSupport(): SyntaxAndPatchSupportPort {
  const langResult = createLanguageId("python");
  if (!langResult.ok) {
    throw new Error(langResult.error.message);
  }
  return {
    languageId: langResult.value,
    executionTier: "tier0_static",
    isManagedSourceFile: (filePath) => /\.py$/i.test(filePath),
    isTestFilePath: (filePath) =>
      /(?:^|\/)tests\/.+\.py$/i.test(filePath) || /(?:^|\/)test_[^/]+\.py$/i.test(filePath),
    getIgnoredScanDirs: () => [".git", ".venv", "__pycache__"],
    verifyWrittenSyntax: async (files) => {
      const diagnostics = [];
      for (const item of files) {
        if (item.content.includes("SYNTAX_ERROR_MARKER")) {
          diagnostics.push({
            file: item.file,
            line: 1,
            column: 1,
            message: "Simulated Python SyntaxError: invalid syntax",
          });
        }
      }
      return diagnostics.length === 0 ? { ok: true } : { ok: false, diagnostics };
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("modules/patching multilanguage support (Python-style SyntaxAndPatchSupportPort)", () => {
  it("allows tests/test_x.py and blocks app.py in lock_behavior mode without any TS assumptions", async () => {
    const root = createTempPythonRepo();
    const pythonSupport = createFakePythonSyntaxSupport();
    const pyUnitId = formatProjectUnitId({ languageId: pythonSupport.languageId, rootPath: "." });
    if (!pyUnitId.ok) {
      throw new Error(pyUnitId.error.message);
    }

    fs.writeFileSync(path.join(root, "app.py"), "def greet():\n    return 'hi'\n", "utf8");

    const blockedProd = planVerifiedPatch({
      workspaceRoot: root,
      projectId: pyUnitId.value,
      mode: "lock_behavior",
      intent: "add_characterization_tests",
      operations: [
        {
          kind: "replace_full",
          path: "app.py",
          expectedBeforeFingerprint: computeContentFingerprint("def greet():\n    return 'hi'\n"),
          content: "def greet():\n    return 'mutated'\n",
        },
      ],
      syntaxSupport: pythonSupport,
    });
    expect(blockedProd.ok).toBe(false);
    if (!blockedProd.ok) {
      expect(blockedProd.error.code).toBe("LOCK_BEHAVIOR_NON_TEST_FILE_FORBIDDEN");
    }

    const testOps: PatchFileOperationInput[] = [
      {
        kind: "create",
        path: "tests/test_x.py",
        content: "from app import greet\n\ndef test_greet():\n    assert greet() == 'hi'\n",
      },
    ];
    const allowedPlan = planVerifiedPatch({
      workspaceRoot: root,
      projectId: pyUnitId.value,
      mode: "lock_behavior",
      intent: "add_characterization_tests",
      operations: testOps,
      syntaxSupport: pythonSupport,
    });
    expect(allowedPlan.ok).toBe(true);
    if (!allowedPlan.ok) {
      return;
    }
    expect(allowedPlan.value.projectId).toBe(pyUnitId.value);
    expect(allowedPlan.value.tsconfigPath).toBeUndefined();

    const applied = await applyVerifiedPatch({
      workspaceRoot: root,
      plan: allowedPlan.value,
      operations: testOps,
      syntaxSupport: pythonSupport,
    });
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.value.syntaxVerified).toBe(true);
      expect(applied.value.untouchedFilesCount).toBe(1);
    }
    expect(fs.existsSync(path.join(root, "tests/test_x.py"))).toBe(true);
  });

  it("triggers reverse-order local rollback when async verifyWrittenSyntax fails on Python files", async () => {
    const root = createTempPythonRepo();
    const pythonSupport = createFakePythonSyntaxSupport();
    const originalApp = "def add(a, b):\n    return a + b\n";
    fs.writeFileSync(path.join(root, "app.py"), originalApp, "utf8");

    const brokenOps: PatchFileOperationInput[] = [
      {
        kind: "edit_hunks",
        path: "app.py",
        expectedBeforeFingerprint: computeContentFingerprint(originalApp),
        hunks: [{ oldText: "return a + b", newText: "return a + b + 1" }],
      },
      {
        kind: "create",
        path: "broken_helper.py",
        content: "def bad():\n    SYNTAX_ERROR_MARKER\n",
      },
    ];

    const planRes = planVerifiedPatch({
      workspaceRoot: root,
      mode: "refactor",
      intent: "split_module",
      operations: brokenOps,
      syntaxSupport: pythonSupport,
    });
    expect(planRes.ok).toBe(true);
    if (!planRes.ok) {
      return;
    }

    const applyRes = await applyVerifiedPatch({
      workspaceRoot: root,
      plan: planRes.value,
      operations: brokenOps,
      syntaxSupport: pythonSupport,
    });
    expect(applyRes.ok).toBe(false);
    if (!applyRes.ok) {
      expect(applyRes.error.code).toBe("POST_WRITE_PARSE_FAILED");
      expect(applyRes.error.file).toBe("broken_helper.py");
      expect(applyRes.error.localRollbackWarnings).toBeUndefined();
    }

    expect(fs.readFileSync(path.join(root, "app.py"), "utf8")).toBe(originalApp);
    expect(fs.existsSync(path.join(root, "broken_helper.py"))).toBe(false);
  });
});
