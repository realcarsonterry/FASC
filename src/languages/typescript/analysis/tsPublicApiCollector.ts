import { createHash } from "node:crypto";
import { normalizeApiScopeSelection } from "../../contracts/public.js";
import type {
  ApiCoverage,
  ApiScopeMode,
  CaptureUnifiedPublicApiInput,
  LanguagePortError,
  PublicExportIdentity,
  ResolvedApiScope,
  UnifiedPublicApiExportEntry,
  UnifiedPublicApiSnapshot,
} from "../../contracts/public.js";
import type { LanguageId, ProjectRootPath, ProjectUnitId } from "../../../shared/languageId.js";
import { ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";
import {
  resolveTsPublicApiEntries,
  resolveTsPublicSubpath,
} from "../runtime/entryResolution.js";
import type { TsResolvedEntryFile } from "../runtime/entryResolution.js";
import { describePublicExport, resolveTargetSymbol } from "./tsPublicApiExportDescriptor.js";

export { resolveTsPublicSubpath };

/**
 * Frozen version of the TypeScript identity + comparison-representation rules.
 * Bump it whenever the logical-scope derivation or `tsTypeCanonicalizer` changes
 * meaning; snapshots produced under different versions are never comparable.
 * 1.1 (R2-01): scopeId is the importable exports KEY when package.json declares one,
 * so same-file alias subpaths are distinct protected identities (plan slice 29.4).
 */
export const TS_PUBLIC_API_IDENTITY_VERSION = "ts-identity-1.1";

const TEST_DIRECTORY_PATTERN = /(^|\/)(tests?|__tests__)\//;
const TEST_FILE_PATTERN = /\.(test|spec)\.(ts|tsx|mts|cts)$/;

function isProtectedModule(workspacePath: WorkspacePath): boolean {
  return !TEST_DIRECTORY_PATTERN.test(workspacePath) && !TEST_FILE_PATTERN.test(workspacePath);
}

interface CapturedEntryExports {
  readonly entries: readonly UnifiedPublicApiExportEntry[];
  readonly declaringFiles: readonly WorkspacePath[];
}

function captureEntryExports(
  managedProject: ManagedTsProject,
  entry: TsResolvedEntryFile,
  scopeId: string,
  projectId: ProjectUnitId,
): CapturedEntryExports {
  const exportSymbols = entry.sourceFile
    .getExportSymbols()
    .slice()
    .sort((left, right) => {
      const lName = left.getName();
      const rName = right.getName();
      return lName < rName ? -1 : lName > rName ? 1 : 0;
    });

  const declaringFiles: WorkspacePath[] = [entry.workspacePath];
  const entries = exportSymbols.map((exportSymbol): UnifiedPublicApiExportEntry => {
    const name = exportSymbol.getName();
    const resolvedSymbol = resolveTargetSymbol(exportSymbol);
    for (const declaration of resolvedSymbol.getDeclarations()) {
      const declaringPath = managedProject.resolveWorkspacePath(declaration.getSourceFile());
      if (declaringPath !== null) {
        declaringFiles.push(declaringPath);
      }
    }
    const described = describePublicExport(
      managedProject,
      entry.workspacePath,
      entry.sourceFile,
      name,
      resolvedSymbol,
    );
    const identity: PublicExportIdentity = { projectId, scopeId, qualifiedName: name };
    return {
      entryFile: entry.workspacePath,
      name,
      category: described.category,
      signature: described.signature,
      comparisonSignature: described.comparisonSignature,
      comparisonIndeterminateReason: described.comparisonIndeterminateReason,
      identity,
      reExportSource: described.reExportSource,
    };
  });
  return { entries, declaringFiles };
}

function fingerprintScope(scopeIds: readonly string[]): string {
  const unique = [...new Set(scopeIds)].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return createHash("sha256").update(JSON.stringify(unique), "utf8").digest("hex").slice(0, 16);
}

/**
 * Discloses what the resolved scope does NOT protect: by counts AND by named export
 * identities, so a narrow scope can never pass silently. A module is covered when it is an
 * entry or declares a symbol the entry re-exports. Unknown totals are never turned into a
 * percentage.
 */
function buildCoverage(
  managedProject: ManagedTsProject,
  protectedCount: number,
  coveredFiles: ReadonlySet<WorkspacePath>,
  resolutionLimitations: readonly string[],
): ApiCoverage {
  let discoveredCount = 0;
  let uncoveredModuleCount = 0;
  const uncoveredExports: string[] = [];
  for (const file of managedProject.getWorkspaceSourceFiles()) {
    if (!isProtectedModule(file.workspacePath)) {
      continue;
    }
    const exportNames = file.sourceFile.getExportSymbols().map((symbol) => symbol.getName());
    discoveredCount += exportNames.length;
    if (coveredFiles.has(file.workspacePath)) {
      continue;
    }
    uncoveredModuleCount += 1;
    for (const name of exportNames) {
      uncoveredExports.push(`${file.workspacePath}::${name}`);
    }
  }
  uncoveredExports.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));

  const limitations = [...resolutionLimitations];
  if (uncoveredExports.length > 0) {
    limitations.push(
      `${uncoveredExports.length} export(s) in ${uncoveredModuleCount} module(s) outside the resolved protection scope are NOT protected.`,
    );
    return { protectedCount, discoveredCount, limitations, uncoveredExports };
  }
  return { protectedCount, discoveredCount, limitations };
}

