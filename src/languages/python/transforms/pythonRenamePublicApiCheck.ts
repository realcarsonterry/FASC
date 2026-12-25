import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import { normalizeApiScopeSelection } from "../../contracts/public.js";
import type {
  ApiScopeRequest,
  CaptureUnifiedPublicApiInput,
  PublicExportRenamePolicy,
  RefactoringError,
} from "../../contracts/public.js";
import { PYTHON_LANGUAGE_ID } from "../runtime/pythonConfigParser.js";
import type { ParsedPythonFile, PythonProjectContext } from "../runtime/pythonProjectContext.js";
import type {
  PythonTopLevelDecl,
  PythonTransformProjectIndex,
} from "./pythonModuleIndex.js";

export interface PythonPublicApiImpactResult {
  readonly affectsPublicApi: boolean;
  readonly publicApiEntryFilesAffected: readonly WorkspacePath[];
}

function resolveDefaultPythonEntryFiles(context: PythonProjectContext): readonly ParsedPythonFile[] {
  const nonTestFiles = context.files.filter((file) => !file.isTestFile);
  const topLevelInits = nonTestFiles.filter((file) => {
    if (file.workspacePath.split("/").pop() !== "__init__.py") {
      return false;
    }
    return context.config.sourceRoots.some((root) => {
      const rel =
        root === "."
          ? file.workspacePath
          : file.workspacePath.startsWith(`${root}/`)
            ? file.workspacePath.slice(root.length + 1)
            : null;
      return rel !== null && rel.split("/").length <= 2;
    });
  });

  const chosen = topLevelInits.length > 0 ? topLevelInits : nonTestFiles;
  return [...chosen].sort((a, b) => compareWorkspacePaths(a.workspacePath, b.workspacePath));
}

function resolveProtectedPythonEntryFiles(
  context: PythonProjectContext,
  publicApiEntryFiles: readonly WorkspacePath[] | undefined,
  publicApiScope: ApiScopeRequest | undefined,
): readonly ParsedPythonFile[] {
  const captureInput: CaptureUnifiedPublicApiInput = {
    ...(publicApiEntryFiles !== undefined ? { entryFiles: publicApiEntryFiles } : {}),
    ...(publicApiScope !== undefined ? { scope: publicApiScope } : {}),
  };
  const selection = normalizeApiScopeSelection(captureInput, PYTHON_LANGUAGE_ID);
  if (!selection.ok || selection.value.kind !== "request") {
    return resolveDefaultPythonEntryFiles(context);
  }
  const req = selection.value.request;
  if (req.mode === "application") {
    return [];
  }
  if (req.mode === "explicit-entries") {
    const resolved: ParsedPythonFile[] = [];
    for (const entryPath of [...new Set(req.entries)].sort(compareWorkspacePaths)) {
      const file = context.filesByPath.get(entryPath);
      if (file !== undefined) resolved.push(file);
    }
    return resolved;
  }
  return resolveDefaultPythonEntryFiles(context);
}

export function detectPythonPublicApiImpact(params: {
  readonly context: PythonProjectContext;
  readonly projectIndex: PythonTransformProjectIndex;
  readonly exposedFiles: ReadonlySet<WorkspacePath>;
  readonly target: PythonTopLevelDecl;
  readonly newName: string;
  readonly publicExportPolicy?: PublicExportRenamePolicy;
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
  readonly publicApiScope?: ApiScopeRequest;
}): { readonly impact: PythonPublicApiImpactResult; readonly blockedError: RefactoringError | null } {
  const { context, projectIndex, exposedFiles, target, newName } = params;
  const protectedEntries = resolveProtectedPythonEntryFiles(
    context,
    params.publicApiEntryFiles,
    params.publicApiScope,
  );

  const affected: WorkspacePath[] = [];
  for (const entry of protectedEntries) {
    const entryPath = entry.workspacePath;
    if (!exposedFiles.has(entryPath)) continue;
    const fileIndex = projectIndex.fileIndexByPath.get(entryPath);
    if (fileIndex === undefined) continue;

    const exportedFromEntry =
      fileIndex.dunderAll.kind === "static"
        ? fileIndex.dunderAll.entries.some((item) => item.value === target.shortName)
        : !target.shortName.startsWith("_");

    if (exportedFromEntry) {
      affected.push(entryPath);
    }
  }

  const affectedFiles = [...new Set(affected)].sort(compareWorkspacePaths);
  if (affectedFiles.length === 0) {
    return {
      impact: { affectsPublicApi: false, publicApiEntryFilesAffected: [] },
      blockedError: null,
    };
  }

  const policy = params.publicExportPolicy ?? "block";
  const blockedError: RefactoringError | null =
    policy === "block"
      ? {
          code: "PUBLIC_API_RENAME_BLOCKED",
          message: `Renaming exported Python symbol '${target.qualifiedName}' to '${newName}' would alter Public API in ${affectedFiles.join(", ")}.`,
          evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
        }
      : null;

  return {
    impact: { affectsPublicApi: true, publicApiEntryFilesAffected: affectedFiles },
    blockedError,
  };
}
