import { createHash } from "node:crypto";
import fs from "node:fs";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { ProjectRootPath } from "../../../shared/languageId.js";
import { createWorkspacePath } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";

/**
 * One statically resolvable public exports key. The subpath IS the importable logical
 * scope (plan slice 29.4): two keys pointing at the same file are two distinct protected
 * entries, and the key set — not the file set — is what the baseline freezes.
 */
export interface PackageSubpathEntry {
  readonly subpath: string;
  readonly file: WorkspacePath;
}

/**
 * Result of a purely static, zero-execution read of the project's `package.json`
 * `exports` field. Anything that cannot be mapped to a TypeScript source file inside
 * the project is reported as a limitation instead of being silently dropped.
 */
export interface PackageExportsResolution {
  /** `true` when the project declares an `exports` field (even an unresolvable one). */
  readonly declared: boolean;
  /** Statically determinable entry source files, deduplicated and sorted (locating info). */
  readonly entryFiles: readonly WorkspacePath[];
  /** One entry per resolvable public exports key, sorted by subpath (logical scope). */
  readonly subpathEntries: readonly PackageSubpathEntry[];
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
  return {
    declared,
    entryFiles: [],
    subpathEntries: [],
    limitations,
    buildConditionFingerprint: fingerprint,
  };
}

interface LeafCollection {
  readonly targets: string[];
  readonly wildcards: string[];
  hasNullBranch: boolean;
  hasUnsupportedValue: boolean;
  hasConditionWithoutDefault: boolean;
  hasFallbackArray: boolean;
}

/**
 * Flattens every leaf of an `exports` value while flagging constructs whose runtime target
 * depends on Node.js conditions (null exclusions, condition objects without a `default`
 * fallback, multi-entry fallback arrays, or non-string values).
 */
