import { randomUUID } from "node:crypto";
import type { WorkspaceDescriptor } from "../../modules/workspace/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import {
  EVIDENCE_SCHEMA_VERSION,
  runGetEvidence,
  sanitizeEvidenceRecord,
  sanitizeTextForEvidence,
} from "../evidence/index.js";
import type { EvidenceError, RefactorEvidenceRecord } from "../evidence/index.js";
import { invalidateWorkspaceSnapshotCacheSafely } from "../shared/analysisSnapshotCachePort.js";
import type { SafeRollbackPorts } from "./ports.js";
import { mapSandboxMaintenanceError, mapWorkspaceMaintenanceError } from "./sandboxMaintenance.js";
import type {
  SafeRollbackInput,
  SafeRollbackReport,
  SandboxMaintenanceError,
} from "./types.js";

const ROLLBACK_LIMITATIONS: readonly string[] = [
  "Non-destructive git revert creates a new inverse commit; it never executes git reset --hard or rewrites published history.",
  "Subsequent commits that touched the same lines may still require manual resolution if git revert reports a conflict.",
];

function defaultRollbackEvidenceId(): string {
  return `evd_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
}

function mapEvidenceLookupError(error: EvidenceError): SandboxMaintenanceError {
  switch (error.code) {
    case "INVALID_EVIDENCE_ID":
    case "EVIDENCE_NOT_FOUND":
    case "CORRUPT_EVIDENCE_FILE":
      return { code: error.code, message: error.message };
    default:
      return { code: "EVIDENCE_NOT_FOUND", message: error.message };
  }
}

function validateRollbackableRecord(
  record: RefactorEvidenceRecord,
  workspace: WorkspaceDescriptor,
): Result<string, SandboxMaintenanceError> {
  if (record.outcome !== "committed" && record.outcome !== "committed_with_cleanup_warning") {
    return err({
      code: "EVIDENCE_NOT_ROLLBACKABLE",
      message: `Evidence '${record.evidenceId}' has outcome '${record.outcome}' and cannot be rolled back; only committed refactors are rollbackable.`,
    });
  }
  if (record.mergedCommitSha === null || record.mergedCommitSha.trim().length === 0) {
    return err({
      code: "EVIDENCE_NOT_ROLLBACKABLE",
      message: `Evidence '${record.evidenceId}' does not contain a merged commit SHA.`,
    });
  }
  if (record.workspaceId !== null && record.workspaceId !== workspace.workspaceId) {
    return err({
      code: "WORKSPACE_MISMATCH",
      message: `Evidence '${record.evidenceId}' belongs to workspace '${record.workspaceId}', which does not match target workspace '${workspace.workspaceId}'.`,
    });
  }
  return ok(record.mergedCommitSha);
}

function buildRollbackEvidenceRecord(params: {
  readonly evidenceId: string;
  readonly createdAt: string;
  readonly workspace: WorkspaceDescriptor;
  readonly original: RefactorEvidenceRecord;
  readonly baseSha: string;
  readonly targetCommitSha: string;
  readonly revertCommitSha: string;
}): RefactorEvidenceRecord {
  return {
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    evidenceId: params.evidenceId,
    createdAt: params.createdAt,
    workspaceId: params.workspace.workspaceId,
    workspaceName: params.workspace.name,
    operation: "rollback",
    dryRun: false,
    outcome: "committed",
    target: {
      symbolId: null,
      sourceFile: params.original.target.sourceFile,
      targetFile: params.original.target.targetFile,
      preserveReExport: null,
      ...(params.original.target.touchedFiles !== undefined
        ? { touchedFiles: params.original.target.touchedFiles }
        : {}),
      summaryLabel: `Rollback ${params.original.evidenceId} (${params.targetCommitSha.slice(0, 12)})`,
    },
    baseRevision: params.workspace.revision,
    baseSha: params.baseSha,
    mergedCommitSha: params.revertCommitSha,
    planFingerprint: params.original.planFingerprint,
    approvalsEvaluated: [],
    transformReceipt: {
      schemaVersion: EVIDENCE_SCHEMA_VERSION,
      operation: "rollback",
      planFingerprint: params.original.planFingerprint ?? "rollback",
      appliedFiles: [],
      untouchedFilesCount: 0,
      syntaxVerified: false,
      details: {
        revertedEvidenceId: params.original.evidenceId,
        revertedCommitSha: params.targetCommitSha,
        revertCommitSha: params.revertCommitSha,
        strategy: "git_revert_no_edit",
      },
    },
    gateReport: null,
    transactionState: "committed",
    manualRecovery: null,
    error: null,
    cleanupDiagnostics: [],
    limitations: ROLLBACK_LIMITATIONS,
  };
}

async function persistRollbackEvidence(params: {
  readonly ports: SafeRollbackPorts;
  readonly workspace: WorkspaceDescriptor;
  readonly workspacePath: string;
  readonly original: RefactorEvidenceRecord;
  readonly baseSha: string;
  readonly targetCommitSha: string;
  readonly revertCommitSha: string;
}): Promise<{ readonly evidenceId: string; readonly warning: string | null }> {
  const evidenceId = (params.ports.generateEvidenceId ?? defaultRollbackEvidenceId)();
  const createdAt = (params.ports.now ?? (() => new Date()))().toISOString();
  const rawRecord = buildRollbackEvidenceRecord({ ...params, evidenceId, createdAt });
  const sanitized = sanitizeEvidenceRecord(rawRecord, { workspaceRoot: params.workspacePath });

  try {
    await params.ports.evidenceStore.save(sanitized);
    return { evidenceId, warning: null };
  } catch (saveError: unknown) {
    const detail = saveError instanceof Error ? saveError.message : "Unknown evidence store error.";
    return {
      evidenceId,
      warning: sanitizeTextForEvidence(
        `Git revert succeeded, but persisting rollback evidence failed: ${detail}`,
        { workspaceRoot: params.workspacePath },
      ),
    };
  }
}

export async function runSafeRollback(
  ports: SafeRollbackPorts,
  input: SafeRollbackInput,
): Promise<Result<SafeRollbackReport, SandboxMaintenanceError>> {
  const inspectResult = await ports.inspectWorkspace({
    targetPath: input.workspacePath,
    ...(input.tsconfigPath !== undefined ? { tsconfigPath: input.tsconfigPath } : {}),
  });
  if (!inspectResult.ok) {
    return err(mapWorkspaceMaintenanceError(inspectResult.error, input.workspacePath));
  }
  const workspace = inspectResult.value.descriptor;

  const evidenceResult = await runGetEvidence(ports.evidenceStore, { evidenceId: input.evidenceId });
  if (!evidenceResult.ok) {
    return err(mapEvidenceLookupError(evidenceResult.error));
  }
  const original = evidenceResult.value;

  const targetShaResult = validateRollbackableRecord(original, workspace);
  if (!targetShaResult.ok) {
    return targetShaResult;
  }
  const targetCommitSha = targetShaResult.value;
  const dryRun = input.apply !== true;

  const revertResult = await ports.sandboxManager.revertCommittedSha({
    workspacePath: input.workspacePath,
    commitSha: targetCommitSha,
    dryRun,
    ...(input.authorName !== undefined ? { authorName: input.authorName } : {}),
    ...(input.authorEmail !== undefined ? { authorEmail: input.authorEmail } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  if (!revertResult.ok) {
    return err(mapSandboxMaintenanceError(revertResult.error, input.workspacePath));
  }

  const baseReport = {
    schemaVersion: "1.0" as const,
    workspace,
    originalEvidenceId: original.evidenceId,
    targetCommitSha,
    baseBranch: revertResult.value.baseBranch,
    baseSha: revertResult.value.baseSha,
  };
  if (dryRun || revertResult.value.revertCommitSha === null) {
    return ok({
      ...baseReport,
      dryRun: true,
      revertCommitSha: null,
      rollbackEvidenceId: null,
      limitations: ROLLBACK_LIMITATIONS,
    });
  }

  await invalidateWorkspaceSnapshotCacheSafely(ports.analysisSnapshotCache, workspace.workspaceId);

  const saved = await persistRollbackEvidence({
    ports,
    workspace,
    workspacePath: input.workspacePath,
    original,
    baseSha: revertResult.value.baseSha,
    targetCommitSha,
    revertCommitSha: revertResult.value.revertCommitSha,
  });

  return ok({
    ...baseReport,
    dryRun: false,
    revertCommitSha: revertResult.value.revertCommitSha,
    rollbackEvidenceId: saved.evidenceId,
    limitations:
      saved.warning !== null ? [...ROLLBACK_LIMITATIONS, saved.warning] : ROLLBACK_LIMITATIONS,
  });
}
