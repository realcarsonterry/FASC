import fs from "node:fs";
import path from "node:path";
import type { RawFileDependencyFact } from "../../contracts/public.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";
import type { TsModuleResolutionConfig } from "../runtime/pathSanitizer.js";

const EXCLUDED_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage"]);
const MAX_SCANNED_ENTRIES = 5_000;
const MAX_TEST_FILES = 300;
const MAX_TEST_BYTES = 65_536;
const IMPORT_SPECIFIER_RE =
  /(?:import|export)\s+(?:type\s+)?(?:[\s\S]{0,200}?\s+from\s+)?["']([^"']+)["']|require\(\s*["']([^"']+)["']\s*\)/g;
const TEST_FILE_RE = /\.(test|spec)\.[cm]?[jt]sx?$/i;

function isTestWorkspacePath(filePath: WorkspacePath): boolean {
  const lower = filePath.toLowerCase();
  const segments = lower.split("/");
  const base = segments[segments.length - 1] ?? "";
  if (TEST_FILE_RE.test(base)) {
    return true;
  }
  return segments.includes("__tests__") && /\.[cm]?[jt]sx?$/i.test(base);
}

function fileStem(filePath: WorkspacePath): string {
  const base = filePath.split("/").pop() ?? "";
  return base
    .replace(/\.(test|spec)\.[cm]?[jt]sx?$/i, "")
    .replace(/\.[cm]?[jt]sx?$/i, "")
    .toLowerCase();
}

function readDirSorted(dirPath: string): readonly string[] {
  try {
    return fs.readdirSync(dirPath).sort();
  } catch {
    return [];
  }
}

function lstatSafe(filePath: string): fs.Stats | null {
  try {
    return fs.lstatSync(filePath);
  } catch {
    return null;
  }
}

function visitEntry(
  fullPath: string,
  managedProject: ManagedTsProject,
  stack: string[],
  results: WorkspacePath[],
): void {
  const stat = lstatSafe(fullPath);
  if (stat === null || stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    stack.push(fullPath);
    return;
  }
  if (!stat.isFile()) return;
  const wp = managedProject.boundary.toWorkspacePath(fullPath);
  if (wp.ok && isTestWorkspacePath(wp.value)) {
    results.push(wp.value);
  }
}

function scanWorkspaceTestFiles(managedProject: ManagedTsProject): readonly WorkspacePath[] {
  const results: WorkspacePath[] = [];
  const stack: string[] = [managedProject.boundary.canonicalRoot];
  let visited = 0;

  while (stack.length > 0 && visited < MAX_SCANNED_ENTRIES && results.length < MAX_TEST_FILES) {
    const currentDir = stack.pop();
    if (currentDir === undefined) continue;
    const names = readDirSorted(currentDir);
    for (let i = names.length - 1; i >= 0 && results.length < MAX_TEST_FILES; i -= 1) {
      const name = names[i];
      if (name === undefined || EXCLUDED_DIRS.has(name)) continue;
      if (++visited > MAX_SCANNED_ENTRIES) break;
      visitEntry(path.join(currentDir, name), managedProject, stack, results);
    }
  }
  return results.sort(compareWorkspacePaths);
}

