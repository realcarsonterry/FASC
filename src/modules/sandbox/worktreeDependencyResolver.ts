import path from "node:path";
import type {
  DependencyLookupSource,
  ProjectEcosystemKind,
  WorktreeDependencyCapabilities,
} from "../../languages/contracts/public.js";
import { resolveTrustedNodeDependencyLookup } from "../../platform/fs/nodeDependencyLookup.js";
import type { ProjectRootPath } from "../../shared/languageId.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import {
  EXPLICIT_INSTALL_LIMITATIONS,
  NODE_PATH_READONLY_LIMITATIONS,
  NONE_STRATEGY_LIMITATIONS,
} from "./domain/dependencyStrategy.js";
import type { ValidatedDependencyPlan } from "./domain/dependencyStrategy.js";
import type { SandboxError, WorktreeDependencyContext } from "./domain/transactionTypes.js";

const PNPM_LAYOUT_NOTE =
  "Detected pnpm layout (node_modules/.pnpm); readonly lookup covers static TypeScript resolution inside trusted roots, while runtime execution of pnpm packages may still require 'explicit-install'.";

function buildNoneCapabilities(ecosystem: ProjectEcosystemKind): WorktreeDependencyCapabilities {
  return {
    staticResolution: {
      status: "unavailable",
      detail: `Strategy 'none' exposes no external ${ecosystem} dependencies to the temporary worktree; only self-contained zero-dependency files are resolvable.`,
    },
    runtimeResolution: {
      status: "unavailable",
      detail: `Strategy 'none' exposes no runtime ${ecosystem} dependencies to the temporary worktree.`,
    },
    isolatedRecovery: {
      status: "requires_authorization",
      detail:
        "Isolated dependency recovery requires explicitly choosing 'explicit-install' with scope 'worktree_dependency_install' authorization.",
    },
  };
}

function buildReadonlyCapabilities(params: {
  readonly sourceLabels: readonly string[];
  readonly hasTypeRoots: boolean;
  readonly pnpmLayoutDetected: boolean;
}): WorktreeDependencyCapabilities {
  const sourceSummary = params.sourceLabels.join(", ");
  const typeNote = params.hasTypeRoots ? " including @types" : "";
  const pnpmNote = params.pnpmLayoutDetected ? " (pnpm layout detected)" : "";
  return {
    staticResolution: {
      status: "available",
      detail: `Readonly static TypeScript resolution mounted from trusted source(s): ${sourceSummary}${typeNote}${pnpmNote}.`,
    },
    runtimeResolution: {
      status: "partial",
      detail:
        "Only readonly NODE_PATH is forwarded; ESM/exports-map resolution, native binaries, or package-local node_modules lookups are not guaranteed at runtime without 'explicit-install'.",
    },
    isolatedRecovery: {
      status: "requires_authorization",
      detail:
        "No install process is executed under 'node-path-readonly'; authorize 'explicit-install' to recover isolated runtime dependencies inside the worktree.",
    },
  };
}

function buildExplicitInstallCapabilities(
  commandDisplay: string,
  allowOfflineInstallOnly: boolean,
): WorktreeDependencyCapabilities {
  const modeNote = allowOfflineInstallOnly ? "offline-only" : "online-allowed";
  return {
    staticResolution: {
      status: "available",
      detail: `Isolated worktree installation (${commandDisplay}, ${modeNote}, --ignore-scripts) provides full static dependency resolution.`,
    },
    runtimeResolution: {
      status: "available",
      detail: `Isolated worktree installation (${commandDisplay}, ${modeNote}, --ignore-scripts) provides full runtime dependency resolution inside the worktree.`,
    },
    isolatedRecovery: {
      status: "available",
      detail: `Authorized isolated recovery will run '${commandDisplay}' inside the temporary worktree directory only (never mutating the main repository).`,
    },
  };
}

function resolveReadonlyNodeModules(
  canonicalRepoRoot: string,
  projectRootPath: ProjectRootPath,
  includeTypeRoots: boolean,
): Result<WorktreeDependencyContext, SandboxError> {
  const lookupResult = resolveTrustedNodeDependencyLookup({
    canonicalRepoRoot,
    projectRootPath,
    includeTypeRoots,
  });
  if (!lookupResult.ok) {
    return err({ code: lookupResult.error.code, message: lookupResult.error.message });
  }

  const { lookupRoots, tsTypeRoots, sources, pnpmLayoutDetected } = lookupResult.value;
  if (lookupRoots.length === 0) {
    return err({
      code: "DEPENDENCY_RESOLUTION_UNAVAILABLE",
      message:
        "Main repository does not have a readable 'node_modules' directory for 'node-path-readonly' strategy.",
    });
  }

  const limitations = pnpmLayoutDetected
    ? [...NODE_PATH_READONLY_LIMITATIONS, PNPM_LAYOUT_NOTE]
    : NODE_PATH_READONLY_LIMITATIONS;
  const capabilities = buildReadonlyCapabilities({
    sourceLabels: sources.map((source) => source.label),
    hasTypeRoots: tsTypeRoots.length > 0,
    pnpmLayoutDetected,
  });

  return ok({
    strategyKind: "node-path-readonly",
    ecosystem: "node",
    projectRootPath,
    envOverrides: {
      NODE_PATH: lookupRoots.join(path.delimiter),
    },
    tsTypeRoots,
    readonlyDependencyLookupRoots: lookupRoots,
    installCommand: null,
    capabilities,
    lookupSources: sources,
    limitations,
  });
}

export function resolveWorktreeDependencyContext(
  plan: ValidatedDependencyPlan,
  canonicalRepoRoot: string,
): Result<WorktreeDependencyContext, SandboxError> {
  const ecosystem = plan.ecosystem ?? "node";
  const projectRootPath: ProjectRootPath = plan.projectRootPath ?? ".";

  if (plan.kind === "none") {
    return ok({
      strategyKind: "none",
      ecosystem,
      projectRootPath,
      envOverrides: {},
      tsTypeRoots: [],
      readonlyDependencyLookupRoots: [],
      installCommand: null,
      capabilities: buildNoneCapabilities(ecosystem),
      lookupSources: [],
      limitations: NONE_STRATEGY_LIMITATIONS,
    });
  }

  if (plan.kind === "node-path-readonly") {
    if (ecosystem !== "node") {
      return err({
        code: "DEPENDENCY_RESOLUTION_UNAVAILABLE",
        message: `Readonly dependency resolution for ecosystem '${ecosystem}' requires a language dependency provider.`,
      });
    }
    return resolveReadonlyNodeModules(canonicalRepoRoot, projectRootPath, plan.includeTypeRoots);
  }

  const commandDisplay = `${plan.installCommand.command} ${plan.installCommand.args.join(" ")}`;
  const installSource: DependencyLookupSource = {
    kind: "worktree_isolated_install",
    label:
      plan.installCommand.cwdRelative !== undefined
        ? `${plan.installCommand.cwdRelative} (${commandDisplay})`
        : commandDisplay,
    readOnly: false,
  };
  return ok({
    strategyKind: "explicit-install",
    ecosystem,
    projectRootPath,
    envOverrides: {},
    tsTypeRoots: [],
    readonlyDependencyLookupRoots: [],
    installCommand: plan.installCommand,
    capabilities: buildExplicitInstallCapabilities(commandDisplay, plan.allowOfflineInstallOnly),
    lookupSources: [installSource],
    limitations: EXPLICIT_INSTALL_LIMITATIONS,
  });
}
