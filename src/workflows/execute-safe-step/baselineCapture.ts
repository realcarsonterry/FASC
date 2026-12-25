import type {
  ApiScopeRequest,
  ProjectUnitDescriptor,
} from "../../languages/contracts/public.js";
import type {
  AnalysisError,
  PublicApiSnapshot,
  TypeDiagnosticsReport,
} from "../../modules/analysis/public.js";
import type {
  ExecutionAuthorization,
  GateProviderError,
  StructuralGoalRequest,
  VerificationArchitectureFitnessSnapshot,
} from "../../modules/verification/public.js";
import { enrichFitnessWithSymbolMetrics } from "./symbolMetricsCapture.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type {
  ApprovalVerificationSummary,
  CleanupDiagnostic,
  HumanApprovalRequest,
} from "../evidence/index.js";
import type {
  SelectedTypecheckSource,
  TypecheckEnginePreference,
} from "../shared/typecheckSourceSelector.js";
import type { ApprovalTargetStep } from "./approvalVerifier.js";
import {
  buildPublicApiCaptureInput,
  buildRequiredScopeFailure,
  captureBaselineDiagnostics,
} from "./baselineDiagnosticsCapture.js";
import { prepareAndCollectBaselineExternalChecks } from "./externalChecksCollector.js";
import type { ExternalChecksBaselinePlan } from "./externalChecksCollector.js";
import type { ExecuteSafeRefactorPorts, SafeRefactorAnalysisSessionPort } from "./ports.js";
import {
  evaluateSessionApprovals,
  extractDeleteApprovalFields,
} from "./sessionApprovalCheck.js";
import type { SafeRefactorFailureDetail, UnknownApprovalRecord } from "./types.js";

export interface BaselineEvidence {
  readonly diagnostics: Result<TypeDiagnosticsReport, GateProviderError>;
  readonly typecheckSource?: SelectedTypecheckSource;
  readonly publicApi: Result<PublicApiSnapshot, AnalysisError>;
  readonly architectureFitness: VerificationArchitectureFitnessSnapshot;
  readonly externalChecks?: ExternalChecksBaselinePlan;
}

export interface MainWorkspaceInspectionInput {
  readonly targetPath: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly workspaceRevision?: string;
  readonly step: ApprovalTargetStep;
  readonly approvals: readonly UnknownApprovalRecord[];
  readonly dryRun: boolean;
  /** `true` when the effective policy requires the Public API gate to pass. */
  readonly publicApiRequired: boolean;
  readonly allowApplicationAlternativeVerification?: boolean;
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
  readonly publicApiScope?: ApiScopeRequest;
  readonly executionAuthorization?: ExecutionAuthorization;
  readonly typecheckEngine?: TypecheckEnginePreference;
  readonly structuralGoal?: StructuralGoalRequest;
  readonly signal?: AbortSignal;
}

export type MainWorkspaceInspectionResult =
  | {
      readonly ok: true;
      readonly approvals: readonly ApprovalVerificationSummary[];
      readonly approvedDeleteFingerprints?: Readonly<Record<WorkspacePath, string>>;
      readonly requiredDeleteApprovalPaths?: readonly WorkspacePath[];
      readonly limitations: readonly string[];
      readonly baseline: BaselineEvidence | null;
    }
  | {
      readonly ok: false;
      readonly failureKind: "blocked" | "failed";
      readonly approvals: readonly ApprovalVerificationSummary[];
      readonly approvalRequest?: HumanApprovalRequest;
      readonly limitations: readonly string[];
      readonly failure: SafeRefactorFailureDetail;
    };

async function captureBaselineFromSession(
  ports: ExecuteSafeRefactorPorts,
  session: SafeRefactorAnalysisSessionPort,
  input: MainWorkspaceInspectionInput,
): Promise<
  | { readonly ok: true; readonly baseline: BaselineEvidence }
  | { readonly ok: false; readonly blocked: boolean; readonly failure: SafeRefactorFailureDetail }
