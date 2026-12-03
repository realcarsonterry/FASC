import fs from "node:fs";
import path from "node:path";
import { createWorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import {
  EXPLICIT_INSTALL_LIMITATIONS,
  NODE_PATH_READONLY_LIMITATIONS,
  NONE_STRATEGY_LIMITATIONS,
} from "./domain/dependencyStrategy.js";
import type { ValidatedDependencyPlan } from "./domain/dependencyStrategy.js";
import type { SandboxError, WorktreeDependencyContext } from "./domain/transactionTypes.js";

const MONOREPO_ANCESTOR_MARKERS: readonly string[] = [
  "package.json",
  "pnpm-workspace.yaml",
  "turbo.json",
  "nx.json",
  "lerna.json",
  ".git",
];

function isReadableDirectory(dirPath: string): boolean {
  try {
    const stats = fs.statSync(dirPath);
    if (!stats.isDirectory()) {
      return false;
    }
    fs.accessSync(dirPath, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function hasMonorepoMarker(dirPath: string): boolean {
  return MONOREPO_ANCESTOR_MARKERS.some((marker) => fs.existsSync(path.join(dirPath, marker)));
}

const MAX_MONOREPO_ANCESTOR_DEPTH = 6;

function collectAncestorMonorepoNodeModules(canonicalRepoRoot: string): readonly string[] {
  const roots: string[] = [];
  let current = path.dirname(canonicalRepoRoot);

  for (let depth = 0; depth < MAX_MONOREPO_ANCESTOR_DEPTH; depth += 1) {
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    if (hasMonorepoMarker(current)) {
      const candidate = path.join(current, "node_modules");
      if (isReadableDirectory(candidate)) {
        try {
          roots.push(fs.realpathSync.native(candidate));
        } catch {
          // Ignore unreadable ancestor node_modules.
        }
      }
    }
    current = parent;
  }
  return roots;
}

function dedupeLookupRoots(rawRoots: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const root of rawRoots) {
    const key = process.platform === "win32" ? root.toLowerCase() : root;
    if (!seen.has(key)) {
      seen.add(key);
      ordered.push(root);
    }
  }
  return ordered;
}

function resolveReadonlyNodeModules(
  canonicalRepoRoot: string,
  includeTypeRoots: boolean,
): Result<WorktreeDependencyContext, SandboxError> {
  const boundaryResult = createWorkspaceBoundary(canonicalRepoRoot);
  if (!boundaryResult.ok) {
    return err({ code: "INVALID_WORKSPACE", message: boundaryResult.error.message });
  }

  const nodeModulesBoundary = boundaryResult.value.resolveInside("node_modules");
  if (!nodeModulesBoundary.ok) {
    return err({
      code: "DEPENDENCY_RESOLUTION_UNAVAILABLE",
      message:
        "Main repository 'node_modules' path failed boundary validation for 'node-path-readonly' strategy.",
    });
  }

  const collected: string[] = [];
  if (isReadableDirectory(nodeModulesBoundary.value.absolutePath)) {
    collected.push(nodeModulesBoundary.value.absolutePath);
  }
  collected.push(...collectAncestorMonorepoNodeModules(canonicalRepoRoot));

  const lookupRoots = dedupeLookupRoots(collected);
  if (lookupRoots.length === 0) {
    return err({
      code: "DEPENDENCY_RESOLUTION_UNAVAILABLE",
      message:
        "Main repository does not have a readable 'node_modules' directory for 'node-path-readonly' strategy.",
    });
  }

  const tsTypeRoots: string[] = [];
  if (includeTypeRoots) {
    for (const root of lookupRoots) {
      const atTypesCandidate = path.join(root, "@types");
      if (isReadableDirectory(atTypesCandidate)) {
        tsTypeRoots.push(atTypesCandidate);
      }
    }
  }

  return ok({
    strategyKind: "node-path-readonly",
    envOverrides: {
      NODE_PATH: lookupRoots.join(path.delimiter),
    },
    tsTypeRoots,
    readonlyDependencyLookupRoots: lookupRoots,
    installCommand: null,
    limitations: NODE_PATH_READONLY_LIMITATIONS,
  });
}

export function resolveWorktreeDependencyContext(
  plan: ValidatedDependencyPlan,
  canonicalRepoRoot: string,
): Result<WorktreeDependencyContext, SandboxError> {
  if (plan.kind === "none") {
    return ok({
      strategyKind: "none",
      envOverrides: {},
      tsTypeRoots: [],
      readonlyDependencyLookupRoots: [],
      installCommand: null,
      limitations: NONE_STRATEGY_LIMITATIONS,
    });
  }

  if (plan.kind === "node-path-readonly") {
    return resolveReadonlyNodeModules(canonicalRepoRoot, plan.includeTypeRoots);
  }

  return ok({
    strategyKind: "explicit-install",
    envOverrides: {},
    tsTypeRoots: [],
    readonlyDependencyLookupRoots: [],
    installCommand: plan.installCommand,
    limitations: EXPLICIT_INSTALL_LIMITATIONS,
  });
}