function matchCandidatePath(
  rawPosix: string,
  knownSet: ReadonlySet<WorkspacePath>,
): WorkspacePath | null {
  const clean = rawPosix.replace(/^\.\//, "");
  const bases = [clean, clean.replace(/\.(mjs|cjs|js)$/i, "")];
  const suffixes = ["", ".ts", ".tsx", ".mts", ".cts", "/index.ts", "/index.tsx"];
  for (const base of bases) {
    for (const suffix of suffixes) {
      const candidate = `${base}${suffix}` as WorkspacePath;
      if (knownSet.has(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

function resolveSpecifier(
  fromTestFile: WorkspacePath,
  specifier: string,
  knownSet: ReadonlySet<WorkspacePath>,
  moduleConfig: TsModuleResolutionConfig,
): WorkspacePath | null {
  if (specifier.startsWith(".")) {
    const dir = path.posix.dirname(fromTestFile);
    const joined = path.posix.normalize(dir === "." ? specifier : path.posix.join(dir, specifier));
    return matchCandidatePath(joined, knownSet);
  }
  const basePrefix =
    moduleConfig.baseUrl !== null &&
    moduleConfig.baseUrl !== "." &&
    !moduleConfig.baseUrl.startsWith("<")
      ? `${moduleConfig.baseUrl}/`
      : "";
  for (const [pattern, targets] of Object.entries(moduleConfig.paths)) {
    const starIdx = pattern.indexOf("*");
    const matches =
      starIdx === -1
        ? specifier === pattern
        : specifier.startsWith(pattern.slice(0, starIdx)) &&
          specifier.endsWith(pattern.slice(starIdx + 1));
    if (!matches) continue;
    const wildcard =
      starIdx === -1
        ? ""
        : specifier.slice(starIdx, specifier.length - (pattern.length - starIdx - 1));
    for (const target of targets) {
      if (target.startsWith("<")) continue;
      const expanded = target.replace("*", wildcard).replace(/^\.\//, "");
      const resolved = matchCandidatePath(`${basePrefix}${expanded}`, knownSet);
      if (resolved !== null) return resolved;
    }
  }
  return null;
}

function readSpecifiers(
  managedProject: ManagedTsProject,
  testFile: WorkspacePath,
): readonly string[] {
  const abs = managedProject.boundary.toAbsolutePath(testFile);
  if (!abs.ok) return [];
  let content: string;
  try {
    const buf = fs.readFileSync(abs.value);
    content = buf.subarray(0, MAX_TEST_BYTES).toString("utf8");
  } catch {
    return [];
  }
  const specifiers: string[] = [];
  for (const match of content.matchAll(IMPORT_SPECIFIER_RE)) {
    const spec = match[1] ?? match[2];
    if (spec !== undefined && !spec.startsWith("node:")) {
      specifiers.push(spec);
    }
  }
  return specifiers;
}

function expandDirectAndTwoHopTargets(
  directTargets: readonly WorkspacePath[],
  forwardEdges: ReadonlyMap<WorkspacePath, readonly WorkspacePath[]>,
): readonly WorkspacePath[] {
  const reached = new Set<WorkspacePath>(directTargets);
  let frontier = [...directTargets];
  for (let hop = 0; hop < 2; hop += 1) {
    const next: WorkspacePath[] = [];
    for (const file of frontier) {
      for (const target of forwardEdges.get(file) ?? []) {
        if (!reached.has(target)) {
          reached.add(target);
          next.push(target);
        }
      }
    }
    frontier = next;
  }
  return [...reached];
}

function buildStemIndex(
  knownFiles: readonly WorkspacePath[],
): ReadonlyMap<string, readonly WorkspacePath[]> {
  const stemIndex = new Map<string, WorkspacePath[]>();
  for (const file of knownFiles) {
    if (isTestWorkspacePath(file)) continue;
    const stem = fileStem(file);
    if (stem.length <= 2 || stem === "index") continue;
    const list = stemIndex.get(stem) ?? [];
    list.push(file);
    stemIndex.set(stem, list);
  }
  return stemIndex;
}

function collectDirectTargetsForTest(
  testFile: WorkspacePath,
  knownSet: ReadonlySet<WorkspacePath>,
  forwardEdges: ReadonlyMap<WorkspacePath, readonly WorkspacePath[]>,
  stemIndex: ReadonlyMap<string, readonly WorkspacePath[]>,
  managedProject: ManagedTsProject,
  moduleConfig: TsModuleResolutionConfig,
): readonly WorkspacePath[] {
  const direct = new Set<WorkspacePath>(forwardEdges.get(testFile) ?? []);
  if (!knownSet.has(testFile)) {
    for (const spec of readSpecifiers(managedProject, testFile)) {
      const target = resolveSpecifier(testFile, spec, knownSet, moduleConfig);
      if (target !== null) direct.add(target);
    }
  }
  for (const stemMatch of stemIndex.get(fileStem(testFile)) ?? []) {
    direct.add(stemMatch);
  }
  return [...direct];
}

export function discoverTsRelatedTestsByFile(
  managedProject: ManagedTsProject,
  knownFiles: readonly WorkspacePath[],
  dependencies: readonly RawFileDependencyFact[],
): Readonly<Record<string, readonly WorkspacePath[]>> {
  const knownSet = new Set<WorkspacePath>(knownFiles);
  const forwardEdges = new Map<WorkspacePath, WorkspacePath[]>();
  for (const edge of dependencies) {
    const list = forwardEdges.get(edge.from) ?? [];
    list.push(edge.to);
    forwardEdges.set(edge.from, list);
  }

  const byFile = new Map<WorkspacePath, Set<WorkspacePath>>(
    knownFiles.map((file) => [file, new Set()]),
  );
  const stemIndex = buildStemIndex(knownFiles);
  const allTests = new Set<WorkspacePath>([
    ...scanWorkspaceTestFiles(managedProject),
    ...knownFiles.filter(isTestWorkspacePath),
  ]);
  const moduleConfig = managedProject.getModuleResolutionConfig();

  for (const testFile of allTests) {
    const direct = collectDirectTargetsForTest(
      testFile,
      knownSet,
      forwardEdges,
      stemIndex,
      managedProject,
      moduleConfig,
    );
    for (const reached of expandDirectAndTwoHopTargets(direct, forwardEdges)) {
      if (reached !== testFile) byFile.get(reached)?.add(testFile);
    }
  }

  const result: Record<string, readonly WorkspacePath[]> = {};
  for (const file of knownFiles) {
    result[file] = [...(byFile.get(file) ?? [])].sort(compareWorkspacePaths);
  }
  return result;
}
