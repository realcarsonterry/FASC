import type {
  TypeCheckDiffResult,
  VerificationDiagnosticToolchainSource,
  VerificationDiagnosticsSnapshot,
  VerificationTypeDiagnostic,
} from "./verificationTypes.js";

export interface TypeCheckComparabilityResult {
  readonly comparable: boolean;
  readonly reasons: readonly string[];
  readonly detail: string | null;
}

function resolveSnapshotSource(
  snapshot: VerificationDiagnosticsSnapshot,
): VerificationDiagnosticToolchainSource {
  if (snapshot.comparability !== undefined) {
    return snapshot.comparability.toolchainSource;
  }
  return snapshot.analyzer.name === "typescript" ? "builtin" : "external_toolchain";
}

interface NormalizedComparability {
  readonly languageId: string;
  readonly toolchainSource: VerificationDiagnosticToolchainSource;
  readonly analyzerName: string;
  readonly analyzerVersion: string;
  readonly configFingerprintHash: string | null;
  readonly dependencyContextHash: string | null;
}

function normalizeComparability(snapshot: VerificationDiagnosticsSnapshot): NormalizedComparability {
  const cmp = snapshot.comparability;
  return {
    languageId: snapshot.languageId,
    toolchainSource: resolveSnapshotSource(snapshot),
    analyzerName: cmp?.analyzerName ?? snapshot.analyzer.name,
    analyzerVersion: cmp?.analyzerVersion ?? snapshot.analyzer.version,
    configFingerprintHash: cmp?.configFingerprintHash ?? null,
    dependencyContextHash: cmp?.dependencyContextHash ?? null,
  };
}

export function checkTypeCheckComparability(
  baseline: VerificationDiagnosticsSnapshot,
  candidate: VerificationDiagnosticsSnapshot,
): TypeCheckComparabilityResult {
  const base = normalizeComparability(baseline);
  const cand = normalizeComparability(candidate);
  const checks: ReadonlyArray<readonly [string, string | null, string | null]> = [
    ["language mismatch", base.languageId, cand.languageId],
    ["toolchain source mismatch", base.toolchainSource, cand.toolchainSource],
    ["analyzer mismatch", base.analyzerName, cand.analyzerName],
    ["toolchain version mismatch", base.analyzerVersion, cand.analyzerVersion],
    ["config fingerprint mismatch", base.configFingerprintHash, cand.configFingerprintHash],
    ["dependency condition mismatch", base.dependencyContextHash, cand.dependencyContextHash],
  ];

  const reasons: string[] = [];
  for (const [label, left, right] of checks) {
    if (left !== right) {
      reasons.push(`${label} (${left ?? "<missing>"} vs ${right ?? "<missing>"})`);
    }
  }

  if (reasons.length === 0) {
    return { comparable: true, reasons: [], detail: null };
  }

  return {
    comparable: false,
    reasons,
    detail: `Baseline and candidate type check snapshots are not comparable: ${reasons.join("; ")}.`,
  };
}

function extractErrorDiagnostics(
  snapshot: VerificationDiagnosticsSnapshot,
): readonly VerificationTypeDiagnostic[] {
  return snapshot.diagnostics.filter((item) => item.category === "error");
}

function buildStableDiagnosticKey(diagnostic: VerificationTypeDiagnostic): string {
  const fileKey = diagnostic.file ?? "<global>";
  return `${fileKey}|${diagnostic.category}|${String(diagnostic.code)}|${diagnostic.message}`;
}

function buildDiagnosticBuckets(
  diagnostics: readonly VerificationTypeDiagnostic[],
): Map<string, VerificationTypeDiagnostic[]> {
  const buckets = new Map<string, VerificationTypeDiagnostic[]>();
  for (const item of diagnostics) {
    const key = buildStableDiagnosticKey(item);
    const list = buckets.get(key);
    if (list !== undefined) {
      list.push(item);
    } else {
      buckets.set(key, [item]);
    }
  }
  return buckets;
}

export function diffTypeDiagnostics(
  candidate: VerificationDiagnosticsSnapshot,
  baseline?: VerificationDiagnosticsSnapshot,
): TypeCheckDiffResult {
  const candidateErrors = extractErrorDiagnostics(candidate);
  const candidateWarningCount = candidate.summary.warningCount;

  if (baseline === undefined) {
    return {
      mode: "standalone",
      baselineErrorCount: null,
      candidateErrorCount: candidateErrors.length,
      preExistingErrors: [],
      newErrors: candidateErrors,
      resolvedErrors: [],
      candidateWarningCount,
    };
  }

  const baselineErrors = extractErrorDiagnostics(baseline);
  const remainingBaseline = buildDiagnosticBuckets(baselineErrors);
  const preExistingErrors: VerificationTypeDiagnostic[] = [];
  const newErrors: VerificationTypeDiagnostic[] = [];

  for (const candidateError of candidateErrors) {
    const key = buildStableDiagnosticKey(candidateError);
    const bucket = remainingBaseline.get(key);
    if (bucket !== undefined && bucket.length > 0) {
      bucket.shift();
      preExistingErrors.push(candidateError);
    } else {
      newErrors.push(candidateError);
    }
  }

  const resolvedErrors: VerificationTypeDiagnostic[] = [];
  for (const leftovers of remainingBaseline.values()) {
    resolvedErrors.push(...leftovers);
  }

  return {
    mode: "diff",
    baselineErrorCount: baselineErrors.length,
    candidateErrorCount: candidateErrors.length,
    preExistingErrors,
    newErrors,
    resolvedErrors,
    candidateWarningCount,
  };
}
