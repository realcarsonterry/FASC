import type {
  AnalysisError,
  ArchitectureFitnessSnapshot,
  PublicApiSnapshot,
  TypeDiagnosticsReport,
} from "../../modules/analysis/public.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { ApprovalVerificationSummary, CleanupDiagnostic } from "../evidence/index.js";
import { verifyBlockingUnknownApprovals } from "./approvalVerifier.js";
import type { ApprovalTargetStep } from "./approvalVerifier.js";
import type { ExecuteSafeRefactorPorts, SafeRefactorAnalysisSessionPort } from "./ports.js";
import type { SafeRefactorFailureDetail, UnknownApprovalRecord } from "./types.js";

export interface BaselineEvidence {
  readonly diagnostics: TypeDiagnosticsReport;
  readonly publicApi: Result<PublicApiSnapshot, AnalysisError>;
  readonly architectureFitness: ArchitectureFitnessSnapshot;
}

export interface MainWorkspaceInspectionInput {
  readonly targetPath: string;
  readonly tsconfigPath: WorkspacePath;
  readonly step: ApprovalTargetStep;
  readonly approvals: readonly UnknownApprovalRecord[];
  readonly dryRun: boolean;
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
}

export type MainWorkspaceInspectionResult =
  | {
      readonly ok: true;
      readonly approvals: readonly ApprovalVerificationSummary[];
      readonly limitations: readonly string[];
      readonly baseline: BaselineEvidence | null;
    }
  | {
      readonly ok: false;
      readonly failureKind: "blocked" | "failed";
      readonly approvals: readonly ApprovalVerificationSummary[];
      readonly limitations: readonly string[];
      readonly failure: SafeRefactorFailureDetail;
    };

function captureBaselineFromSession(
  session: SafeRefactorAnalysisSessionPort,
  publicApiEntryFiles: readonly WorkspacePath[] | undefined,
): { readonly ok: true; readonly baseline: BaselineEvidence } | { readonly ok: false; readonly failure: SafeRefactorFailureDetail } {
  try {
    const diagnostics = session.collectTypeDiagnostics();
    const publicApi =
      publicApiEntryFiles !== undefined
        ? session.capturePublicApi({ entryFiles: publicApiEntryFiles })
        : session.capturePublicApi();
    const architectureFitness = session.captureArchitectureFitness();
    return { ok: true, baseline: { diagnostics, publicApi, architectureFitness } };
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Unexpected main workspace baseline capture error.";
    return {
      ok: false,
      failure: { code: "UNEXPECTED_EXECUTION_ERROR", message },
    };
  }
}

function disposeMainSessionSafely(
  session: SafeRefactorAnalysisSessionPort,
  cleanupDiagnostics: CleanupDiagnostic[],
): void {
  try {
    session.dispose();
  } catch (disposeError: unknown) {
    const detail =
      disposeError instanceof Error ? disposeError.message : "Unknown baseline dispose error.";
    cleanupDiagnostics.push({
      stage: "baseline_session_dispose",
      severity: "warning",
      message: `Main workspace analysis session dispose failed: ${detail}`,
    });
  }
}

export function inspectMainWorkspaceInSingleSession(
  ports: ExecuteSafeRefactorPorts,
  input: MainWorkspaceInspectionInput,
  cleanupDiagnostics: CleanupDiagnostic[],
): MainWorkspaceInspectionResult {
  const opened = ports.openAnalysisSession({
    targetPath: input.targetPath,
    tsconfigPath: input.tsconfigPath,
  });
  if (!opened.ok) {
    return {
      ok: false,
      failureKind: "blocked",
      approvals: [],
      limitations: [],
      failure: { code: opened.error.code, message: opened.error.message },
    };
  }

  const session = opened.value;
  try {
    const unknownReport = session.scanUnknowns();
    const approvalCheck = verifyBlockingUnknownApprovals({
      step: input.step,
      unknowns: unknownReport.items,
      approvals: input.approvals,
    });
    if (!approvalCheck.approved && approvalCheck.failure !== null) {
      return {
        ok: false,
        failureKind: "blocked",
        approvals: approvalCheck.evaluations,
        limitations: unknownReport.limitations,
        failure: approvalCheck.failure,
      };
    }

    if (input.dryRun) {
      return {
        ok: true,
        approvals: approvalCheck.evaluations,
        limitations: unknownReport.limitations,
        baseline: null,
      };
    }

    const baselineResult = captureBaselineFromSession(session, input.publicApiEntryFiles);
    if (!baselineResult.ok) {
      return {
        ok: false,
        failureKind: "failed",
        approvals: approvalCheck.evaluations,
        limitations: unknownReport.limitations,
        failure: baselineResult.failure,
      };
    }

    return {
      ok: true,
      approvals: approvalCheck.evaluations,
      limitations: unknownReport.limitations,
      baseline: baselineResult.baseline,
    };
  } finally {
    disposeMainSessionSafely(session, cleanupDiagnostics);
  }
}
