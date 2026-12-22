import type { ManualRecoveryInfo } from "../../modules/sandbox/public.js";
import { sanitizeTextForEvidence } from "./pathRedactor.js";
import type {
  ApprovalVerificationSummary,
  CleanupDiagnostic,
  EvidenceFailureDetail,
  EvidenceReceiptDetailValue,
  EvidenceReceiptSummary,
  EvidenceTargetSummary,
  HumanApprovalRequest,
  PathSanitizationContext,
  RefactorEvidenceRecord,
} from "./types.js";
import { EVIDENCE_SCHEMA_VERSION } from "./types.js";
import { sanitizeVerificationReport } from "./verificationSanitizer.js";

export { sanitizeVerificationReport } from "./verificationSanitizer.js";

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

function sanitizeTargetSummary(
  target: EvidenceTargetSummary,
  context?: PathSanitizationContext,
): EvidenceTargetSummary {
  return {
    symbolId: target.symbolId,
    sourceFile: target.sourceFile,
    targetFile: target.targetFile,
    preserveReExport: target.preserveReExport,
    ...(target.newName !== undefined ? { newName: target.newName } : {}),
    ...(target.touchedFiles !== undefined ? { touchedFiles: [...target.touchedFiles] } : {}),
    ...(target.summaryLabel !== undefined
      ? { summaryLabel: sanitizeTextForEvidence(target.summaryLabel, context) }
      : {}),
  };
}

function sanitizeReceiptDetails(
  details: Readonly<Record<string, EvidenceReceiptDetailValue>>,
  context?: PathSanitizationContext,
): Readonly<Record<string, EvidenceReceiptDetailValue>> {
  const sanitized: Record<string, EvidenceReceiptDetailValue> = {};
  for (const [key, value] of Object.entries(details)) {
    if (typeof value === "string") {
      sanitized[key] = sanitizeTextForEvidence(value, context);
    } else if (typeof value === "number" || typeof value === "boolean" || value === null) {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

function sanitizeReceiptSummary(
  receipt: EvidenceReceiptSummary | null,
  context?: PathSanitizationContext,
): EvidenceReceiptSummary | null {
  if (receipt === null) {
    return null;
  }
  return {
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    operation: receipt.operation,
    planFingerprint: receipt.planFingerprint,
    appliedFiles: receipt.appliedFiles.map((entry) => ({
      file: entry.file,
      kind: entry.kind,
      beforeFingerprint: entry.beforeFingerprint,
      afterFingerprint: entry.afterFingerprint,
    })),
    untouchedFilesCount: receipt.untouchedFilesCount,
    syntaxVerified: receipt.syntaxVerified,
    details: sanitizeReceiptDetails(receipt.details, context),
  };
}

function sanitizeApprovalRequest(
  request: HumanApprovalRequest | undefined,
  context?: PathSanitizationContext,
): HumanApprovalRequest | undefined {
  if (request === undefined) {
    return undefined;
  }
  return {
    schemaVersion: "1.0",
    autoApproved: false,
    summary: sanitizeTextForEvidence(request.summary, context),
    items: request.items.map((item) => ({
      binding: {
        ...item.binding,
        riskReasons: [...item.binding.riskReasons],
      },
      consumers: [...item.consumers],
      isZeroIncomingReferences: item.isZeroIncomingReferences,
      entryRole: item.entryRole,
      unknownIds: [...item.unknownIds],
      riskSummaries: item.riskSummaries.map((entry) => sanitizeTextForEvidence(entry, context)),
      humanSummary: sanitizeTextForEvidence(item.humanSummary, context),
      approvalTemplate: {
        ...item.approvalTemplate,
        scope: {
          ...item.approvalTemplate.scope,
          riskReasons: [...item.approvalTemplate.scope.riskReasons],
        },
      },
    })),
  };
}

export function sanitizeEvidenceRecord(
  record: RefactorEvidenceRecord,
  context?: PathSanitizationContext,
): RefactorEvidenceRecord {
  const sanitizedApprovalRequest = sanitizeApprovalRequest(record.approvalRequest, context);
  return {
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    evidenceId: record.evidenceId,
    createdAt: record.createdAt,
    workspaceId: record.workspaceId,
    workspaceName: record.workspaceName,
    operation: record.operation,
    dryRun: record.dryRun,
    outcome: record.outcome,
    target: sanitizeTargetSummary(record.target, context),
    baseRevision: record.baseRevision,
    baseSha: record.baseSha,
    mergedCommitSha: record.mergedCommitSha,
    planFingerprint: record.planFingerprint,
    approvalsEvaluated: sanitizeApprovals(record.approvalsEvaluated, context),
    ...(sanitizedApprovalRequest !== undefined
      ? { approvalRequest: sanitizedApprovalRequest }
      : {}),
    transformReceipt: sanitizeReceiptSummary(record.transformReceipt, context),
    gateReport:
      record.gateReport !== null ? sanitizeVerificationReport(record.gateReport, context) : null,
    transactionState: record.transactionState,
    manualRecovery: sanitizeManualRecovery(record.manualRecovery, context),
    error: sanitizeErrorDetail(record.error, context),
    cleanupDiagnostics: sanitizeCleanupDiagnostics(record.cleanupDiagnostics, context),
    limitations: record.limitations.map((item) => sanitizeTextForEvidence(item, context)),
  };
}
