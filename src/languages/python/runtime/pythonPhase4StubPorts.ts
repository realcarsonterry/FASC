import { err } from "../../../shared/result.js";
import type {
  SyntaxAndPatchSupportPort,
  SyntaxCheckFileInput,
  SyntaxCheckResult,
  VerificationProviderPort,
} from "../../contracts/public.js";
import { PYTHON_LANGUAGE_ID } from "./pythonConfigParser.js";
import {
  PYTHON_IGNORED_DIRS,
  isPythonSourceFilePath,
  isPythonTestFilePath,
} from "./pythonFileScanner.js";

const P5_DEFERRED_NOTE =
  "Python write-time syntax verification and L2 external verification are not enabled in P4/M19A (planned for P5/M19B).";

export function createPythonPhase4PatchSupport(): SyntaxAndPatchSupportPort {
  return {
    languageId: PYTHON_LANGUAGE_ID,
    executionTier: "tier0_static",
    async verifyWrittenSyntax(files: readonly SyntaxCheckFileInput[]): Promise<SyntaxCheckResult> {
      const diagnostics = files.map((entry) => ({
        file: entry.file,
        line: 1,
        column: 1,
        message: P5_DEFERRED_NOTE,
      }));
      return Promise.resolve({
        ok: false,
        diagnostics:
          diagnostics.length > 0
            ? diagnostics
            : [
                {
                  file: "pyproject.toml" as SyntaxCheckFileInput["file"],
                  line: 1,
                  column: 1,
                  message: P5_DEFERRED_NOTE,
                },
              ],
      });
    },
    isTestFilePath: (filePath) => isPythonTestFilePath(filePath),
    isManagedSourceFile: (filePath) => isPythonSourceFilePath(filePath),
    getIgnoredScanDirs: () => PYTHON_IGNORED_DIRS,
  };
}

export function createPythonPhase4VerificationSupport(): VerificationProviderPort {
  return {
    languageId: PYTHON_LANGUAGE_ID,
    typecheckTier: "tier1_exec",
    projectTestsTier: "tier1_exec",
    async probeToolchain() {
      return Promise.resolve({
        typecheck: {
          available: false,
          toolName: null,
          version: null,
          detail: P5_DEFERRED_NOTE,
        },
        projectTests: {
          available: false,
          toolName: null,
          version: null,
          detail: P5_DEFERRED_NOTE,
        },
      });
    },
    async collectTypeDiagnostics() {
      return Promise.resolve(
        err({
          code: "TOOLCHAIN_UNAVAILABLE",
          languageId: PYTHON_LANGUAGE_ID,
          message: P5_DEFERRED_NOTE,
        }),
      );
    },
    async resolveTestCommand() {
      return Promise.resolve({
        kind: "skipped",
        reasonCode: "TOOL_NOT_AVAILABLE",
        message: P5_DEFERRED_NOTE,
      });
    },
    describeLockBehaviorTestRequirement(projectUnit) {
      return `Python project '${projectUnit.projectId}' requires P5/M19B pytest/unittest verification support for lock_behavior.`;
    },
  };
}
