import { diffPublicApiSnapshots } from "../domain/publicApiDiff.js";
import type {
  GateReasonCode,
  GateStatus,
  PublicApiDiffResult,
  PublicApiGateDetails,
  PublicApiIncomparableReason,
  VerificationGateReport,
  VerificationPolicy,
} from "../domain/verificationTypes.js";
import type { GateProviderError, PublicApiProviderPort } from "../ports.js";

export interface PublicApiGateInput {
  readonly provider: PublicApiProviderPort;
  readonly policy: VerificationPolicy["publicApi"];
}

function buildMissingOrErrorReport(params: {
  readonly status: GateStatus;
  readonly reasonCode: GateReasonCode;
  readonly summary: string;
  readonly mode: "diff" | "baseline_missing";
  readonly candidateExportCount: number | null;
  readonly durationMs: number;
}): VerificationGateReport {
  const details: PublicApiGateDetails = {
    kind: "public_api",
    mode: params.mode,
    candidateExportCount: params.candidateExportCount,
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
    warnings: [],
    details,
  };
}

function mapProviderFailure(
  side: "Baseline" | "Candidate",
  error: GateProviderError,
  hasBaselineProvider: boolean,
  durationMs: number,
): VerificationGateReport {
  const isEntryMissing = error.code === "PUBLIC_API_ENTRY_NOT_FOUND";
  if (isEntryMissing && !hasBaselineProvider) {
    return buildMissingOrErrorReport({
      status: "skipped",
      reasonCode: "PUBLIC_API_ENTRY_NOT_FOUND",
      summary: `Public API gate skipped: ${error.message}`,
      mode: "baseline_missing",
      candidateExportCount: null,
      durationMs,
    });
  }
  if (error.code === "BUILD_CONTEXT_UNRESOLVED") {
    return buildMissingOrErrorReport({
      status: "inconclusive",
      reasonCode: "BUILD_CONTEXT_UNRESOLVED",
      summary: `${side} Public API snapshot unavailable [BUILD_CONTEXT_UNRESOLVED] because build participation cannot be statically confirmed: ${error.message}`,
      mode: hasBaselineProvider ? "diff" : "baseline_missing",
      candidateExportCount: null,
      durationMs,
    });
  }
  return buildMissingOrErrorReport({
    status: "inconclusive",
    reasonCode: isEntryMissing ? "PUBLIC_API_ENTRY_NOT_FOUND" : "PUBLIC_API_UNAVAILABLE",
    summary: `${side} Public API snapshot unavailable [${error.code}]: ${error.message}`,
    mode: hasBaselineProvider ? "diff" : "baseline_missing",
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

  const diff = diffPublicApiSnapshots(baselineResult.value, candidateSnapshot);
  const outcome = evaluatePublicApiDiff(diff, input.policy);

  const details: PublicApiGateDetails = {
    kind: "public_api",
    mode: "diff",
    candidateExportCount: candidateSnapshot.exportCount,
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
    durationMs: Date.now() - startedAt,
    warnings: outcome.warnings,
    details,
  };
}
