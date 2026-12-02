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

function resolveReadonlyNodeModules(
  canonicalRepoRoot: string,
  includeTypeRoots: boolean,
): Result<WorktreeDependencyContext, SandboxError> {
  const boundaryResult = createWorkspaceBoundary(canonicalRepoRoot);
  if (!boundaryResult.ok) {
    return err({
      code: "INVALID_WORKSPACE",
      message: boundaryResult.error.message,
    });
  }

  const nodeModulesBoundary = boundaryResult.value.resolveInside("node_modules");
  if (!nodeModulesBoundary.ok) {
    return err({
      code: "DEPENDENCY_RESOLUTION_UNAVAILABLE",
      message:
        "Main repository 'node_modules' path failed boundary validation for 'node-path-readonly' strategy.",
    });
  }

  const nodeModulesPath = nodeModulesBoundary.value.absolutePath;
  if (!isReadableDirectory(nodeModulesPath)) {
    return err({
      code: "DEPENDENCY_RESOLUTION_UNAVAILABLE",
      message:
        "Main repository does not have a readable 'node_modules' directory for 'node-path-readonly' strategy.",
    });
  }

  const tsTypeRoots: string[] = [];
  if (includeTypeRoots) {
    const atTypesCandidate = path.join(nodeModulesPath, "@types");
    if (isReadableDirectory(atTypesCandidate)) {
      tsTypeRoots.push(atTypesCandidate);
    }
  }

  return ok({
    strategyKind: "node-path-readonly",
    envOverrides: {
      NODE_PATH: nodeModulesPath,
    },
    tsTypeRoots,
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
    installCommand: plan.installCommand,
    limitations: EXPLICIT_INSTALL_LIMITATIONS,
  });
}
