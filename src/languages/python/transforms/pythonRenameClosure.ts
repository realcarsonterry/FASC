import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { RefactoringError } from "../../contracts/public.js";
import type {
  PythonParsedImport,
  PythonTopLevelDecl,
  PythonTransformProjectIndex,
} from "./pythonModuleIndex.js";

const MAX_REEXPORT_HOPS = 4;

export interface PythonRenameScopeClosure {
  readonly exposedFiles: ReadonlySet<WorkspacePath>;
  readonly scopeFiles: ReadonlySet<WorkspacePath>;
}

function isUnaliasedReExportOf(
  imp: PythonParsedImport,
  current: WorkspacePath,
  shortName: string,
): boolean {
  return (
    imp.kind === "from_symbol" &&
    imp.isTopLevel &&
    !imp.isAliased &&
    imp.targetFile === current &&
    imp.origName === shortName
  );
}

function expandClosureStep(params: {
  readonly projectIndex: PythonTransformProjectIndex;
  readonly target: PythonTopLevelDecl;
  readonly current: WorkspacePath;
  readonly currentDepth: number;
  readonly exposedFiles: Set<WorkspacePath>;
  readonly depthByFile: Map<WorkspacePath, number>;
  readonly queue: WorkspacePath[];
}): RefactoringError | null {
  const { projectIndex, target, current, currentDepth, exposedFiles, depthByFile, queue } = params;
  for (const fileIndex of projectIndex.fileIndexByPath.values()) {
    const consumer = fileIndex.file.workspacePath;
    for (const imp of fileIndex.imports) {
      if (!isUnaliasedReExportOf(imp, current, target.shortName)) continue;
      if (consumer === target.file) {
        return {
          code: "UNSAFE_REFERENCE_PATTERN",
          message: `Circular re-export detected for '${target.shortName}' involving '${consumer}'.`,
          evidence: { symbolId: target.symbolId, file: consumer, position: imp.position },
        };
      }
      if (exposedFiles.has(consumer)) continue;
      if (currentDepth + 1 > MAX_REEXPORT_HOPS) {
        return {
          code: "UNSAFE_REFERENCE_PATTERN",
          message: `Re-export chain for '${target.shortName}' exceeds maximum static depth (${String(MAX_REEXPORT_HOPS)}).`,
          evidence: { symbolId: target.symbolId, file: consumer, position: imp.position },
        };
      }
      exposedFiles.add(consumer);
      depthByFile.set(consumer, currentDepth + 1);
      queue.push(consumer);
    }
  }
  return null;
}

export function computePythonRenameClosure(
  projectIndex: PythonTransformProjectIndex,
  target: PythonTopLevelDecl,
): Result<PythonRenameScopeClosure, RefactoringError> {
  const exposedFiles = new Set<WorkspacePath>([target.file]);
  const depthByFile = new Map<WorkspacePath, number>([[target.file, 0]]);
  const queue: WorkspacePath[] = [target.file];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const stepErr = expandClosureStep({
      projectIndex,
      target,
      current,
      currentDepth: depthByFile.get(current) ?? 0,
      exposedFiles,
      depthByFile,
      queue,
    });
    if (stepErr !== null) return err(stepErr);
  }

  const scopeFiles = new Set<WorkspacePath>(exposedFiles);
  for (const fileIndex of projectIndex.fileIndexByPath.values()) {
    if (fileIndex.imports.some((imp) => imp.targetFile !== null && exposedFiles.has(imp.targetFile))) {
      scopeFiles.add(fileIndex.file.workspacePath);
    }
  }

  return ok({ exposedFiles, scopeFiles });
}