function collectStringLeaves(node: unknown, into: LeafCollection): void {
  if (typeof node === "string") {
    if (node.includes("*")) {
      into.wildcards.push(node);
      return;
    }
    into.targets.push(node);
    return;
  }
  if (node === null) {
    into.hasNullBranch = true;
    return;
  }
  if (Array.isArray(node)) {
    if (node.length !== 1) {
      into.hasFallbackArray = true;
    }
    for (const item of node) {
      collectStringLeaves(item, into);
    }
    return;
  }
  if (typeof node === "object") {
    const entries = Object.entries(node as { readonly [key: string]: unknown });
    if (entries.length > 0 && !Object.hasOwn(node, "default")) {
      into.hasConditionWithoutDefault = true;
    }
    for (const [, value] of entries) {
      collectStringLeaves(value, into);
    }
    return;
  }
  into.hasUnsupportedValue = true;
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

interface SubpathLeaves {
  readonly subpath: string;
  readonly leaves: LeafCollection;
}

function leavesOf(node: unknown): LeafCollection {
  const leaves: LeafCollection = {
    targets: [],
    wildcards: [],
    hasNullBranch: false,
    hasUnsupportedValue: false,
    hasConditionWithoutDefault: false,
    hasFallbackArray: false,
  };
  collectStringLeaves(node, leaves);
  return leaves;
}

/**
 * Groups the `exports` declaration by public subpath key. String/array sugar and bare
 * condition objects both mean the single "." subpath. Mixing subpath keys with condition
 * keys is invalid for Node.js and reported separately instead of being guessed.
 */
function collectSubpathLeaves(exportsValue: unknown): {
  readonly entries: readonly SubpathLeaves[];
  readonly mixedKeys: boolean;
} {
  if (typeof exportsValue === "object" && exportsValue !== null && !Array.isArray(exportsValue)) {
    const record = exportsValue as { readonly [key: string]: unknown };
    const keys = Object.keys(record);
    const subpathKeys = keys.filter((key) => key.startsWith(".")).sort();
    if (subpathKeys.length > 0) {
      return {
        entries: subpathKeys.map((key) => ({ subpath: key, leaves: leavesOf(record[key]) })),
        mixedKeys: subpathKeys.length !== keys.length,
      };
    }
  }
  return { entries: [{ subpath: ".", leaves: leavesOf(exportsValue) }], mixedKeys: false };
}

function reportConditionalLeafLimitations(
  subpath: string,
  leaves: LeafCollection,
  limitations: string[],
): boolean {
  let blocked = false;
  if (leaves.hasNullBranch) {
    limitations.push(`package.json exports key '${subpath}' uses a null branch that conditionally excludes targets.`);
    blocked = true;
  }
  if (leaves.hasUnsupportedValue) {
    limitations.push(`package.json exports key '${subpath}' contains a non-string target value that cannot be statically resolved.`);
    blocked = true;
  }
  if (leaves.hasConditionWithoutDefault) {
    limitations.push(`package.json exports key '${subpath}' uses conditional exports without a 'default' branch; the active target cannot be statically determined.`);
    blocked = true;
  }
  if (leaves.hasFallbackArray) {
    limitations.push(`package.json exports key '${subpath}' uses a conditional fallback array that cannot be statically resolved.`);
    blocked = true;
  }
  return blocked;
}

/** Resolves one key's string leaves to project source files; every refusal is a limitation. */
function resolveKeyFiles(params: {
  readonly subpath: string;
  readonly leaves: LeafCollection;
  readonly projectRootPath: ProjectRootPath;
  readonly existsInProject: (candidate: WorkspacePath) => boolean;
  readonly limitations: string[];
}): readonly WorkspacePath[] {
  const conditionalBlocked = reportConditionalLeafLimitations(
    params.subpath,
    params.leaves,
    params.limitations,
  );
  for (const wildcard of params.leaves.wildcards) {
    params.limitations.push(`package.json exports uses a wildcard mapping '${wildcard}' that cannot be statically resolved.`);
  }
  const { sourceTargets, indeterminate } = classifyTargets(params.leaves.targets);
  for (const target of indeterminate) {
    params.limitations.push(`package.json exports maps to '${target}', which is not a TypeScript source file inside the project.`);
  }
  if (conditionalBlocked) {
    return [];
  }
  const resolved: WorkspacePath[] = [];
  const prefix = params.projectRootPath === "." ? "" : `${params.projectRootPath}/`;
  for (const target of sourceTargets) {
    const parsed = createWorkspacePath(`${prefix}${target.slice(2)}`);
    if (!parsed.ok) {
      params.limitations.push(`package.json exports target '${target}' is not a valid workspace path.`);
      continue;
    }
    if (!params.existsInProject(parsed.value)) {
      params.limitations.push(`package.json exports target '${target}' is not part of the TypeScript project.`);
      continue;
    }
    resolved.push(parsed.value);
  }
  return [...new Set(resolved)];
}

function hasConditionalOrExplicitBlocker(leaves: LeafCollection): boolean {
  return (
    leaves.targets.length > 0 ||
    leaves.wildcards.length > 0 ||
    leaves.hasNullBranch ||
    leaves.hasUnsupportedValue ||
    leaves.hasConditionWithoutDefault ||
    leaves.hasFallbackArray
  );
}

function resolveSubpathEntries(params: {
  readonly subpathLeaves: readonly SubpathLeaves[];
  readonly projectRootPath: ProjectRootPath;
  readonly existsInProject: (candidate: WorkspacePath) => boolean;
  readonly limitations: string[];
}): readonly PackageSubpathEntry[] {
  const subpathEntries: PackageSubpathEntry[] = [];
  for (const { subpath, leaves } of params.subpathLeaves) {
    if (subpath.includes("*")) {
      params.limitations.push(
        `package.json exports key '${subpath}' uses a wildcard pattern that cannot be statically resolved.`,
      );
      continue;
    }
    const files = resolveKeyFiles({
      subpath,
      leaves,
      projectRootPath: params.projectRootPath,
      existsInProject: params.existsInProject,
      limitations: params.limitations,
    });
    const [file, ...rest] = files;
    if (file === undefined) {
      if (!hasConditionalOrExplicitBlocker(leaves)) {
        params.limitations.push(`package.json exports key '${subpath}' declares no target.`);
      }
      continue;
    }
    if (rest.length > 0) {
      params.limitations.push(`package.json exports key '${subpath}' maps to multiple TypeScript source files (${files.join(", ")}); the build-conditional target cannot be statically determined.`);
      continue;
    }
    subpathEntries.push({ subpath, file });
  }
  return subpathEntries;
}

/**
 * Reads `package.json` and resolves every statically determinable public exports key to
 * exactly one project source file. `existsInProject` keeps this module free of any
 * project-runtime dependency.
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
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return emptyResolution(
      true,
      ["package.json root value must be a JSON object. Explicit entry files are required."],
      UNAVAILABLE_FINGERPRINT,
    );
  }
  const exportsValue = "exports" in raw ? (raw as { readonly exports?: unknown }).exports : undefined;
  if (exportsValue === undefined) {
    return emptyResolution(false, [], fingerprintRaw(null));
  }

  const { entries: subpathLeaves, mixedKeys } = collectSubpathLeaves(exportsValue);
  const limitations: string[] = [];
  if (mixedKeys) {
    limitations.push("package.json exports mixes subpath keys with condition keys, which Node.js rejects; the mapping cannot be statically resolved.");
  }
  const subpathEntries = resolveSubpathEntries({
    subpathLeaves,
    projectRootPath: input.projectRootPath,
    existsInProject: input.existsInProject,
    limitations,
  });

  const entryFiles = [...new Set(subpathEntries.map((entry) => entry.file))].sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  if (subpathEntries.length === 0 && limitations.length === 0) {
    limitations.push("package.json exports declares no statically resolvable TypeScript source entry.");
  }
  return {
    declared: true,
    entryFiles,
    subpathEntries,
    limitations,
    buildConditionFingerprint: fingerprintRaw(exportsValue),
  };
}
