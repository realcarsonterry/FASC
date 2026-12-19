import { createHash } from "node:crypto";
import type { ProjectUnitId } from "../../../shared/languageId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  PublicExportIdentity,
  UnifiedPublicApiExportEntry,
  UnifiedPublicApiReExportSource,
  UnifiedPublicExportCategory,
} from "../../contracts/public.js";
import type { PythonModuleIndex } from "../runtime/pythonModuleResolver.js";
import type { ParsedPythonFile } from "../runtime/pythonProjectContext.js";

/**
 * Frozen version of the Python identity + comparison-representation rules
 * (importable module scope, exported alias as qualified name).
 */
export const PYTHON_PUBLIC_API_IDENTITY_VERSION = "py-identity-1.0";

/**
 * Logical scope of a Python entry: the importable dotted module path, never the
 * physical file path. Falls back to a deterministic path-derived module name when
 * the file is outside every declared source root.
 */
export function resolvePythonEntryScopeId(
  entry: ParsedPythonFile,
  moduleIndex: PythonModuleIndex,
): string {
  const indexed = moduleIndex.fileToModule.get(entry.workspacePath);
  if (indexed !== undefined) return indexed;
  const segments = entry.workspacePath.replace(/\.py$/, "").split("/").filter((s) => s.length > 0);
  if (segments[segments.length - 1] === "__init__") segments.pop();
  return segments.length > 0 ? segments.join(".") : entry.workspacePath;
}

/**
 * The exported alias is the qualified name and the importable module is the
 * scope; `entryFile` and `reExportSource` stay locating information so a
 * re-exported symbol can always be traced back to its physical origin.
 */
export function makePythonEntry(
  projectId: ProjectUnitId,
  scopeId: string,
  entryFile: WorkspacePath,
  name: string,
  category: UnifiedPublicExportCategory,
  signature: string,
  reExportSource: UnifiedPublicApiReExportSource | null,
): UnifiedPublicApiExportEntry {
  const identity: PublicExportIdentity = { projectId, scopeId, qualifiedName: name };
  return {
    entryFile,
    name,
    category,
    signature,
    comparisonSignature: signature,
    comparisonIndeterminateReason: null,
    identity,
    reExportSource,
  };
}

/**
 * Fingerprint of the LOGICAL protected scope: the sorted set of importable
 * module ids. Moving a module's implementation file inside the same package
 * layout keeps it stable; a changed set of protected modules makes the two
 * snapshots incomparable instead of silently narrowing the comparison.
 */
export function computePythonScopeFingerprint(scopeIds: readonly string[]): string {
  return createHash("sha256")
    .update(JSON.stringify([...new Set(scopeIds)].sort()), "utf8")
    .digest("hex")
    .slice(0, 16);
}
