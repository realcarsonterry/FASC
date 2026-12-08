import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { GoProjectContext, ParsedGoFile } from "../runtime/goProjectContext.js";

function stripGoExtension(filePath: WorkspacePath): string {
  return filePath.endsWith(".go") ? filePath.slice(0, -3) : filePath;
}

export function discoverGoRelatedTestsForFile(
  file: ParsedGoFile,
  context: GoProjectContext,
): readonly WorkspacePath[] {
  if (file.isTestFile) {
    return [];
  }
  const sameDirFiles = context.filesByPackageDir.get(file.packageDir) ?? [];
  const testFiles = sameDirFiles.filter((item) => item.isTestFile).map((item) => item.workspacePath);
  if (testFiles.length === 0) {
    return [];
  }

  const exactStemTest = `${stripGoExtension(file.workspacePath)}_test.go` as WorkspacePath;
  const sorted = [...testFiles].sort((left, right) => {
    if (left === exactStemTest && right !== exactStemTest) return -1;
    if (right === exactStemTest && left !== exactStemTest) return 1;
    return compareWorkspacePaths(left, right);
  });
  return sorted;
}

export function discoverGoRelatedTestsMap(
  context: GoProjectContext,
): Readonly<Record<string, readonly WorkspacePath[]>> {
  const map: Record<string, readonly WorkspacePath[]> = {};
  for (const file of context.files) {
    if (file.isTestFile) continue;
    const tests = discoverGoRelatedTestsForFile(file, context);
    if (tests.length > 0) {
      map[file.workspacePath] = tests;
    }
  }
  return map;
}
