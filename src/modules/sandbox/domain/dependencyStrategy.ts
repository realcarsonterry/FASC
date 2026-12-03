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
  "Readonly dependency fallback covers static TypeScript analysis (tsconfig extends and .d.ts resolution) only; it cannot replace running project tests that rely on native Node.js ESM imports.",
  "To execute real project tests with external ESM dependencies or nested pnpm/monorepo layouts, explicitly authorize the 'explicit-install' strategy.",
];

export const NONE_STRATEGY_LIMITATIONS: readonly string[] = [
  SANDBOX_SECURITY_BOUNDARY_NOTE,
  "No external node_modules are exposed to the worktree; only self-contained zero-dependency operations are supported.",
];

export const EXPLICIT_INSTALL_LIMITATIONS: readonly string[] = [
  SANDBOX_SECURITY_BOUNDARY_NOTE,
  "Explicit dependency installation runs with lifecycle scripts disabled (--ignore-scripts) and requires prior ExecutionAuthorization.",
];

export type ValidatedDependencyPlan =
  | { readonly kind: "none" }
  | { readonly kind: "node-path-readonly"; readonly includeTypeRoots: boolean }
  | {
      readonly kind: "explicit-install";
      readonly installCommand: DependencyInstallCommand;
      readonly allowOfflineInstallOnly: boolean;
    };

function buildSafeInstallCommand(
  packageManager: SupportedPackageManager,
  allowOfflineInstallOnly: boolean,
): DependencyInstallCommand {
  switch (packageManager) {
    case "npm":
      return {
        command: "npm",
        args: allowOfflineInstallOnly
          ? ["ci", "--offline", "--ignore-scripts"]
          : ["ci", "--ignore-scripts"],
      };
    case "pnpm":
      return {
        command: "pnpm",
        args: allowOfflineInstallOnly
          ? ["install", "--frozen-lockfile", "--offline", "--ignore-scripts"]
          : ["install", "--frozen-lockfile", "--ignore-scripts"],
      };
    case "yarn":
      return {
        command: "yarn",
        args: allowOfflineInstallOnly
          ? ["install", "--immutable", "--offline", "--ignore-scripts"]
          : ["install", "--immutable", "--ignore-scripts"],
      };
  }
}

export function validateDependencyStrategy(
  strategy: WorktreeDependencyStrategy | undefined,
): Result<ValidatedDependencyPlan, SandboxError> {
  const effective: WorktreeDependencyStrategy = strategy ?? { kind: "none" };

  if (effective.kind === "none") {
    return ok({ kind: "none" });
  }

  if (effective.kind === "node-path-readonly") {
    return ok({
      kind: "node-path-readonly",
      includeTypeRoots: effective.includeTypeRoots ?? true,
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
    ),
    allowOfflineInstallOnly: auth.allowOfflineInstallOnly,
  });
}
