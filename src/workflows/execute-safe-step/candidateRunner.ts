import type {
  LanguageCapabilityMatrix,
  ProjectUnitDescriptor,
  RuntimeToolchainAvailability,
  VerificationProviderPort,
  WorktreeDependencyContextSummary,
} from "../../languages/contracts/public.js";
import { DEFAULT_REFACTOR_VERIFICATION_POLICY } from "../../modules/verification/public.js";
import type {
  ArchitectureFitnessProviderPort,
  ExecutionAuthorization as VerificationExecutionAuthorization,
  ProjectTestCommandResolverPort,
  PublicApiProviderPort,
  TypeDiagnosticsProviderPort,
  VerificationPolicy,
  VerificationReport,
} from "../../modules/verification/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { CleanupDiagnostic, EvidenceReceiptSummary } from "../evidence/index.js";
import type { BaselineEvidence } from "./baselineCapture.js";
import type { PreparedChangeExecution, SafeRefactorReceiptPayload } from "./changeAdapter.js";
import type {
  ExecuteSafeRefactorPorts,
  SafeRefactorAnalysisSessionPort,
  SafeRefactorTransactionPort,
} from "./ports.js";
import type { SafeRefactorFailureDetail } from "./types.js";

export const DEFAULT_DEPENDENCY_INSTALL_TIMEOUT_MS = 120_000;
const DEFAULT_INSTALL_MAX_OUTPUT_BYTES = 256 * 1024;
const DEFAULT_CANDIDATE_TYPECHECK_TIMEOUT_MS = 60_000;

export interface RunCandidateInput {
  readonly transaction: SafeRefactorTransactionPort;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly execution: PreparedChangeExecution;
  readonly baseline: BaselineEvidence;
  readonly languageDependencyContext?: WorktreeDependencyContextSummary;
  readonly requireFullToolchain?: boolean;
  readonly policy?: VerificationPolicy;
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
  readonly executionAuthorization?: VerificationExecutionAuthorization;
  readonly dependencyInstallTimeoutMs?: number;
  readonly signal?: AbortSignal;
}

export type CandidateExecutionResult =
  | {
      readonly ok: true;
      readonly rawReceipt: SafeRefactorReceiptPayload;
      readonly evidenceReceipt: EvidenceReceiptSummary;
      readonly gateReport: VerificationReport;
    }
  | {
      readonly ok: false;
      readonly rawReceipt: SafeRefactorReceiptPayload | null;
      readonly evidenceReceipt: EvidenceReceiptSummary | null;
      readonly failure: SafeRefactorFailureDetail;
    };

async function runWorktreeDependencyInstall(
  ports: ExecuteSafeRefactorPorts,
  input: RunCandidateInput,
): Promise<Result<void, SafeRefactorFailureDetail>> {
  const { installCommand, envOverrides } = input.transaction.dependencyContext;
  if (installCommand === null) return ok(undefined);
  if (ports.processRunner === undefined) {
    return err({
      code: "WORKTREE_DEPENDENCY_INSTALL_FAILED",
      message:
        "Cannot execute 'explicit-install': no controlled process runner is configured for this workflow.",
    });
  }

  const runResult = await ports.processRunner.run({
    command: installCommand.command,
    args: installCommand.args,
    cwd: input.transaction.worktreePath,
    timeoutMs: input.dependencyInstallTimeoutMs ?? DEFAULT_DEPENDENCY_INSTALL_TIMEOUT_MS,
    maxStdoutBytes: DEFAULT_INSTALL_MAX_OUTPUT_BYTES,
    maxStderrBytes: DEFAULT_INSTALL_MAX_OUTPUT_BYTES,
    envOverrides: { CI: "true", NO_COLOR: "1", ...envOverrides },
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });

  if (!runResult.ok) {
    return err({
      code: "WORKTREE_DEPENDENCY_INSTALL_FAILED",
      message: `Worktree dependency install failed [${runResult.error.code}]: ${runResult.error.message}`,
    });
  }

  const output = runResult.value;
  if (output.timedOut) {
    return err({
      code: "WORKTREE_DEPENDENCY_INSTALL_FAILED",
      message: `Worktree dependency install timed out after ${String(output.durationMs)}ms.`,
    });
  }
  if (output.aborted) {
    return err({
      code: "WORKTREE_DEPENDENCY_INSTALL_FAILED",
      message: `Worktree dependency install was aborted after ${String(output.durationMs)}ms.`,
    });
  }
  if (output.exitCode !== 0) {
    const firstLine = (output.stderr.trim() || output.stdout.trim()).split(/\r?\n/)[0]?.slice(0, 200) ?? "";
    const detail = firstLine.length > 0 ? `: ${firstLine}` : "";
    return err({
      code: "WORKTREE_DEPENDENCY_INSTALL_FAILED",
      message: `Worktree dependency install exited with code ${String(output.exitCode ?? "null")}${detail}`,
    });
  }
  return ok(undefined);
}

