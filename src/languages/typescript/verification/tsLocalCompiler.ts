import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveProjectRoot } from "../../../platform/fs/projectRootResolver.js";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { runProcess } from "../../../platform/process/runProcess.js";
import type {
  ProcessExecutionError,
  ProcessExecutionOutput,
  RunProcessOptions,
} from "../../../platform/process/types.js";
import { createLanguageId } from "../../../shared/languageId.js";
import type { LanguageId } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  CollectTypeDiagnosticsInput,
  LanguagePortError,
  LocalToolchainStaticInfo,
  ProbeToolchainInput,
  UnifiedDiagnosticsSnapshot,
} from "../../contracts/public.js";
import {
  parseLocalTscDiagnosticsOutput,
  summarizeLocalTscDiagnostics,
} from "./tsLocalDiagnosticsParser.js";

export type TsLocalCompilerProcessRunner = (
  options: RunProcessOptions,
) => Promise<Result<ProcessExecutionOutput, ProcessExecutionError>>;

const DEFAULT_PROCESS_RUNNER: TsLocalCompilerProcessRunner = (options) => runProcess(options);

function initTsLanguageId(): LanguageId {
  const parsed = createLanguageId("typescript");
  if (!parsed.ok) {
    throw new Error(parsed.error.message);
  }
  return parsed.value;
}

const TS_LANGUAGE_ID = initTsLanguageId();

interface LocatedLocalCompiler {
  readonly tscScriptAbs: string;
  readonly version: string;
  readonly entryLabel: string;
}

function readPackageVersion(pkgJsonPath: string): string | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const version = (parsed as { version?: unknown }).version;
    return typeof version === "string" && version.trim().length > 0 ? version.trim() : null;
  } catch {
    return null;
  }
}

function tryLocateInNodeModulesRoot(
  nodeModulesRootAbs: string,
  labelPrefix: string,
): LocatedLocalCompiler | null {
  const tscScriptAbs = path.join(nodeModulesRootAbs, "typescript", "bin", "tsc");
  const pkgJsonPath = path.join(nodeModulesRootAbs, "typescript", "package.json");
  try {
    if (!fs.statSync(tscScriptAbs).isFile()) {
      return null;
    }
    const realTsc = fs.realpathSync.native(tscScriptAbs);
    const version = readPackageVersion(pkgJsonPath) ?? "unknown";
    return {
      tscScriptAbs: realTsc,
      version,
      entryLabel: `${labelPrefix}/typescript/bin/tsc`,
    };
  } catch {
    return null;
  }
}

