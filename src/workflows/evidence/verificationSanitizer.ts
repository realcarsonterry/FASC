import type {
  ArchitectureFitnessGateDetails,
  ExternalChecksGateDetails,
  ProjectTestGateDetails,
  PublicApiExportChange,
  PublicApiGateDetails,
  TypeCheckGateDetails,
  VerificationFeedbackItem,
  VerificationGateDetails,
  VerificationGateReport,
  VerificationProvenance,
  VerificationPublicApiExportEntry,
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
      ...(diag.source !== undefined ? { source: diag.source } : {}),
    })),
    baselineDisclosed: details.baselineDisclosed,
    ...(details.toolchainSource !== undefined ? { toolchainSource: details.toolchainSource } : {}),
    ...(details.analyzerName !== undefined ? { analyzerName: details.analyzerName } : {}),
    ...(details.analyzerVersion !== undefined ? { analyzerVersion: details.analyzerVersion } : {}),
    ...(details.incomparableDetail !== undefined
      ? {
          incomparableDetail:
            details.incomparableDetail !== null
              ? sanitizeTextForEvidence(details.incomparableDetail, context)
              : null,
        }
      : {}),
  };
}

function sanitizeProvenance(
  provenance: VerificationProvenance,
  context?: PathSanitizationContext,
): VerificationProvenance {
  return {
    candidateFingerprint: provenance.candidateFingerprint,
    toolchainFingerprint: provenance.toolchainFingerprint,
    policyFingerprint: provenance.policyFingerprint,
    targetBinding: provenance.targetBinding,
    limitations: provenance.limitations.map((item) => sanitizeTextForEvidence(item, context)),
  };
}

function sanitizeProjectTestDetails(
  details: ProjectTestGateDetails,
  context?: PathSanitizationContext,
): ProjectTestGateDetails {
  return {
    kind: "project_tests",
    ...(details.executionEvidence ? { executionEvidence: details.executionEvidence } : {}),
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
            ...(details.environmentFingerprint.passedEnvKeys !== undefined
              ? { passedEnvKeys: [...details.environmentFingerprint.passedEnvKeys] }
              : {}),
          }
        : null,
    ...(details.testTarget !== undefined ? { testTarget: details.testTarget } : {}),
    ...(details.provenance !== undefined
      ? { provenance: sanitizeProvenance(details.provenance, context) }
      : {}),
  };
}

function sanitizeArchitectureFitnessDetails(
  details: ArchitectureFitnessGateDetails,
  context?: PathSanitizationContext,
): ArchitectureFitnessGateDetails {
  const goalEval = details.structuralGoalEvaluation;
  return {
    kind: "architecture_fitness",
    mode: details.mode,
    baselineCycleCount: details.baselineCycleCount,
    candidateCycleCount: details.candidateCycleCount,
    cycleDelta: details.cycleDelta,
    netEscapeHatchDeltas: { ...details.netEscapeHatchDeltas },
    violations: details.violations.map((v) => ({
      code: v.code,
      file: v.file,
      line: v.line,
      message: sanitizeTextForEvidence(v.message, context),
      suggestedFix: sanitizeTextForEvidence(v.suggestedFix, context),
    })),
    ...(goalEval !== undefined
      ? {
          structuralGoalEvaluation: {
            goal: { ...goalEval.goal },
            met: goalEval.met,
            comparable: goalEval.comparable,
            candidateValue: goalEval.candidateValue,
            delta: goalEval.delta,
            trackedSymbols: [...goalEval.trackedSymbols],
            detail: sanitizeTextForEvidence(goalEval.detail, context),
            ...(goalEval.incomparabilityReason !== undefined
              ? { incomparabilityReason: sanitizeTextForEvidence(goalEval.incomparabilityReason, context) }
              : {}),
          },
        }
      : {}),
  };
}

function sanitizeExternalChecksDetails(
  details: ExternalChecksGateDetails,
  context?: PathSanitizationContext,
): ExternalChecksGateDetails {
  return {
    kind: "external_checks",
    mode: details.mode,
    totalBaselineCount: details.totalBaselineCount,
    totalCandidateCount: details.totalCandidateCount,
    netNewCount: details.netNewCount,
    byCategory: {
      lint: { ...details.byCategory.lint },
      security: { ...details.byCategory.security },
      architecture_rule: { ...details.byCategory.architecture_rule },
    },
    tools: details.tools.map((tool) => ({
      ...tool,
      ...(tool.detail !== undefined
        ? { detail: sanitizeTextForEvidence(tool.detail, context) }
        : {}),
    })),
    netNewViolations: details.netNewViolations.map((item) => ({
      ...item,
      message: sanitizeTextForEvidence(item.message, context),
    })),
    limitations: details.limitations.map((item) => sanitizeTextForEvidence(item, context)),
  };
}

