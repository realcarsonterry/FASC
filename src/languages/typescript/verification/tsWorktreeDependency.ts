import path from "node:path";
import { resolveTrustedNodeDependencyLookup } from "../../../platform/fs/nodeDependencyLookup.js";
import { createLanguageId } from "../../../shared/languageId.js";
import type { LanguageId } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type {
  LanguagePortError,
  ResolveWorktreeDependencyInput,
  WorktreeDependencyCapabilities,
  WorktreeDependencyContextSummary,
  WorktreeDependencyProviderPort,
} from "../../contracts/public.js";

function initTsLanguageId(): LanguageId {
  const parsed = createLanguageId("typescript");
  if (!parsed.ok) {
    throw new Error(parsed.error.message);
  }
  return parsed.value;
}

const TS_LANGUAGE_ID = initTsLanguageId();

const TS_READONLY_LIMITATIONS: readonly string[] = [
  "Readonly node_modules lookup covers static TypeScript resolution only; runtime tests with ESM/native/package-local imports may require 'explicit-install'.",
];

function buildNoneSummary(): WorktreeDependencyContextSummary {
  const capabilities: WorktreeDependencyCapabilities = {
    staticResolution: {
      status: "unavailable",
      detail: "Strategy 'none' exposes no external node_modules to the worktree.",
    },
    runtimeResolution: {
      status: "unavailable",
      detail: "Strategy 'none' exposes no runtime dependencies to the worktree.",
    },
    isolatedRecovery: {
      status: "requires_authorization",
      detail: "Authorize 'explicit-install' with scope 'worktree_dependency_install' to install dependencies in the isolated worktree.",
    },
  };
  return {
    strategy: "none",
    readonlyLookupRoots: [],
    envOverrides: {},
    capabilities,
    lookupSources: [],
    limitations: [
      "No external node_modules directories are mounted under strategy 'none'.",
    ],
  };
}

function buildExplicitInstallSummary(): WorktreeDependencyContextSummary {
  const capabilities: WorktreeDependencyCapabilities = {
    staticResolution: {
      status: "available",
      detail: "Isolated worktree installation provides static TypeScript type resolution.",
    },
    runtimeResolution: {
      status: "available",
      detail: "Isolated worktree installation provides runtime Node.js module resolution.",
    },
    isolatedRecovery: {
      status: "requires_authorization",
      detail: "Isolated recovery runs only after sandbox ExecutionAuthorization ('worktree_dependency_install') is granted.",
    },
  };
  return {
    strategy: "explicit-install",
    readonlyLookupRoots: [],
    envOverrides: {},
    capabilities,
    lookupSources: [],
    limitations: [
      "Explicit dependency installation runs with --ignore-scripts inside the isolated worktree directory only.",
    ],
  };
}

function buildReadonlyFallbackSummary(params: {
  readonly lookupRoots: readonly string[];
  readonly tsTypeRoots: readonly string[];
  readonly sources: WorktreeDependencyContextSummary["lookupSources"];
  readonly pnpmLayoutDetected: boolean;
}): WorktreeDependencyContextSummary {
  if (params.lookupRoots.length === 0) {
    return {
      strategy: "readonly-fallback",
      readonlyLookupRoots: [],
      envOverrides: {},
      capabilities: {
        staticResolution: {
          status: "unavailable",
          detail: "No readable node_modules directory was found in trusted repository or marked monorepo ancestors.",
        },
        runtimeResolution: {
          status: "unavailable",
          detail: "No readable node_modules directory is available for runtime NODE_PATH fallback.",
        },
        isolatedRecovery: {
          status: "requires_authorization",
          detail: "Use 'explicit-install' with explicit authorization to install dependencies inside the isolated worktree.",
        },
      },
      lookupSources: [],
      limitations: TS_READONLY_LIMITATIONS,
    };
  }
  const sourceLabels = (params.sources ?? []).map((item) => item.label).join(", ");
  const pnpmNote = params.pnpmLayoutDetected
    ? "Detected pnpm layout (node_modules/.pnpm); static type lookup is supported in trusted roots, while runtime execution may require 'explicit-install'."
    : null;
  return {
    strategy: "readonly-fallback",
    readonlyLookupRoots: params.lookupRoots,
    envOverrides: { NODE_PATH: params.lookupRoots.join(path.delimiter) },
    capabilities: {
      staticResolution: {
        status: "available",
        detail: `Readonly static resolution available from ${sourceLabels}${params.tsTypeRoots.length > 0 ? " (including @types)" : ""}.`,
      },
      runtimeResolution: {
        status: "partial",
        detail:
          "Readonly NODE_PATH exposes CommonJS lookup only; ESM/exports-map or package-local binaries may fail at runtime without 'explicit-install'.",
      },
      isolatedRecovery: {
        status: "requires_authorization",
        detail: "No install process runs under readonly fallback; authorize 'explicit-install' for isolated worktree recovery.",
      },
    },
    ...(params.sources !== undefined ? { lookupSources: params.sources } : {}),
    limitations: pnpmNote !== null ? [...TS_READONLY_LIMITATIONS, pnpmNote] : TS_READONLY_LIMITATIONS,
  };
}

async function resolveTypeScriptDependencyContext(
  input: ResolveWorktreeDependencyInput,
): Promise<Result<WorktreeDependencyContextSummary, LanguagePortError>> {
  if (input.strategy === "none") {
    return ok(buildNoneSummary());
  }
  if (input.strategy === "explicit-install") {
    return ok(buildExplicitInstallSummary());
  }
  const lookup = resolveTrustedNodeDependencyLookup({
    canonicalRepoRoot: input.canonicalRepoRootAbs,
    projectRootPath: input.projectUnit.rootPath,
    includeTypeRoots: true,
  });
  if (!lookup.ok) {
    return err({
      code: "DEPENDENCY_RESOLUTION_FAILED",
      languageId: TS_LANGUAGE_ID,
      causeCode: lookup.error.code,
      message: lookup.error.message,
    });
  }
  return ok(buildReadonlyFallbackSummary(lookup.value));
}

export function createTypeScriptWorktreeDependencyProvider(): WorktreeDependencyProviderPort {
  return {
    languageId: TS_LANGUAGE_ID,
    executionTier: "tier0_static",
    resolveDependencyContext: resolveTypeScriptDependencyContext,
  };
}
