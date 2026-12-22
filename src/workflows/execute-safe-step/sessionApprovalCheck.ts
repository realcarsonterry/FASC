import type {
  ApiScopeRequest,
  ProjectUnitDescriptor,
} from "../../languages/contracts/public.js";
import { assessFileDeletionRisks } from "../../modules/analysis/public.js";
import type { AnalysisError, ResidualUnknown } from "../../modules/analysis/public.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import { verifyBlockingUnknownApprovals } from "./approvalVerifier.js";
import type { ApprovalTargetStep, ApprovalVerificationResult } from "./approvalVerifier.js";
import type { SafeRefactorAnalysisSessionPort } from "./ports.js";
import type { UnknownApprovalRecord } from "./types.js";

export interface SessionApprovalEvaluationInput {
  readonly session: SafeRefactorAnalysisSessionPort;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly workspaceRevision?: string;
  readonly step: ApprovalTargetStep;
  readonly approvals: readonly UnknownApprovalRecord[];
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
  readonly publicApiScope?: ApiScopeRequest;
}

export type SessionApprovalEvaluationOutcome =
  | {
      readonly ok: true;
      readonly approvalCheck: ApprovalVerificationResult;
      readonly limitations: readonly string[];
    }
  | {
      readonly ok: false;
      readonly error: AnalysisError;
    };

function collectKnownEntryFiles(input: SessionApprovalEvaluationInput): readonly WorkspacePath[] {
  if (input.publicApiEntryFiles !== undefined && input.publicApiEntryFiles.length > 0) {
    return input.publicApiEntryFiles;
  }
  if (input.publicApiScope?.mode === "explicit-entries") {
    return input.publicApiScope.entries;
  }
  return [];
}

async function computeDeletionRiskProfiles(
  input: SessionApprovalEvaluationInput,
  unknowns: readonly ResidualUnknown[],
) {
  const deletedFiles = input.step.deletedFiles ?? [];
  if (deletedFiles.length === 0) {
    return [];
  }
  const graphResult =
    input.session.analyzeDependencyGraph !== undefined
      ? await input.session.analyzeDependencyGraph()
      : null;
  const dependencyGraph = graphResult !== null && graphResult.ok ? graphResult.value : null;
  const knownEntryFiles = collectKnownEntryFiles(input);
  return assessFileDeletionRisks({
    targetFiles: deletedFiles,
    dependencyGraph,
    unknowns,
    projectRootPath: input.projectUnit.rootPath,
    ...(knownEntryFiles.length > 0 ? { knownEntryFiles } : {}),
    ...(input.projectUnit.configFiles.length > 0
      ? { configFiles: input.projectUnit.configFiles }
      : {}),
  });
}

export function extractDeleteApprovalFields(approvalCheck: ApprovalVerificationResult): {
  readonly approvedDeleteFingerprints?: Readonly<Record<WorkspacePath, string>>;
  readonly requiredDeleteApprovalPaths?: readonly WorkspacePath[];
} {
  return {
    ...(approvalCheck.approvedDeleteFingerprints !== undefined
      ? { approvedDeleteFingerprints: approvalCheck.approvedDeleteFingerprints }
      : {}),
    ...(approvalCheck.requiredDeleteApprovalPaths !== undefined
      ? { requiredDeleteApprovalPaths: approvalCheck.requiredDeleteApprovalPaths }
      : {}),
  };
}

export async function evaluateSessionApprovals(
  input: SessionApprovalEvaluationInput,
): Promise<SessionApprovalEvaluationOutcome> {
  const unknownResult = await input.session.scanUnknowns();
  if (!unknownResult.ok) {
    return { ok: false, error: unknownResult.error };
  }
  const unknownReport = unknownResult.value;
  const deletionRiskProfiles = await computeDeletionRiskProfiles(input, unknownReport.items);
  const approvalCheck = verifyBlockingUnknownApprovals({
    step: input.step,
    unknowns: unknownReport.items,
    approvals: input.approvals,
    projectId: input.projectUnit.projectId,
    ...(input.workspaceRevision !== undefined ? { revision: input.workspaceRevision } : {}),
    ...(deletionRiskProfiles.length > 0 ? { deletionRiskProfiles } : {}),
  });
  return {
    ok: true,
    approvalCheck,
    limitations: unknownReport.limitations,
  };
}
