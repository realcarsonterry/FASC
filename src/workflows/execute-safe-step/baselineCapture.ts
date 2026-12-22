import type {
  ApiScopeRequest,
  CaptureUnifiedPublicApiInput,
  ProjectUnitDescriptor,
} from "../../languages/contracts/public.js";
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
import type {
  ApprovalVerificationSummary,
  CleanupDiagnostic,
  HumanApprovalRequest,
} from "../evidence/index.js";
import { selectTypecheckSource } from "../shared/typecheckSourceSelector.js";
import type { SelectedTypecheckSource, TypecheckEnginePreference } from "../shared/typecheckSourceSelector.js";
import type { ApprovalTargetStep } from "./approvalVerifier.js";
import {
  evaluateSessionApprovals,
  extractDeleteApprovalFields,
} from "./sessionApprovalCheck.js";
import { prepareAndCollectBaselineExternalChecks } from "./externalChecksCollector.js";
import type { ExternalChecksBaselinePlan } from "./externalChecksCollector.js";
import type { ExecuteSafeRefactorPorts, SafeRefactorAnalysisSessionPort } from "./ports.js";
import type { SafeRefactorFailureDetail, UnknownApprovalRecord } from "./types.js";

const DEFAULT_BASELINE_TYPECHECK_TIMEOUT_MS = 60_000;

export interface BaselineEvidence {
  readonly diagnostics: Result<TypeDiagnosticsReport, GateProviderError>;
  readonly typecheckSource?: SelectedTypecheckSource;
  readonly publicApi: Result<PublicApiSnapshot, AnalysisError>;
  readonly architectureFitness: ArchitectureFitnessSnapshot;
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

async function collectExternalOrLocalBaselineDiagnostics(
  verificationProvider: NonNullable<ReturnType<NonNullable<ExecuteSafeRefactorPorts["getVerificationProvider"]>>>,
  selectedKind: "external_toolchain" | "local_tsc",
  input: MainWorkspaceInspectionInput,
): Promise<Result<TypeDiagnosticsReport, GateProviderError>> {
  if (selectedKind === "external_toolchain") {
    const availability = await verificationProvider.probeToolchain({
      projectRootAbs: input.targetPath,
      projectUnit: input.projectUnit,
    });
    if (!availability.typecheck.available) {
      return err({ code: "TOOL_NOT_AVAILABLE", message: availability.typecheck.detail });
    }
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

async function captureBaselineDiagnostics(
  ports: ExecuteSafeRefactorPorts,
  session: SafeRefactorAnalysisSessionPort,
  input: MainWorkspaceInspectionInput,
): Promise<{
  readonly diagnostics: Result<TypeDiagnosticsReport, GateProviderError>;
  readonly typecheckSource: SelectedTypecheckSource;
}> {
  const capabilityMatrix = ports.getLanguageCapabilities?.(input.projectUnit.language) ?? null;
  const verificationProvider = ports.getVerificationProvider?.(input.projectUnit.language) ?? null;
  const selectedSource = await selectTypecheckSource({
    capabilityMatrix,
    verificationProvider,
    projectRootAbs: input.targetPath,
    projectUnit: input.projectUnit,
    ...(input.typecheckEngine !== undefined ? { requestedEngine: input.typecheckEngine } : {}),
    ...(input.executionAuthorization !== undefined
      ? { authorization: input.executionAuthorization }
      : {}),
  });

  if (selectedSource.kind === "unauthorized_local") {
    return {
      typecheckSource: selectedSource,
      diagnostics: err({ code: "EXECUTION_AUTHORIZATION_REQUIRED", message: selectedSource.message }),
    };
  }
  if (selectedSource.kind === "local_unavailable") {
    return {
      typecheckSource: selectedSource,
      diagnostics: err({ code: "TOOL_NOT_AVAILABLE", message: selectedSource.message }),
    };
  }
  if (
    (selectedSource.kind === "external_toolchain" || selectedSource.kind === "local_tsc") &&
    verificationProvider !== null
  ) {
    return {
      typecheckSource: selectedSource,
      diagnostics: await collectExternalOrLocalBaselineDiagnostics(
        verificationProvider,
        selectedSource.kind,
        input,
      ),
    };
  }

  const builtin = await session.collectTypeDiagnostics();
  return {
    typecheckSource: selectedSource,
    diagnostics: builtin.ok
      ? ok(builtin.value)
      : err({ code: builtin.error.code, message: builtin.error.message }),
  };
}

const APPLICATION_MODE_BLOCK_NOTE =
  "An application-type project may enter a transaction only when policy allows it AND an already-passed alternative verification is bound; that binding is not available yet, so the transaction stays blocked.";

function buildPublicApiCaptureInput(
  input: MainWorkspaceInspectionInput,
): CaptureUnifiedPublicApiInput | undefined {
  if (input.publicApiEntryFiles === undefined && input.publicApiScope === undefined) {
    return undefined;
  }
  return {
    ...(input.publicApiEntryFiles !== undefined
      ? { entryFiles: input.publicApiEntryFiles }
      : {}),
    ...(input.publicApiScope !== undefined ? { scope: input.publicApiScope } : {}),
  };
}

/**
 * A required Public API gate may never be satisfied by an unresolved protection scope, so the
 * gap is surfaced at preflight instead of degrading into a later `inconclusive` gate.
 */
function buildRequiredScopeFailure(
  input: MainWorkspaceInspectionInput,
  error: AnalysisError,
): SafeRefactorFailureDetail {
  const note = error.code === "PUBLIC_API_APPLICATION_MODE" ? ` ${APPLICATION_MODE_BLOCK_NOTE}` : "";
  return {
    code: error.code,
    message: `Public API protection scope unavailable while the Public API gate is required: ${error.message}${note}`,
  };
}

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
      return { ok: false, blocked: true, failure: buildRequiredScopeFailure(input, publicApi.error) };
    }
    const fitnessResult = await session.captureArchitectureFitness();
    if (!fitnessResult.ok) {
      return {
        ok: false,
        blocked: false,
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
        typecheckSource,
        publicApi,
        architectureFitness: fitnessResult.value,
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
