import { createHash } from "node:crypto";
import { ts } from "ts-morph";
import type { Symbol as MorphSymbol } from "ts-morph";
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
 * - 1.1 (R2-01): scopeId is the importable exports KEY when package.json declares one.
 * - 1.2 (B2/B3): canonicalizer encodes tuple `readonly`, element flags (`?`, `...`, variadic)
 *   and `readonly` arrays; file-derived scopes carry the `module:` namespace prefix so real
 *   package exports keys and file-derived subpaths can never collide or mask each other.
 * - 1.3 (R2v): canonicalizer structurally expands workspace classes/generic classes/generic
 *   interfaces/generic type aliases, includes value+type exports of `export * as ns` modules
 *   with host-path-free workspace module labels, and tracks semantic `readonly` on mapped types
 *   and `as const` objects.
 * - 1.4 (R2v2): canonicalizer encodes class member visibility (`private`/`protected`, keeping
 *   explicit `public` equivalent to implicit), class/member/construct-signature `abstract`
 *   modifiers, `export type * as ns` (`type-namespace` / category `type`), and type-only alias
 *   exports inside namespace modules.
 * - 1.5 (R2v3): canonicalizer encodes class constructor visibility (`private`/`protected`,
 *   keeping explicit `public` equivalent to implicit), unifies top-level and namespace
 *   type-only alias chain detection (`export *` barrels and `import type; export`), and
 *   retains `type-only-value` contracts for value exports inside `export type * as ns`.
 * - 1.6 (R2v4): unified module export type-only reachability detects `export type *` star
 *   re-exports (top-level, multi-hop barrels, namespaces, cycles, mixed explicit exports),
 *   and top-level type-only exports of pure values emit `type-only-value` canonical forms
 *   (or fail closed when neither value nor type) instead of collapsing to `"any"`.
 */
export const TS_PUBLIC_API_IDENTITY_VERSION = "ts-identity-1.6";

const TEST_DIRECTORY_PATTERN = /(^|\/)(tests?|__tests__)\//;
const TEST_FILE_PATTERN = /\.(test|spec)\.(ts|tsx|mts|cts)$/;
const MAX_ALIAS_HOPS = 32;

function isProtectedModule(workspacePath: WorkspacePath): boolean {
  return !TEST_DIRECTORY_PATTERN.test(workspacePath) && !TEST_FILE_PATTERN.test(workspacePath);
}

interface CoverageAccumulator {
  readonly coveredBindings: Set<string>;
  readonly coveredSymbols: Set<ts.Symbol>;
  readonly coveredNamespaceModules: Set<WorkspacePath>;
}

function recordExportBindingCoverage(
  managedProject: ManagedTsProject,
  entryPath: WorkspacePath,
  exportName: string,
  exportSymbol: MorphSymbol,
  resolvedSymbol: MorphSymbol,
  acc: CoverageAccumulator,
): void {
  acc.coveredBindings.add(`${entryPath}::${exportName}`);
  const checker = managedProject.getTypeChecker().compilerObject;
  let current: ts.Symbol | undefined = exportSymbol.compilerSymbol;
  const seen = new Set<ts.Symbol>();
  for (let hop = 0; hop < MAX_ALIAS_HOPS && current !== undefined && !seen.has(current); hop += 1) {
    seen.add(current);
    acc.coveredSymbols.add(current);
    if ((current.flags & ts.SymbolFlags.Alias) === 0) {
      break;
    }
    current = checker.getImmediateAliasedSymbol(current);
  }
  const target = resolvedSymbol.compilerSymbol;
  acc.coveredSymbols.add(target);
  if ((target.flags & (ts.SymbolFlags.ValueModule | ts.SymbolFlags.NamespaceModule)) !== 0) {
    for (const decl of resolvedSymbol.getDeclarations()) {
      const modPath = managedProject.resolveWorkspacePath(decl.getSourceFile());
      if (modPath !== null) {
        acc.coveredNamespaceModules.add(modPath);
      }
    }
  }
}

function captureEntryExports(
  managedProject: ManagedTsProject,
  entry: TsResolvedEntryFile,
  scopeId: string,
  projectId: ProjectUnitId,
  acc: CoverageAccumulator,
): readonly UnifiedPublicApiExportEntry[] {
  const exportSymbols = entry.sourceFile
    .getExportSymbols()
    .slice()
    .sort((left, right) => {
      const lName = left.getName();
      const rName = right.getName();
      return lName < rName ? -1 : lName > rName ? 1 : 0;
    });

  return exportSymbols.map((exportSymbol): UnifiedPublicApiExportEntry => {
    const name = exportSymbol.getName();
    const resolvedSymbol = resolveTargetSymbol(exportSymbol);
    recordExportBindingCoverage(
      managedProject,
      entry.workspacePath,
      name,
      exportSymbol,
      resolvedSymbol,
      acc,
    );
    const described = describePublicExport(
      managedProject,
      entry.workspacePath,
      entry.sourceFile,
      name,
      exportSymbol,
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
}

function fingerprintScope(scopeIds: readonly string[]): string {
  const unique = [...new Set(scopeIds)].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return createHash("sha256").update(JSON.stringify(unique), "utf8").digest("hex").slice(0, 16);
}

/**
 * Discloses what the resolved scope does NOT protect: by counts AND by named export
 * bindings, so a partial re-export (`export { pay } from "./payment"`) never marks sibling
 * exports (`refund`, `cancel`) as covered, and multiple logical keys sharing one file never
 * inflate `protectedCount`. Unknown totals are never turned into a percentage.
 */
function buildCoverage(
  managedProject: ManagedTsProject,
  acc: CoverageAccumulator,
  resolutionLimitations: readonly string[],
): ApiCoverage {
  let discoveredCount = 0;
  let uncoveredModuleCount = 0;
  const uncoveredExports: string[] = [];

  for (const file of managedProject.getWorkspaceSourceFiles()) {
    if (!isProtectedModule(file.workspacePath)) {
      continue;
    }
    const fileExports = file.sourceFile.getExportSymbols();
    discoveredCount += fileExports.length;
    if (acc.coveredNamespaceModules.has(file.workspacePath)) {
      continue;
    }
    let fileHasUncovered = false;
    for (const sym of fileExports) {
      const name = sym.getName();
      const bindingKey = `${file.workspacePath}::${name}`;
      const isCovered =
        acc.coveredBindings.has(bindingKey) || acc.coveredSymbols.has(sym.compilerSymbol);
      if (!isCovered) {
        fileHasUncovered = true;
        uncoveredExports.push(bindingKey);
      }
    }
    if (fileHasUncovered) {
      uncoveredModuleCount += 1;
    }
  }
  uncoveredExports.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));

  const protectedCount = acc.coveredBindings.size;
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
  const acc: CoverageAccumulator = {
    coveredBindings: new Set<string>(),
    coveredSymbols: new Set<ts.Symbol>(),
    coveredNamespaceModules: new Set<WorkspacePath>(),
  };
  for (const entry of resolution.entries) {
    scopeIds.push(entry.logicalEntry);
    if (entry.sourceFile.isFromExternalLibrary()) {
      continue;
    }
    exports.push(...captureEntryExports(managedProject, entry, entry.logicalEntry, projectId, acc));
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
    coverage: buildCoverage(managedProject, acc, resolution.limitations),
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
