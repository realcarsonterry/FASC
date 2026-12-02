import type { UnknownScanReport } from "../../modules/analysis/public.js";
import type { PublicExportRenamePolicy, TransformPlan } from "../../modules/refactoring/public.js";
import { DEFAULT_REFACTOR_VERIFICATION_POLICY } from "../../modules/verification/public.js";
import type { WorkspaceDescriptor } from "../../modules/workspace/public.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type {
  ApprovalVerificationSummary,
  CleanupDiagnostic,
} from "../evidence/index.js";
import { verifyBlockingUnknownApprovals } from "./approvalVerifier.js";
import type { ExecuteSafeRefactorPorts } from "./ports.js";
import type {
  ExecuteSafeRefactorStepInput,
  SafeRefactorFailureDetail,
} from "./types.js";

export type PreflightResult =
  | {
      readonly ok: true;
      readonly workspace: WorkspaceDescriptor;
      readonly tsconfigPath: WorkspacePath;
      readonly plan: TransformPlan;
      readonly approvals: readonly ApprovalVerificationSummary[];
      readonly limitations: readonly string[];
    }
  | {
      readonly ok: false;
      readonly workspace: WorkspaceDescriptor | null;
      readonly plan: TransformPlan | null;
      readonly approvals: readonly ApprovalVerificationSummary[];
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

  if (input.dryRun === true) {
    return null;
  }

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
      message:
        "Safe write transactions require the target workspace to be the Git repository root.",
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
      readonly tsconfigPath: WorkspacePath;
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
  if (workspace.tsconfigPath === null) {
    return {
      ok: false,
      workspace,
      failure: {
        code: "TSCONFIG_NOT_FOUND",
        message: "Cannot execute safe refactor without a readable tsconfig file.",
      },
    };
  }

  const revisionFailure = validateWorkspaceRevision(workspace, input);
  if (revisionFailure !== null) {
    return { ok: false, workspace, failure: revisionFailure };
  }

  return { ok: true, workspace, tsconfigPath: workspace.tsconfigPath };
}

function scanUnknownsInFreshSession(
  ports: ExecuteSafeRefactorPorts,
  targetPath: string,
  tsconfigPath: WorkspacePath,
  cleanupDiagnostics: CleanupDiagnostic[],
):
  | { readonly ok: true; readonly report: UnknownScanReport }
  | { readonly ok: false; readonly failure: SafeRefactorFailureDetail } {
  const opened = ports.openAnalysisSession({ targetPath, tsconfigPath });
  if (!opened.ok) {
    return {
      ok: false,
      failure: { code: opened.error.code, message: opened.error.message },
    };
  }

  const session = opened.value;
  try {
    return { ok: true, report: session.scanUnknowns() };
  } finally {
    try {
      session.dispose();
    } catch (disposeError: unknown) {
      const detail =
        disposeError instanceof Error ? disposeError.message : "Unknown session dispose failure.";
      cleanupDiagnostics.push({
        stage: "baseline_session_dispose",
        severity: "warning",
        message: `Preflight analysis session dispose failed: ${detail}`,
      });
    }
  }
}

function resolveRenamePublicExportPolicy(
  input: ExecuteSafeRefactorStepInput,
  requestedPolicy: PublicExportRenamePolicy | undefined,
): PublicExportRenamePolicy {
  const verificationPolicy = input.verificationPolicy ?? DEFAULT_REFACTOR_VERIFICATION_POLICY;
  const publicApiGateActive =
    verificationPolicy.gates.public_api.enabled && verificationPolicy.gates.public_api.required;
  if (!publicApiGateActive) {
    return "block";
  }
  return requestedPolicy ?? "defer_to_gate";
}

function planTransformForPreflight(
  ports: ExecuteSafeRefactorPorts,
  input: ExecuteSafeRefactorStepInput,
  tsconfigPath: WorkspacePath,
) {
  if (input.transform.kind === "moveSymbol") {
    return ports.planMoveSymbol({
      workspaceRoot: input.targetPath,
      tsconfigPath,
      symbolId: input.transform.symbolId,
      targetPath: input.transform.targetFile,
      ...(input.transform.preserveReExport !== undefined
        ? { preserveReExport: input.transform.preserveReExport }
        : {}),
    });
  }

  return ports.planRenameSymbol({
    workspaceRoot: input.targetPath,
    tsconfigPath,
    symbolId: input.transform.symbolId,
    newName: input.transform.newName,
    publicExportPolicy: resolveRenamePublicExportPolicy(input, input.transform.publicExportPolicy),
    ...(input.publicApiEntryFiles !== undefined
      ? { publicApiEntryFiles: input.publicApiEntryFiles }
      : {}),
  });
}

export async function runPreflightCheck(
  ports: ExecuteSafeRefactorPorts,
  input: ExecuteSafeRefactorStepInput,
  cleanupDiagnostics: CleanupDiagnostic[],
): Promise<PreflightResult> {
  const validated = await inspectAndValidateWorkspace(ports, input);
  if (!validated.ok) {
    return {
      ok: false,
      workspace: validated.workspace,
      plan: null,
      approvals: [],
      failure: validated.failure,
    };
  }

  const planResult = planTransformForPreflight(ports, input, validated.tsconfigPath);
  if (!planResult.ok) {
    return {
      ok: false,
      workspace: validated.workspace,
      plan: null,
      approvals: [],
      failure: { code: planResult.error.code, message: planResult.error.message },
    };
  }

  const unknownScan = scanUnknownsInFreshSession(
    ports,
    input.targetPath,
    validated.tsconfigPath,
    cleanupDiagnostics,
  );
  if (!unknownScan.ok) {
    return {
      ok: false,
      workspace: validated.workspace,
      plan: planResult.value,
      approvals: [],
      failure: unknownScan.failure,
    };
  }

  const approvalCheck = verifyBlockingUnknownApprovals({
    plan: planResult.value,
    unknowns: unknownScan.report.items,
    approvals: input.approvals ?? [],
  });
  if (!approvalCheck.approved && approvalCheck.failure !== null) {
    return {
      ok: false,
      workspace: validated.workspace,
      plan: planResult.value,
      approvals: approvalCheck.evaluations,
      failure: approvalCheck.failure,
    };
  }

  return {
    ok: true,
    workspace: validated.workspace,
    tsconfigPath: validated.tsconfigPath,
    plan: planResult.value,
    approvals: approvalCheck.evaluations,
    limitations: unknownScan.report.limitations,
  };
}
