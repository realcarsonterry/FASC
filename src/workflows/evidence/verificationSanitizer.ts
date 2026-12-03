import type {
  ProjectTestGateDetails,
  TypeCheckGateDetails,
  VerificationGateDetails,
  VerificationGateReport,
  VerificationReport,
} from "../../modules/verification/public.js";
import { sanitizeTextForEvidence } from "./pathRedactor.js";
import type { PathSanitizationContext } from "./types.js";

function sanitizeTypeCheckDetails(
  details: TypeCheckGateDetails,
  context?: PathSanitizationContext,
): TypeCheckGateDetails {
  return {
    kind: "typecheck",
    mode: details.mode,
    baselineErrorCount: details.baselineErrorCount,
    candidateErrorCount: details.candidateErrorCount,
    preExistingErrorCount: details.preExistingErrorCount,
    newErrorCount: details.newErrorCount,
    resolvedErrorCount: details.resolvedErrorCount,
    newErrors: details.newErrors.map((diag) => ({
      code: diag.code,
      category: diag.category,
      message: sanitizeTextForEvidence(diag.message, context),
      file: diag.file,
      position: diag.position,
    })),
    baselineDisclosed: details.baselineDisclosed,
  };
}

function sanitizeProjectTestDetails(
  details: ProjectTestGateDetails,
  context?: PathSanitizationContext,
): ProjectTestGateDetails {
  return {
    kind: "project_tests",
    scriptPresent: details.scriptPresent,
    testScript:
      details.testScript !== null ? sanitizeTextForEvidence(details.testScript, context) : null,
    authorized: details.authorized,
    commandDisplay:
      details.commandDisplay !== null
        ? sanitizeTextForEvidence(details.commandDisplay, context)
        : null,
    exitCode: details.exitCode,
    signal: details.signal,
    terminationReason: details.terminationReason,
    timedOut: details.timedOut,
    durationMs: details.durationMs,
    stdoutTruncated: details.stdoutTruncated,
    stderrTruncated: details.stderrTruncated,
    stdoutSummary: sanitizeTextForEvidence(details.stdoutSummary, context),
    stderrSummary: sanitizeTextForEvidence(details.stderrSummary, context),
    environmentFingerprint:
      details.environmentFingerprint !== null
        ? {
            platform: details.environmentFingerprint.platform,
            nodeVersion: details.environmentFingerprint.nodeVersion,
            allowedEnvKeys: [...details.environmentFingerprint.allowedEnvKeys],
            overrideEnvKeys: [...details.environmentFingerprint.overrideEnvKeys],
          }
        : null,
  };
}

function sanitizeGateDetails(
  details: VerificationGateDetails,
  context?: PathSanitizationContext,
): VerificationGateDetails {
  switch (details.kind) {
    case "typecheck":
      return sanitizeTypeCheckDetails(details, context);
    case "public_api":
      return {
        kind: "public_api",
        mode: details.mode,
        candidateExportCount: details.candidateExportCount,
        added: [...details.added],
        removed: [...details.removed],
        changed: [...details.changed],
        compilerMismatch: details.compilerMismatch,
      };
    case "project_tests":
      return sanitizeProjectTestDetails(details, context);
  }
}

function sanitizeGateReport(
  gate: VerificationGateReport,
  context?: PathSanitizationContext,
): VerificationGateReport {
  return {
    gateId: gate.gateId,
    status: gate.status,
    reasonCode: gate.reasonCode,
    summary: sanitizeTextForEvidence(gate.summary, context),
    durationMs: gate.durationMs,
    warnings: gate.warnings.map((w) => sanitizeTextForEvidence(w, context)),
    details: sanitizeGateDetails(gate.details, context),
  };
}

export function sanitizeVerificationReport(
  report: VerificationReport,
  context?: PathSanitizationContext,
): VerificationReport {
  return {
    schemaVersion: report.schemaVersion,
    decision: report.decision,
    decisionReason: sanitizeTextForEvidence(report.decisionReason, context),
    policy: report.policy,
    gates: report.gates.map((gate) => sanitizeGateReport(gate, context)),
    summary: { ...report.summary },
    limitations: report.limitations.map((item) => sanitizeTextForEvidence(item, context)),
  };
}
