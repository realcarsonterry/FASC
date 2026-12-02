import type {
  TypeCheckDiffResult,
  VerificationDiagnosticsSnapshot,
  VerificationTypeDiagnostic,
} from "./verificationTypes.js";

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