function buildResolvedScope(params: {
  readonly projectId: ProjectUnitId;
  readonly resolution: { readonly mode: ApiScopeMode; readonly buildConditionFingerprint: string };
  readonly scopeIds: readonly string[];
  readonly entryFiles: readonly WorkspacePath[];
  readonly frozen: ResolvedApiScope | null;
}): ResolvedApiScope {
  if (params.frozen !== null) {
    return params.frozen;
  }
  return {
    projectId: params.projectId,
    mode: params.resolution.mode,
    logicalEntries: [...new Set(params.scopeIds)].sort((left, right) =>
      left < right ? -1 : left > right ? 1 : 0,
    ),
    entryFiles: params.entryFiles,
    buildConditionFingerprint: params.resolution.buildConditionFingerprint,
  };
}

export function captureTsPublicApiSnapshot(
  managedProject: ManagedTsProject,
  languageId: LanguageId,
  projectId: ProjectUnitId,
  projectRootPath: ProjectRootPath,
  input?: CaptureUnifiedPublicApiInput,
): Result<UnifiedPublicApiSnapshot, LanguagePortError> {
  const selection = normalizeApiScopeSelection(input, languageId);
  if (!selection.ok) {
    return selection;
  }
  const entriesResult = resolveTsPublicApiEntries({
    managedProject,
    languageId,
    projectRootPath,
    selection: selection.value,
  });
  if (!entriesResult.ok) {
    return entriesResult;
  }
  const resolution = entriesResult.value;

  const exports: UnifiedPublicApiExportEntry[] = [];
  const scopeIds: string[] = [];
  const coveredFiles = new Set<WorkspacePath>();
  for (const entry of resolution.entries) {
    scopeIds.push(entry.logicalEntry);
    if (entry.sourceFile.isFromExternalLibrary()) {
      continue;
    }
    const captured = captureEntryExports(managedProject, entry, entry.logicalEntry, projectId);
    exports.push(...captured.entries);
    for (const path of captured.declaringFiles) {
      coveredFiles.add(path);
    }
  }

  // Locating info lists each physical file once, even when several exports keys share it.
  const entryFiles: readonly WorkspacePath[] = [
    ...new Set(resolution.entries.map((entry) => entry.workspacePath)),
  ].sort(compareWorkspacePaths);
  const scope = buildResolvedScope({
    projectId,
    resolution,
    scopeIds,
    entryFiles,
    frozen: selection.value.kind === "frozen" ? selection.value.scope : null,
  });

  const compilerFp = managedProject.getCompilerOptionsFingerprint();
  return ok({
    schemaVersion: "3.0",
    identityVersion: TS_PUBLIC_API_IDENTITY_VERSION,
    scopeFingerprint: fingerprintScope(scope.logicalEntries),
    languageId,
    entryFiles,
    scope,
    coverage: buildCoverage(managedProject, exports.length, coveredFiles, resolution.limitations),
    analyzer: {
      name: "typescript",
      version: managedProject.getTypeScriptVersion(),
    },
    configFingerprint: {
      hash: compilerFp.hash,
      options: { ...compilerFp.options },
    },
    exportCount: exports.length,
    exports,
  });
}
