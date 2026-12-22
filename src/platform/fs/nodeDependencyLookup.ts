import fs from "node:fs";
import path from "node:path";
import type { ProjectRootPath } from "../../shared/languageId.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { resolveProjectRoot } from "./projectRootResolver.js";
import {
  collectMarkedAncestors,
  collectTrustedAncestorNodeModulesRoots,
  isAnyTrustedRoot,
  isReadableDirectory,
} from "./trustedNodeRoots.js";
import { createWorkspaceBoundary } from "./workspaceBoundary.js";

const IS_WIN32 = process.platform === "win32";

export type NodeDependencyLookupSourceKind =
  | "project_node_modules"
  | "repo_node_modules"
  | "ancestor_monorepo_node_modules"
  | "pnpm_hoisted_store";

export interface NodeDependencyLookupSource {
  readonly kind: NodeDependencyLookupSourceKind;
  readonly label: string;
  readonly readOnly: true;
  readonly viaLink: boolean;
}

export interface NodeDependencyLookupResult {
  readonly lookupRoots: readonly string[];
  readonly tsTypeRoots: readonly string[];
  readonly sources: readonly NodeDependencyLookupSource[];
  readonly pnpmLayoutDetected: boolean;
  readonly hasLinkSources: boolean;
}

export interface NodeDependencyLookupError {
  readonly code: "INVALID_WORKSPACE" | "DEPENDENCY_RESOLUTION_UNAVAILABLE";
  readonly message: string;
}

function isLinkEntry(entryPath: string): boolean {
  try {
    return fs.lstatSync(entryPath).isSymbolicLink();
  } catch {
    return false;
  }
}

interface VerifiedNodeModulesEntry {
  readonly realPath: string;
  readonly viaLink: boolean;
}

function getNodeErrCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

function inspectCandidateNodeModules(
  ownerDir: string,
  trustedRoots: readonly string[],
  contextLabel: string,
): Result<VerifiedNodeModulesEntry | null, NodeDependencyLookupError> {
  const candidate = path.join(ownerDir, "node_modules");
  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(candidate);
  } catch (error: unknown) {
    const code = getNodeErrCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return ok(null);
    }
    return err({
      code: "DEPENDENCY_RESOLUTION_UNAVAILABLE",
      message: `Unable to inspect '${contextLabel}' for readonly dependency resolution.`,
    });
  }

  const viaLink = lstat.isSymbolicLink();
  let realPath: string;
  try {
    realPath = fs.realpathSync.native(candidate);
  } catch {
    return err({
      code: "DEPENDENCY_RESOLUTION_UNAVAILABLE",
      message: `'${contextLabel}' is a broken or unreadable link/directory and cannot be trusted.`,
    });
  }

  if (!isAnyTrustedRoot(trustedRoots, realPath)) {
    return err({
      code: "DEPENDENCY_RESOLUTION_UNAVAILABLE",
      message: `'${contextLabel}' resolves outside the trusted repository boundary (symlink/junction escape rejected).`,
    });
  }

  return ok(isReadableDirectory(realPath) ? { realPath, viaLink } : null);
}

interface MutableLookupAccumulator {
  readonly seenKeys: Set<string>;
  readonly lookupRoots: string[];
  readonly sources: NodeDependencyLookupSource[];
  pnpmLayoutDetected: boolean;
  hasLinkSources: boolean;
}

function addLookupRoot(
  acc: MutableLookupAccumulator,
  realPath: string,
  source: NodeDependencyLookupSource,
): void {
  const key = IS_WIN32 ? realPath.toLowerCase() : realPath;
  if (acc.seenKeys.has(key)) {
    return;
  }
  acc.seenKeys.add(key);
  acc.lookupRoots.push(realPath);
  acc.sources.push(source);
  if (source.viaLink) {
    acc.hasLinkSources = true;
  }
}

function inspectPnpmSubStore(
  acc: MutableLookupAccumulator,
  nodeModulesRealPath: string,
  trustedRoots: readonly string[],
  labelPrefix: string,
): void {
  const dotPnpm = path.join(nodeModulesRealPath, ".pnpm");
  if (!isReadableDirectory(dotPnpm)) {
    return;
  }
  acc.pnpmLayoutDetected = true;
  const hoisted = path.join(dotPnpm, "node_modules");
  if (!isReadableDirectory(hoisted)) {
    return;
  }
  try {
    const hoistedReal = fs.realpathSync.native(hoisted);
    if (isAnyTrustedRoot(trustedRoots, hoistedReal)) {
      addLookupRoot(acc, hoistedReal, {
        kind: "pnpm_hoisted_store",
        label: `${labelPrefix}/.pnpm/node_modules`,
        readOnly: true,
        viaLink: isLinkEntry(hoisted),
      });
    }
  } catch {
    // Ignore unreadable .pnpm hoisted dir.
  }
}

