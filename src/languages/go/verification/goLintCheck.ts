import os from "node:os";
import path from "node:path";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import {
  collectBoundaryNormalizedEntries,
  normalizeCliPathToWorkspace,
  parseJsonDocumentSafely,
  probeCliCommandVersion,
  resolveEffectiveSubprojectRoot,
  runBoundedCliCommand,
} from "../../../platform/process/cliProbePrimitives.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type {
  ExternalCheckProbeResult,
  ExternalCheckProviderPort,
  ExternalDiagnosticItem,
  ExternalDiagnosticRunResult,
  ExternalDiagnosticSeverity,
  LanguagePortError,
  ProbeExternalCheckInput,
  RunExternalCheckInput,
} from "../../contracts/public.js";
import { GO_LANGUAGE_ID } from "../runtime/goModParser.js";
import { DEFAULT_GO_PROCESS_RUNNER, GO_ALLOWED_ENV_KEYS } from "./goToolchainProbe.js";
import type { GoProcessRunner } from "./goToolchainProbe.js";

export interface GoLintCheckOptions {
  readonly processRunner?: GoProcessRunner;
}

const PROBE_TIMEOUT_MS = 8_000;
const GO_LINT_ALLOWED_ENV_KEYS: readonly string[] = [
  ...GO_ALLOWED_ENV_KEYS,
  "GOLANGCI_LINT_CACHE",
];

async function probeGolangciLint(
  runner: GoProcessRunner,
  cwd: string,
): Promise<{ readonly command: string; readonly version: string | null } | null> {
  const version = await probeCliCommandVersion({
    runner,
    command: "golangci-lint",
    args: ["--version"],
    cwd,
    timeoutMs: PROBE_TIMEOUT_MS,
    extraAllowedEnvKeys: GO_LINT_ALLOWED_ENV_KEYS,
  });
  return version !== null ? { command: "golangci-lint", version } : null;
}

function mapSeverity(raw: unknown): ExternalDiagnosticSeverity {
  if (typeof raw !== "string") return "warning";
  const lower = raw.toLowerCase();
  if (lower === "error") return "error";
  if (lower === "info") return "info";
  return "warning";
}

function parseIssueEntry(
  raw: unknown,
  boundary: WorkspaceBoundary,
  effectiveRoot: string,
): { readonly item: ExternalDiagnosticItem | null; readonly droppedOutside: boolean } {
  if (typeof raw !== "object" || raw === null) return { item: null, droppedOutside: false };
  const issue = raw as Record<string, unknown>;
  const pos = (issue["Pos"] as Record<string, unknown> | undefined) ?? {};
  const rawFile = typeof pos["Filename"] === "string" ? pos["Filename"] : "";
  if (rawFile.length === 0) return { item: null, droppedOutside: false };
  const wsFile = normalizeCliPathToWorkspace(boundary, effectiveRoot, rawFile);
  if (wsFile === null) return { item: null, droppedOutside: true };
  const line = typeof pos["Line"] === "number" && pos["Line"] >= 1 ? pos["Line"] : 1;
  const col = typeof pos["Column"] === "number" && pos["Column"] >= 1 ? pos["Column"] : undefined;
  const ruleId = typeof issue["FromLinter"] === "string" ? issue["FromLinter"] : "golangci_lint";
  const message = typeof issue["Text"] === "string" ? issue["Text"] : ruleId;
  return {
    droppedOutside: false,
    item: {
      tool: "golangci-lint",
      category: "lint",
      ruleId,
      severity: mapSeverity(issue["Severity"]),
      file: wsFile,
      line,
      ...(col !== undefined ? { column: col } : {}),
      message,
    },
  };
}

function parseGolangciOutput(stdout: string, workspaceRootAbs: string, effectiveRoot: string) {
  const json = parseJsonDocumentSafely(stdout);
  if (!json.ok) {
    return { items: [], limitations: ["golangci-lint returned malformed JSON output; diagnostics skipped."] };
  }
  if (json.value === null) return { items: [], limitations: [] };
  if (typeof json.value !== "object" || Array.isArray(json.value)) {
    return { items: [], limitations: ["golangci-lint JSON output root was not an object."] };
  }
  const rawIssues = (json.value as Record<string, unknown>)["Issues"];
  if (!Array.isArray(rawIssues)) return { items: [], limitations: [] };
  return collectBoundaryNormalizedEntries({
    rawEntries: rawIssues,
    workspaceRootAbs,
    toolLabel: "golangci-lint",
    mapEntry: (raw, boundary) => parseIssueEntry(raw, boundary, effectiveRoot),
  });
}

