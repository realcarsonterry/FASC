import path from "node:path";
import type { ProjectRootPath } from "../../../shared/languageId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { PythonProjectContext } from "../runtime/pythonProjectContext.js";

export interface PythonModuleIndex {
  readonly moduleToFile: ReadonlyMap<string, WorkspacePath>;
  readonly fileToModule: ReadonlyMap<WorkspacePath, string>;
  readonly localTopLevelModules: ReadonlySet<string>;
}

function stripRootPrefix(filePath: WorkspacePath, rootPath: ProjectRootPath): string | null {
  if (rootPath === ".") return filePath;
  const prefix = `${rootPath}/`;
  return filePath.startsWith(prefix) ? filePath.slice(prefix.length) : null;
}

function toDottedModule(relativePyPath: string): string | null {
  if (!relativePyPath.endsWith(".py")) return null;
  const parts = relativePyPath.slice(0, -3).split("/").filter((seg) => seg.length > 0);
  if (parts.length === 0) return null;
  if (parts[parts.length - 1] === "__init__") {
    parts.pop();
  }
  return parts.length > 0 ? parts.join(".") : null;
}

export function buildPythonModuleIndex(context: PythonProjectContext): PythonModuleIndex {
  const moduleToFile = new Map<string, WorkspacePath>();
  const fileToModule = new Map<WorkspacePath, string>();
  const localTopLevelModules = new Set<string>();
  const roots: ProjectRootPath[] = [...context.config.sourceRoots];
  if (!roots.includes(context.projectUnit.rootPath)) {
    roots.push(context.projectUnit.rootPath);
  }

  for (const file of context.files) {
    for (const root of roots) {
      const rel = stripRootPrefix(file.workspacePath, root);
      if (rel === null) continue;
      const dotted = toDottedModule(rel);
      if (dotted === null) continue;
      if (!moduleToFile.has(dotted)) moduleToFile.set(dotted, file.workspacePath);
      if (!fileToModule.has(file.workspacePath)) fileToModule.set(file.workspacePath, dotted);
      const top = dotted.split(".")[0];
      if (top !== undefined && top.length > 0) localTopLevelModules.add(top);
    }
  }
  return { moduleToFile, fileToModule, localTopLevelModules };
}

export function resolveRelativePythonModule(
  fromFile: WorkspacePath,
  index: PythonModuleIndex,
  dotCount: number,
  tailModule: string,
): string | null {
  const currentMod = index.fileToModule.get(fromFile);
  if (currentMod === undefined) return null;
  const isPackageInit = path.posix.basename(fromFile) === "__init__.py";
  const baseParts = currentMod.split(".");
  if (!isPackageInit) {
    baseParts.pop();
  }
  const ascendCount = Math.max(0, dotCount - 1);
  if (ascendCount > baseParts.length) {
    return null;
  }
  const prefixParts = baseParts.slice(0, baseParts.length - ascendCount);
  const tailParts = tailModule.length > 0 ? tailModule.split(".") : [];
  const combined = [...prefixParts, ...tailParts].filter((seg) => seg.length > 0);
  return combined.length > 0 ? combined.join(".") : null;
}

export function resolvePythonModuleOrParent(
  dottedModule: string,
  index: PythonModuleIndex,
): WorkspacePath | null {
  const direct = index.moduleToFile.get(dottedModule);
  if (direct !== undefined) return direct;
  const parts = dottedModule.split(".");
  while (parts.length > 1) {
    parts.pop();
    const candidate = index.moduleToFile.get(parts.join("."));
    if (candidate !== undefined) return candidate;
  }
  return null;
}
