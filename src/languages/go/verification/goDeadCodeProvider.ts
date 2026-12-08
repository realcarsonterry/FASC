import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import {
  normalizeCliPathToWorkspace,
  parseJsonDocumentSafely,
  resolveEffectiveSubprojectRoot,
  runBoundedCliCommand,
} from "../../../platform/process/cliProbePrimitives.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type {
  DeadCodeFinding,
  DeadCodeProviderPort,
  DeadCodeScanResult,
  ExternalCheckProbeResult,
  LanguagePortError,
  ProbeExternalCheckInput,
  ScanDeadCodeInput,
} from "../../contracts/public.js";
import { GO_LANGUAGE_ID } from "../runtime/goModParser.js";
import { DEFAULT_GO_PROCESS_RUNNER, GO_ALLOWED_ENV_KEYS } from "./goToolchainProbe.js";
import type { GoProcessRunner } from "./goToolchainProbe.js";

export interface GoDeadCodeProviderOptions {
  readonly processRunner?: GoProcessRunner;
}

const PROBE_TIMEOUT_MS = 8_000;
const PROBE_MAX_BYTES = 16 * 1024;
const WINDOWS_STUB_PATTERN = /windowsapps|microsoft store/i;
const DEADCODE_USAGE_PATTERN = /deadcode|-json|usage/i;
const POS_STRING_PATTERN = /^(.+):(\d+)(?::\d+)?$/;

async function probeDeadcodeBinary(
  runner: GoProcessRunner,
  cwd: string,
): Promise<{ readonly command: string; readonly version: string | null } | null> {
  const res = await runner({
    command: "deadcode",
    args: ["-help"],
    cwd,
    timeoutMs: PROBE_TIMEOUT_MS,
    maxStdoutBytes: PROBE_MAX_BYTES,
    maxStderrBytes: PROBE_MAX_BYTES,
    extraAllowedEnvKeys: GO_ALLOWED_ENV_KEYS,
  });
  if (!res.ok || res.value.timedOut || res.value.aborted) return null;
  const combined = `${res.value.stdout}\n${res.value.stderr}`.trim();
  if (combined.length === 0 || WINDOWS_STUB_PATTERN.test(combined)) return null;
  const validExit = res.value.exitCode === 0 || res.value.exitCode === 2;
  if (!validExit || !DEADCODE_USAGE_PATTERN.test(combined)) return null;
  const versionMatch = /\bv?(\d+\.\d+\.\d+)\b/.exec(combined);
  return { command: "deadcode", version: versionMatch?.[1] ?? null };
}

function extractGoPosition(fnObj: Record<string, unknown>): {
  readonly rawFile: string;
  readonly line: number | undefined;
} {
  const posObj =
    typeof fnObj["Position"] === "object" && fnObj["Position"] !== null
      ? (fnObj["Position"] as Record<string, unknown>)
      : null;
  if (posObj !== null && typeof posObj["File"] === "string") {
    const rawLine = posObj["Line"];
    const line = typeof rawLine === "number" && rawLine >= 1 ? rawLine : undefined;
    return { rawFile: posObj["File"], line };
  }
  const posStr = typeof fnObj["Pos"] === "string" ? fnObj["Pos"] : "";
  const match = POS_STRING_PATTERN.exec(posStr);
  if (match?.[1] !== undefined && match[2] !== undefined) {
    const parsedLine = Number(match[2]);
    return { rawFile: match[1], line: Number.isInteger(parsedLine) && parsedLine >= 1 ? parsedLine : undefined };
  }
  return { rawFile: "", line: undefined };
}

function parseGoFuncEntry(
  rawFn: unknown,
  pkgLabel: string,
  boundary: WorkspaceBoundary,
  effectiveRoot: string,
): { readonly finding: DeadCodeFinding | null; readonly dropped: boolean } {
  if (typeof rawFn !== "object" || rawFn === null) return { finding: null, dropped: false };
  const fnObj = rawFn as Record<string, unknown>;
  const symbolName = typeof fnObj["Name"] === "string" ? fnObj["Name"].trim() : "";
  if (symbolName.length === 0) return { finding: null, dropped: false };
  const { rawFile, line } = extractGoPosition(fnObj);
  if (rawFile.length === 0) return { finding: null, dropped: false };
  const wsFile = normalizeCliPathToWorkspace(boundary, effectiveRoot, rawFile);
  if (wsFile === null) return { finding: null, dropped: true };
  return {
    dropped: false,
    finding: {
      tool: "deadcode",
      kind: "unused_symbol",
      file: wsFile,
      ...(line !== undefined ? { line } : {}),
      symbolName,
      confidence: fnObj["Generated"] === true ? "low" : "high",
      message: `Unreachable Go function '${symbolName}' in package '${pkgLabel}' reported by deadcode.`,
    },
  };
}

