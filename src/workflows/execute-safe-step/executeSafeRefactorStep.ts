import { randomUUID } from "node:crypto";
import type {
  ProjectUnitDescriptor,
  WorktreeDependencyContextSummary,
} from "../../languages/contracts/public.js";
import type { WorkspaceDescriptor } from "../../modules/workspace/public.js";
import type { ApprovalVerificationSummary } from "../evidence/index.js";
import { invalidateWorkspaceSnapshotCacheSafely } from "../shared/analysisSnapshotCachePort.js";
import type { BaselineEvidence } from "./baselineCapture.js";
import { runCandidateInWorktree } from "./candidateRunner.js";
import type { CandidateExecutionResult, RunCandidateInput } from "./candidateRunner.js";
import { createRefactoringChangeAdapter } from "./changeAdapter.js";
import type { PreparedChangeExecution, PreparedChangeStep } from "./changeAdapter.js";
import {
  assembleBaselineFailedOutcome,
  assembleBlockedOutcome,
  assembleDryRunOutcome,
  assembleTransactionOutcome,
} from "./outcomeAssembler.js";
import type { ExecutionContextMeta } from "./outcomeAssembler.js";
import type { ExecuteSafeRefactorPorts, SafeRefactorTransactionPort } from "./ports.js";
import { runPreflightCheck } from "./preflightCheck.js";
import {
  finalizeAfterExecutionFailure,
  finalizeAfterVerification,
} from "./transactionFinalizer.js";
import type { CommitMetadataInput } from "./transactionFinalizer.js";
import type { ExecuteSafeRefactorStepInput, SafeRefactorOutcome } from "./types.js";

