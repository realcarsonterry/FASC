import type {
  RecoverSandboxInput,
  RevertCommittedShaInput,
  RevertCommittedShaResult,
  SandboxError,
  SandboxRecoveryReport,
  StaleSandboxInventory,
} from "../../modules/sandbox/public.js";
import type {
  InspectWorkspaceInput,
  WorkspaceDoctorReport,
  WorkspaceError,
} from "../../modules/workspace/public.js";
import type { Result } from "../../shared/result.js";
import type { EvidenceStorePort } from "../evidence/index.js";

export interface SandboxMaintenanceSandboxPort {
  inventoryStaleResources(
    workspacePath: string,
  ): Promise<Result<StaleSandboxInventory, SandboxError>>;
  recoverStaleResources(
    input: RecoverSandboxInput,
  ): Promise<Result<SandboxRecoveryReport, SandboxError>>;
  revertCommittedSha(
    input: RevertCommittedShaInput,
  ): Promise<Result<RevertCommittedShaResult, SandboxError>>;
}

export interface SandboxMaintenancePorts {
  inspectWorkspace(
    input: InspectWorkspaceInput,
  ): Promise<Result<WorkspaceDoctorReport, WorkspaceError>>;
  readonly sandboxManager: SandboxMaintenanceSandboxPort;
}

export interface SafeRollbackPorts extends SandboxMaintenancePorts {
  readonly evidenceStore: EvidenceStorePort;
  readonly generateEvidenceId?: () => string;
  readonly now?: () => Date;
}
