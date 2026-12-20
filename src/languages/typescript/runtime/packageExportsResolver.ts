import { createHash } from "node:crypto";
import fs from "node:fs";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { ProjectRootPath } from "../../../shared/languageId.js";
import { createWorkspacePath } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";

/**
 * Result of a purely static, zero-execution read of the project's `package.json`
 * `exports` field. Anything that cannot be mapped to a TypeScript source file inside
 * the project is reported as a limitation instead of being silently dropped.
 */
export interface PackageExportsResolution {
  /** `true` when the project declares an `exports` field (even an unresolvable one). */
  readonly declared: boolean;
  /** Statically determinable entry source files, deduplicated and sorted. */
  readonly entryFiles: readonly WorkspacePath[];
  /** Reasons the mapping could not be fully determined. Non-empty ⇒ explicit entries required. */
  readonly limitations: readonly string[];
  /** Stable fingerprint of the raw build-condition declaration. */
  readonly buildConditionFingerprint: string;
}

const SOURCE_EXTENSION_PATTERN = /\.(ts|tsx|mts|cts)$/;
const ABSENT_FINGERPRINT = "package-exports-absent";
const UNAVAILABLE_FINGERPRINT = "package-exports-unavailable";

function fingerprintRaw(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value ?? null), "utf8").digest("hex").slice(0, 16);
}

function emptyResolution(
  declared: boolean,
  limitations: readonly string[],
  fingerprint: string,
): PackageExportsResolution {
  return { declared, entryFiles: [], limitations, buildConditionFingerprint: fingerprint };
}

interface LeafCollection {
  readonly targets: string[];
  readonly wildcards: string[];
}

/** Flattens every string leaf of an `exports` value; wildcards are recorded separately. */
function collectStringLeaves(node: unknown, into: LeafCollection): void {
  if (typeof node === "string") {
    if (node.includes("*")) {
      into.wildcards.push(node);
      return;
    }
    into.targets.push(node);
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      collectStringLeaves(item, into);
    }
    return;
  }
  if (typeof node === "object" && node !== null) {
    for (const value of Object.values(node)) {
      collectStringLeaves(value, into);
    }
  }
}

function classifyTargets(targets: readonly string[]): {
  readonly sourceTargets: readonly string[];
  readonly indeterminate: readonly string[];
} {
  const sourceTargets: string[] = [];
  const indeterminate: string[] = [];
  for (const target of targets) {
    if (!target.startsWith("./") || !SOURCE_EXTENSION_PATTERN.test(target)) {
      indeterminate.push(target);
      continue;
    }
    sourceTargets.push(target);
  }
  return { sourceTargets, indeterminate };
}

type PackageJsonRead =
  | { readonly status: "ok"; readonly raw: unknown }
  | { readonly status: "absent" }
  | { readonly status: "unreadable"; readonly reason: string };

function readPackageJson(
  boundary: WorkspaceBoundary,
  projectRootPath: ProjectRootPath,
): PackageJsonRead {
  const rawPath = projectRootPath === "." ? "package.json" : `${projectRootPath}/package.json`;
  const parsed = createWorkspacePath(rawPath);
  if (!parsed.ok) {
    return { status: "unreadable", reason: `package.json path '${rawPath}' is not a valid workspace path.` };
  }
  const absolute = boundary.toAbsolutePath(parsed.value);
  if (!absolute.ok) {
    return { status: "unreadable", reason: `package.json path '${rawPath}' is outside the workspace boundary.` };
  }
  if (!fs.existsSync(absolute.value)) {
    return { status: "absent" };
  }
  let text: string;
  try {
    text = fs.readFileSync(absolute.value, "utf8");
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown read error";
    return { status: "unreadable", reason: `package.json could not be read (${detail}).` };
  }
  try {
    return { status: "ok", raw: JSON.parse(text) as unknown };
  } catch {
    return { status: "unreadable", reason: "package.json is not valid JSON." };
  }
}

/**
 * Reads `package.json` and resolves the statically determinable entry source files.
 * `existsInProject` keeps this module free of any project-runtime dependency.
 */
export function resolvePackageExportEntries(input: {
  readonly boundary: WorkspaceBoundary;
  readonly projectRootPath: ProjectRootPath;
  readonly existsInProject: (candidate: WorkspacePath) => boolean;
}): PackageExportsResolution {
  const read = readPackageJson(input.boundary, input.projectRootPath);
  if (read.status === "absent") {
    return emptyResolution(false, [], ABSENT_FINGERPRINT);
  }
  if (read.status === "unreadable") {
    return emptyResolution(
      true,
      [`${read.reason} Explicit entry files are required.`],
      UNAVAILABLE_FINGERPRINT,
    );
  }

  const raw = read.raw;
  const exportsValue =
    typeof raw === "object" && raw !== null && "exports" in raw
      ? (raw as { readonly exports?: unknown }).exports
      : undefined;
  if (exportsValue === undefined) {
    return emptyResolution(false, [], fingerprintRaw(null));
  }

  const leaves: LeafCollection = { targets: [], wildcards: [] };
  collectStringLeaves(exportsValue, leaves);
  const { sourceTargets, indeterminate } = classifyTargets(leaves.targets);

  const limitations: string[] = [];
  for (const wildcard of leaves.wildcards) {
    limitations.push(`package.json exports uses a wildcard mapping '${wildcard}' that cannot be statically resolved.`);
  }
  for (const target of indeterminate) {
    limitations.push(`package.json exports maps to '${target}', which is not a TypeScript source file inside the project.`);
  }

  const resolved: WorkspacePath[] = [];
  const prefix = input.projectRootPath === "." ? "" : `${input.projectRootPath}/`;
  for (const target of sourceTargets) {
    const parsed = createWorkspacePath(`${prefix}${target.slice(2)}`);
    if (!parsed.ok) {
      limitations.push(`package.json exports target '${target}' is not a valid workspace path.`);
      continue;
    }
    if (!input.existsInProject(parsed.value)) {
      limitations.push(`package.json exports target '${target}' is not part of the TypeScript project.`);
      continue;
    }
    resolved.push(parsed.value);
  }

  const unique = [...new Set(resolved)].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  if (unique.length === 0 && limitations.length === 0) {
    limitations.push("package.json exports declares no statically resolvable TypeScript source entry.");
  }
  return {
    declared: true,
    entryFiles: unique,
    limitations,
    buildConditionFingerprint: fingerprintRaw(exportsValue),
  };
}