function buildEffectiveVerificationPolicy(
  ports: ExecuteSafeRefactorPorts,
  input: RunCandidateInput,
): VerificationPolicy {
  const basePolicy =
    input.execution.step.verificationPolicyOverride ??
    input.policy ??
    DEFAULT_REFACTOR_VERIFICATION_POLICY;
  const fitnessContext = input.execution.step.fitnessContext;
  const syntaxSupport = ports.getSyntaxSupport?.(input.projectUnit.language) ?? ports.syntaxSupport;
  const isTestFilePath =
    basePolicy.architectureFitness.isTestFilePath ??
    (syntaxSupport !== undefined
      ? (filePath: WorkspacePath) =>
          syntaxSupport.isTestFilePath(filePath, input.projectUnit.rootPath)
      : undefined);

  return {
    ...basePolicy,
    architectureFitness: {
      ...basePolicy.architectureFitness,
      touchedFiles: input.execution.step.affectedFiles,
      requireCycleReduction:
        basePolicy.architectureFitness.requireCycleReduction ||
        fitnessContext?.patchIntent === "break_cycle",
      ...(isTestFilePath !== undefined ? { isTestFilePath } : {}),
      ...(fitnessContext?.mode !== undefined ? { mode: fitnessContext.mode } : {}),
      ...(fitnessContext?.patchIntent !== undefined
        ? { patchIntent: fitnessContext.patchIntent }
        : {}),
    },
  };
}

function buildCandidateDiagnosticsProvider(params: {
  readonly input: RunCandidateInput;
  readonly candidateSession: SafeRefactorAnalysisSessionPort;
  readonly capabilityMatrix: LanguageCapabilityMatrix | null;
  readonly verificationProvider: VerificationProviderPort | null;
  readonly runtimeAvailability: RuntimeToolchainAvailability | undefined;
  readonly mergedEnvOverrides: Readonly<Record<string, string>>;
}): TypeDiagnosticsProviderPort {
  const { input, candidateSession, capabilityMatrix, verificationProvider, runtimeAvailability, mergedEnvOverrides } = params;
  if (
    capabilityMatrix?.typecheckSource === "external_toolchain" &&
    verificationProvider !== null
  ) {
    return {
      collectBaseline: () => input.baseline.diagnostics,
      async collectCandidate() {
        if (runtimeAvailability !== undefined && !runtimeAvailability.typecheck.available) {
          return err({ code: "TOOL_NOT_AVAILABLE", message: runtimeAvailability.typecheck.detail });
        }
        const collected = await verificationProvider.collectTypeDiagnostics({
          workspaceRootAbs: input.transaction.worktreePath,
          projectRootAbs: input.transaction.worktreePath,
          projectUnit: input.projectUnit,
          envOverrides: mergedEnvOverrides,
          timeoutMs: DEFAULT_CANDIDATE_TYPECHECK_TIMEOUT_MS,
          ...(input.signal !== undefined ? { signal: input.signal } : {}),
        });
        return collected.ok
          ? ok(collected.value)
          : err({ code: collected.error.code, message: collected.error.message });
      },
    };
  }

  return {
    collectBaseline: () => input.baseline.diagnostics,
    collectCandidate: () => candidateSession.collectTypeDiagnostics(),
  };
}

function resolveCandidateTestCommandPort(
  ports: ExecuteSafeRefactorPorts,
  verificationProvider: VerificationProviderPort | null,
  projectUnit: ProjectUnitDescriptor,
  readonlyLookupRoots: readonly string[],
): ProjectTestCommandResolverPort | undefined {
  if (verificationProvider !== null) {
    return ({ workspaceRootAbs, projectRootAbs }) =>
      verificationProvider.resolveTestCommand({
        workspaceRootAbs,
        projectRootAbs,
        projectUnit,
        ...(readonlyLookupRoots.length > 0 ? { readonlyLookupRoots } : {}),
      });
  }
  return ports.testCommandResolver;
}

