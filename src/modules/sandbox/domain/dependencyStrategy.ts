import type { ProjectEcosystemKind } from "../../../languages/contracts/public.js";
import type { ProjectRootPath } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type {
  DependencyInstallCommand,
  SandboxError,
  SupportedPackageManager,
  WorktreeDependencyStrategy,
} from "./transactionTypes.js";

export const SANDBOX_SECURITY_BOUNDARY_NOTE =
  "Git worktree isolates the working directory and branch reference only; it is not an OS-level security sandbox.";

export const NODE_PATH_READONLY_LIMITATIONS: readonly string[] = [
  SANDBOX_SECURITY_BOUNDARY_NOTE,
  "Readonly dependency fallback covers static analysis dependency resolution only; it cannot replace running project tests that rely on native runtime package resolution.",
  "To execute real project tests with external dependencies or nested monorepo layouts, explicitly authorize the 'explicit-install' strategy.",
];

export const NONE_STRATEGY_LIMITATIONS: readonly string[] = [
  SANDBOX_SECURITY_BOUNDARY_NOTE,
  "No external dependency directories are exposed to the worktree; only self-contained zero-dependency operations are supported.",
];

export const EXPLICIT_INSTALL_LIMITATIONS: readonly string[] = [
  SANDBOX_SECURITY_BOUNDARY_NOTE,
  "Explicit dependency installation runs with lifecycle scripts disabled (--ignore-scripts) and requires prior ExecutionAuthorization.",
];

export interface DependencyPlanContext {
  readonly ecosystem?: ProjectEcosystemKind;
  readonly projectRootPath?: ProjectRootPath;
}

export type ValidatedDependencyPlan =
  | (DependencyPlanContext & { readonly kind: "none" })
  | (DependencyPlanContext & {
      readonly kind: "node-path-readonly";
      readonly includeTypeRoots: boolean;
    })
  | (DependencyPlanContext & {
      readonly kind: "explicit-install";
      readonly installCommand: DependencyInstallCommand;
      readonly allowOfflineInstallOnly: boolean;
    });

function buildSafeInstallCommand(
  packageManager: SupportedPackageManager,
  allowOfflineInstallOnly: boolean,
  projectRootPath: ProjectRootPath | undefined,
): DependencyInstallCommand {
  const cwdSuffix =
    projectRootPath !== undefined && projectRootPath !== "."
      ? { cwdRelative: projectRootPath }
      : {};
  switch (packageManager) {
    case "npm":
      return {
        command: "npm",
        args: allowOfflineInstallOnly
          ? ["ci", "--offline", "--ignore-scripts"]
          : ["ci", "--ignore-scripts"],
        ...cwdSuffix,
      };
    case "pnpm":
      return {
        command: "pnpm",
        args: allowOfflineInstallOnly
          ? ["install", "--frozen-lockfile", "--offline", "--ignore-scripts"]
          : ["install", "--frozen-lockfile", "--ignore-scripts"],
        ...cwdSuffix,
      };
    case "yarn":
      return {
        command: "yarn",
        args: allowOfflineInstallOnly
          ? ["install", "--immutable", "--offline", "--ignore-scripts"]
          : ["install", "--immutable", "--ignore-scripts"],
        ...cwdSuffix,
      };
  }
}

export function validateDependencyStrategy(
  strategy: WorktreeDependencyStrategy | undefined,
  contextOverride?: DependencyPlanContext,
): Result<ValidatedDependencyPlan, SandboxError> {
  const effective: WorktreeDependencyStrategy = strategy ?? { kind: "none" };
  const ecosystem = effective.ecosystem ?? contextOverride?.ecosystem;
  const projectRootPath = effective.projectRootPath ?? contextOverride?.projectRootPath;
  const contextFields: DependencyPlanContext = {
    ...(ecosystem !== undefined ? { ecosystem } : {}),
    ...(projectRootPath !== undefined ? { projectRootPath } : {}),
  };

  if (effective.kind === "none") {
    return ok({ kind: "none", ...contextFields });
  }

  if (effective.kind === "node-path-readonly") {
    return ok({
      kind: "node-path-readonly",
      includeTypeRoots: effective.includeTypeRoots ?? true,
      ...contextFields,
    });
  }

  const auth = effective.authorization;
  if (
    auth === undefined ||
    auth.scope !== "worktree_dependency_install" ||
    auth.grantedBy.trim().length === 0
  ) {
    return err({
      code: "EXECUTION_AUTHORIZATION_REQUIRED",
      message:
        "Strategy 'explicit-install' requires explicit ExecutionAuthorization with scope 'worktree_dependency_install'.",
    });
  }

  return ok({
    kind: "explicit-install",
    installCommand: buildSafeInstallCommand(
      effective.packageManager,
      auth.allowOfflineInstallOnly,
      projectRootPath,
    ),
    allowOfflineInstallOnly: auth.allowOfflineInstallOnly,
    ...contextFields,
  });
}
