import type { SandboxError } from "../../modules/sandbox/public.js";
import type { WorkspaceError } from "../../modules/workspace/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { sanitizeTextForEvidence } from "../evidence/index.js";
import type { SandboxMaintenancePorts } from "./ports.js";
import type {
  SandboxMaintenanceError,
  SandboxRecoverInput,
  SandboxRecoverWorkflowReport,
  SandboxStatusInput,
  SandboxStatusReport,
} from "./types.js";

export function mapWorkspaceMaintenanceError(
  error: WorkspaceError,
  workspaceRoot: string,
): SandboxMaintenanceError {
  const message = sanitizeTextForEvidence(error.message, { workspaceRoot });
  if (error.code === "WORKSPACE_ROOT_NOT_FOUND") {
    return { code: "WORKSPACE_NOT_FOUND", message };
  }
  return { code: "INVALID_WORKSPACE", message };
}

export function mapSandboxMaintenanceError(
  error: SandboxError,
  workspaceRoot: string,
): SandboxMaintenanceError {
  const message = sanitizeTextForEvidence(error.message, { workspaceRoot });
  switch (error.code) {
    case "INVALID_WORKSPACE":
    case "NOT_A_GIT_REPOSITORY":
    case "DETACHED_HEAD_UNSUPPORTED":
    case "DIRTY_WORKSPACE":
    case "DIRTY_SUBMODULE":
    case "REPO_WRITE_LOCKED":
    case "LOCK_COORDINATION_UNAVAILABLE":
    case "COMMIT_NOT_IN_HISTORY":
    case "REVERT_CONFLICT":
      return { code: error.code, message };
    default:
      return { code: "GIT_OPERATION_FAILED", message };
  }
}

export async function runSandboxStatus(
  ports: SandboxMaintenancePorts,
  input: SandboxStatusInput,
): Promise<Result<SandboxStatusReport, SandboxMaintenanceError>> {
  const inspectResult = await ports.inspectWorkspace({
    targetPath: input.workspacePath,
    ...(input.tsconfigPath !== undefined ? { tsconfigPath: input.tsconfigPath } : {}),
  });
  if (!inspectResult.ok) {
    return err(mapWorkspaceMaintenanceError(inspectResult.error, input.workspacePath));
  }

  const inventoryResult = await ports.sandboxManager.inventoryStaleResources(input.workspacePath);
  if (!inventoryResult.ok) {
    return err(mapSandboxMaintenanceError(inventoryResult.error, input.workspacePath));
  }

  return ok({
    schemaVersion: "1.0",
    workspace: inspectResult.value.descriptor,
    inventory: inventoryResult.value,
  });
}

export async function runSandboxRecover(
  ports: SandboxMaintenancePorts,
  input: SandboxRecoverInput,
): Promise<Result<SandboxRecoverWorkflowReport, SandboxMaintenanceError>> {
  const inspectResult = await ports.inspectWorkspace({
    targetPath: input.workspacePath,
    ...(input.tsconfigPath !== undefined ? { tsconfigPath: input.tsconfigPath } : {}),
  });
  if (!inspectResult.ok) {
    return err(mapWorkspaceMaintenanceError(inspectResult.error, input.workspacePath));
  }

  const recoverResult = await ports.sandboxManager.recoverStaleResources({
    workspacePath: input.workspacePath,
    dryRun: input.apply !== true,
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  if (!recoverResult.ok) {
    return err(mapSandboxMaintenanceError(recoverResult.error, input.workspacePath));
  }

  const sanitizedWarnings = recoverResult.value.warnings.map((w) =>
    sanitizeTextForEvidence(w, { workspaceRoot: input.workspacePath }),
  );
  return ok({
    schemaVersion: "1.0",
    workspace: inspectResult.value.descriptor,
    recovery: {
      ...recoverResult.value,
      warnings: sanitizedWarnings,
    },
  });
}
