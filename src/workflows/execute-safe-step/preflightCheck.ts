import type { ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import type { WorkspaceDescriptor } from "../../modules/workspace/public.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { ApprovalVerificationSummary, CleanupDiagnostic } from "../evidence/index.js";
import { resolveProjectUnit } from "../shared/projectUnitResolver.js";
import { inspectMainWorkspaceInSingleSession } from "./baselineCapture.js";
import type { BaselineEvidence } from "./baselineCapture.js";
import type {
  PreparedChangeExecution,
  PreparedChangeStep,
  RefactoringChangeAdapter,
} from "./changeAdapter.js";
import type { ExecuteSafeRefactorPorts } from "./ports.js";
import type { ExecuteSafeRefactorStepInput, SafeRefactorFailureDetail } from "./types.js";

export type PreflightResult =
  | {
      readonly ok: true;
      readonly workspace: WorkspaceDescriptor;
      readonly projectUnit: ProjectUnitDescriptor;
      readonly execution: PreparedChangeExecution;
      readonly approvals: readonly ApprovalVerificationSummary[];
      readonly limitations: readonly string[];
      readonly baseline: BaselineEvidence | null;
    }
  | {
      readonly ok: false;
      readonly failureKind: "blocked" | "failed";
      readonly workspace: WorkspaceDescriptor | null;
      readonly step: PreparedChangeStep | null;
      readonly approvals: readonly ApprovalVerificationSummary[];
      readonly limitations: readonly string[];
      readonly failure: SafeRefactorFailureDetail;
    };

function validateWorkspaceRevision(
  workspace: WorkspaceDescriptor,
  input: ExecuteSafeRefactorStepInput,
): SafeRefactorFailureDetail | null {
  if (
    input.expectedRevision !== undefined &&
    workspace.revision.value !== input.expectedRevision
  ) {
    return {
      code: "REVISION_MISMATCH",
      message: `Workspace revision '${workspace.revision.value}' does not match expected revision '${input.expectedRevision}'.`,
    };
  }
  if (input.dryRun === true) return null;
  if (workspace.revision.kind !== "git") {
    return {
      code: "GIT_REQUIRED_FOR_TRANSACTION",
      message:
        "Safe write transactions require a Git repository; use --dry-run to preview without Git.",
    };
  }
  if (workspace.revision.gitScope !== "repo-root") {
    return {
      code: "SUBDIRECTORY_WORKSPACE_UNSUPPORTED",
      message: "Safe write transactions require the target workspace to be the Git repository root.",
    };
  }
  if (workspace.revision.dirty) {
    return {
      code: "DIRTY_WORKSPACE",
      message:
        "Workspace has uncommitted changes; commit or clean changes before starting a refactor transaction.",
    };
  }
  return null;
}

async function inspectAndValidateWorkspace(
  ports: ExecuteSafeRefactorPorts,
  input: ExecuteSafeRefactorStepInput,
): Promise<
  | {
      readonly ok: true;
      readonly workspace: WorkspaceDescriptor;
      readonly projectUnit: ProjectUnitDescriptor;
    }
  | {
      readonly ok: false;
      readonly workspace: WorkspaceDescriptor | null;
      readonly failure: SafeRefactorFailureDetail;
    }
> {
  const inspectResult = await ports.inspectWorkspace(
    input.tsconfigPath !== undefined
      ? { targetPath: input.targetPath, tsconfigPath: input.tsconfigPath }
      : { targetPath: input.targetPath },
  );
  if (!inspectResult.ok) {
    return {
      ok: false,
      workspace: null,
      failure: { code: inspectResult.error.code, message: inspectResult.error.message },
    };
  }

  const workspace = inspectResult.value.descriptor;
  const projectResult = resolveProjectUnit(
    workspace.projects,
    {
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.tsconfigPath !== undefined ? { tsconfigPath: input.tsconfigPath } : {}),
    },
    { fallbackEmptyToTsconfigNotFound: ports.fallbackEmptyToTsconfigNotFound ?? true },
  );
  if (!projectResult.ok) {
    return {
      ok: false,
      workspace,
      failure: { code: projectResult.error.code, message: projectResult.error.message },
    };
  }

  const revisionFailure = validateWorkspaceRevision(workspace, input);
  if (revisionFailure !== null) {
    return { ok: false, workspace, failure: revisionFailure };
  }

  return { ok: true, workspace, projectUnit: projectResult.value };
}

function findSubmoduleBoundaryViolation(
  affectedFiles: readonly WorkspacePath[],
  submodulePaths: readonly WorkspacePath[],
): SafeRefactorFailureDetail | null {
  if (submodulePaths.length === 0) return null;
  const normalize =
    process.platform === "win32" ? (value: string) => value.toLowerCase() : (value: string) => value;

  for (const file of affectedFiles) {
    const normalizedFile = normalize(file);
    for (const submodulePath of submodulePaths) {
      const normalizedSub = normalize(submodulePath);
      if (normalizedFile === normalizedSub || normalizedFile.startsWith(`${normalizedSub}/`)) {
        return {
          code: "SUBMODULE_BOUNDARY_UNSUPPORTED",
          message: `Affected file '${file}' falls inside Git submodule '${submodulePath}'; cross-submodule refactoring is unsupported.`,
        };
      }
    }
  }
  return null;
}

function buildBlockedPreflight(
  workspace: WorkspaceDescriptor | null,
  step: PreparedChangeStep | null,
  failure: SafeRefactorFailureDetail,
): PreflightResult {
  return {
    ok: false,
    failureKind: "blocked",
    workspace,
    step,
    approvals: [],
    limitations: [],
    failure,
  };
}

export async function runPreflightCheck(
  ports: ExecuteSafeRefactorPorts,
  changeAdapter: RefactoringChangeAdapter,
  input: ExecuteSafeRefactorStepInput,
  cleanupDiagnostics: CleanupDiagnostic[],
): Promise<PreflightResult> {
  const validated = await inspectAndValidateWorkspace(ports, input);
  if (!validated.ok) {
    return buildBlockedPreflight(validated.workspace, null, validated.failure);
  }

  const prepared = await changeAdapter.prepare(input, validated.projectUnit);
  if (!prepared.ok) {
    return buildBlockedPreflight(validated.workspace, null, prepared.error);
  }

  const submoduleViolation = findSubmoduleBoundaryViolation(
    prepared.value.step.affectedFiles,
    validated.workspace.submodulePaths,
  );
  if (submoduleViolation !== null) {
    return buildBlockedPreflight(validated.workspace, prepared.value.step, submoduleViolation);
  }

  const inspection = await inspectMainWorkspaceInSingleSession(
    ports,
    {
      targetPath: input.targetPath,
      projectUnit: validated.projectUnit,
      step: prepared.value.step,
      approvals: input.approvals ?? [],
      dryRun: input.dryRun === true,
      ...(input.publicApiEntryFiles !== undefined
        ? { publicApiEntryFiles: input.publicApiEntryFiles }
        : {}),
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
    },
    cleanupDiagnostics,
  );
  if (!inspection.ok) {
    return {
      ok: false,
      failureKind: inspection.failureKind,
      workspace: validated.workspace,
      step: prepared.value.step,
      approvals: inspection.approvals,
      limitations: inspection.limitations,
      failure: inspection.failure,
    };
  }

  return {
    ok: true,
    workspace: validated.workspace,
    projectUnit: validated.projectUnit,
    execution: prepared.value,
    approvals: inspection.approvals,
    limitations: inspection.limitations,
    baseline: inspection.baseline,
  };
}
