import { diffPublicApiSnapshots } from "../domain/publicApiDiff.js";
import { discloseNarrowScope } from "./publicApiScopeDisclosure.js";
import type {
  GateReasonCode,
  GateStatus,
  PublicApiDiffResult,
  PublicApiGateDetails,
  PublicApiIncomparableReason,
  VerificationGateReport,
  VerificationPolicy,
  VerificationPublicApiSnapshot,
} from "../domain/verificationTypes.js";
import type { GateProviderError, PublicApiProviderPort } from "../ports.js";

export interface PublicApiGateInput {
  readonly provider: PublicApiProviderPort;
  readonly policy: VerificationPolicy["publicApi"];
}

const WRITE_TRANSACTION_IMPACT =
  "A write transaction that requires the Public API gate is blocked at preflight while this gap exists.";

/**
 * Provider error codes that mean "no protection scope could be resolved". Standalone verify
 * reports them as `skipped` and names the gap; a write transaction that requires the gate
 * never passes on them.
 */
const SCOPE_GAP_CODES: ReadonlySet<string> = new Set([
  "PUBLIC_API_ENTRY_NOT_FOUND",
  "PUBLIC_API_SCOPE_INDETERMINATE",
  "PUBLIC_API_SCOPE_CONFLICT",
  "PUBLIC_API_SCOPE_UNSUPPORTED",
]);

function isGateReasonCode(code: string): code is GateReasonCode {
  return (
    code === "PUBLIC_API_ENTRY_NOT_FOUND" ||
    code === "PUBLIC_API_SCOPE_INDETERMINATE" ||
    code === "PUBLIC_API_SCOPE_CONFLICT" ||
    code === "PUBLIC_API_SCOPE_UNSUPPORTED" ||
    code === "PUBLIC_API_APPLICATION_MODE" ||
    code === "PUBLIC_API_SCOPE_ENTRY_REMOVED"
  );
}

function buildMissingOrErrorReport(params: {
  readonly status: GateStatus;
  readonly reasonCode: GateReasonCode;
  readonly summary: string;
  readonly mode: "diff" | "baseline_missing";
  readonly candidateExportCount: number | null;
  readonly durationMs: number;
  readonly warnings?: readonly string[];
}): VerificationGateReport {
  const details: PublicApiGateDetails = {
    kind: "public_api",
    mode: params.mode,
    candidateExportCount: params.candidateExportCount,
    scopeMode: null,
    coverage: null,
    uncoveredExports: [],
    added: [],
    removed: [],
    changed: [],
    compilerMismatch: null,
    incomparableReason: null,
    incomparableDetail: null,
  };
  return {
    gateId: "public_api",
    status: params.status,
    reasonCode: params.reasonCode,
    summary: params.summary,
    durationMs: params.durationMs,
    warnings: params.warnings ?? [],
    details,
  };
}

function buildScopeGapReport(
  side: "Baseline" | "Candidate",
  error: GateProviderError,
  mode: "diff" | "baseline_missing",
  durationMs: number,
): VerificationGateReport {
  const reasonCode = isGateReasonCode(error.code) ? error.code : "PUBLIC_API_UNAVAILABLE";
  if (mode === "baseline_missing") {
    return buildMissingOrErrorReport({
      status: "skipped",
      reasonCode,
      summary: `Public API gate skipped [${error.code}]: ${error.message} ${WRITE_TRANSACTION_IMPACT}`,
      mode,
      candidateExportCount: null,
      durationMs,
      warnings: [WRITE_TRANSACTION_IMPACT],
    });
  }
  return buildMissingOrErrorReport({
    status: "inconclusive",
    reasonCode,
    summary: `${side} Public API snapshot unavailable [${error.code}]: ${error.message}`,
    mode,
    candidateExportCount: null,
    durationMs,
    warnings: ["A required Public API gate never passes on an unresolved protection scope."],
  });
}