async function probeGoLintProvider(
  runner: GoProcessRunner,
  input: ProbeExternalCheckInput,
): Promise<ExternalCheckProbeResult> {
  const effectiveRoot = resolveEffectiveSubprojectRoot(
    input.workspaceRootAbs,
    input.projectRootAbs,
    input.projectUnit.rootPath,
  );
  const bin = await probeGolangciLint(runner, effectiveRoot);
  return bin === null
    ? {
        toolId: "golangci-lint",
        available: false,
        version: null,
        trustLevel: "static_binary_data_config",
        requiresExecutableConfigAuth: false,
        detail: "golangci-lint binary is not available on PATH.",
      }
    : {
        toolId: "golangci-lint",
        available: true,
        version: bin.version,
        trustLevel: "static_binary_data_config",
        requiresExecutableConfigAuth: false,
        detail: `golangci-lint (${bin.version ?? "unknown"}) is available.`,
      };
}

async function runGoLintCheck(
  runner: GoProcessRunner,
  input: RunExternalCheckInput,
): Promise<Result<ExternalDiagnosticRunResult, LanguagePortError>> {
  const startedAt = Date.now();
  const effectiveRoot = resolveEffectiveSubprojectRoot(
    input.workspaceRootAbs,
    input.projectRootAbs,
    input.projectUnit.rootPath,
  );
  const bin = await probeGolangciLint(runner, effectiveRoot);
  if (bin === null) {
    return err({ code: "TOOLCHAIN_UNAVAILABLE", languageId: GO_LANGUAGE_ID, message: "golangci-lint binary is unavailable." });
  }
  const execRes = await runBoundedCliCommand({
    runner,
    toolLabel: "golangci-lint",
    command: bin.command,
    args: ["run", "--output.json.path", "stdout", "--issues-exit-code", "0", "./..."],
    cwd: effectiveRoot,
    timeoutMs: input.timeoutMs,
    extraAllowedEnvKeys: GO_LINT_ALLOWED_ENV_KEYS,
    envOverrides: {
      GOLANGCI_LINT_CACHE: path.join(os.tmpdir(), "fasc-golangci-lint-cache"),
      ...(input.envOverrides ?? {}),
    },
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  if (!execRes.ok) return err({ code: "EXTERNAL_CHECK_FAILED", languageId: GO_LANGUAGE_ID, message: execRes.error });

  const parsed = parseGolangciOutput(execRes.value.stdout, input.workspaceRootAbs, effectiveRoot);
  return ok({
    tool: "golangci-lint",
    toolVersion: bin.version,
    category: "lint",
    trustLevel: "static_binary_data_config",
    durationMs: Date.now() - startedAt,
    truncated: execRes.value.outputTruncated,
    diagnostics: parsed.items,
    summary: {
      total: parsed.items.length,
      errorCount: parsed.items.filter((d) => d.severity === "error").length,
      warningCount: parsed.items.filter((d) => d.severity === "warning").length,
      infoCount: parsed.items.filter((d) => d.severity === "info").length,
    },
    limitations: [
      ...parsed.limitations,
      ...(execRes.value.outputTruncated ? ["golangci-lint output was truncated at byte limit."] : []),
    ],
  });
}

export function createGoLintCheckProvider(
  options?: GoLintCheckOptions,
): ExternalCheckProviderPort {
  const runner = options?.processRunner ?? DEFAULT_GO_PROCESS_RUNNER;
  return {
    id: "golangci-lint",
    category: "lint",
    executionTier: "tier1_exec",
    trustLevel: "static_binary_data_config",
    probe: (input) => probeGoLintProvider(runner, input),
    runCheck: (input) => runGoLintCheck(runner, input),
  };
}
