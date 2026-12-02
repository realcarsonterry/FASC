import type { ResidualUnknown } from "../../modules/analysis/public.js";
import type { TransformPlan } from "../../modules/refactoring/public.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { ApprovalVerificationSummary } from "../evidence/index.js";
import type {
  SafeRefactorErrorCode,
  SafeRefactorFailureDetail,
  UnknownApprovalRecord,
} from "./types.js";

export interface VerifyBlockingUnknownsInput {
  readonly plan: TransformPlan;
  readonly unknowns: readonly ResidualUnknown[];
  readonly approvals: readonly UnknownApprovalRecord[];
}

export interface ApprovalVerificationResult {
  readonly approved: boolean;
  readonly evaluations: readonly ApprovalVerificationSummary[];
  readonly failure: SafeRefactorFailureDetail | null;
}

function getExpectedFileFingerprint(plan: TransformPlan, file: WorkspacePath): string | null {
  if (Object.prototype.hasOwnProperty.call(plan.expectedFileFingerprints, file)) {
    return plan.expectedFileFingerprints[file] ?? null;
  }
  return file === plan.sourceFile ? plan.sourceFingerprint : null;
}

function matchesApprovalScope(approval: UnknownApprovalRecord, plan: TransformPlan): boolean {
  if (approval.scope.operation !== plan.operation) {
    return false;
  }
  if (
    approval.scope.symbolId !== plan.symbolId ||
    approval.scope.sourceFile !== plan.sourceFile
  ) {
    return false;
  }
  if (plan.operation === "moveSymbol" && approval.scope.operation === "moveSymbol") {
    return approval.scope.targetFile === plan.targetFile;
  }
  if (plan.operation === "renameSymbol" && approval.scope.operation === "renameSymbol") {
    return approval.scope.newName === plan.newName;
  }
  return false;
}

function describePlanScope(plan: TransformPlan): string {
  if (plan.operation === "moveSymbol") {
    return `${plan.operation} ${plan.symbolId} ${plan.sourceFile} -> ${plan.targetFile}`;
  }
  return `${plan.operation} ${plan.symbolId} ${plan.sourceFile} (${plan.symbolName} -> ${plan.newName})`;
}

function evaluateSingleUnknown(
  unknown: ResidualUnknown,
  plan: TransformPlan,
  approvalByUnknownId: ReadonlyMap<string, UnknownApprovalRecord>,
): { readonly summary: ApprovalVerificationSummary; readonly errorCode: SafeRefactorErrorCode | null } {
  const expectedFingerprint = getExpectedFileFingerprint(plan, unknown.file);
  const approval = approvalByUnknownId.get(unknown.id);

  if (approval === undefined) {
    return {
      summary: {
        unknownId: unknown.id,
        file: unknown.file,
        status: "missing_approval",
        expectedFingerprint,
        reason: `Blocking unknown '${unknown.id}' (${unknown.category}) on '${unknown.file}' requires explicit fingerprint-bound approval.`,
      },
      errorCode: "BLOCKING_UNKNOWN_REQUIRES_APPROVAL",
    };
  }

  if (approval.approvedBy.trim().length === 0 || approval.reason.trim().length === 0) {
    return {
      summary: {
        unknownId: unknown.id,
        file: unknown.file,
        status: "invalid_metadata",
        expectedFingerprint,
        reason: `Approval for '${unknown.id}' must specify non-empty approvedBy and reason.`,
      },
      errorCode: "APPROVAL_METADATA_INVALID",
    };
  }

  if (!matchesApprovalScope(approval, plan)) {
    return {
      summary: {
        unknownId: unknown.id,
        file: unknown.file,
        status: "scope_mismatch",
        expectedFingerprint,
        reason: `Approval for '${unknown.id}' does not match operation scope (${describePlanScope(plan)}).`,
      },
      errorCode: "APPROVAL_SCOPE_MISMATCH",
    };
  }

  if (expectedFingerprint === null || approval.sourceFingerprint !== expectedFingerprint) {
    return {
      summary: {
        unknownId: unknown.id,
        file: unknown.file,
        status: "fingerprint_mismatch",
        expectedFingerprint,
        reason:
          expectedFingerprint === null
            ? `Cannot verify source fingerprint for '${unknown.file}' because the file has no baseline fingerprint (new or absent file).`
            : `Approval sourceFingerprint for '${unknown.id}' does not match current SHA-256 of '${unknown.file}'; source changed and approval is invalidated.`,
      },
      errorCode: "APPROVAL_FINGERPRINT_MISMATCH",
    };
  }

  return {
    summary: {
      unknownId: unknown.id,
      file: unknown.file,
      status: "approved",
      expectedFingerprint,
      reason: `Approved by '${approval.approvedBy}' with matching source fingerprint and scope.`,
    },
    errorCode: null,
  };
}

export function verifyBlockingUnknownApprovals(
  input: VerifyBlockingUnknownsInput,
): ApprovalVerificationResult {
  const affectedFiles = new Set<WorkspacePath>(input.plan.fileChanges.map((item) => item.file));
  const associatedBlocking = input.unknowns.filter(
    (item) => item.severity === "blocking" && affectedFiles.has(item.file),
  );

  if (associatedBlocking.length === 0) {
    return { approved: true, evaluations: [], failure: null };
  }

  const approvalByUnknownId = new Map<string, UnknownApprovalRecord>();
  for (const record of input.approvals) {
    if (!approvalByUnknownId.has(record.unknownId)) {
      approvalByUnknownId.set(record.unknownId, record);
    }
  }

  const evaluations: ApprovalVerificationSummary[] = [];
  let firstFailure: SafeRefactorFailureDetail | null = null;

  for (const unknown of associatedBlocking) {
    const evaluated = evaluateSingleUnknown(unknown, input.plan, approvalByUnknownId);
    evaluations.push(evaluated.summary);
    if (evaluated.errorCode !== null && firstFailure === null) {
      firstFailure = {
        code: evaluated.errorCode,
        message: evaluated.summary.reason,
      };
    }
  }

  return {
    approved: firstFailure === null,
    evaluations,
    failure: firstFailure,
  };
}
