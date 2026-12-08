import type { ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import type {
  AnalysisError,
  ArchitectureFitnessSnapshot,
  PublicApiSnapshot,
  TypeDiagnosticsReport,
} from "../../modules/analysis/public.js";
import type {
  ExecutionAuthorization,
  GateProviderError,
} from "../../modules/verification/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { ApprovalVerificationSummary, CleanupDiagnostic } from "../evidence/index.js";
import { verifyBlockingUnknownApprovals } from "./approvalVerifier.js";
import type { ApprovalTargetStep } from "./approvalVerifier.js";
import { prepareAndCollectBaselineExternalChecks } from "./externalChecksCollector.js";
import type { ExternalChecksBaselinePlan } from "./externalChecksCollector.js";
import type { ExecuteSafeRefactorPorts, SafeRefactorAnalysisSessionPort } from "./ports.js";
import type { SafeRefactorFailureDetail, UnknownApprovalRecord } from "./types.js";

const DEFAULT_BASELINE_TYPECHECK_TIMEOUT_MS = 60_000;

export interface BaselineEvidence {
  readonly diagnostics: Result<TypeDiagnosticsReport, GateProviderError>;
  readonly publicApi: Result<PublicApiSnapshot, AnalysisError>;
  readonly architectureFitness: ArchitectureFitnessSnapshot;
  readonly externalChecks?: ExternalChecksBaselinePlan;
}

export interface MainWorkspaceInspectionInput {
  readonly targetPath: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly step: ApprovalTargetStep;
  readonly approvals: readonly UnknownApprovalRecord[];
  readonly dryRun: boolean;
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
  readonly executionAuthorization?: ExecutionAuthorization;
  readonly signal?: AbortSignal;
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

async function captureBaselineDiagnostics(
  ports: ExecuteSafeRefactorPorts,
  session: SafeRefactorAnalysisSessionPort,
  input: MainWorkspaceInspectionInput,
): Promise<Result<TypeDiagnosticsReport, GateProviderError>> {
  const capabilityMatrix = ports.getLanguageCapabilities?.(input.projectUnit.language) ?? null;
  const verificationProvider = ports.getVerificationProvider?.(input.projectUnit.language) ?? null;

  if (
    capabilityMatrix?.typecheckSource === "external_toolchain" &&
    verificationProvider !== null
  ) {
    const availability = await verificationProvider.probeToolchain({
      projectRootAbs: input.targetPath,
      projectUnit: input.projectUnit,
    });
    if (!availability.typecheck.available) {
      return err({ code: "TOOL_NOT_AVAILABLE", message: availability.typecheck.detail });
    }
    const external = await verificationProvider.collectTypeDiagnostics({
      workspaceRootAbs: input.targetPath,
      projectRootAbs: input.targetPath,
      projectUnit: input.projectUnit,
      timeoutMs: DEFAULT_BASELINE_TYPECHECK_TIMEOUT_MS,
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
    });
    return external.ok
      ? ok(external.value)
      : err({ code: external.error.code, message: external.error.message });
  }

  const builtin = await session.collectTypeDiagnostics();
  return builtin.ok
    ? ok(builtin.value)
    : err({ code: builtin.error.code, message: builtin.error.message });
}

async function captureBaselineFromSession(
  ports: ExecuteSafeRefactorPorts,
  session: SafeRefactorAnalysisSessionPort,
  input: MainWorkspaceInspectionInput,
): Promise<
  | { readonly ok: true; readonly baseline: BaselineEvidence }
  | { readonly ok: false; readonly failure: SafeRefactorFailureDetail }
> {
  try {
    const diagnostics = await captureBaselineDiagnostics(ports, session, input);
    const publicApi =
      input.publicApiEntryFiles !== undefined
        ? await session.capturePublicApi({ entryFiles: input.publicApiEntryFiles })
        : await session.capturePublicApi();
    const fitnessResult = await session.captureArchitectureFitness();
    if (!fitnessResult.ok) {
      return {
        ok: false,
        failure: { code: fitnessResult.error.code, message: fitnessResult.error.message },
      };
    }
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
        publicApi,
        architectureFitness: fitnessResult.value,
        externalChecks,
      },
    };
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Unexpected main workspace baseline capture error.";
    return { ok: false, failure: { code: "UNEXPECTED_EXECUTION_ERROR", message } };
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
  const unknownResult = await session.scanUnknowns();
  if (!unknownResult.ok) {
    return {
      ok: false,
      failureKind: "failed",
      approvals: [],
      limitations: [],
      failure: { code: unknownResult.error.code, message: unknownResult.error.message },
    };
  }
  const unknownReport = unknownResult.value;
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
  const baselineResult = await captureBaselineFromSession(ports, session, input);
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
