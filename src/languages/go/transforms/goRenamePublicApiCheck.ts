import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import { normalizeApiScopeSelection } from "../../contracts/public.js";
import type {
  ApiScopeRequest,
  CaptureUnifiedPublicApiInput,
  PublicExportRenamePolicy,
  RefactoringError,
} from "../../contracts/public.js";
import { GO_LANGUAGE_ID } from "../runtime/goModParser.js";
import type { GoProjectContext, ParsedGoFile } from "../runtime/goProjectContext.js";
import type {
  GoModuleIndex,
  GoPackageScopeIndex,
  GoParsedImportSpec,
  GoTopLevelDecl,
} from "./goPackageIndex.js";
import { getGoPackageKey } from "./goPackageIndex.js";
import { isGoExportedIdentifier } from "./goRenameValidation.js";

export interface GoPublicApiImpactResult {
  readonly affectsPublicApi: boolean;
  readonly publicApiEntryFilesAffected: readonly WorkspacePath[];
}

export function collectGoRenameScopeFiles(
  context: GoProjectContext,
  moduleIndex: GoModuleIndex,
  sourceFile: ParsedGoFile,
  target: GoTopLevelDecl,
): {
  readonly samePkgFiles: readonly ParsedGoFile[];
  readonly externalConsumerFiles: readonly ParsedGoFile[];
  readonly allScopeFiles: readonly ParsedGoFile[];
} {
  const pkgKey = getGoPackageKey(sourceFile);
  const samePkgFiles = moduleIndex.packageByKey.get(pkgKey)?.files ?? [sourceFile];
  const externalConsumerFiles: ParsedGoFile[] = [];

  if (target.isExported && !sourceFile.isExternalTestPackage) {
    for (const file of context.files) {
      if (getGoPackageKey(file) === pkgKey) continue;
      const imports = moduleIndex.importsByFile.get(file.workspacePath) ?? [];
      if (imports.some((imp) => imp.resolvedPackageDir === sourceFile.packageDir)) {
        externalConsumerFiles.push(file);
      }
    }
  }

  const allScopeFiles =
    target.kind === "method" && target.isExported && !sourceFile.isExternalTestPackage
      ? [...context.files]
      : [...samePkgFiles, ...externalConsumerFiles];

  return { samePkgFiles, externalConsumerFiles, allScopeFiles };
}

export function checkPackageAndMethodConflicts(params: {
  readonly moduleIndex: GoModuleIndex;
  readonly targetPkg: GoPackageScopeIndex;
  readonly target: GoTopLevelDecl;
  readonly newName: string;
  readonly externalConsumerFiles: readonly ParsedGoFile[];
}): RefactoringError | null {
  const { moduleIndex, targetPkg, target, newName, externalConsumerFiles } = params;

  if (target.isExported && !isGoExportedIdentifier(newName) && externalConsumerFiles.length > 0) {
    return {
      code: "UNSAFE_REFERENCE_PATTERN",
      message: `Renaming exported Go symbol '${target.qualifiedName}' to unexported '${newName}' would break visibility for ${String(externalConsumerFiles.length)} external consumer file(s).`,
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    };
  }

  if (target.kind === "method") {
    const ownerName = target.ownerName ?? "";
    if (targetPkg.methodsByOwner.get(ownerName)?.has(newName) === true) {
      return {
        code: "SYMBOL_NAME_CONFLICT",
        message: `Receiver '${ownerName}' already declares a method named '${newName}' in package '${targetPkg.packageName}'.`,
        evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
      };
    }
    if (targetPkg.structsByName.get(ownerName)?.fieldTypes.has(newName) === true) {
      return {
        code: "SYMBOL_NAME_CONFLICT",
        message: `Struct '${ownerName}' already declares a field named '${newName}', which conflicts with method '${ownerName}.${newName}'.`,
        evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
      };
    }
    return null;
  }

  if (targetPkg.topLevelDeclsByName.has(newName)) {
    return {
      code: "SYMBOL_NAME_CONFLICT",
      message: `Package '${targetPkg.packageName}' already declares a top-level symbol named '${newName}'.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    };
  }

  for (const file of targetPkg.files) {
    const imports: readonly GoParsedImportSpec[] = moduleIndex.importsByFile.get(file.workspacePath) ?? [];
    if (imports.some((imp) => imp.localName === newName)) {
      return {
        code: "SYMBOL_NAME_CONFLICT",
        message: `File '${file.workspacePath}' imports a package bound as '${newName}', which would shadow renamed package symbol '${newName}'.`,
        evidence: { symbolId: target.symbolId, file: file.workspacePath },
      };
    }
  }

  return null;
}

export function detectGoPublicApiImpact(params: {
  readonly sourceFile: ParsedGoFile;
  readonly target: GoTopLevelDecl;
  readonly newName: string;
  readonly publicExportPolicy?: PublicExportRenamePolicy;
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
  readonly publicApiScope?: ApiScopeRequest;
}): { readonly impact: GoPublicApiImpactResult; readonly blockedError: RefactoringError | null } {
  const { sourceFile, target, newName } = params;
  const isPublicApiSymbol =
    !sourceFile.isTestFile &&
    target.isExported &&
    (target.kind !== "method" ||
      (target.ownerName !== undefined && isGoExportedIdentifier(target.ownerName)));

  if (!isPublicApiSymbol) {
    return {
      impact: { affectsPublicApi: false, publicApiEntryFilesAffected: [] },
      blockedError: null,
    };
  }

  const captureInput: CaptureUnifiedPublicApiInput = {
    ...(params.publicApiEntryFiles !== undefined ? { entryFiles: params.publicApiEntryFiles } : {}),
    ...(params.publicApiScope !== undefined ? { scope: params.publicApiScope } : {}),
  };
  const selection = normalizeApiScopeSelection(captureInput, GO_LANGUAGE_ID);
  let protectedFile = true;
  if (selection.ok && selection.value.kind === "request") {
    const req = selection.value.request;
    if (req.mode === "application") {
      protectedFile = false;
    } else if (req.mode === "explicit-entries") {
      protectedFile = req.entries.includes(sourceFile.workspacePath);
    }
  }

  if (!protectedFile) {
    return {
      impact: { affectsPublicApi: false, publicApiEntryFilesAffected: [] },
      blockedError: null,
    };
  }

  const affectedFiles = [sourceFile.workspacePath].sort(compareWorkspacePaths);
  const policy = params.publicExportPolicy ?? "block";
  const blockedError: RefactoringError | null =
    policy === "block"
      ? {
          code: "PUBLIC_API_RENAME_BLOCKED",
          message: `Renaming exported Go symbol '${target.qualifiedName}' to '${newName}' would alter Public API in ${affectedFiles.join(", ")}.`,
          evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
        }
      : null;

  return {
    impact: { affectsPublicApi: true, publicApiEntryFilesAffected: affectedFiles },
    blockedError,
  };
}
