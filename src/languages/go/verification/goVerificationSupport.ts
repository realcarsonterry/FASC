import { resolveProjectRoot } from "../../../platform/fs/projectRootResolver.js";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type {
  CollectTypeDiagnosticsInput,
  LanguagePortError,
  ProbeToolchainInput,
  ProjectTestCommandResolution,
  ProjectUnitDescriptor,
  ResolveTestCommandInput,
  ResolveWorktreeDependencyInput,
  RuntimeToolchainAvailability,
  UnifiedDiagnosticsSnapshot,
  VerificationProviderPort,
  WorktreeDependencyContextSummary,
  WorktreeDependencyProviderPort,
} from "../../contracts/public.js";
import { GO_LANGUAGE_ID, makeGoError } from "../runtime/goModParser.js";
import {
  DEFAULT_GO_PROCESS_RUNNER,
  GO_ALLOWED_ENV_KEYS,
  probeGoBinary,
} from "./goToolchainProbe.js";
import type { GoProcessRunner } from "./goToolchainProbe.js";
import { buildGoVetSnapshot, parseGoVetOutput } from "./goVetParser.js";

export { parseGoVetOutput };

export interface GoVerificationSupportOptions {
  readonly processRunner?: GoProcessRunner;
}

const GO_READONLY_MODCACHE_LIMITATION =
  "Go toolchain inherits read-only GOMODCACHE/GOPATH/GOCACHE/GOROOT from the host environment and runs with '-mod=readonly' so temporary worktrees never pollute the customer repository.";

