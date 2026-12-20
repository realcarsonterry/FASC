import type { ProjectUnitId } from "../../shared/languageId.js";

/**
 * Logical identity of one protected public export (ADR-0004 §2.1).
 *
 * `scopeId` is an importable logical scope, never a physical file path:
 * TypeScript uses the public subpath (the `package.json` exports KEY when one declares
 * the file, so same-file alias keys stay distinct; the file-derived subpath otherwise),
 * Go the module import path of the package, Python the importable module path.
 * `qualifiedName` carries every discriminator needed to keep same-named exports apart
 * (receiver owner, exported alias).
 *
 * Locating information (entry file, declaration file, re-export source) is
 * deliberately NOT part of this triple.
 */
export interface PublicExportIdentity {
  readonly projectId: ProjectUnitId;
  readonly scopeId: string;
  readonly qualifiedName: string;
}

/**
 * Frozen version of the identity + comparison-representation rules owned by a
 * language pack. Two snapshots produced under different versions are never
 * comparable; the comparator refuses instead of guessing.
 */
export type UnifiedPublicApiIdentityVersion = string;