function sanitizeActionableFeedback(
  items: readonly VerificationFeedbackItem[],
  context?: PathSanitizationContext,
): readonly VerificationFeedbackItem[] {
  return items.map((item) => ({
    gateId: item.gateId,
    code: item.code,
    file: item.file,
    line: item.line,
    message: sanitizeTextForEvidence(item.message, context),
    suggestedFix: sanitizeTextForEvidence(item.suggestedFix, context),
  }));
}

function sanitizeNullableText(
  value: string | null,
  context?: PathSanitizationContext,
): string | null {
  return value !== null ? sanitizeTextForEvidence(value, context) : null;
}

function sanitizePublicApiEntry(
  entry: VerificationPublicApiExportEntry,
  context?: PathSanitizationContext,
): VerificationPublicApiExportEntry {
  return {
    entryFile: entry.entryFile,
    name: sanitizeTextForEvidence(entry.name, context),
    category: entry.category,
    signature: sanitizeTextForEvidence(entry.signature, context),
    comparisonSignature: sanitizeNullableText(entry.comparisonSignature, context),
    comparisonIndeterminateReason: sanitizeNullableText(entry.comparisonIndeterminateReason, context),
    identity: {
      projectId: entry.identity.projectId,
      scopeId: sanitizeTextForEvidence(entry.identity.scopeId, context),
      qualifiedName: sanitizeTextForEvidence(entry.identity.qualifiedName, context),
    },
    reExportSource:
      entry.reExportSource === null
        ? null
        : {
            fromFile: entry.reExportSource.fromFile,
            externalSpecifier: sanitizeNullableText(entry.reExportSource.externalSpecifier, context),
            originalName: sanitizeTextForEvidence(entry.reExportSource.originalName, context),
          },
  };
}

function sanitizePublicApiChange(
  change: PublicApiExportChange,
  context?: PathSanitizationContext,
): PublicApiExportChange {
  return {
    entryFile: change.entryFile,
    name: sanitizeTextForEvidence(change.name, context),
    identity: {
      projectId: change.identity.projectId,
      scopeId: sanitizeTextForEvidence(change.identity.scopeId, context),
      qualifiedName: sanitizeTextForEvidence(change.identity.qualifiedName, context),
    },
    beforeCategory: change.beforeCategory,
    afterCategory: change.afterCategory,
    beforeSignature: sanitizeTextForEvidence(change.beforeSignature, context),
    afterSignature: sanitizeTextForEvidence(change.afterSignature, context),
    beforeComparisonSignature: sanitizeNullableText(change.beforeComparisonSignature, context),
    afterComparisonSignature: sanitizeNullableText(change.afterComparisonSignature, context),
  };
}

function sanitizePublicApiDetails(
  details: PublicApiGateDetails,
  context?: PathSanitizationContext,
): PublicApiGateDetails {
  return {
    kind: "public_api",
    mode: details.mode,
    candidateExportCount: details.candidateExportCount,
    scopeMode: details.scopeMode,
    coverage:
      details.coverage === null
        ? null
        : {
            ...details.coverage,
            limitations: details.coverage.limitations.map((item) =>
              sanitizeTextForEvidence(item, context),
            ),
            ...(details.coverage.uncoveredExports !== undefined
              ? {
                  uncoveredExports: details.coverage.uncoveredExports.map((item) =>
                    sanitizeTextForEvidence(item, context),
                  ),
                }
              : {}),
          },
    uncoveredExports: details.uncoveredExports.map((item) =>
      sanitizeTextForEvidence(item, context),
    ),
    added: details.added.map((entry) => sanitizePublicApiEntry(entry, context)),
    removed: details.removed.map((entry) => sanitizePublicApiEntry(entry, context)),
    changed: details.changed.map((change) => sanitizePublicApiChange(change, context)),
    compilerMismatch: details.compilerMismatch,
    incomparableReason: details.incomparableReason,
    incomparableDetail: sanitizeNullableText(details.incomparableDetail, context),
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
      return sanitizePublicApiDetails(details, context);
    case "architecture_fitness":
      return sanitizeArchitectureFitnessDetails(details, context);
    case "external_checks":
      return sanitizeExternalChecksDetails(details, context);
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
    ...(report.policyDisclosure ? { policyDisclosure: report.policyDisclosure } : {}),
    gates: report.gates.map((gate) => sanitizeGateReport(gate, context)),
    summary: { ...report.summary },
    actionableFeedback: sanitizeActionableFeedback(report.actionableFeedback, context),
    limitations: report.limitations.map((item) => sanitizeTextForEvidence(item, context)),
    ...(report.provenance !== undefined
      ? { provenance: sanitizeProvenance(report.provenance, context) }
      : {}),
  };
}
