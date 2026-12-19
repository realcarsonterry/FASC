import { createHash } from "node:crypto";
import type { SourceFile } from "ts-morph";
import type {
  CaptureUnifiedPublicApiInput,
  LanguagePortError,
  PublicExportIdentity,
  UnifiedPublicApiExportEntry,
  UnifiedPublicApiSnapshot,
} from "../../contracts/public.js";
import type { LanguageId, ProjectRootPath, ProjectUnitId } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareWorkspacePaths, createWorkspacePath } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";
import { describePublicExport, resolveTargetSymbol } from "./tsPublicApiExportDescriptor.js";

/**
 * Frozen version of the TypeScript identity + comparison-representation rules.
 * Bump it whenever `resolveTsPublicSubpath` or `tsTypeCanonicalizer` changes
 * meaning; snapshots produced under different versions are never comparable.
 */
export const TS_PUBLIC_API_IDENTITY_VERSION = "ts-identity-1.0";

const DEFAULT_ENTRY_CANDIDATES = [
  "src/index.ts",
  "index.ts",
  "src/index.tsx",
  "index.tsx",
] as const;

const INDEX_FILE_PATTERN = /^index\.(ts|tsx|mts|cts)$/;

interface ResolvedEntryFile {
  readonly workspacePath: WorkspacePath;
  readonly sourceFile: SourceFile;
}

/**
 * Logical public subpath of an entry file (plan slice 29.4). The subpath is the
 * importable specifier a consumer writes after the package name; an index file
 * resolves to its containing directory so that `src/index.ts` and a moved
 * declaration inside the same scope keep one stable scope id.
 */
export function resolveTsPublicSubpath(
  entryPath: WorkspacePath,
  projectRootPath: ProjectRootPath,
): string {
  const relative =
    projectRootPath === "."
      ? entryPath
      : entryPath.startsWith(`${projectRootPath}/`)
        ? entryPath.slice(projectRootPath.length + 1)
        : entryPath;
  const segments = relative.split("/");
  const fileName = segments[segments.length - 1] ?? "";
  if (!INDEX_FILE_PATTERN.test(fileName)) {
    return `./${relative}`;
  }
  const dir = segments.slice(0, -1).join("/");
  return dir.length === 0 ? "." : `./${dir}`;
}

function resolveEntryFiles(
  managedProject: ManagedTsProject,
  languageId: LanguageId,
  input: CaptureUnifiedPublicApiInput | undefined,
): Result<readonly ResolvedEntryFile[], LanguagePortError> {
  if (input?.entryFiles !== undefined) {
    if (input.entryFiles.length === 0) {
      return err({
        code: "FILE_NOT_IN_PROJECT",
        languageId,
        causeCode: "PUBLIC_API_ENTRY_NOT_FOUND",
        message: "At least one explicit Public API entry file must be specified.",
      });
    }
    const uniquePaths = [...new Set(input.entryFiles)].sort(compareWorkspacePaths);
    const resolved: ResolvedEntryFile[] = [];
    for (const entryPath of uniquePaths) {
      const sourceFile = managedProject.getSourceFile(entryPath);
      if (sourceFile === null) {
        return err({
          code: "FILE_NOT_IN_PROJECT",
          languageId,
          causeCode: "PUBLIC_API_ENTRY_NOT_FOUND",
          message: `Public API entry file '${entryPath}' was not found in the TypeScript project.`,
        });
      }
      resolved.push({ workspacePath: entryPath, sourceFile });
    }
    return ok(resolved);
  }

  const lastSlash = managedProject.tsconfigPath.lastIndexOf("/");
  const projectPrefix = lastSlash > 0 ? `${managedProject.tsconfigPath.slice(0, lastSlash)}/` : "";
  for (const candidate of DEFAULT_ENTRY_CANDIDATES) {
    const parsed = createWorkspacePath(`${projectPrefix}${candidate}`);
    if (!parsed.ok) {
      continue;
    }
    const sourceFile = managedProject.getSourceFile(parsed.value);
    if (sourceFile !== null) {
      return ok([{ workspacePath: parsed.value, sourceFile }]);
    }
  }

  return err({
    code: "FILE_NOT_IN_PROJECT",
    languageId,
    causeCode: "PUBLIC_API_ENTRY_NOT_FOUND",
    message:
      "Could not auto-discover a Public API entry file (checked src/index.ts, index.ts). Pass explicit entryFiles.",
  });
}

function captureEntryExports(
  managedProject: ManagedTsProject,
  entry: ResolvedEntryFile,
  scopeId: string,
  projectId: ProjectUnitId,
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
}

function isNonInternalDeclaration(decl: SourceFile): boolean {
  return !decl.isFromExternalLibrary();
}

function fingerprintScope(scopeIds: readonly string[]): string {
  const unique = [...new Set(scopeIds)].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return createHash("sha256").update(JSON.stringify(unique), "utf8").digest("hex").slice(0, 16);
}

export function captureTsPublicApiSnapshot(
  managedProject: ManagedTsProject,
  languageId: LanguageId,
  projectId: ProjectUnitId,
  projectRootPath: ProjectRootPath,
  input?: CaptureUnifiedPublicApiInput,
): Result<UnifiedPublicApiSnapshot, LanguagePortError> {
  const entriesResult = resolveEntryFiles(managedProject, languageId, input);
  if (!entriesResult.ok) {
    return entriesResult;
  }

  const exports: UnifiedPublicApiExportEntry[] = [];
  const scopeIds: string[] = [];
  for (const entry of entriesResult.value) {
    const scopeId = resolveTsPublicSubpath(entry.workspacePath, projectRootPath);
    scopeIds.push(scopeId);
    if (isNonInternalDeclaration(entry.sourceFile)) {
      exports.push(...captureEntryExports(managedProject, entry, scopeId, projectId));
    }
  }

  const compilerFp = managedProject.getCompilerOptionsFingerprint();
  return ok({
    schemaVersion: "2.0",
    identityVersion: TS_PUBLIC_API_IDENTITY_VERSION,
    scopeFingerprint: fingerprintScope(scopeIds),
    languageId,
    entryFiles: entriesResult.value.map((entry) => entry.workspacePath),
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
