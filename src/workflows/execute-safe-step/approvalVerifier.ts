import type { FileDeletionRiskProfile, ResidualUnknown } from "../../modules/analysis/public.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type {
  ApprovalVerificationSummary,
  FileDeletionApprovalRequestItem,
  HumanApprovalRequest,
} from "../evidence/index.js";
import {
  buildDeleteRiskApprovalId,
  buildDeletionRequestItem,
  buildHumanApprovalRequest,
  equalStringLists,
  findDeletionApprovalCandidate,
  isPlaceholderApprovalMetadata,
  normalizeRiskReasonSet,
} from "./deletionApprovalRequest.js";
import type {
  SafeRefactorErrorCode,
  SafeRefactorFailureDetail,
  UnknownApprovalRecord,
  UnknownApprovalScope,
} from "./types.js";

export { buildDeleteRiskApprovalId } from "./deletionApprovalRequest.js";

export interface ApprovalTargetStep {
  readonly projectId?: string;
  readonly affectedFiles: readonly WorkspacePath[];
  readonly deletedFiles?: readonly WorkspacePath[];
  readonly expectedFileFingerprints: Readonly<Record<WorkspacePath, string | null>>;
  matchesApprovalScope(scope: UnknownApprovalScope): boolean;
  describeScope(): string;
}

export interface VerifyBlockingUnknownsInput {
  readonly step: ApprovalTargetStep;
  readonly unknowns: readonly ResidualUnknown[];
  readonly approvals: readonly UnknownApprovalRecord[];
  readonly projectId?: string;
  readonly revision?: string;
  readonly deletionRiskProfiles?: readonly FileDeletionRiskProfile[];
}

export interface ApprovalVerificationResult {
  readonly approved: boolean;
  readonly evaluations: readonly ApprovalVerificationSummary[];
  readonly failure: SafeRefactorFailureDetail | null;
  readonly approvalRequest?: HumanApprovalRequest;
  readonly approvedDeleteFingerprints?: Readonly<Record<WorkspacePath, string>>;
  readonly requiredDeleteApprovalPaths?: readonly WorkspacePath[];
}

interface BindingValidationError {
  readonly status: ApprovalVerificationSummary["status"];
  readonly code: SafeRefactorErrorCode;
  readonly reason: string;
}

function getExpectedFileFingerprint(step: ApprovalTargetStep, file: WorkspacePath): string | null {
  if (Object.prototype.hasOwnProperty.call(step.expectedFileFingerprints, file)) {
    return step.expectedFileFingerprints[file] ?? null;
  }
  return null;
}

