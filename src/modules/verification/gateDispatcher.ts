import type {
  LanguageCapabilityMatrix,
  RuntimeToolchainAvailability,
} from "../../languages/contracts/public.js";
import type { ProjectRootPath } from "../../shared/languageId.js";
import type { ResolvePolicyOptions } from "./domain/capabilityPolicy.js";
import type {
  ExecutionAuthorization,
  VerificationGateId,
  VerificationGateReport,
  VerificationPolicy,
} from "./domain/verificationTypes.js";
import { buildSyntheticGateReport } from "./gateFallbacks.js";
import { runArchitectureFitnessGate } from "./gates/architectureFitnessGate.js";
import { runExternalChecksGate } from "./gates/externalChecksGate.js";
import { runProjectTestGate } from "./gates/projectTestGate.js";
import { runPublicApiGate } from "./gates/publicApiGate.js";
import { runTypeCheckGate } from "./gates/typeCheckGate.js";
import type {
  ArchitectureFitnessProviderPort,
  ExternalChecksProviderPort,
  ProcessRunnerPort,
  ProjectTestCommandResolverPort,
  ProjectTestProvenanceContext,
  PublicApiProviderPort,
  TypeDiagnosticsProviderPort,
} from "./ports.js";

export interface RunVerificationPipelineInput {
  readonly workspacePath: string;
  readonly projectRootPath?: ProjectRootPath;
  readonly policy?: VerificationPolicy;
  readonly capabilityMatrix?: LanguageCapabilityMatrix;
  readonly runtimeToolchainAvailability?: RuntimeToolchainAvailability;
  readonly policyResolutionOptions?: ResolvePolicyOptions;
  readonly authorization?: ExecutionAuthorization;
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  readonly typeDiagnosticsProvider?: TypeDiagnosticsProviderPort;
  readonly publicApiProvider?: PublicApiProviderPort;
  readonly architectureFitnessProvider?: ArchitectureFitnessProviderPort;
  readonly externalChecksProvider?: ExternalChecksProviderPort;
  readonly testCommandResolver?: ProjectTestCommandResolverPort;
  readonly processRunner?: ProcessRunnerPort;
  readonly testProvenanceContext?: ProjectTestProvenanceContext;
  readonly additionalLimitations?: readonly string[];
}

function missingProviderReport(
  gateId: VerificationGateId,
  reasonCode:
    | "DIAGNOSTICS_UNAVAILABLE"
    | "PUBLIC_API_UNAVAILABLE"
    | "ARCHITECTURE_FITNESS_UNAVAILABLE"
    | "TEST_RUNNER_UNAVAILABLE",
  providerLabel: string,
): VerificationGateReport {
  return buildSyntheticGateReport({
    gateId,
    status: "inconclusive",
    reasonCode,
    summary: `Gate '${gateId}' is enabled but no ${providerLabel} was provided.`,
    durationMs: 0,
  });
}

function extractProvenanceOptions(prov: ProjectTestProvenanceContext | undefined) {
  if (prov === undefined) return {};
  return {
    ...(prov.testTarget !== undefined ? { testTarget: prov.testTarget } : {}),
    ...(prov.passEnvKeys !== undefined ? { passEnvKeys: prov.passEnvKeys } : {}),
    ...(prov.candidateFingerprint !== undefined ? { candidateFingerprint: prov.candidateFingerprint } : {}),
    ...(prov.toolchainFingerprint !== undefined ? { toolchainFingerprint: prov.toolchainFingerprint } : {}),
    ...(prov.policyFingerprint !== undefined ? { policyFingerprint: prov.policyFingerprint } : {}),
    ...(prov.managedServiceOutcome !== undefined ? { managedServiceOutcome: prov.managedServiceOutcome } : {}),
    ...(prov.candidateDriftTracker !== undefined ? { candidateDriftTracker: prov.candidateDriftTracker } : {}),
  };
}

function dispatchProjectTestGate(
  policy: VerificationPolicy,
  input: RunVerificationPipelineInput,
): Promise<VerificationGateReport> | VerificationGateReport {
  if (input.testCommandResolver === undefined) {
    return missingProviderReport("project_tests", "TEST_RUNNER_UNAVAILABLE", "ProjectTestCommandResolverPort");
  }
  return runProjectTestGate({
    workspacePath: input.workspacePath,
    ...(input.projectRootPath !== undefined ? { projectRootPath: input.projectRootPath } : {}),
    testCommandResolver: input.testCommandResolver,
    policy: policy.projectTests,
    ...(input.authorization !== undefined ? { authorization: input.authorization } : {}),
    ...(input.envOverrides !== undefined ? { envOverrides: input.envOverrides } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
    ...(input.processRunner !== undefined ? { processRunner: input.processRunner } : {}),
    ...extractProvenanceOptions(input.testProvenanceContext),
  });
}

export async function executeSingleGate(
  gateId: VerificationGateId,
  policy: VerificationPolicy,
  input: RunVerificationPipelineInput,
): Promise<VerificationGateReport> {
  if (gateId === "typecheck") {
    return input.typeDiagnosticsProvider !== undefined
      ? runTypeCheckGate({ provider: input.typeDiagnosticsProvider, policy: policy.typecheck })
      : missingProviderReport(gateId, "DIAGNOSTICS_UNAVAILABLE", "TypeDiagnosticsProviderPort");
  }
  if (gateId === "public_api") {
    return input.publicApiProvider !== undefined
      ? runPublicApiGate({ provider: input.publicApiProvider, policy: policy.publicApi })
      : missingProviderReport(gateId, "PUBLIC_API_UNAVAILABLE", "PublicApiProviderPort");
  }
  if (gateId === "architecture_fitness") {
    return input.architectureFitnessProvider !== undefined
      ? runArchitectureFitnessGate({
          provider: input.architectureFitnessProvider,
          policy: policy.architectureFitness,
        })
      : missingProviderReport(
          gateId,
          "ARCHITECTURE_FITNESS_UNAVAILABLE",
          "ArchitectureFitnessProviderPort",
        );
  }
  if (gateId === "external_checks") {
    if (input.externalChecksProvider === undefined) {
      return buildSyntheticGateReport({
        gateId,
        status: "skipped",
        reasonCode: "TOOL_NOT_AVAILABLE",
        summary: "External checks skipped because no ExternalChecksProviderPort was configured.",
        durationMs: 0,
      });
    }
    return runExternalChecksGate({
      provider: input.externalChecksProvider,
      policy: policy.externalChecks,
    });
  }
  return dispatchProjectTestGate(policy, input);
}

export async function runGateSafely(
  gateId: VerificationGateId,
  policy: VerificationPolicy,
  input: RunVerificationPipelineInput,
): Promise<VerificationGateReport> {
  const startedAt = Date.now();
  try {
    return await executeSingleGate(gateId, policy, input);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown unexpected gate error.";
    return buildSyntheticGateReport({
      gateId,
      status: "inconclusive",
      reasonCode: "GATE_UNEXPECTED_ERROR",
      summary: `Gate '${gateId}' threw an unexpected error: ${message}`,
      durationMs: Date.now() - startedAt,
    });
  }
}
