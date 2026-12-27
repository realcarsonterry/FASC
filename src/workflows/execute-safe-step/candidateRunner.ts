import path from "node:path";
import type {
  CandidateDriftTrackerPort,
  VerificationReport,
} from "../../modules/verification/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { CleanupDiagnostic, EvidenceReceiptSummary } from "../evidence/index.js";
import type { SafeRefactorReceiptPayload } from "./changeAdapter.js";
import {
  prepareManagedCandidateService,
  resolveManagedServiceProfileForTarget,
  stopCandidateServiceSafely,
} from "./candidateServiceCoordinator.js";
import type { ResolvedManagedServiceProfile } from "./candidateServiceCoordinator.js";
import type { ExecuteSafeRefactorPorts, SafeRefactorAnalysisSessionPort } from "./ports.js";
import type { SafeRefactorFailureDetail } from "./types.js";
import { buildCandidatePipelineInput } from "./verificationProviderFactory.js";
import type { RunCandidateInput } from "./verificationProviderFactory.js";

export type { RunCandidateInput } from "./verificationProviderFactory.js";

export const DEFAULT_DEPENDENCY_INSTALL_TIMEOUT_MS = 120_000;
const DEFAULT_INSTALL_MAX_OUTPUT_BYTES = 256 * 1024;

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

function resolveInstallCwd(worktreePath: string, cwdRelative: string | undefined): string {
  if (cwdRelative === undefined || cwdRelative === "." || cwdRelative.includes("..")) {
    return worktreePath;
  }
  return path.resolve(worktreePath, cwdRelative);
}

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
    cwd: resolveInstallCwd(input.transaction.worktreePath, installCommand.cwdRelative),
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

interface AnchoredCandidateSnapshot {
  readonly preResolvedProfile?: ResolvedManagedServiceProfile;
  readonly candidateFingerprint?: string;
  readonly candidateDriftTracker?: CandidateDriftTrackerPort;
}

async function anchorCandidateFingerprintAndDrift(
  ports: ExecuteSafeRefactorPorts,
  input: RunCandidateInput,
): Promise<AnchoredCandidateSnapshot> {
  let preResolvedProfile: ResolvedManagedServiceProfile | undefined;
  let buildOutputDirs: readonly string[] = input.serviceProfile?.buildOutputDirs ?? [];
  if (input.testTarget?.kind === "managed-service") {
    preResolvedProfile = await resolveManagedServiceProfileForTarget({
      ports,
      worktreePath: input.transaction.worktreePath,
      profileId: input.testTarget.profileId,
      ...(input.serviceProfile !== undefined ? { explicitProfile: input.serviceProfile } : {}),
    });
    buildOutputDirs = preResolvedProfile.ok ? preResolvedProfile.buildOutputDirs : [];
  }

  const candidateDriftTracker = ports.createCandidateDriftTracker?.(
    input.transaction.worktreePath,
    buildOutputDirs,
  );
  if (candidateDriftTracker !== undefined) {
    await candidateDriftTracker.captureBeforeTests();
  }

  let candidateFingerprint: string | undefined;
  if (ports.computeCandidateFingerprint !== undefined) {
    const fpResult = await ports.computeCandidateFingerprint(
      input.transaction.worktreePath,
      buildOutputDirs,
    );
    if (fpResult.ok) {
      candidateFingerprint = fpResult.value;
    }
  }

  return {
    ...(preResolvedProfile !== undefined ? { preResolvedProfile } : {}),
    ...(candidateFingerprint !== undefined ? { candidateFingerprint } : {}),
    ...(candidateDriftTracker !== undefined ? { candidateDriftTracker } : {}),
  };
}

