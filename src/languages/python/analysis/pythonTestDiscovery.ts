import path from "node:path";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { RawFileDependencyFact } from "../../contracts/public.js";
import type { PythonProjectContext } from "../runtime/pythonProjectContext.js";

function extractModuleStem(filePath: WorkspacePath): string {
  const base = path.posix.basename(filePath, ".py").toLowerCase();
  if (base.startsWith("test_")) return base.slice("test_".length);
  if (base.endsWith("_test")) return base.slice(0, -"_test".length);
  return base;
}

function buildReverseImporters(
  dependencies: readonly RawFileDependencyFact[],
): ReadonlyMap<WorkspacePath, readonly WorkspacePath[]> {
  const map = new Map<WorkspacePath, WorkspacePath[]>();
  for (const edge of dependencies) {
    const list = map.get(edge.to) ?? [];
    list.push(edge.from);
    map.set(edge.to, list);
  }
  return map;
}

function collectTwoHopTestImporters(
  targetFile: WorkspacePath,
  reverseMap: ReadonlyMap<WorkspacePath, readonly WorkspacePath[]>,
  testFileSet: ReadonlySet<WorkspacePath>,
): readonly WorkspacePath[] {
  const matched = new Set<WorkspacePath>();
  const directImporters = reverseMap.get(targetFile) ?? [];
  for (const importer of directImporters) {
    if (testFileSet.has(importer)) {
      matched.add(importer);
      continue;
    }
    for (const secondHop of reverseMap.get(importer) ?? []) {
      if (testFileSet.has(secondHop)) {
        matched.add(secondHop);
      }
    }
  }
  return [...matched];
}

export function discoverPythonRelatedTestsByFile(
  context: PythonProjectContext,
  dependencies: readonly RawFileDependencyFact[],
): Readonly<Record<string, readonly WorkspacePath[]>> {
  const testFiles = context.files
    .filter((file) => file.isTestFile)
    .map((file) => file.workspacePath);
  const testFileSet = new Set<WorkspacePath>(testFiles);
  const reverseMap = buildReverseImporters(dependencies);

  const testFilesByStem = new Map<string, WorkspacePath[]>();
  for (const testFile of testFiles) {
    const stem = extractModuleStem(testFile);
    if (stem.length === 0 || stem === "__init__" || stem === "conftest") continue;
    const list = testFilesByStem.get(stem) ?? [];
    list.push(testFile);
    testFilesByStem.set(stem, list);
  }

  const result: Record<string, readonly WorkspacePath[]> = {};
  for (const file of context.files) {
    if (file.isTestFile) continue;
    const found = new Set<WorkspacePath>(
      collectTwoHopTestImporters(file.workspacePath, reverseMap, testFileSet),
    );
    const stem = path.posix.basename(file.workspacePath, ".py").toLowerCase();
    if (stem !== "__init__") {
      for (const candidate of testFilesByStem.get(stem) ?? []) {
        found.add(candidate);
      }
    }
    result[file.workspacePath] = [...found].sort(compareWorkspacePaths);
  }

  return result;
}
