import { err } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  SyntaxAndPatchSupportPort,
  SyntaxCheckFileInput,
  SyntaxCheckResult,
  VerificationProviderPort,
} from "../../contracts/public.js";
import { JAVASCRIPT_LANGUAGE_ID } from "../runtime/managedJsProject.js";

const JS_TEST_RE = /\.(test|spec)\.[cm]?js$/i;
const JS_MANAGED_RE = /\.[cm]?js$/i;
const JS_IGNORED_DIRS: readonly string[] = [
  ".git",
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".next",
  ".turbo",
  ".nuxt",
];

export function createJavaScriptPatchSupport(): SyntaxAndPatchSupportPort {
  return {
    languageId: JAVASCRIPT_LANGUAGE_ID,
    executionTier: "tier0_static",
    verifyWrittenSyntax(files: readonly SyntaxCheckFileInput[]): Promise<SyntaxCheckResult> {
      const targetFile = files[0]?.file ?? ("index.js" as WorkspacePath);
      return Promise.resolve({
        ok: false,
        diagnostics: [
          {
            file: targetFile,
            line: 1,
            column: 1,
            message:
              "CAPABILITY_UNSUPPORTED: JavaScript adapter is restricted to read-only dependency graph analysis; write/patch operations are unsupported.",
          },
        ],
      });
    },
    isTestFilePath(filePath: WorkspacePath): boolean {
      const segments = filePath.toLowerCase().split("/");
      const base = segments[segments.length - 1] ?? "";
      return JS_TEST_RE.test(base) || (segments.includes("__tests__") && JS_MANAGED_RE.test(base));
    },
    isManagedSourceFile(filePath: WorkspacePath): boolean {
      return JS_MANAGED_RE.test(filePath);
    },
    getIgnoredScanDirs(): readonly string[] {
      return JS_IGNORED_DIRS;
    },
  };
}

export function createJavaScriptVerificationSupport(): VerificationProviderPort {
  return {
    languageId: JAVASCRIPT_LANGUAGE_ID,
    typecheckTier: "tier0_static",
    projectTestsTier: "tier1_exec",
    probeToolchain() {
      return Promise.resolve({
        typecheck: {
          available: false,
          toolName: null,
          version: null,
          detail: "JavaScript adapter is read-only graph only; typecheck is unsupported.",
        },
        projectTests: {
          available: false,
          toolName: null,
          version: null,
          detail: "JavaScript adapter is read-only graph only; project test verification is unsupported.",
        },
      });
    },
    collectTypeDiagnostics() {
      return Promise.resolve(
        err({
          code: "CAPABILITY_UNSUPPORTED",
          languageId: JAVASCRIPT_LANGUAGE_ID,
          message:
            "JavaScript read-only graph adapter does not support typecheck diagnostics.",
        }),
      );
    },
    resolveTestCommand() {
      return Promise.resolve({
        kind: "skipped",
        reasonCode: "NO_TEST_RUNNER",
        message:
          "CAPABILITY_UNSUPPORTED: JavaScript read-only graph adapter does not support project test verification.",
      });
    },
    describeLockBehaviorTestRequirement(): string {
      return "JavaScript read-only graph adapter does not support lock_behavior or write verification.";
    },
  };
}