function mapProviderFailure(
  side: "Baseline" | "Candidate",
  error: GateProviderError,
  hasBaselineProvider: boolean,
  durationMs: number,
): VerificationGateReport {
  const mode: "diff" | "baseline_missing" = hasBaselineProvider ? "diff" : "baseline_missing";

  if (error.code === "PUBLIC_API_SCOPE_ENTRY_REMOVED") {
    return buildMissingOrErrorReport({
      status: "failed",
      reasonCode: "BREAKING_PUBLIC_API_CHANGE",
      summary: `${side} Public API scope shrank inside the frozen baseline scope [PUBLIC_API_SCOPE_ENTRY_REMOVED]: ${error.message}`,
      mode,
      candidateExportCount: null,
      durationMs,
      warnings: ["A candidate may not delete a baseline entry or shrink its exports to approve itself."],
    });
  }

  if (error.code === "PUBLIC_API_APPLICATION_MODE") {
    return buildMissingOrErrorReport({
      status: "skipped",
      reasonCode: "PUBLIC_API_APPLICATION_MODE",
      summary: `Public API gate not executed [PUBLIC_API_APPLICATION_MODE]: ${error.message}`,
      mode,
      candidateExportCount: null,
      durationMs,
      warnings: [
        "An application-type project has no Public API protection scope; a transaction that depends on this gate stays blocked until alternative verification evidence is bound.",
      ],
    });
  }

  if (SCOPE_GAP_CODES.has(error.code)) {
    return buildScopeGapReport(side, error, mode, durationMs);
  }

  if (error.code === "BUILD_CONTEXT_UNRESOLVED") {
    return buildMissingOrErrorReport({
      status: "inconclusive",
      reasonCode: "BUILD_CONTEXT_UNRESOLVED",
      summary: `${side} Public API snapshot unavailable [BUILD_CONTEXT_UNRESOLVED] because build participation cannot be statically confirmed: ${error.message}`,
      mode,
      candidateExportCount: null,
      durationMs,
    });
  }

  return buildMissingOrErrorReport({
    status: "inconclusive",
    reasonCode: "PUBLIC_API_UNAVAILABLE",
    summary: `${side} Public API snapshot unavailable [${error.code}]: ${error.message}`,
    mode,
    candidateExportCount: null,
    durationMs,
  });
}

const INCOMPARABLE_REASON_CODES: Readonly<Record<PublicApiIncomparableReason, GateReasonCode>> = {
  SNAPSHOT_SCHEMA_MISMATCH: "API_SCOPE_INCOMPARABLE",
  IDENTITY_VERSION_MISMATCH: "API_SCOPE_INCOMPARABLE",
  SCOPE_INCOMPARABLE: "API_SCOPE_INCOMPARABLE",
  TOOLCHAIN_MISMATCH: "COMPILER_FINGERPRINT_MISMATCH",
  IDENTITY_COLLISION: "API_IDENTITY_COLLISION",
  SIGNATURE_INCONCLUSIVE: "API_SIGNATURE_INCONCLUSIVE",
  BUILD_CONDITION_MISMATCH: "BUILD_CONTEXT_UNRESOLVED",
};

function evaluateIncomparable(diff: PublicApiDiffResult): {
  readonly status: GateStatus;
  readonly reasonCode: GateReasonCode;
  readonly summary: string;
  readonly warnings: readonly string[];
} {
  const reason = diff.incomparableReason;
  const reasonCode = reason === null ? "PUBLIC_API_UNAVAILABLE" : INCOMPARABLE_REASON_CODES[reason];
  const detail = diff.incomparableDetail ?? "The two snapshots may not be compared.";
  const mismatch = diff.compilerMismatch;
  const optNote =
    mismatch !== null && mismatch.changedConfigOptions.length > 0
      ? ` Changed options: ${mismatch.changedConfigOptions.join(", ")}.`
      : "";
  return {
    status: "inconclusive",
    reasonCode,
    summary: `Public API comparison refused [${reason ?? "UNKNOWN"}]: ${detail}${optNote}`,
    warnings: ["Refusing to claim Public API equivalence across non-comparable snapshots."],
  };
}

function evaluatePublicApiDiff(
  diff: PublicApiDiffResult,
  policy: VerificationPolicy["publicApi"],
): {
  readonly status: GateStatus;
  readonly reasonCode: GateReasonCode;
  readonly summary: string;
  readonly warnings: readonly string[];
} {
  if (!diff.comparable) {
    return evaluateIncomparable(diff);
  }

  const breakingCount = diff.removed.length + diff.changed.length;
  if (breakingCount > 0) {
    return {
      status: "failed",
      reasonCode: "BREAKING_PUBLIC_API_CHANGE",
      summary: `Public API breaking change detected: ${String(diff.removed.length)} removed, ${String(diff.changed.length)} changed, ${String(diff.added.length)} added.`,
      warnings: [],
    };
  }

  if (diff.added.length > 0) {
    const addedNames = diff.added.map((entry) => `${entry.entryFile}:${entry.name}`).join(", ");
    if (policy.failOnAddedExports) {
      return {
        status: "failed",
        reasonCode: "PUBLIC_API_ADDED_EXPORTS",
        summary: `Public API blocked by policy due to ${String(diff.added.length)} added export(s): ${addedNames}.`,
        warnings: [],
      };
    }
    return {
      status: "passed",
      reasonCode: "PUBLIC_API_ADDED_EXPORTS",
      summary: `Public API has 0 breaking changes and ${String(diff.added.length)} added export(s): ${addedNames}.`,
      warnings: [`Added public export(s) detected: ${addedNames}.`],
    };
  }

  return {
    status: "passed",
    reasonCode: "PASSED",
    summary: "Public API snapshot matches baseline with 0 added, 0 removed, and 0 changed exports.",
    warnings: [],
  };
}