function parsePackageFuncs(
  rawPkg: unknown,
  boundary: WorkspaceBoundary,
  effectiveRoot: string,
  findings: DeadCodeFinding[],
): number {
  if (typeof rawPkg !== "object" || rawPkg === null) return 0;
  const pkg = rawPkg as Record<string, unknown>;
  const pathVal = typeof pkg["Path"] === "string" ? pkg["Path"] : "";
  const nameVal = typeof pkg["Name"] === "string" ? pkg["Name"] : "";
  const pkgLabel = pathVal.length > 0 ? pathVal : nameVal.length > 0 ? nameVal : "unknown";
  const funcs = pkg["Funcs"];
  if (!Array.isArray(funcs)) return 0;

  let dropped = 0;
  for (const rawFn of funcs) {
    const parsed = parseGoFuncEntry(rawFn, pkgLabel, boundary, effectiveRoot);
    if (parsed.dropped) dropped += 1;
    else if (parsed.finding !== null) findings.push(parsed.finding);
  }
  return dropped;
}

function parseGoDeadcodeJson(
  stdout: string,
  workspaceRootAbs: string,
  effectiveRoot: string,
): { readonly findings: readonly DeadCodeFinding[]; readonly limitations: readonly string[] } {
  const json = parseJsonDocumentSafely(stdout);
  if (!json.ok) {
    return { findings: [], limitations: ["deadcode returned malformed JSON output; dead-code findings skipped."] };
  }
  if (json.value === null) return { findings: [], limitations: [] };
  if (!Array.isArray(json.value)) {
    return { findings: [], limitations: ["deadcode JSON output root was not an array."] };
  }
  const boundaryRes = createWorkspaceBoundary(workspaceRootAbs);
  if (!boundaryRes.ok) return { findings: [], limitations: [boundaryRes.error.message] };

  const findings: DeadCodeFinding[] = [];
  let dropped = 0;
  for (const rawPkg of json.value) {
    dropped += parsePackageFuncs(rawPkg, boundaryRes.value, effectiveRoot, findings);
  }
  const limitations =
    dropped > 0
      ? [`deadcode reported ${String(dropped)} entry/entries outside workspace boundary (dropped).`]
      : [];
  return { findings, limitations };
}

async function probeGoDeadCodeProvider(
  runner: GoProcessRunner,
  input: ProbeExternalCheckInput,
): Promise<ExternalCheckProbeResult> {
  const effectiveRoot = resolveEffectiveSubprojectRoot(
    input.workspaceRootAbs,
    input.projectRootAbs,
    input.projectUnit.rootPath,
  );
  const bin = await probeDeadcodeBinary(runner, effectiveRoot);
  return {
    toolId: "deadcode",
    available: bin !== null,
    version: bin?.version ?? null,
    trustLevel: "static_binary_data_config",
    requiresExecutableConfigAuth: false,
    detail:
      bin === null
        ? "Go deadcode binary (golang.org/x/tools/cmd/deadcode) is not available on PATH."
        : `deadcode${bin.version !== null ? ` (${bin.version})` : ""} is available.`,
  };
}

async function executeGoDeadCodeScan(
  runner: GoProcessRunner,
  input: ScanDeadCodeInput,
): Promise<Result<DeadCodeScanResult, LanguagePortError>> {
  const startedAt = Date.now();
  const effectiveRoot = resolveEffectiveSubprojectRoot(
    input.workspaceRootAbs,
    input.projectRootAbs,
    input.projectUnit.rootPath,
  );
  const bin = await probeDeadcodeBinary(runner, effectiveRoot);
  if (bin === null) {
    return err({ code: "TOOLCHAIN_UNAVAILABLE", languageId: GO_LANGUAGE_ID, message: "Go deadcode binary is unavailable." });
  }
  const execRes = await runBoundedCliCommand({
    runner,
    toolLabel: "deadcode",
    command: bin.command,
    args: ["-json", "./..."],
    cwd: effectiveRoot,
    timeoutMs: input.timeoutMs,
    extraAllowedEnvKeys: GO_ALLOWED_ENV_KEYS,
    ...(input.envOverrides !== undefined ? { envOverrides: input.envOverrides } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  if (!execRes.ok) return err({ code: "EXTERNAL_CHECK_FAILED", languageId: GO_LANGUAGE_ID, message: execRes.error });

  const { exitCode, stdout, outputTruncated } = execRes.value;
  if (exitCode !== 0 && stdout.trim().length === 0) {
    return err({
      code: "EXTERNAL_CHECK_FAILED",
      languageId: GO_LANGUAGE_ID,
      message: `deadcode exited with code ${String(exitCode)}.`,
    });
  }
  const parsed = parseGoDeadcodeJson(stdout, input.workspaceRootAbs, effectiveRoot);
  return ok({
    tool: "deadcode",
    toolVersion: bin.version,
    durationMs: Date.now() - startedAt,
    findings: parsed.findings,
    limitations: [
      ...parsed.limitations,
      ...(outputTruncated ? ["deadcode JSON output was truncated at byte limit."] : []),
    ],
  });
}

export function createGoDeadCodeProvider(
  options?: GoDeadCodeProviderOptions,
): DeadCodeProviderPort {
  const runner = options?.processRunner ?? DEFAULT_GO_PROCESS_RUNNER;
  return {
    id: "deadcode",
    executionTier: "tier1_exec",
    trustLevel: "static_binary_data_config",
    probe: (input) => probeGoDeadCodeProvider(runner, input),
    scanDeadCode: (input) => executeGoDeadCodeScan(runner, input),
  };
}
