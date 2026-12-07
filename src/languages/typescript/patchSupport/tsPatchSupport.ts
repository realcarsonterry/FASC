import { verifyWrittenTypeScriptSyntax } from "../../../platform/ts-project/syntaxVerifier.js";
import { createLanguageId } from "../../../shared/languageId.js";
import type { LanguageId, ProjectRootPath } from "../../../shared/languageId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  SyntaxAndPatchSupportPort,
  SyntaxCheckFileInput,
  SyntaxCheckResult,
} from "../../contracts/public.js";

const TS_SOURCE_EXTENSION_PATTERN = /\.(?:ts|tsx|mts|cts)$/i;
const TS_TEST_DIRECTORY_PATTERN = /^(?:tests|__tests__)\/|\/__tests__\//;
const TS_TEST_FILE_SUFFIX_PATTERN = /\.(?:test|spec)\.(?:ts|tsx|mts|cts|js|mjs)$/i;
const TS_IGNORED_SCAN_DIRS: readonly string[] = [".git", "node_modules"];

function initLanguageId(): LanguageId {
  const parsed = createLanguageId("typescript");
  if (!parsed.ok) {
    throw new Error(parsed.error.message);
  }
  return parsed.value;
}

const TS_LANGUAGE_ID: LanguageId = initLanguageId();

function toProjectLocalPath(filePath: WorkspacePath, projectRoot: ProjectRootPath): string {
  if (projectRoot === ".") {
    return filePath;
  }
  const prefix = `${projectRoot}/`;
  return filePath.startsWith(prefix) ? filePath.slice(prefix.length) : filePath;
}

export function isTypeScriptManagedSourceFile(filePath: WorkspacePath): boolean {
  return TS_SOURCE_EXTENSION_PATTERN.test(filePath);
}

export function isTypeScriptTestFilePath(
  filePath: WorkspacePath,
  projectRoot: ProjectRootPath = ".",
): boolean {
  const localPath = toProjectLocalPath(filePath, projectRoot);
  return TS_TEST_DIRECTORY_PATTERN.test(localPath) || TS_TEST_FILE_SUFFIX_PATTERN.test(localPath);
}

async function verifyTypeScriptWrittenSyntax(
  files: readonly SyntaxCheckFileInput[],
): Promise<SyntaxCheckResult> {
  if (files.length === 0) {
    return { ok: true };
  }
  const result = verifyWrittenTypeScriptSyntax(
    files.map((item) => ({ workspacePath: item.file, content: item.content })),
  );
  if (result.ok) {
    return { ok: true };
  }
  return {
    ok: false,
    diagnostics: result.diagnostics.map((diag) => ({
      file: diag.file,
      line: diag.line,
      column: diag.column,
      message: diag.message,
    })),
  };
}

export function createTypeScriptPatchSupport(): SyntaxAndPatchSupportPort {
  return {
    languageId: TS_LANGUAGE_ID,
    executionTier: "tier0_static",
    verifyWrittenSyntax: (files) => verifyTypeScriptWrittenSyntax(files),
    isTestFilePath: (filePath, projectRoot) => isTypeScriptTestFilePath(filePath, projectRoot),
    isManagedSourceFile: (filePath) => isTypeScriptManagedSourceFile(filePath),
    getIgnoredScanDirs: () => TS_IGNORED_SCAN_DIRS,
  };
}