> {
  try {
    const { diagnostics, typecheckSource } = await captureBaselineDiagnostics(ports, session, input);
    const captureInput = buildPublicApiCaptureInput(input);
    const publicApi =
      captureInput !== undefined
        ? await session.capturePublicApi(captureInput)
        : await session.capturePublicApi();
    const allowAppSkip =
      !publicApi.ok &&
      publicApi.error.code === "PUBLIC_API_APPLICATION_MODE" &&
      input.allowApplicationAlternativeVerification === true;
    if (input.publicApiRequired && !publicApi.ok && !allowAppSkip) {
      return { ok: false, blocked: true, failure: buildRequiredScopeFailure(publicApi.error) };
    }
    const fitnessResult = await session.captureArchitectureFitness();
    if (!fitnessResult.ok) {
      return {
        ok: false,
        blocked: false,
        failure: { code: fitnessResult.error.code, message: fitnessResult.error.message },
      };
    }
    const enrichedFitness = await enrichFitnessWithSymbolMetrics({
      session,
      snapshot: fitnessResult.value,
      structuralGoal: input.structuralGoal,
      affectedFiles: input.step.affectedFiles,
    });
    const providers = ports.getExternalCheckProviders?.(input.projectUnit.language) ?? [];
    const externalChecks = await prepareAndCollectBaselineExternalChecks({
      providers,
      workspaceRootAbs: input.targetPath,
      projectUnit: input.projectUnit,
      touchedFiles: input.step.affectedFiles,
      ...(input.executionAuthorization !== undefined
        ? { authorization: input.executionAuthorization }
        : {}),
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
    });
    return {
      ok: true,
      baseline: {
        diagnostics,
        typecheckSource,
        publicApi,
        architectureFitness: enrichedFitness,
        externalChecks,
      },
    };
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Unexpected main workspace baseline capture error.";
    return {
      ok: false,
      blocked: false,
      failure: { code: "UNEXPECTED_EXECUTION_ERROR", message },
    };
  }
}

async function disposeMainSessionSafely(
  session: SafeRefactorAnalysisSessionPort,
  cleanupDiagnostics: CleanupDiagnostic[],
): Promise<void> {
  try {
    await session.dispose();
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

async function runSessionInspection(
  ports: ExecuteSafeRefactorPorts,
  session: SafeRefactorAnalysisSessionPort,
  input: MainWorkspaceInspectionInput,
): Promise<MainWorkspaceInspectionResult> {
  const evaluated = await evaluateSessionApprovals({
    session,
    projectUnit: input.projectUnit,
    step: input.step,
    approvals: input.approvals,
    ...(input.workspaceRevision !== undefined ? { workspaceRevision: input.workspaceRevision } : {}),
    ...(input.publicApiEntryFiles !== undefined
      ? { publicApiEntryFiles: input.publicApiEntryFiles }
      : {}),
    ...(input.publicApiScope !== undefined ? { publicApiScope: input.publicApiScope } : {}),
  });
  if (!evaluated.ok) {
    return {
      ok: false,
      failureKind: "failed",
      approvals: [],
      limitations: [],
      failure: { code: evaluated.error.code, message: evaluated.error.message },
    };
  }
  const { approvalCheck, limitations } = evaluated;
  if (!approvalCheck.approved && approvalCheck.failure !== null) {
    return {
      ok: false,
      failureKind: "blocked",
      approvals: approvalCheck.evaluations,
      ...(approvalCheck.approvalRequest !== undefined
        ? { approvalRequest: approvalCheck.approvalRequest }
        : {}),
      limitations,
      failure: approvalCheck.failure,
    };
  }
  const deleteApprovalFields = extractDeleteApprovalFields(approvalCheck);
  if (input.dryRun) {
    return {
      ok: true,
      approvals: approvalCheck.evaluations,
      ...deleteApprovalFields,
      limitations,
      baseline: null,
    };
  }
  const baselineResult = await captureBaselineFromSession(ports, session, input);
  if (!baselineResult.ok) {
    return {
      ok: false,
      failureKind: baselineResult.blocked ? "blocked" : "failed",
      approvals: approvalCheck.evaluations,
      limitations,
      failure: baselineResult.failure,
    };
  }
  return {
    ok: true,
    approvals: approvalCheck.evaluations,
    ...deleteApprovalFields,
    limitations,
    baseline: baselineResult.baseline,
  };
}

export async function inspectMainWorkspaceInSingleSession(
  ports: ExecuteSafeRefactorPorts,
  input: MainWorkspaceInspectionInput,
  cleanupDiagnostics: CleanupDiagnostic[],
): Promise<MainWorkspaceInspectionResult> {
  const opened = await ports.openAnalysisSession({
    targetPath: input.targetPath,
    projectUnit: input.projectUnit,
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

  try {
    return await runSessionInspection(ports, opened.value, input);
  } finally {
    await disposeMainSessionSafely(opened.value, cleanupDiagnostics);
  }
}
