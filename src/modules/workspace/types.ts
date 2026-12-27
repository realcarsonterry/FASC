import type {
  LanguageCapabilityMatrix,
  ProjectDetectorPort,
  ProjectUnitDescriptor,
} from "../../languages/contracts/public.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";

export type WorkspaceErrorCode =
  | "WORKSPACE_ROOT_NOT_FOUND"
  | "WORKSPACE_ROOT_NOT_DIRECTORY"
  | "INVALID_TSCONFIG_PATH"
  | "SYMLINK_ESCAPE"
  | "WORKSPACE_IO_ERROR";

export interface WorkspaceError {
  readonly code: WorkspaceErrorCode;
  readonly message: string;
}

export type WorkspaceHealthStatus = "healthy" | "degraded" | "unhealthy";

export type WorkspaceRevisionDegradedReason =
  | "not_a_git_repository"
  | "git_unavailable"
  | "git_command_failed";

export type WorkspaceRevision =
  | {
      readonly kind: "git";
      readonly value: string;
      readonly dirty: boolean;
      readonly branch?: string | null;
      readonly gitScope: "repo-root" | "subdirectory";
    }
  | {
      readonly kind: "content-hash";
      readonly value: string;
      readonly degradedReason: WorkspaceRevisionDegradedReason;
    };

export type SupportLevel = "full_control_plane" | "readonly_graph" | "inventory_only";

export interface LanguageDistributionEntry {
  readonly language: string;
  readonly displayName: string;
  readonly fileCount: number;
  readonly ratio: number;
  readonly supportLevel: SupportLevel;
  readonly samplePaths: readonly WorkspacePath[];
}

export interface StackFingerprintEntry {
  readonly id: string;
  readonly name: string;
  readonly category: "framework" | "runtime" | "infra" | "build";
  readonly evidenceFile: WorkspacePath;
  readonly supportLevel: SupportLevel;
}

export interface WorkspaceStackInventory {
  readonly totalFiles: number;
  readonly languages: readonly LanguageDistributionEntry[];
  readonly frameworks: readonly StackFingerprintEntry[];
  readonly unmanagedPaths: readonly WorkspacePath[];
  readonly truncated: boolean;
  readonly limitations: readonly string[];
}

export interface WorkspaceDescriptor {
  readonly workspaceId: string;
  readonly name: string;
  readonly projects: readonly ProjectUnitDescriptor[];
  readonly unmanagedPaths: readonly WorkspacePath[];
  readonly tsconfigPath: WorkspacePath | null;
  readonly revision: WorkspaceRevision;
  readonly submodulePaths: readonly WorkspacePath[];
  readonly stackInventory?: WorkspaceStackInventory;
}

export type WorkspaceHealthCheckId = "workspace_root" | "projects" | "tsconfig" | "git_repository";

export interface WorkspaceHealthCheck {
  readonly id: WorkspaceHealthCheckId;
  readonly status: "pass" | "warn" | "fail";
  readonly message: string;
}

export interface WorkspaceDoctorReport {
  readonly descriptor: WorkspaceDescriptor;
  readonly status: WorkspaceHealthStatus;
  readonly checks: readonly WorkspaceHealthCheck[];
  readonly capabilities?: readonly LanguageCapabilityMatrix[];
}

export interface InspectWorkspaceInput {
  readonly targetPath: string;
  readonly tsconfigPath?: string;
  readonly projectDetectors?: readonly ProjectDetectorPort[];
  readonly includeStackInventory?: boolean;
}