function validateDeleteApprovalBindings(
  approval: UnknownApprovalRecord,
  profile: FileDeletionRiskProfile,
  projectId: string,
  revision: string,
  expectedFingerprint: string | null,
): BindingValidationError | null {
  const expectedId = buildDeleteRiskApprovalId(profile.file);
  if (isPlaceholderApprovalMetadata(approval.approvedBy, approval.reason)) {
    return {
      status: "invalid_metadata",
      code: "APPROVAL_METADATA_INVALID",
      reason: `Deletion approval for '${profile.file}' must specify concrete non-empty approvedBy and reason (template placeholders are rejected).`,
    };
  }
  if (approval.scope.operation !== "delete") {
    return {
      status: "scope_mismatch",
      code: "APPROVAL_SCOPE_MISMATCH",
      reason: `Deleting '${profile.file}' requires a bound approval with scope.operation='delete' (received '${approval.scope.operation}').`,
    };
  }
  if (approval.scope.file !== profile.file) {
    return {
      status: "scope_mismatch",
      code: "APPROVAL_SCOPE_MISMATCH",
      reason: `Deletion approval file '${approval.scope.file}' does not match target file '${profile.file}'.`,
    };
  }
  if (approval.scope.projectId !== projectId) {
    return {
      status: "scope_mismatch",
      code: "APPROVAL_SCOPE_MISMATCH",
      reason: `Deletion approval projectId '${approval.scope.projectId}' does not match active project '${projectId}'.`,
    };
  }
  const expectedReasons = normalizeRiskReasonSet(profile.riskReasons);
  const providedReasons = normalizeRiskReasonSet(approval.scope.riskReasons);
  if (!equalStringLists(providedReasons, expectedReasons)) {
    return {
      status: "scope_mismatch",
      code: "APPROVAL_SCOPE_MISMATCH",
      reason: `Deletion approval riskReasons [${providedReasons.join(", ")}] do not match detected risks [${expectedReasons.join(", ")}] for '${profile.file}'.`,
    };
  }
  if (expectedFingerprint === null || approval.sourceFingerprint !== expectedFingerprint) {
    return {
      status: "fingerprint_mismatch",
      code: "APPROVAL_FINGERPRINT_MISMATCH",
      reason:
        expectedFingerprint === null
          ? `Cannot verify content fingerprint for deleting '${profile.file}' because baseline fingerprint is absent.`
          : `Deletion approval sourceFingerprint for '${expectedId}' does not match current SHA-256 of '${profile.file}'; file changed and approval is invalidated.`,
    };
  }
  if (approval.scope.revision !== revision) {
    return {
      status: "scope_mismatch",
      code: "APPROVAL_SCOPE_MISMATCH",
      reason: `Deletion approval revision '${approval.scope.revision}' does not match current workspace revision '${revision}'.`,
    };
  }
  return null;
}

