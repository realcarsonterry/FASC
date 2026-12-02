import type { TransformReceipt } from "../../modules/refactoring/public.js";
import type {
  ManualRecoveryInfo,
} from "../../modules/sandbox/public.js";
import type {
  ProjectTestGateDetails,
  TypeCheckGateDetails,
  VerificationGateDetails,
  VerificationGateReport,
  VerificationReport,
} from "../../modules/verification/public.js";
import type {
  ApprovalVerificationSummary,
  CleanupDiagnostic,
  EvidenceFailureDetail,
  PathSanitizationContext,
  RefactorEvidenceRecord,
} from "./types.js";
import { EVIDENCE_SCHEMA_VERSION } from "./types.js";

const WINDOWS_ABS_PATH_REGEX = /[a-zA-Z]:[\\/][^\s"'`<>()[\]{};,]*/g;
const UNC_PATH_REGEX = /\\\\[^\s"'`<>()[\]{};,]+\\[^\s"'`<>()[\]{};,]*/g;
const POSIX_ABS_PATH_REGEX =
  /(^|[\s"'`(=:])(\/(?:Users|home|tmp|var|private|etc|opt|srv|root|mnt)\/[^\s"'`<>()[\]{};,]*)/g;

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeRootPathVariants(rawRoot: string): readonly string[] {
  const trimmed = rawRoot.trim().replace(/[\\/]+$/, "");
  if (trimmed.length === 0) {
    return [];
  }
  const posix = trimmed.replace(/\\/g, "/");
  const win = trimmed.replace(/\//g, "\\");
  return posix === win ? [posix] : [win, posix];
}

function replacePathRoot(text: string, rawRoot: string, placeholder: string): string {
  const variants = normalizeRootPathVariants(rawRoot);
  let output = text;
  for (const variant of variants) {
    const pattern = new RegExp(escapeRegexLiteral(variant), "gi");
    output = output.replace(pattern, placeholder);
  }
  return output;
}

export function sanitizeTextForEvidence(
  text: string,
  context?: PathSanitizationContext,
): string {
  let result = text;
  // Replace the more specific worktree path before workspaceRoot to prevent partial matches.
  if (context?.worktreePath !== undefined) {
    result = replacePathRoot(result, context.worktreePath, "<worktree>");
  }
  if (context?.workspaceRoot !== undefined) {
    result = replacePathRoot(result, context.workspaceRoot, "<workspace>");
  }
  result = result.replace(UNC_PATH_REGEX, "<redacted-path>");
  result = result.replace(WINDOWS_ABS_PATH_REGEX, "<redacted-path>");
  result = result.replace(POSIX_ABS_PATH_REGEX, "$1<redacted-path>");
  return result;
}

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
      details.testScript !== null
        ? sanitizeTextForEvidence(details.testScript, context)
        : null,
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

function sanitizeManualRecovery(
  recovery: ManualRecoveryInfo | null,
  context?: PathSanitizationContext,
): ManualRecoveryInfo | null {
  if (recovery === null) {
    return null;
  }
  return {
    tempBranch: recovery.tempBranch,
    worktreeRelativeHint: sanitizeTextForEvidence(recovery.worktreeRelativeHint, context),
    suggestedCommands: recovery.suggestedCommands.map((cmd) =>
      sanitizeTextForEvidence(cmd, context),
    ),
  };
}

function sanitizeApprovals(
  approvals: readonly ApprovalVerificationSummary[],
  context?: PathSanitizationContext,
): readonly ApprovalVerificationSummary[] {
  return approvals.map((item) => ({
    unknownId: item.unknownId,
    file: item.file,
    status: item.status,
    expectedFingerprint: item.expectedFingerprint,
    reason: sanitizeTextForEvidence(item.reason, context),
  }));
}

function sanitizeCleanupDiagnostics(
  diagnostics: readonly CleanupDiagnostic[],
  context?: PathSanitizationContext,
): readonly CleanupDiagnostic[] {
  return diagnostics.map((diag) => ({
    stage: diag.stage,
    severity: diag.severity,
    message: sanitizeTextForEvidence(diag.message, context),
  }));
}

function sanitizeErrorDetail(
  error: EvidenceFailureDetail | null,
  context?: PathSanitizationContext,
): EvidenceFailureDetail | null {
  if (error === null) {
    return null;
  }
  return {
    code: error.code,
    message: sanitizeTextForEvidence(error.message, context),
  };
}

function sanitizeTransformReceipt(receipt: TransformReceipt | null): TransformReceipt | null {
  if (receipt === null) {
    return null;
  }
  const appliedFiles = receipt.appliedFiles.map((file) => ({ ...file }));
  if (receipt.operation === "moveSymbol") {
    return {
      schemaVersion: receipt.schemaVersion,
      operation: "moveSymbol",
      planFingerprint: receipt.planFingerprint,
      symbolId: receipt.symbolId,
      sourceFile: receipt.sourceFile,
      targetFile: receipt.targetFile,
      preserveReExport: receipt.preserveReExport,
      appliedFiles,
      untouchedFilesCount: receipt.untouchedFilesCount,
      syntaxVerified: receipt.syntaxVerified,
    };
  }
  return {
    schemaVersion: receipt.schemaVersion,
    operation: "renameSymbol",
    planFingerprint: receipt.planFingerprint,
    symbolId: receipt.symbolId,
    newSymbolId: receipt.newSymbolId,
    oldName: receipt.oldName,
    newName: receipt.newName,
    sourceFile: receipt.sourceFile,
    editCount: receipt.editCount,
    affectsPublicApi: receipt.affectsPublicApi,
    appliedFiles,
    untouchedFilesCount: receipt.untouchedFilesCount,
    syntaxVerified: receipt.syntaxVerified,
  };
}

export function sanitizeEvidenceRecord(
  record: RefactorEvidenceRecord,
  context?: PathSanitizationContext,
): RefactorEvidenceRecord {
  return {
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    evidenceId: record.evidenceId,
    createdAt: record.createdAt,
    workspaceId: record.workspaceId,
    workspaceName: record.workspaceName,
    operation: record.operation,
    dryRun: record.dryRun,
    outcome: record.outcome,
    target: {
      symbolId: record.target.symbolId,
      sourceFile: record.target.sourceFile,
      targetFile: record.target.targetFile,
      preserveReExport: record.target.preserveReExport,
      ...(record.target.newName !== undefined ? { newName: record.target.newName } : {}),
    },
    baseRevision: record.baseRevision,
    baseSha: record.baseSha,
    mergedCommitSha: record.mergedCommitSha,
    planFingerprint: record.planFingerprint,
    approvalsEvaluated: sanitizeApprovals(record.approvalsEvaluated, context),
    transformReceipt: sanitizeTransformReceipt(record.transformReceipt),
    gateReport:
      record.gateReport !== null
        ? sanitizeVerificationReport(record.gateReport, context)
        : null,
    transactionState: record.transactionState,
    manualRecovery: sanitizeManualRecovery(record.manualRecovery, context),
    error: sanitizeErrorDetail(record.error, context),
    cleanupDiagnostics: sanitizeCleanupDiagnostics(record.cleanupDiagnostics, context),
    limitations: record.limitations.map((item) => sanitizeTextForEvidence(item, context)),
  };
}