function buildCandidatePipelineInput(params: {
  readonly ports: ExecuteSafeRefactorPorts;
  readonly candidateSession: SafeRefactorAnalysisSessionPort;
  readonly input: RunCandidateInput;
  readonly capabilityMatrix: LanguageCapabilityMatrix | null;
  readonly verificationProvider: VerificationProviderPort | null;
  readonly runtimeAvailability: RuntimeToolchainAvailability | undefined;
  readonly readonlyLookupRoots: readonly string[];
  readonly mergedEnvOverrides: Readonly<Record<string, string>>;
}) {
  const { ports, candidateSession, input, capabilityMatrix, verificationProvider, runtimeAvailability, readonlyLookupRoots, mergedEnvOverrides } = params;
  const testCommandResolver = resolveCandidateTestCommandPort(ports, verificationProvider, input.projectUnit, readonlyLookupRoots);
  return {
    workspacePath: input.transaction.worktreePath,
    projectRootPath: input.projectUnit.rootPath,
    policy: buildEffectiveVerificationPolicy(ports, input),
    ...(capabilityMatrix !== null ? { capabilityMatrix } : {}),
    ...(runtimeAvailability !== undefined ? { runtimeToolchainAvailability: runtimeAvailability } : {}),
    policyResolutionOptions: {
      mode: input.execution.step.fitnessContext?.mode ?? ("refactor" as const),
      ...(input.requireFullToolchain !== undefined ? { requireFullToolchain: input.requireFullToolchain } : {}),
    },
    typeDiagnosticsProvider: buildCandidateDiagnosticsProvider({
      input,
      candidateSession,
      capabilityMatrix,
      verificationProvider,
      runtimeAvailability,
      mergedEnvOverrides,
    }),
    publicApiProvider: {
      captureBaseline: () => input.baseline.publicApi,
      captureCandidate: () =>
        input.publicApiEntryFiles !== undefined
          ? candidateSession.capturePublicApi({ entryFiles: input.publicApiEntryFiles })
          : candidateSession.capturePublicApi(),
    } satisfies PublicApiProviderPort,
    architectureFitnessProvider: {
      captureBaseline: () => ok(input.baseline.architectureFitness),
      captureCandidate: () => candidateSession.captureArchitectureFitness(),
    } satisfies ArchitectureFitnessProviderPort,
    envOverrides: mergedEnvOverrides,
    additionalLimitations: [
      ...input.transaction.dependencyContext.limitations,
      ...(input.languageDependencyContext?.limitations ?? []),
      ...(input.execution.step.extraLimitations ?? []),
    ],
    ...(testCommandResolver !== undefined ? { testCommandResolver } : {}),
    ...(input.executionAuthorization !== undefined ? { authorization: input.executionAuthorization } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
    ...(ports.processRunner !== undefined ? { processRunner: ports.processRunner } : {}),
  };
}

async function verifyWithCandidateSession(
  ports: ExecuteSafeRefactorPorts,
  candidateSession: SafeRefactorAnalysisSessionPort,
  input: RunCandidateInput,
  cleanupDiagnostics: CleanupDiagnostic[],
): Promise<VerificationReport> {
  try {
    const capabilityMatrix = ports.getLanguageCapabilities?.(input.projectUnit.language) ?? null;
    const verificationProvider = ports.getVerificationProvider?.(input.projectUnit.language) ?? null;
    const readonlyLookupRoots = [
      ...input.transaction.dependencyContext.readonlyDependencyLookupRoots,
      ...(input.languageDependencyContext?.readonlyLookupRoots ?? []),
    ];
    const mergedEnvOverrides: Record<string, string> = {
      ...input.transaction.dependencyContext.envOverrides,
      ...(input.languageDependencyContext?.envOverrides ?? {}),
    };
    const runtimeAvailability =
      verificationProvider !== null
        ? await verificationProvider.probeToolchain({
            projectRootAbs: input.transaction.worktreePath,
            projectUnit: input.projectUnit,
            ...(readonlyLookupRoots.length > 0 ? { readonlyLookupRoots } : {}),
          })
        : undefined;

    return await ports.runVerificationPipeline(
      buildCandidatePipelineInput({
        ports,
        candidateSession,
        input,
        capabilityMatrix,
        verificationProvider,
        runtimeAvailability,
        readonlyLookupRoots,
        mergedEnvOverrides,
      }),
    );
  } finally {
    // Hard ordering guarantee: candidate AST resources MUST be disposed before worktree commit/rollback.
    try {
      await candidateSession.dispose();
    } catch (disposeError: unknown) {
      const detail =
        disposeError instanceof Error ? disposeError.message : "Unknown candidate dispose error.";
      cleanupDiagnostics.push({
        stage: "candidate_session_dispose",
        severity: "error",
        message: `Candidate analysis session dispose failed: ${detail}`,
      });
    }
  }
}

export async function runCandidateInWorktree(
  ports: ExecuteSafeRefactorPorts,
  input: RunCandidateInput,
  cleanupDiagnostics: CleanupDiagnostic[],
): Promise<CandidateExecutionResult> {
  input.transaction.markExecuting();

  const installResult = await runWorktreeDependencyInstall(ports, input);
  if (!installResult.ok) {
    return { ok: false, rawReceipt: null, evidenceReceipt: null, failure: installResult.error };
  }

  const lookupRoots = input.transaction.dependencyContext.readonlyDependencyLookupRoots;
  const applyResult = await input.execution.applyInWorktree(
    input.transaction.worktreePath,
    lookupRoots.length > 0 ? { readonlyDependencyLookupRoots: lookupRoots } : undefined,
  );
  if (!applyResult.ok) {
    return { ok: false, rawReceipt: null, evidenceReceipt: null, failure: applyResult.error };
  }

  const { rawReceipt, evidenceReceipt } = applyResult.value;
  const openedCandidate = await ports.openAnalysisSession({
    targetPath: input.transaction.worktreePath,
    projectUnit: input.projectUnit,
    ...(lookupRoots.length > 0 ? { readonlyDependencyLookupRoots: lookupRoots } : {}),
  });
  if (!openedCandidate.ok) {
    return {
      ok: false,
      rawReceipt,
      evidenceReceipt,
      failure: { code: openedCandidate.error.code, message: openedCandidate.error.message },
    };
  }

  const gateReport = await verifyWithCandidateSession(ports, openedCandidate.value, input, cleanupDiagnostics);
  return { ok: true, rawReceipt, evidenceReceipt, gateReport };
}