function coverageWarnings(coverage: { readonly limitations: readonly string[] } | null): readonly string[] {
  return coverage === null ? [] : [...coverage.limitations];
}

function buildCandidateCoveredBindingKeys(
  candidate: VerificationPublicApiSnapshot,
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const entry of candidate.exports) {
    keys.add(`${entry.entryFile}::${entry.name}`);
    if (entry.reExportSource?.fromFile !== null && entry.reExportSource !== null) {
      keys.add(`${entry.reExportSource.fromFile}::${entry.reExportSource.originalName}`);
    }
  }
  return keys;
}

/** Assembles the diff-mode verdict: comparison, policy evaluation and narrow-scope disclosure. */
function buildDiffReport(params: {
  readonly baseline: VerificationPublicApiSnapshot;
  readonly candidate: VerificationPublicApiSnapshot;
  readonly policy: VerificationPolicy["publicApi"];
  readonly durationMs: number;
}): VerificationGateReport {
  const { baseline, candidate } = params;
  const diff = diffPublicApiSnapshots(baseline, candidate);
  const outcome = evaluatePublicApiDiff(diff, params.policy);
  const disclosure = discloseNarrowScope({
    baselineCoverage: baseline.coverage,
    candidateCoverage: candidate.coverage,
    candidateExportKeys: buildCandidateCoveredBindingKeys(candidate),
  });

  const details: PublicApiGateDetails = {
    kind: "public_api",
    mode: "diff",
    candidateExportCount: candidate.exportCount,
    scopeMode: candidate.scope.mode,
    coverage: candidate.coverage,
    uncoveredExports: disclosure.uncoveredExports,
    added: diff.added,
    removed: diff.removed,
    changed: diff.changed,
    compilerMismatch: diff.compilerMismatch,
    incomparableReason: diff.incomparableReason,
    incomparableDetail: diff.incomparableDetail,
  };

  return {
    gateId: "public_api",
    status: outcome.status,
    reasonCode: outcome.reasonCode,
    summary: outcome.summary,
    durationMs: params.durationMs,
    warnings: [
      ...outcome.warnings,
      ...coverageWarnings(candidate.coverage),
      ...disclosure.warnings,
    ],
    details,
  };
}

export async function runPublicApiGate(
  input: PublicApiGateInput,
): Promise<VerificationGateReport> {
  const startedAt = Date.now();
  const hasBaselineProvider = input.provider.captureBaseline !== undefined;

  const candidateResult = await input.provider.captureCandidate();
  if (!candidateResult.ok) {
    return mapProviderFailure(
      "Candidate",
      candidateResult.error,
      hasBaselineProvider,
      Date.now() - startedAt,
    );
  }

  const candidateSnapshot = candidateResult.value;
  if (input.provider.captureBaseline === undefined) {
    return buildMissingOrErrorReport({
      status: "skipped",
      reasonCode: "NO_BASELINE_SNAPSHOT",
      summary: `Public API diff skipped because no baseline snapshot was provided (captured ${String(candidateSnapshot.exportCount)} current export(s)).`,
      mode: "baseline_missing",
      candidateExportCount: candidateSnapshot.exportCount,
      durationMs: Date.now() - startedAt,
      warnings: coverageWarnings(candidateSnapshot.coverage),
    });
  }

  const baselineResult = await input.provider.captureBaseline();
  if (!baselineResult.ok) {
    return mapProviderFailure(
      "Baseline",
      baselineResult.error,
      hasBaselineProvider,
      Date.now() - startedAt,
    );
  }

  return buildDiffReport({
    baseline: baselineResult.value,
    candidate: candidateSnapshot,
    policy: input.policy,
    durationMs: Date.now() - startedAt,
  });
}