async function runGoVetDiagnostics(
  input: CollectTypeDiagnosticsInput,
  runner: GoProcessRunner,
): Promise<Result<UnifiedDiagnosticsSnapshot, LanguagePortError>> {
  const boundaryRes = createWorkspaceBoundary(input.workspaceRootAbs);
  if (!boundaryRes.ok) {
    return err(makeGoError("VERIFICATION_FAILED", boundaryRes.error.message, boundaryRes.error.code));
  }
  const projectRootRes = resolveProjectRoot(boundaryRes.value.canonicalRoot, input.projectUnit.rootPath);
  if (!projectRootRes.ok) {
    return err(makeGoError("VERIFICATION_FAILED", projectRootRes.error.message, projectRootRes.error.code));
  }
  const projectRootAbs = projectRootRes.value;

  const probed = await probeGoBinary(runner, projectRootAbs);
  if (probed === null) {
    return err(
      makeGoError(
        "TOOLCHAIN_UNAVAILABLE",
        "Go toolchain ('go') was not found on PATH; cannot run L2 'go vet ./...'.",
        "TOOL_NOT_AVAILABLE",
      ),
    );
  }

  const runResult = await runner({
    command: probed.command,
    args: ["vet", "./..."],
    cwd: projectRootAbs,
    timeoutMs: input.timeoutMs,
    extraAllowedEnvKeys: GO_ALLOWED_ENV_KEYS,
    ...(input.envOverrides !== undefined ? { envOverrides: input.envOverrides } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  if (!runResult.ok) {
    return err(
      makeGoError(
        "VERIFICATION_FAILED",
        `Failed to execute 'go vet ./...': ${runResult.error.message}`,
        runResult.error.code,
      ),
    );
  }
  if (runResult.value.timedOut) {
    return err(makeGoError("VERIFICATION_FAILED", "'go vet ./...' timed out before completing."));
  }

  return ok(
    buildGoVetSnapshot({
      projectId: input.projectUnit.projectId,
      version: probed.version,
      exitCode: runResult.value.exitCode,
      combinedOutput: `${runResult.value.stdout}\n${runResult.value.stderr}`,
      workspaceRootAbs: boundaryRes.value.canonicalRoot,
      projectRootAbs,
      extraRoots: [
        { path: input.projectRootAbs, label: "<project>" },
        { path: input.workspaceRootAbs, label: "<workspace>" },
      ],
    }),
  );
}

async function resolveGoTestCommand(
  input: ResolveTestCommandInput,
  runner: GoProcessRunner,
): Promise<ProjectTestCommandResolution> {
  const boundaryRes = createWorkspaceBoundary(input.workspaceRootAbs);
  if (!boundaryRes.ok) {
    return {
      kind: "inconclusive",
      reasonCode: "INVALID_PROJECT_MANIFEST",
      message: `Workspace boundary validation failed [${boundaryRes.error.code}]: ${boundaryRes.error.message}`,
    };
  }
  const projectRootRes = resolveProjectRoot(boundaryRes.value.canonicalRoot, input.projectUnit.rootPath);
  if (!projectRootRes.ok) {
    return {
      kind: "inconclusive",
      reasonCode: "INVALID_PROJECT_MANIFEST",
      message: `Project root boundary validation failed [${projectRootRes.error.code}]: ${projectRootRes.error.message}`,
    };
  }
  const projectRootAbs = projectRootRes.value;

  const probed = await probeGoBinary(runner, projectRootAbs);
  if (probed === null) {
    return {
      kind: "skipped",
      reasonCode: "TOOL_NOT_AVAILABLE",
      message: "Go toolchain ('go') was not found on PATH; cannot run 'go test ./...'.",
    };
  }

  return {
    kind: "command",
    spec: {
      command: probed.command,
      args: ["test", "-count=1", "./..."],
      display: "go test -count=1 ./...",
      cwdAbs: projectRootAbs,
      runnerLabel: probed.display,
      extraAllowedEnvKeys: GO_ALLOWED_ENV_KEYS,
    },
  };
}

async function probeGoToolchain(
  input: ProbeToolchainInput,
  runner: GoProcessRunner,
): Promise<RuntimeToolchainAvailability> {
  const probed = await probeGoBinary(runner, input.projectRootAbs);
  if (probed === null) {
    return {
      typecheck: {
        available: false,
        toolName: null,
        version: null,
        detail: "Go binary ('go') was not found on PATH for L2 'go vet ./...'.",
      },
      projectTests: {
        available: false,
        toolName: null,
        version: null,
        detail: "Go binary ('go') was not found on PATH for L2 'go test ./...'.",
      },
    };
  }

  return {
    typecheck: {
      available: true,
      toolName: "go vet",
      version: probed.version,
      detail: `${probed.display} is available for L2 'go vet ./...'.`,
    },
    projectTests: {
      available: true,
      toolName: "go test",
      version: probed.version,
      detail: `${probed.display} is available for authorized L2 'go test ./...'.`,
    },
  };
}

function describeGoLockBehaviorRequirement(projectUnit: ProjectUnitDescriptor): string {
  return `Mode 'lock_behavior' for Go project '${projectUnit.projectId}' requires an executable 'go' toolchain ('go test ./...') and explicit execution authorization.`;
}

export function createGoVerificationSupport(
  options?: GoVerificationSupportOptions,
): VerificationProviderPort {
  const runner = options?.processRunner ?? DEFAULT_GO_PROCESS_RUNNER;
  return {
    languageId: GO_LANGUAGE_ID,
    typecheckTier: "tier1_exec",
    projectTestsTier: "tier1_exec",
    probeToolchain: (input) => probeGoToolchain(input, runner),
    collectTypeDiagnostics: (input) => runGoVetDiagnostics(input, runner),
    resolveTestCommand: (input) => resolveGoTestCommand(input, runner),
    describeLockBehaviorTestRequirement: describeGoLockBehaviorRequirement,
  };
}

export function createGoWorktreeDependencyProvider(
  env: Readonly<Record<string, string | undefined>> = process.env,
): WorktreeDependencyProviderPort {
  return {
    languageId: GO_LANGUAGE_ID,
    executionTier: "tier0_static",
    async resolveDependencyContext(
      input: ResolveWorktreeDependencyInput,
    ): Promise<Result<WorktreeDependencyContextSummary, LanguagePortError>> {
      const envOverrides: Record<string, string> = {};
      const readonlyLookupRoots: string[] = [];
      for (const key of GO_ALLOWED_ENV_KEYS) {
        const value = env[key]?.trim();
        if (value !== undefined && value.length > 0) {
          envOverrides[key] = value;
          if (key === "GOMODCACHE") {
            readonlyLookupRoots.push(value);
          }
        }
      }
      return ok({
        strategy: input.strategy,
        readonlyLookupRoots,
        envOverrides,
        limitations: [GO_READONLY_MODCACHE_LIMITATION],
      });
    },
  };
}