function collectScopeNodeModules(params: {
  readonly acc: MutableLookupAccumulator;
  readonly ownerDir: string;
  readonly trustedRoots: readonly string[];
  readonly kind: NodeDependencyLookupSourceKind;
  readonly label: string;
}): Result<void, NodeDependencyLookupError> {
  const entry = inspectCandidateNodeModules(params.ownerDir, params.trustedRoots, params.label);
  if (!entry.ok) {
    return entry;
  }
  if (entry.value === null) {
    return ok(undefined);
  }
  addLookupRoot(params.acc, entry.value.realPath, {
    kind: params.kind,
    label: params.label,
    readOnly: true,
    viaLink: entry.value.viaLink,
  });
  inspectPnpmSubStore(params.acc, entry.value.realPath, params.trustedRoots, params.label);
  return ok(undefined);
}

function collectTypeRoots(lookupRoots: readonly string[], includeTypeRoots: boolean): readonly string[] {
  if (!includeTypeRoots) {
    return [];
  }
  const typeRoots: string[] = [];
  const seen = new Set<string>();
  for (const root of lookupRoots) {
    const atTypes = path.join(root, "@types");
    if (!isReadableDirectory(atTypes)) {
      continue;
    }
    const key = IS_WIN32 ? atTypes.toLowerCase() : atTypes;
    if (!seen.has(key)) {
      seen.add(key);
      typeRoots.push(atTypes);
    }
  }
  return typeRoots;
}

export function resolveTrustedNodeDependencyLookup(params: {
  readonly canonicalRepoRoot: string;
  readonly projectRootPath: ProjectRootPath;
  readonly includeTypeRoots: boolean;
}): Result<NodeDependencyLookupResult, NodeDependencyLookupError> {
  const repoBoundary = createWorkspaceBoundary(params.canonicalRepoRoot);
  if (!repoBoundary.ok) {
    return err({ code: "INVALID_WORKSPACE", message: repoBoundary.error.message });
  }
  const canonicalRepoRoot = repoBoundary.value.canonicalRoot;
  const markedAncestors = collectMarkedAncestors(canonicalRepoRoot);
  const ancestorNodeModulesRoots = collectTrustedAncestorNodeModulesRoots(markedAncestors);
  const repoTrustedRoots = [canonicalRepoRoot, ...ancestorNodeModulesRoots];

  const acc: MutableLookupAccumulator = {
    seenKeys: new Set<string>(),
    lookupRoots: [],
    sources: [],
    pnpmLayoutDetected: false,
    hasLinkSources: false,
  };

  if (params.projectRootPath !== ".") {
    const projectRootRes = resolveProjectRoot(canonicalRepoRoot, params.projectRootPath);
    if (!projectRootRes.ok) {
      return err({ code: "INVALID_WORKSPACE", message: projectRootRes.error.message });
    }
    const projCollect = collectScopeNodeModules({
      acc,
      ownerDir: projectRootRes.value,
      trustedRoots: repoTrustedRoots,
      kind: "project_node_modules",
      label: `${params.projectRootPath}/node_modules`,
    });
    if (!projCollect.ok) {
      return projCollect;
    }
  }

  const repoCollect = collectScopeNodeModules({
    acc,
    ownerDir: canonicalRepoRoot,
    trustedRoots: repoTrustedRoots,
    kind: "repo_node_modules",
    label: "node_modules",
  });
  if (!repoCollect.ok) {
    return repoCollect;
  }

  for (let index = 0; index < markedAncestors.length; index += 1) {
    const ancestorRoot = markedAncestors[index]!;
    const ancCollect = collectScopeNodeModules({
      acc,
      ownerDir: ancestorRoot,
      trustedRoots: [ancestorRoot],
      kind: "ancestor_monorepo_node_modules",
      label: `ancestor[${String(index + 1)}]/node_modules`,
    });
    if (!ancCollect.ok) {
      return ancCollect;
    }
  }

  return ok({
    lookupRoots: acc.lookupRoots,
    tsTypeRoots: collectTypeRoots(acc.lookupRoots, params.includeTypeRoots),
    sources: acc.sources,
    pnpmLayoutDetected: acc.pnpmLayoutDetected,
    hasLinkSources: acc.hasLinkSources,
  });
}