function locateLocalTypeScriptCompiler(params: {
  readonly projectRootAbs: string;
  readonly workspaceRootAbs: string;
  readonly readonlyLookupRoots?: readonly string[];
}): LocatedLocalCompiler | null {
  const candidates: Array<{ readonly dir: string; readonly label: string }> = [
    { dir: path.join(params.projectRootAbs, "node_modules"), label: "node_modules" },
  ];
  if (path.resolve(params.workspaceRootAbs) !== path.resolve(params.projectRootAbs)) {
    candidates.push({
      dir: path.join(params.workspaceRootAbs, "node_modules"),
      label: "<repo>/node_modules",
    });
  }
  for (const root of params.readonlyLookupRoots ?? []) {
    candidates.push({ dir: root, label: "<readonly-deps>" });
  }

  for (const candidate of candidates) {
    const found = tryLocateInNodeModulesRoot(candidate.dir, candidate.label);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

export async function inspectLocalTypeScriptCompilerStatic(
  input: ProbeToolchainInput,
): Promise<LocalToolchainStaticInfo> {
  const boundaryRes = createWorkspaceBoundary(input.projectRootAbs);
  const workspaceRootAbs = boundaryRes.ok ? boundaryRes.value.canonicalRoot : input.projectRootAbs;
  const projectRootRes = resolveProjectRoot(workspaceRootAbs, input.projectUnit.rootPath);
  const projectRootAbs = projectRootRes.ok ? projectRootRes.value : workspaceRootAbs;

  const located = locateLocalTypeScriptCompiler({
    projectRootAbs,
    workspaceRootAbs,
    ...(input.readonlyLookupRoots !== undefined
      ? { readonlyLookupRoots: input.readonlyLookupRoots }
      : {}),
  });

  if (located === null) {
    return {
      detected: false,
      toolName: "local_tsc",
      version: null,
      entryLabel: null,
      detail: "No local TypeScript compiler (node_modules/typescript/bin/tsc) detected in trusted roots.",
    };
  }

  return {
    detected: true,
    toolName: "local_tsc",
    version: located.version,
    entryLabel: located.entryLabel,
    detail: `Local TypeScript ${located.version} detected at '${located.entryLabel}' (requires explicit 'local_toolchain_execution' authorization to execute).`,
  };
}

function hashTsConfigFile(tsconfigAbs: string): string | null {
  try {
    const content = fs.readFileSync(tsconfigAbs, "utf8").replaceAll("\r\n", "\n").trim();
    return crypto.createHash("sha256").update(content, "utf8").digest("hex").slice(0, 16);
  } catch {
    return null;
  }
}

function computeLocalDepHash(params: {
  readonly projectRootAbs: string;
  readonly workspaceRootAbs: string;
  readonly readonlyLookupRoots?: readonly string[];
  readonly overrideHash?: string | null;
}): string {
  if (params.overrideHash !== undefined && params.overrideHash !== null) {
    return params.overrideHash;
  }
  const hasDir = (dir: string): boolean => {
    try {
      return fs.statSync(path.join(dir, "node_modules")).isDirectory();
    } catch {
      return false;
    }
  };
  const available =
    (params.readonlyLookupRoots !== undefined && params.readonlyLookupRoots.length > 0) ||
    hasDir(params.projectRootAbs) ||
    hasDir(params.workspaceRootAbs);
  return available ? "node_deps:available" : "node_deps:none";
}

function resolveTsConfigLocationAbs(
  boundary: WorkspaceBoundary,
  projectRootAbs: string,
  tsconfigWorkspacePath: WorkspacePath | null,
): string {
  if (tsconfigWorkspacePath !== null) {
    const absRes = boundary.toAbsolutePath(tsconfigWorkspacePath);
    if (absRes.ok) {
      return absRes.value;
    }
  }
  return path.join(projectRootAbs, "tsconfig.json");
}

function buildLocalDiagnosticsSnapshot(params: {
  readonly input: CollectTypeDiagnosticsInput;
  readonly boundary: WorkspaceBoundary;
  readonly projectRootAbs: string;
  readonly tsconfigWorkspacePath: WorkspacePath | null;
  readonly tsconfigAbs: string;
  readonly version: string;
  readonly combinedOutput: string;
  readonly exitCode: number | null;
}): Result<UnifiedDiagnosticsSnapshot, LanguagePortError> {
  const diagnostics = parseLocalTscDiagnosticsOutput({
    output: params.combinedOutput,
    boundary: params.boundary,
    projectRootAbs: params.projectRootAbs,
    tsconfigWorkspacePath: params.tsconfigWorkspacePath,
    redactRoots: params.input.readonlyLookupRoots ?? [],
  });
  const summary = summarizeLocalTscDiagnostics(diagnostics);
  if (params.exitCode !== 0 && summary.errorCount === 0) {
    return err({
      code: "VERIFICATION_FAILED",
      languageId: TS_LANGUAGE_ID,
      message: `Local TypeScript compiler exited with code ${String(params.exitCode ?? "null")} without parseable diagnostics.`,
    });
  }

  return ok({
    languageId: params.input.projectUnit.language,
    projectId: params.input.projectUnit.projectId,
    analyzer: { name: "typescript", version: params.version },
    comparability: {
      toolchainSource: "local_tsc",
      analyzerName: "typescript",
      analyzerVersion: params.version,
      configFingerprintHash: hashTsConfigFile(params.tsconfigAbs),
      dependencyContextHash: computeLocalDepHash({
        projectRootAbs: params.projectRootAbs,
        workspaceRootAbs: params.boundary.canonicalRoot,
        ...(params.input.readonlyLookupRoots !== undefined
          ? { readonlyLookupRoots: params.input.readonlyLookupRoots }
          : {}),
        ...(params.input.dependencyContextHash !== undefined
          ? { overrideHash: params.input.dependencyContextHash }
          : {}),
      }),
    },
    summary,
    diagnostics,
  });
}

function resolveCompilerExecutionContext(
  input: CollectTypeDiagnosticsInput,
): Result<
  {
    readonly boundary: WorkspaceBoundary;
    readonly projectRootAbs: string;
    readonly located: LocatedLocalCompiler;
    readonly tsconfigWorkspacePath: WorkspacePath | null;
    readonly tsconfigAbs: string;
  },
  LanguagePortError
> {
  const boundaryRes = createWorkspaceBoundary(input.workspaceRootAbs);
  if (!boundaryRes.ok) {
    return err({
      code: "VERIFICATION_FAILED",
      languageId: TS_LANGUAGE_ID,
      causeCode: boundaryRes.error.code,
      message: boundaryRes.error.message,
    });
  }
  const projectRootRes = resolveProjectRoot(boundaryRes.value.canonicalRoot, input.projectUnit.rootPath);
  if (!projectRootRes.ok) {
    return err({
      code: "VERIFICATION_FAILED",
      languageId: TS_LANGUAGE_ID,
      causeCode: projectRootRes.error.code,
      message: projectRootRes.error.message,
    });
  }
  const located = locateLocalTypeScriptCompiler({
    projectRootAbs: projectRootRes.value,
    workspaceRootAbs: boundaryRes.value.canonicalRoot,
    ...(input.readonlyLookupRoots !== undefined
      ? { readonlyLookupRoots: input.readonlyLookupRoots }
      : {}),
  });
  if (located === null) {
    return err({
      code: "TOOLCHAIN_UNAVAILABLE",
      languageId: TS_LANGUAGE_ID,
      causeCode: "TOOL_NOT_AVAILABLE",
      message: "Local TypeScript compiler (node_modules/typescript/bin/tsc) was not found in trusted roots.",
    });
  }
  const tsconfigWorkspacePath = input.projectUnit.configFiles[0] ?? null;
  const tsconfigAbs = resolveTsConfigLocationAbs(
    boundaryRes.value,
    projectRootRes.value,
    tsconfigWorkspacePath,
  );
  return ok({
    boundary: boundaryRes.value,
    projectRootAbs: projectRootRes.value,
    located,
    tsconfigWorkspacePath,
    tsconfigAbs,
  });
}

export async function runLocalTypeScriptDiagnostics(
  input: CollectTypeDiagnosticsInput,
  runner: TsLocalCompilerProcessRunner = DEFAULT_PROCESS_RUNNER,
): Promise<Result<UnifiedDiagnosticsSnapshot, LanguagePortError>> {
  const ctxRes = resolveCompilerExecutionContext(input);
  if (!ctxRes.ok) {
    return ctxRes;
  }
  const { boundary, projectRootAbs, located, tsconfigWorkspacePath, tsconfigAbs } = ctxRes.value;

  const runRes = await runner({
    command: process.execPath,
    args: [located.tscScriptAbs, "--noEmit", "--pretty", "false", "-p", tsconfigAbs],
    cwd: projectRootAbs,
    timeoutMs: input.timeoutMs,
    ...(input.envOverrides !== undefined ? { envOverrides: input.envOverrides } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  if (!runRes.ok) {
    return err({
      code: "VERIFICATION_FAILED",
      languageId: TS_LANGUAGE_ID,
      causeCode: runRes.error.code,
      message: `Local TypeScript compiler failed to start [${runRes.error.code}]: ${runRes.error.message}`,
    });
  }
  if (runRes.value.timedOut) {
    return err({
      code: "VERIFICATION_FAILED",
      languageId: TS_LANGUAGE_ID,
      message: "Local TypeScript compiler timed out before completing.",
    });
  }

  return buildLocalDiagnosticsSnapshot({
    input,
    boundary,
    projectRootAbs,
    tsconfigWorkspacePath,
    tsconfigAbs,
    version: located.version,
    combinedOutput: `${runRes.value.stdout}\n${runRes.value.stderr}`,
    exitCode: runRes.value.exitCode,
  });
}
