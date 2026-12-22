import type {
  ApiScopeRequest,
  CaptureUnifiedPublicApiInput,
  ProjectUnitDescriptor,
} from "../../languages/contracts/public.js";
import type { AnalysisError, TypeDiagnosticsReport } from "../../modules/analysis/public.js";
import type {
  ExecutionAuthorization,
  GateProviderError,
} from "../../modules/verification/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import { selectTypecheckSource } from "../shared/typecheckSourceSelector.js";
import type {
  SelectedTypecheckSource,
  TypecheckEnginePreference,
} from "../shared/typecheckSourceSelector.js";
import type { ExecuteSafeRefactorPorts, SafeRefactorAnalysisSessionPort } from "./ports.js";
import type { SafeRefactorFailureDetail } from "./types.js";

export interface BaselineDiagnosticsInput {
  readonly targetPath: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
  readonly publicApiScope?: ApiScopeRequest;
  readonly executionAuthorization?: ExecutionAuthorization;
  readonly typecheckEngine?: TypecheckEnginePreference;
  readonly signal?: AbortSignal;
}

const DEFAULT_BASELINE_TYPECHECK_TIMEOUT_MS = 60_000;

const APPLICATION_MODE_BLOCK_NOTE =
  "An application-type project may enter a transaction only when policy allows it AND an already-passed alternative verification is bound: pass --alternative-verification project_tests (MCP: alternativeVerification: \"project_tests\") together with --allow-exec.";

async function collectExternalOrLocalBaselineDiagnostics(
  verificationProvider: NonNullable<ReturnType<NonNullable<ExecuteSafeRefactorPorts["getVerificationProvider"]>>>,
  selectedKind: "external_toolchain" | "local_tsc",
  input: BaselineDiagnosticsInput,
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

export async function captureBaselineDiagnostics(
  ports: ExecuteSafeRefactorPorts,
  session: SafeRefactorAnalysisSessionPort,
  input: BaselineDiagnosticsInput,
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

export function buildPublicApiCaptureInput(
  input: BaselineDiagnosticsInput,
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
export function buildRequiredScopeFailure(error: AnalysisError): SafeRefactorFailureDetail {
  const note = error.code === "PUBLIC_API_APPLICATION_MODE" ? ` ${APPLICATION_MODE_BLOCK_NOTE}` : "";
  return {
    code: error.code,
    message: `Public API protection scope unavailable while the Public API gate is required: ${error.message}${note}`,
  };
}
