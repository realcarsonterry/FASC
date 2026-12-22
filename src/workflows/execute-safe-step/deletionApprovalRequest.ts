import type { FileDeletionRiskProfile } from "../../modules/analysis/public.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type {
  FileDeletionApprovalRequestItem,
  HumanApprovalRequest,
} from "../evidence/index.js";
import type { UnknownApprovalRecord } from "./types.js";

export const PLACEHOLDER_APPROVED_BY = "<reviewer-identity>";
export const PLACEHOLDER_REASON = "<explicit-review-justification>";

export function buildDeleteRiskApprovalId(file: WorkspacePath): string {
  return `delete_risk:${file}`;
}

export function normalizeRiskReasonSet(reasons: readonly string[]): readonly string[] {
  return [...new Set(reasons.map((item) => item.trim()).filter((item) => item.length > 0))].sort();
}

export function equalStringLists(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export function findDeletionApprovalCandidate(
  profile: FileDeletionRiskProfile,
  expectedId: string,
  approvals: readonly UnknownApprovalRecord[],
): UnknownApprovalRecord | undefined {
  const byId = approvals.find((record) => record.unknownId === expectedId);
  if (byId !== undefined) {
    return byId;
  }
  const byDeleteScope = approvals.find(
    (record) => record.scope.operation === "delete" && record.scope.file === profile.file,
  );
  if (byDeleteScope !== undefined) {
    return byDeleteScope;
  }
  const profileUnknownSet = new Set(profile.unknownIds);
  return approvals.find((record) => profileUnknownSet.has(record.unknownId));
}

export function isPlaceholderApprovalMetadata(approvedBy: string, reason: string): boolean {
  const trimmedBy = approvedBy.trim();
  const trimmedReason = reason.trim();
  return (
    trimmedBy.length === 0 ||
    trimmedReason.length === 0 ||
    trimmedBy === PLACEHOLDER_APPROVED_BY ||
    trimmedReason === PLACEHOLDER_REASON
  );
}

export function buildDeletionRequestItem(
  profile: FileDeletionRiskProfile,
  projectId: string,
  revision: string,
  expectedFingerprint: string | null,
): FileDeletionApprovalRequestItem {
  const unknownId = buildDeleteRiskApprovalId(profile.file);
  const riskSummaries = profile.risks.map((item) => item.summary);
  const consumerNote = profile.isZeroIncomingReferences
    ? "Static incoming references: 0 (note: zero static references cannot clear dynamic/reflection/entry risks)."
    : `Static consumers (${String(profile.consumers.length)}): ${profile.consumers.join(", ")}.`;
  const humanSummary =
    `Deleting '${profile.file}' in project '${projectId}' at revision '${revision}' ` +
    `(entryRole=${profile.entryRole}) requires explicit human approval. ` +
    `${consumerNote} Risk reasons: [${profile.riskReasons.join(", ")}].`;

  return {
    binding: {
      unknownId,
      projectId,
      revision,
      file: profile.file,
      contentFingerprint: expectedFingerprint,
      operation: "delete",
      riskReasons: [...profile.riskReasons],
    },
    consumers: [...profile.consumers],
    isZeroIncomingReferences: profile.isZeroIncomingReferences,
    entryRole: profile.entryRole,
    unknownIds: [...profile.unknownIds],
    riskSummaries,
    humanSummary,
    approvalTemplate: {
      unknownId,
      sourceFingerprint: expectedFingerprint ?? "<unavailable-fingerprint>",
      scope: {
        operation: "delete",
        projectId,
        revision,
        file: profile.file,
        riskReasons: [...profile.riskReasons],
      },
      approvedBy: PLACEHOLDER_APPROVED_BY,
      reason: PLACEHOLDER_REASON,
    },
  };
}

export function buildHumanApprovalRequest(
  requestItems: readonly FileDeletionApprovalRequestItem[],
): HumanApprovalRequest | undefined {
  if (requestItems.length === 0) {
    return undefined;
  }
  return {
    schemaVersion: "1.0",
    autoApproved: false,
    summary: `${String(requestItems.length)} file deletion operation(s) require explicit human approval bound to project, revision, file content fingerprint, operation, and risk reasons.`,
    items: requestItems,
  };
}
