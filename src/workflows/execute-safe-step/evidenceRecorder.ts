import type { TransformPlan, TransformReceipt } from "../../modules/refactoring/public.js";
import type { ManualRecoveryInfo, SandboxTransactionStatus } from "../../modules/sandbox/public.js";
import type { VerificationReport } from "../../modules/verification/public.js";
import type { WorkspaceDescriptor } from "../../modules/workspace/public.js";
import {
  EVIDENCE_SCHEMA_VERSION,
  sanitizeEvidenceRecord,
  sanitizeTextForEvidence,
} from "../evidence/index.js";
import type {
  ApprovalVerificationSummary,
  CleanupDiagnostic,
  EvidenceTargetSummary,
  PathSanitizationContext,
  RefactorEvidenceRecord,
} from "../evidence/index.js";
import type { ExecuteSafeRefactorPorts } from "./ports.js";
import type { ExecuteSafeRefactorStepInput, SafeRefactorFailureDetail } from "./types.js";

export interface ExecutionContextMeta {
  readonly evidenceId: string;
  readonly createdAt: string;
  readonly input: ExecuteSafeRefactorStepInput;
  readonly cleanupDiagnostics: CleanupDiagnostic[];
}

export interface EvidenceDraft {
  readonly meta: ExecutionContextMeta;
  readonly workspace: WorkspaceDescriptor | null;
  readonly baseSha: string | null;
  readonly mergedCommitSha: string | null;
  readonly plan: TransformPlan | null;
  readonly approvals: readonly ApprovalVerificationSummary[];
  readonly receipt: TransformReceipt | null;
  readonly gateReport: VerificationReport | null;
  readonly transactionState: SandboxTransactionStatus | null;
  readonly manualRecovery: ManualRecoveryInfo | null;
  readonly outcome: RefactorEvidenceRecord["outcome"];
  readonly error: SafeRefactorFailureDetail | null;
  readonly limitations: readonly string[];
  readonly sanitizationContext: PathSanitizationContext;
}

function buildTargetSummary(
  input: ExecuteSafeRefactorStepInput,
  plan: TransformPlan | null,
): EvidenceTargetSummary {
  if (plan === null) {
    if (input.transform.kind === "moveSymbol") {
      return {
        symbolId: input.transform.symbolId,
        sourceFile: null,
        targetFile: null,
        preserveReExport: input.transform.preserveReExport ?? true,
      };
    }
    return {
      symbolId: input.transform.symbolId,
      sourceFile: null,
      targetFile: null,
      preserveReExport: null,
      newName: input.transform.newName,
    };
  }

  if (plan.operation === "moveSymbol") {
    return {
      symbolId: plan.symbolId,
      sourceFile: plan.sourceFile,
      targetFile: plan.targetFile,
      preserveReExport: plan.preserveReExport,
    };
  }

  return {
    symbolId: plan.symbolId,
    sourceFile: plan.sourceFile,
    targetFile: null,
    preserveReExport: null,
    newName: plan.newName,
  };
}

export function saveEvidenceSafely(
  ports: ExecuteSafeRefactorPorts,
  draft: EvidenceDraft,
): RefactorEvidenceRecord {
  const { workspace } = draft;
  const rawRecord: RefactorEvidenceRecord = {
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    evidenceId: draft.meta.evidenceId,
    createdAt: draft.meta.createdAt,
    workspaceId: workspace !== null ? workspace.workspaceId : null,
    workspaceName: workspace !== null ? workspace.name : null,
    operation: draft.meta.input.transform.kind,
    dryRun: draft.meta.input.dryRun === true,
    outcome: draft.outcome,
    target: buildTargetSummary(draft.meta.input, draft.plan),
    baseRevision: workspace !== null ? workspace.revision : null,
    baseSha: draft.baseSha,
    mergedCommitSha: draft.mergedCommitSha,
    planFingerprint: draft.plan !== null ? draft.plan.planFingerprint : null,
    approvalsEvaluated: draft.approvals,
    transformReceipt: draft.receipt,
    gateReport: draft.gateReport,
    transactionState: draft.transactionState,
    manualRecovery: draft.manualRecovery,
    error: draft.error,
    cleanupDiagnostics: draft.meta.cleanupDiagnostics,
    limitations: [...new Set(draft.limitations)],
  };

  const sanitized = sanitizeEvidenceRecord(rawRecord, draft.sanitizationContext);
  try {
    ports.evidenceStore.save(sanitized);
    return sanitized;
  } catch (saveError: unknown) {
    const detail = saveError instanceof Error ? saveError.message : "Unknown evidence store error.";
    const saveDiag: CleanupDiagnostic = {
      stage: "evidence_save",
      severity: "error",
      message: sanitizeTextForEvidence(
        `Failed to persist evidence: ${detail}`,
        draft.sanitizationContext,
      ),
    };
    draft.meta.cleanupDiagnostics.push(saveDiag);
    return { ...sanitized, cleanupDiagnostics: [...sanitized.cleanupDiagnostics, saveDiag] };
  }
}
