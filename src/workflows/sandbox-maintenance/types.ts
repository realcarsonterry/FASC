import type {
  SandboxRecoveryReport,
  StaleSandboxInventory,
} from "../../modules/sandbox/public.js";
import type { WorkspaceDescriptor } from "../../modules/workspace/public.js";

export interface SandboxStatusInput {
  readonly workspacePath: string;
  readonly tsconfigPath?: string;
}

export interface SandboxStatusReport {
  readonly schemaVersion: "1.0";
  readonly workspace: WorkspaceDescriptor;
  readonly inventory: StaleSandboxInventory;
}

export interface SandboxRecoverInput {
  readonly workspacePath: string;
  readonly apply?: boolean;
  readonly tsconfigPath?: string;
  readonly signal?: AbortSignal;
}

export interface SandboxRecoverWorkflowReport {
  readonly schemaVersion: "1.0";
  readonly workspace: WorkspaceDescriptor;
  readonly recovery: SandboxRecoveryReport;
}

export interface SafeRollbackInput {
  readonly workspacePath: string;
  readonly evidenceId: string;
  readonly apply?: boolean;
  readonly tsconfigPath?: string;
  readonly authorName?: string;
  readonly authorEmail?: string;
  readonly signal?: AbortSignal;
}

export interface SafeRollbackReport {
  readonly schemaVersion: "1.0";
  readonly dryRun: boolean;
  readonly workspace: WorkspaceDescriptor;
  readonly originalEvidenceId: string;
  readonly targetCommitSha: string;
  readonly baseBranch: string;
  readonly baseSha: string;
  readonly revertCommitSha: string | null;
  readonly rollbackEvidenceId: string | null;
  readonly limitations: readonly string[];
}

export type SandboxMaintenanceErrorCode =
  | "INVALID_WORKSPACE"
  | "WORKSPACE_NOT_FOUND"
  | "NOT_A_GIT_REPOSITORY"
  | "DETACHED_HEAD_UNSUPPORTED"
  | "DIRTY_WORKSPACE"
  | "DIRTY_SUBMODULE"
  | "REPO_WRITE_LOCKED"
  | "LOCK_COORDINATION_UNAVAILABLE"
  | "INVALID_EVIDENCE_ID"
  | "EVIDENCE_NOT_FOUND"
  | "CORRUPT_EVIDENCE_FILE"
  | "EVIDENCE_NOT_ROLLBACKABLE"
  | "WORKSPACE_MISMATCH"
  | "COMMIT_NOT_IN_HISTORY"
  | "REVERT_CONFLICT"
  | "GIT_OPERATION_FAILED";

export interface SandboxMaintenanceError {
  readonly code: SandboxMaintenanceErrorCode;
  readonly message: string;
}
