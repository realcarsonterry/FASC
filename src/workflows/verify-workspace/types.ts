import type { ApiScopeRequest } from "../../languages/contracts/public.js";
import type { AnalysisErrorCode } from "../../modules/analysis/public.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type {
  ExecutionAuthorization,
  ManagedServiceProfile,
  TestTarget,
  VerificationPolicy,
  VerificationReport,
} from "../../modules/verification/public.js";
import type {
  WorkspaceDescriptor,
  WorkspaceErrorCode,
  WorkspaceHealthCheck,
  WorkspaceHealthStatus,
} from "../../modules/workspace/public.js";
import type { ProjectUnitResolutionErrorCode } from "../shared/projectUnitResolver.js";

export type VerifyWorkflowErrorCode =
  | WorkspaceErrorCode
  | AnalysisErrorCode
  | ProjectUnitResolutionErrorCode;

export interface VerifyWorkflowError {
  readonly code: VerifyWorkflowErrorCode;
  readonly message: string;
}

export interface VerifyWorkspaceInput {
  readonly targetPath: string;
  readonly projectId?: string;
  readonly tsconfigPath?: string;
  readonly requireFullToolchain?: boolean;
  readonly policy?: VerificationPolicy;
  /** Protection-scope request; mutually exclusive with `publicApiEntryFiles`. */
  readonly publicApiScope?: ApiScopeRequest;
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
  readonly authorization?: ExecutionAuthorization;
  readonly typecheckEngine?: "builtin" | "local";
  readonly passEnv?: readonly string[];
  readonly testTarget?: TestTarget;
  readonly serviceProfile?: ManagedServiceProfile;
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
}

export interface VerifyWorkspaceReport {
  readonly schemaVersion: "1.0";
  readonly workspace: WorkspaceDescriptor;
  readonly health: {
    readonly status: WorkspaceHealthStatus;
    readonly checks: readonly WorkspaceHealthCheck[];
  };
  readonly verification: VerificationReport;
}