function prepareCandidateService(
  ports: ExecuteSafeRefactorPorts,
  input: RunCandidateInput,
  anchored: AnchoredCandidateSnapshot,
  mergedEnvOverrides: Readonly<Record<string, string>>,
) {
  return prepareManagedCandidateService({
    ports,
    worktreePath: input.transaction.worktreePath,
    candidateFingerprint: anchored.candidateFingerprint ?? "unavailable",
    ...(input.testTarget !== undefined ? { testTarget: input.testTarget } : {}),
    ...(input.serviceProfile !== undefined ? { explicitProfile: input.serviceProfile } : {}),
    ...(anchored.preResolvedProfile !== undefined
      ? { preResolvedProfile: anchored.preResolvedProfile }
      : {}),
    passEnvKeys: input.passEnv ?? [],
    dependencyEnvOverrides: mergedEnvOverrides,
    ...(input.executionAuthorization !== undefined
      ? { authorization: input.executionAuthorization }
      : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
}

async function disposeCandidateSessionSafely(
  candidateSession: SafeRefactorAnalysisSessionPort,
  cleanupDiagnostics: CleanupDiagnostic[],
): Promise<void> {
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

async function verifyWithCandidateSession(
  ports: ExecuteSafeRefactorPorts,
  candidateSession: SafeRefactorAnalysisSessionPort,
  input: RunCandidateInput,
  anchored: AnchoredCandidateSnapshot,
  appliedFiles: readonly WorkspacePath[],
  cleanupDiagnostics: CleanupDiagnostic[],
): Promise<VerificationReport> {
  const mergedEnvOverrides: Record<string, string> = {
    ...input.transaction.dependencyContext.envOverrides,
    ...(input.languageDependencyContext?.envOverrides ?? {}),
  };
  const serviceCtx = await prepareCandidateService(
    ports,
    input,
    anchored,
    mergedEnvOverrides,
  );

  try {
    const capabilityMatrix = ports.getLanguageCapabilities?.(input.projectUnit.language) ?? null;
    const verificationProvider = ports.getVerificationProvider?.(input.projectUnit.language) ?? null;
    const readonlyLookupRoots = [
      ...input.transaction.dependencyContext.readonlyDependencyLookupRoots,
      ...(input.languageDependencyContext?.readonlyLookupRoots ?? []),
    ];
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
        appliedFiles,
        ...(anchored.candidateFingerprint !== undefined
          ? { candidateFingerprint: anchored.candidateFingerprint }
          : {}),
        ...(serviceCtx.managedServiceOutcome !== undefined
          ? { managedServiceOutcome: serviceCtx.managedServiceOutcome }
          : {}),
        ...(anchored.candidateDriftTracker !== undefined
          ? { candidateDriftTracker: anchored.candidateDriftTracker }
          : {}),
      }),
    );
  } finally {
    await stopCandidateServiceSafely(serviceCtx.lease, cleanupDiagnostics);
    await disposeCandidateSessionSafely(candidateSession, cleanupDiagnostics);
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
  const applyOptions = {
    blockingFiles: new Set(input.baseline.architectureFitness.blockingUnknowns?.map(item => item.file) ?? []),
    ...(lookupRoots.length > 0 ? { readonlyDependencyLookupRoots: lookupRoots } : {}),
    ...(input.approvedDeleteFingerprints !== undefined
      ? { approvedDeleteFingerprints: input.approvedDeleteFingerprints }
      : {}),
    ...(input.requiredDeleteApprovalPaths !== undefined
      ? { requiredDeleteApprovalPaths: input.requiredDeleteApprovalPaths }
      : {}),
  };
  const applyResult = await input.execution.applyInWorktree(
    input.transaction.worktreePath,
    Object.keys(applyOptions).length > 0 ? applyOptions : undefined,
  );
  if (!applyResult.ok) {
    return { ok: false, rawReceipt: null, evidenceReceipt: null, failure: applyResult.error };
  }

  const { rawReceipt, evidenceReceipt } = applyResult.value;
  const anchored = await anchorCandidateFingerprintAndDrift(ports, input);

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

  const appliedFiles = rawReceipt.appliedFiles.map((entry) => entry.path);
  const gateReport = await verifyWithCandidateSession(
    ports,
    openedCandidate.value,
    input,
    anchored,
    appliedFiles,
    cleanupDiagnostics,
  );
  if (gateReport.decision === "safe_to_commit") {
    const recheck = applyResult.value.recheckBudget?.();
    if (recheck && !recheck.ok) return { ok: false, rawReceipt, evidenceReceipt, failure: recheck.error };
  }
  return { ok: true, rawReceipt, evidenceReceipt, gateReport };
}
