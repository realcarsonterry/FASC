import crypto from "node:crypto";
import type { ProjectUnitId } from "../../../shared/languageId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  PublicExportIdentity,
  UnifiedPublicApiExportEntry,
  UnifiedPublicExportCategory,
} from "../../contracts/public.js";

/**
 * Frozen version of the Go identity + comparison-representation rules
 * (module import path scope, receiver-qualified names, pointer receiver in the
 * comparison signature). Bump on any semantic change.
 */
export const GO_PUBLIC_API_IDENTITY_VERSION = "go-identity-1.0";

/**
 * `internal/` packages stay inside the protected scope on purpose: a package that
 * is only importable from inside the module still has in-module consumers, so
 * removing or moving one of its exports is a breaking change for them.
 */
export const GO_INTERNAL_SCOPE_NOTE =
  "Go internal/ packages are protected as in-module public contracts; they are never exempted from the snapshot.";

/**
 * Logical identity for one Go export: the module-relative package import path is
 * the scope, and the receiver-qualified name is the qualified name.
 *
 * `qualifiedName` keeps the pointer marker of a method receiver
 * (`(*Box[T]).Unwrap` vs `(Box[T]).Unwrap`), so a value-receiver method and a
 * pointer-receiver method can never collapse onto the same identity and
 * overwrite each other. The pointer difference is additionally visible in the
 * comparison signature. `name` stays the human-facing display name and
 * `entryFile` stays the package import path for locating findings.
 */
export function makeGoEntry(
  projectId: ProjectUnitId,
  scopeId: WorkspacePath,
  name: string,
  qualifiedName: string,
  category: UnifiedPublicExportCategory,
  signature: string,
): UnifiedPublicApiExportEntry {
  const identity: PublicExportIdentity = { projectId, scopeId, qualifiedName };
  return {
    entryFile: scopeId,
    name,
    category,
    signature,
    comparisonSignature: signature,
    comparisonIndeterminateReason: null,
    identity,
    reExportSource: null,
  };
}

/**
 * Fingerprint of the LOGICAL protected scope (module path + statically resolved
 * build selection). Adding a new `.go` file inside an existing package does not
 * change it, so a same-package file move stays comparable; a changed build
 * selection or module path makes the two snapshots incomparable instead.
 */
export function computeGoScopeFingerprint(modulePath: string, buildSelectionFingerprint: string): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify({ modulePath, buildSelection: buildSelectionFingerprint }), "utf8")
    .digest("hex")
    .slice(0, 16);
}