function evaluateDeletionProfile(
  profile: FileDeletionRiskProfile,
  step: ApprovalTargetStep,
  approvals: readonly UnknownApprovalRecord[],
  projectId: string,
  revision: string,
) {
  const expectedId = buildDeleteRiskApprovalId(profile.file);
  const expectedFingerprint = getExpectedFileFingerprint(step, profile.file);
  const candidate = findDeletionApprovalCandidate(profile, expectedId, approvals);

  if (candidate === undefined) {
    return {
      summary: {
        unknownId: expectedId,
        file: profile.file,
        status: "missing_approval" as const,
        expectedFingerprint,
        reason:
          `Deleting '${profile.file}' requires explicit fingerprint-bound human approval ` +
          `(project=${projectId}, revision=${revision}, risks=[${profile.riskReasons.join(", ")}]). ` +
          `Zero incoming references and --allow-delete do not waive dynamic/unknown risks.`,
      },
      errorCode: "HUMAN_APPROVAL_REQUIRED" as SafeRefactorErrorCode,
      requestItem: buildDeletionRequestItem(profile, projectId, revision, expectedFingerprint),
      approvedFingerprint: null,
    };
  }

  const bindingError = validateDeleteApprovalBindings(
    candidate,
    profile,
    projectId,
    revision,
    expectedFingerprint,
  );
  if (bindingError !== null) {
    return {
      summary: {
        unknownId: expectedId,
        file: profile.file,
        status: bindingError.status,
        expectedFingerprint,
        reason: bindingError.reason,
      },
      errorCode: bindingError.code,
      requestItem: buildDeletionRequestItem(profile, projectId, revision, expectedFingerprint),
      approvedFingerprint: null,
    };
  }

  return {
    summary: {
      unknownId: expectedId,
      file: profile.file,
      status: "approved" as const,
      expectedFingerprint,
      reason: `Deletion of '${profile.file}' approved by '${candidate.approvedBy}' for project '${projectId}' at revision '${revision}' with matching fingerprint and riskReasons.`,
    },
    errorCode: null,
    requestItem: null,
    approvedFingerprint: expectedFingerprint,
  };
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
  if (isPlaceholderApprovalMetadata(approval.approvedBy, approval.reason)) {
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

function evaluateAllDeletionProfiles(
  input: VerifyBlockingUnknownsInput,
  evaluations: ApprovalVerificationSummary[],
): {
  readonly handledDeletedFiles: ReadonlySet<WorkspacePath>;
  readonly requestItems: readonly FileDeletionApprovalRequestItem[];
  readonly approvedDeleteFingerprints: Readonly<Record<WorkspacePath, string>>;
  readonly requiredDeleteApprovalPaths: readonly WorkspacePath[];
  readonly firstFailure: SafeRefactorFailureDetail | null;
} {
  const handledDeletedFiles = new Set<WorkspacePath>();
  const requestItems: FileDeletionApprovalRequestItem[] = [];
  const approvedDeleteFingerprints: Record<WorkspacePath, string> = {};
  const requiredDeleteApprovalPaths: WorkspacePath[] = [];
  let firstFailure: SafeRefactorFailureDetail | null = null;
  const projectId = input.projectId ?? input.step.projectId ?? "unknown-project";
  const revision = input.revision ?? "unknown-revision";

  for (const profile of input.deletionRiskProfiles ?? []) {
    if (!profile.requiresHumanApproval) continue;
    handledDeletedFiles.add(profile.file);
    requiredDeleteApprovalPaths.push(profile.file);
    const res = evaluateDeletionProfile(profile, input.step, input.approvals, projectId, revision);
    evaluations.push(res.summary);
    if (res.requestItem !== null) requestItems.push(res.requestItem);
    if (res.approvedFingerprint !== null) {
      approvedDeleteFingerprints[profile.file] = res.approvedFingerprint;
    }
    if (res.errorCode !== null && firstFailure === null) {
      firstFailure = { code: res.errorCode, message: res.summary.reason };
    }
  }
  return {
    handledDeletedFiles,
    requestItems,
    approvedDeleteFingerprints,
    requiredDeleteApprovalPaths,
    firstFailure,
  };
}

function evaluateNonDeletedBlockingUnknowns(
  input: VerifyBlockingUnknownsInput,
  handledDeletedFiles: ReadonlySet<WorkspacePath>,
  evaluations: ApprovalVerificationSummary[],
): SafeRefactorFailureDetail | null {
  const affectedFiles = new Set<WorkspacePath>(input.step.affectedFiles);
  const associated = input.unknowns.filter(
    (item) =>
      item.severity === "blocking" &&
      affectedFiles.has(item.file) &&
      !handledDeletedFiles.has(item.file),
  );
  if (associated.length === 0) return null;

  const approvalByUnknownId = new Map<string, UnknownApprovalRecord>();
  for (const record of input.approvals) {
    if (!approvalByUnknownId.has(record.unknownId)) {
      approvalByUnknownId.set(record.unknownId, record);
    }
  }
  let firstFailure: SafeRefactorFailureDetail | null = null;
  for (const unknown of associated) {
    const evaluated = evaluateSingleUnknown(unknown, input.step, approvalByUnknownId);
    evaluations.push(evaluated.summary);
    if (evaluated.errorCode !== null && firstFailure === null) {
      firstFailure = { code: evaluated.errorCode, message: evaluated.summary.reason };
    }
  }
  return firstFailure;
}

export function verifyBlockingUnknownApprovals(
  input: VerifyBlockingUnknownsInput,
): ApprovalVerificationResult {
  const evaluations: ApprovalVerificationSummary[] = [];
  const deletionResult = evaluateAllDeletionProfiles(input, evaluations);
  const unknownFailure = evaluateNonDeletedBlockingUnknowns(
    input,
    deletionResult.handledDeletedFiles,
    evaluations,
  );
  const failure = deletionResult.firstFailure ?? unknownFailure;
  const approvalRequest = buildHumanApprovalRequest(deletionResult.requestItems);

  return {
    approved: failure === null,
    evaluations,
    failure,
    ...(approvalRequest !== undefined ? { approvalRequest } : {}),
    ...(deletionResult.requiredDeleteApprovalPaths.length > 0
      ? {
          approvedDeleteFingerprints: deletionResult.approvedDeleteFingerprints,
          requiredDeleteApprovalPaths: deletionResult.requiredDeleteApprovalPaths,
        }
      : {}),
  };
}