function defaultEvidenceId(): string {
  return `evd_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
}

function pickCandidateExecutionOptions(input: ExecuteSafeRefactorStepInput): Partial<RunCandidateInput> {
  return {
    ...(input.requireFullToolchain !== undefined ? { requireFullToolchain: input.requireFullToolchain } : {}),
    ...(input.verificationPolicy !== undefined ? { policy: input.verificationPolicy } : {}),
    ...(input.structuralGoal !== undefined ? { structuralGoal: input.structuralGoal } : {}),
    ...(input.publicApiEntryFiles !== undefined ? { publicApiEntryFiles: input.publicApiEntryFiles } : {}),
    ...(input.publicApiScope !== undefined ? { publicApiScope: input.publicApiScope } : {}),
    ...(input.executionAuthorization !== undefined ? { executionAuthorization: input.executionAuthorization } : {}),
    ...(input.passEnv !== undefined ? { passEnv: input.passEnv } : {}),
    ...(input.testTarget !== undefined ? { testTarget: input.testTarget } : {}),
    ...(input.serviceProfile !== undefined ? { serviceProfile: input.serviceProfile } : {}),
    ...(input.alternativeVerification !== undefined ? { alternativeVerification: input.alternativeVerification } : {}),
    ...(input.dependencyInstallTimeoutMs !== undefined ? { dependencyInstallTimeoutMs: input.dependencyInstallTimeoutMs } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  };
}

function buildCandidateInput(
  input: ExecuteSafeRefactorStepInput,
  tx: SafeRefactorTransactionPort,
  projectUnit: ProjectUnitDescriptor,
  execution: PreparedChangeExecution,
  baseline: BaselineEvidence,
  approvedDeleteFingerprints?: Readonly<Record<import("../../shared/workspacePath.js").WorkspacePath, string>>,
  requiredDeleteApprovalPaths?: readonly import("../../shared/workspacePath.js").WorkspacePath[],
  languageDependencyContext?: WorktreeDependencyContextSummary,
): RunCandidateInput {
  return {
    transaction: tx,
    projectUnit,
    execution,
    baseline,
    ...(approvedDeleteFingerprints !== undefined ? { approvedDeleteFingerprints } : {}),
    ...(requiredDeleteApprovalPaths !== undefined ? { requiredDeleteApprovalPaths } : {}),
    ...(languageDependencyContext !== undefined ? { languageDependencyContext } : {}),
    ...pickCandidateExecutionOptions(input),
  };
}

function buildCommitMeta(
  ports: ExecuteSafeRefactorPorts,
  input: ExecuteSafeRefactorStepInput,
  projectUnit: ProjectUnitDescriptor,
  step: PreparedChangeStep,
  appliedPaths?: readonly import("../../shared/workspacePath.js").WorkspacePath[],
): CommitMetadataInput {
  const verificationProvider = ports.getVerificationProvider?.(projectUnit.language) ?? null;
  const lockBehaviorTestRequirement =
    verificationProvider?.describeLockBehaviorTestRequirement(projectUnit) ??
    ports.lockBehaviorTestRequirement;
  const stagedPaths =
    appliedPaths !== undefined && appliedPaths.length > 0
      ? [...new Set([...step.affectedFiles, ...appliedPaths])]
      : step.affectedFiles;

  return {
    stagedPaths,
    defaultCommitMessage: step.defaultCommitMessage,
    ...(step.requireTestScript === true ? { requireTestScript: true } : {}),
    ...(lockBehaviorTestRequirement !== undefined ? { lockBehaviorTestRequirement } : {}),
    ...(input.commitMessage !== undefined ? { commitMessage: input.commitMessage } : {}),
    ...(input.authorName !== undefined ? { authorName: input.authorName } : {}),
    ...(input.authorEmail !== undefined ? { authorEmail: input.authorEmail } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  };
}

async function runCandidateSafely(
  ports: ExecuteSafeRefactorPorts,
  candidateInput: RunCandidateInput,
  cleanupDiagnostics: ExecutionContextMeta["cleanupDiagnostics"],
): Promise<CandidateExecutionResult> {
  try {
    return await runCandidateInWorktree(ports, candidateInput, cleanupDiagnostics);
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Unexpected candidate execution failure.";
    return {
      ok: false,
      rawReceipt: null,
      evidenceReceipt: null,
      failure: { code: "UNEXPECTED_EXECUTION_ERROR", message },
    };
  }
}

async function executeCandidateAndFinalize(params: {
  readonly ports: ExecuteSafeRefactorPorts;
  readonly meta: ExecutionContextMeta;
  readonly tx: SafeRefactorTransactionPort;
  readonly workspace: WorkspaceDescriptor;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly execution: PreparedChangeExecution;
  readonly approvals: readonly ApprovalVerificationSummary[];
  readonly approvedDeleteFingerprints?: Readonly<Record<import("../../shared/workspacePath.js").WorkspacePath, string>>;
  readonly requiredDeleteApprovalPaths?: readonly import("../../shared/workspacePath.js").WorkspacePath[];
  readonly baseline: BaselineEvidence;
  readonly baseLimitations: readonly string[];
  readonly languageDependencyContext?: WorktreeDependencyContextSummary;
}): Promise<SafeRefactorOutcome> {
  const { ports, meta, tx, execution } = params;
  const baseLimits = [
    ...params.baseLimitations,
    ...tx.dependencyContext.limitations,
    ...(params.languageDependencyContext?.limitations ?? []),
    ...(execution.step.extraLimitations ?? []),
  ];
  const candidateInput = buildCandidateInput(
    meta.input,
    tx,
    params.projectUnit,
    execution,
    params.baseline,
    params.approvedDeleteFingerprints,
    params.requiredDeleteApprovalPaths,
    params.languageDependencyContext,
  );

  const candidate = await runCandidateSafely(ports, candidateInput, meta.cleanupDiagnostics);
  const appliedPaths = candidate.ok
    ? candidate.rawReceipt.appliedFiles.map((entry) => entry.path)
    : undefined;
  const finalization = candidate.ok
    ? await finalizeAfterVerification(
        tx,
        candidate.gateReport,
        {
          ...buildCommitMeta(ports, meta.input, params.projectUnit, execution.step, appliedPaths),
          ...(candidate.rawReceipt.operation === "compositeChangeset"
            ? { measuredFiles: candidate.rawReceipt.appliedFiles } : {}),
        },
        meta.cleanupDiagnostics,
      )
    : await finalizeAfterExecutionFailure(tx, candidate.failure, meta.cleanupDiagnostics);
  await invalidateWorkspaceSnapshotCacheSafely(
    ports.analysisSnapshotCache,
    params.workspace.workspaceId,
  );
  return assembleTransactionOutcome(ports, meta, {
    workspace: params.workspace,
    baseSha: tx.baseSha,
    worktreePath: tx.worktreePath,
    step: execution.step,
    approvals: params.approvals,
    rawReceipt: candidate.rawReceipt,
    evidenceReceipt: candidate.evidenceReceipt,
    gateReport: candidate.ok ? candidate.gateReport : null,
    finalization,
    limitations: candidate.ok ? [...baseLimits, ...candidate.gateReport.limitations] : baseLimits,
  });
}

function expectedBase(revision: WorkspaceDescriptor["revision"]) {
  return {
    sha: revision.value,
    ...(revision.kind === "git" && revision.branch !== undefined ? { branch: revision.branch } : {}),
  };
}

async function beginAndRunTransaction(
  ports: ExecuteSafeRefactorPorts,
  meta: ExecutionContextMeta,
  preflight: Extract<Awaited<ReturnType<typeof runPreflightCheck>>, { readonly ok: true }>,
  baseline: BaselineEvidence,
): Promise<SafeRefactorOutcome> {
  const txResult = await ports.sandboxManager.begin({
    expectedBase: expectedBase(preflight.workspace.revision),
    workspacePath: meta.input.targetPath,
    ecosystem: preflight.projectUnit.ecosystem,
    projectRootPath: preflight.projectUnit.rootPath,
    ...(meta.input.dependencyStrategy !== undefined
      ? { dependencyStrategy: meta.input.dependencyStrategy }
      : {}),
    ...(meta.input.signal !== undefined ? { signal: meta.input.signal } : {}),
  });
  if (!txResult.ok) {
    return assembleBlockedOutcome(ports, meta, {
      workspace: preflight.workspace,
      step: preflight.execution.step,
      approvals: preflight.approvals,
      failure: { code: txResult.error.code, message: txResult.error.message },
      limitations: preflight.limitations,
    });
  }

  const langDepProvider = ports.getWorktreeDependencyProvider?.(preflight.projectUnit.language) ?? null;
  let languageDependencyContext: WorktreeDependencyContextSummary | undefined;
  if (langDepProvider !== null) {
    const requestedKind = txResult.value.dependencyContext.strategyKind;
    const mappedStrategy =
      preflight.projectUnit.ecosystem === "node"
        ? requestedKind === "node-path-readonly"
          ? "readonly-fallback"
          : requestedKind
        : meta.input.dependencyStrategy?.kind === "none"
          ? "none"
          : "readonly-fallback";
    const resolvedLangDep = await langDepProvider.resolveDependencyContext({
      strategy: mappedStrategy,
      canonicalRepoRootAbs: meta.input.targetPath,
      projectUnit: preflight.projectUnit,
    });
    if (resolvedLangDep.ok) {
      languageDependencyContext = resolvedLangDep.value;
    }
  }

  return executeCandidateAndFinalize({
    ports,
    meta,
    tx: txResult.value,
    workspace: preflight.workspace,
    projectUnit: preflight.projectUnit,
    execution: preflight.execution,
    approvals: preflight.approvals,
    ...(preflight.approvedDeleteFingerprints !== undefined
      ? { approvedDeleteFingerprints: preflight.approvedDeleteFingerprints }
      : {}),
    ...(preflight.requiredDeleteApprovalPaths !== undefined
      ? { requiredDeleteApprovalPaths: preflight.requiredDeleteApprovalPaths }
      : {}),
    baseline,
    baseLimitations: preflight.limitations,
    ...(languageDependencyContext !== undefined ? { languageDependencyContext } : {}),
  });
}

export async function executeSafeRefactorStep(
  ports: ExecuteSafeRefactorPorts,
  input: ExecuteSafeRefactorStepInput,
): Promise<SafeRefactorOutcome> {
  const changeAdapter = createRefactoringChangeAdapter(ports);
  const meta: ExecutionContextMeta = {
    evidenceId: (ports.generateEvidenceId ?? defaultEvidenceId)(),
    createdAt: (ports.now ?? (() => new Date()))().toISOString(),
    input,
    fallbackOperation: input.transform.kind,
    fallbackTarget: changeAdapter.buildFallbackTarget(input),
    cleanupDiagnostics: [],
  };

  const preflight = await runPreflightCheck(ports, changeAdapter, input, meta.cleanupDiagnostics);
  if (!preflight.ok) {
    if (preflight.failureKind === "failed") {
      return assembleBaselineFailedOutcome(ports, meta, {
        workspace: preflight.workspace,
        step: preflight.step,
        approvals: preflight.approvals,
        failure: preflight.failure,
        limitations: preflight.limitations,
      });
    }
    return assembleBlockedOutcome(ports, meta, {
      workspace: preflight.workspace,
      step: preflight.step,
      approvals: preflight.approvals,
      ...(preflight.approvalRequest !== undefined
        ? { approvalRequest: preflight.approvalRequest }
        : {}),
      failure: preflight.failure,
      limitations: preflight.limitations,
    });
  }

  if (input.dryRun === true || preflight.baseline === null) {
    return assembleDryRunOutcome(ports, meta, {
      workspace: preflight.workspace,
      step: preflight.execution.step,
      approvals: preflight.approvals,
      limitations: [
        ...preflight.limitations,
        ...(preflight.execution.step.extraLimitations ?? []),
      ],
    });
  }

  return beginAndRunTransaction(ports, meta, preflight, preflight.baseline);
}
