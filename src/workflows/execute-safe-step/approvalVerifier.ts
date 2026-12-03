import type { ResidualUnknown } from "../../modules/analysis/public.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { ApprovalVerificationSummary } from "../evidence/index.js";
import type {
  SafeRefactorErrorCode,
  SafeRefactorFailureDetail,
  UnknownApprovalRecord,
  UnknownApprovalScope,
} from "./types.js";

export interface ApprovalTargetStep {
  readonly affectedFiles: readonly WorkspacePath[];
  readonly expectedFileFingerprints: Readonly<Record<WorkspacePath, string | null>>;
  matchesApprovalScope(scope: UnknownApprovalScope): boolean;
  describeScope(): string;
}

export interface VerifyBlockingUnknownsInput {
  readonly step: ApprovalTargetStep;
  readonly unknowns: readonly ResidualUnknown[];
  readonly approvals: readonly UnknownApprovalRecord[];
}

export interface ApprovalVerificationResult {
  readonly approved: boolean;
  readonly evaluations: readonly ApprovalVerificationSummary[];
  readonly failure: SafeRefactorFailureDetail | null;
}

function getExpectedFileFingerprint(step: ApprovalTargetStep, file: WorkspacePath): string | null {
  if (Object.prototype.hasOwnProperty.call(step.expectedFileFingerprints, file)) {
    return step.expectedFileFingerprints[file] ?? null;
  }
  return null;
}

function evaluateSingleUnknown(
  unknown: ResidualUnknown,
  step: ApprovalTargetStep,
  approvalByUnknownId: ReadonlyMap<string, UnknownApprovalRecord>,
): { readonly summary: ApprovalVerificationSummary; readonly errorCode: SafeRefactorErrorCode | null } {
  const expectedFingerprint = getExpectedFileFingerprint(step, unknown.file);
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

  if (!step.matchesApprovalScope(approval.scope)) {
    return {
      summary: {
        unknownId: unknown.id,
        file: unknown.file,
        status: "scope_mismatch",
        expectedFingerprint,
        reason: `Approval for '${unknown.id}' does not match operation scope (${step.describeScope()}).`,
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
  const affectedFiles = new Set<WorkspacePath>(input.step.affectedFiles);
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
    const evaluated = evaluateSingleUnknown(unknown, input.step, approvalByUnknownId);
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
