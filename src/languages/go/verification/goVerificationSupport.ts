import path from "node:path";
import { resolveProjectRoot } from "../../../platform/fs/projectRootResolver.js";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareWorkspacePaths, createWorkspacePath } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  CollectTypeDiagnosticsInput,
  LanguagePortError,
  ProbeToolchainInput,
  ProjectTestCommandResolution,
  ProjectUnitDescriptor,
  ResolveTestCommandInput,
  ResolveWorktreeDependencyInput,
  RuntimeToolchainAvailability,
  UnifiedDiagnostic,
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

export interface GoVerificationSupportOptions {
  readonly processRunner?: GoProcessRunner;
}

const GO_VET_LINE_WITH_COL = /^(?:\.\/)?([^:\s][^:]*\.go):(\d+):(\d+):\s*(.+)$/;
const GO_VET_LINE_NO_COL = /^(?:\.\/)?([^:\s][^:]*\.go):(\d+):\s*(.+)$/;
const GO_READONLY_MODCACHE_LIMITATION =
  "Go toolchain inherits read-only GOMODCACHE/GOPATH/GOCACHE/GOROOT from the host environment and runs with '-mod=readonly' so temporary worktrees never pollute the customer repository.";

function toSanitizedWorkspacePath(
  rawFile: string,
  projectRootAbs: string,
  workspaceRootAbs: string,
): WorkspacePath | null {
  const absCandidate = path.isAbsolute(rawFile)
    ? path.resolve(rawFile)
    : path.resolve(projectRootAbs, rawFile);
  const rel = path.relative(workspaceRootAbs, absCandidate);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return null;
  }
  const parsed = createWorkspacePath(rel.replaceAll("\\", "/"));
  return parsed.ok ? parsed.value : null;
}

function sanitizeMessageText(
  message: string,
  workspaceRootAbs: string,
  projectRootAbs: string,
): string {
  return message
    .replaceAll(projectRootAbs, "<project>")
    .replaceAll(workspaceRootAbs, "<workspace>")
    .trim();
}

function parseGoVetLine(
  trimmed: string,
  workspaceRootAbs: string,
  projectRootAbs: string,
): UnifiedDiagnostic | null {
  if (trimmed.length === 0 || trimmed.startsWith("# ")) return null;
  const withCol = GO_VET_LINE_WITH_COL.exec(trimmed);
  const noCol = withCol === null ? GO_VET_LINE_NO_COL.exec(trimmed) : null;
  const match = withCol ?? noCol;
  if (match === null) return null;

  const fileToken = match[1] ?? "";
  const line = Number.parseInt(match[2] ?? "1", 10);
  const column = withCol !== null ? Number.parseInt(withCol[3] ?? "1", 10) : 1;
  const rawMsg = withCol !== null ? (withCol[4] ?? trimmed) : (match[3] ?? trimmed);
  return {
    code: "go-vet",
    category: "error",
    message: sanitizeMessageText(rawMsg, workspaceRootAbs, projectRootAbs),
    file: toSanitizedWorkspacePath(fileToken, projectRootAbs, workspaceRootAbs),
    position: {
      line: Number.isFinite(line) ? line : 1,
      column: Number.isFinite(column) ? column : 1,
    },
    source: "go vet",
  };
}

export function parseGoVetOutput(
  output: string,
  workspaceRootAbs: string,
  projectRootAbs: string,
): readonly UnifiedDiagnostic[] {
  const diagnostics: UnifiedDiagnostic[] = [];
  const seen = new Set<string>();

  for (const rawLine of output.split(/\r?\n/)) {
    const parsed = parseGoVetLine(rawLine.trim(), workspaceRootAbs, projectRootAbs);
    if (parsed === null) continue;
    const dedupeKey = `${parsed.file ?? ""}|${parsed.position?.line ?? 0}|${parsed.position?.column ?? 0}|${parsed.message}`;
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      diagnostics.push(parsed);
    }
  }

  return diagnostics.sort(
    (left, right) =>
      compareWorkspacePaths(left.file ?? ("" as WorkspacePath), right.file ?? ("" as WorkspacePath)) ||
      (left.position?.line ?? 0) - (right.position?.line ?? 0) ||
      (left.position?.column ?? 0) - (right.position?.column ?? 0),
  );
}

function buildGoVetSnapshot(params: {
  readonly projectId: ProjectUnitDescriptor["projectId"];
  readonly version: string | null;
  readonly exitCode: number | null;
  readonly combinedOutput: string;
  readonly workspaceRootAbs: string;
  readonly projectRootAbs: string;
}): UnifiedDiagnosticsSnapshot {
  const diagnostics = parseGoVetOutput(
    params.combinedOutput,
    params.workspaceRootAbs,
    params.projectRootAbs,
  );
  const finalDiagnostics: readonly UnifiedDiagnostic[] =
    diagnostics.length > 0 || params.exitCode === 0
      ? diagnostics
      : [
          {
            code: "go-vet-exit",
            category: "error",
            message: sanitizeMessageText(
              params.combinedOutput.slice(0, 400) ||
                `'go vet ./...' exited with code ${String(params.exitCode)}.`,
              params.workspaceRootAbs,
              params.projectRootAbs,
            ),
            file: null,
            position: null,
            source: "go vet",
          },
        ];

  return {
    languageId: GO_LANGUAGE_ID,
    projectId: params.projectId,
    analyzer: { name: "go vet", version: params.version ?? "unknown" },
    summary: {
      total: finalDiagnostics.length,
      errorCount: finalDiagnostics.length,
      warningCount: 0,
      suggestionCount: 0,
      messageCount: 0,
    },
    diagnostics: finalDiagnostics,
  };
}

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
