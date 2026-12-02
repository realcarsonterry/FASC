import { randomUUID } from "node:crypto";
import type { TransformPlan } from "../../modules/refactoring/public.js";
import type { WorkspaceDescriptor } from "../../modules/workspace/public.js";
import type { ApprovalVerificationSummary } from "../evidence/index.js";
import { captureBaselineEvidence } from "./baselineCapture.js";
import type { BaselineEvidence } from "./baselineCapture.js";
import { runCandidateInWorktree } from "./candidateRunner.js";
import type { CandidateExecutionResult, RunCandidateInput } from "./candidateRunner.js";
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

function buildCandidateInput(
  input: ExecuteSafeRefactorStepInput,
  tx: SafeRefactorTransactionPort,
  tsconfigPath: TransformPlan["tsconfigPath"],
  plan: TransformPlan,
  baseline: BaselineEvidence,
): RunCandidateInput {
  return {
    transaction: tx,
    tsconfigPath,
    plan,
    baseline,
    ...(input.verificationPolicy !== undefined ? { policy: input.verificationPolicy } : {}),
    ...(input.publicApiEntryFiles !== undefined
      ? { publicApiEntryFiles: input.publicApiEntryFiles }
      : {}),
    ...(input.executionAuthorization !== undefined
      ? { executionAuthorization: input.executionAuthorization }
      : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  };
}

function buildCommitMeta(
  input: ExecuteSafeRefactorStepInput,
  plan: TransformPlan,
): CommitMetadataInput {
  return {
    plan,
    ...(input.commitMessage !== undefined ? { commitMessage: input.commitMessage } : {}),
    ...(input.authorName !== undefined ? { authorName: input.authorName } : {}),
    ...(input.authorEmail !== undefined ? { authorEmail: input.authorEmail } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  };
}

async function executeCandidateAndFinalize(params: {
  readonly ports: ExecuteSafeRefactorPorts;
  readonly meta: ExecutionContextMeta;
  readonly tx: SafeRefactorTransactionPort;
  readonly workspace: WorkspaceDescriptor;
  readonly tsconfigPath: TransformPlan["tsconfigPath"];
  readonly plan: TransformPlan;
  readonly approvals: readonly ApprovalVerificationSummary[];
  readonly baseline: BaselineEvidence;
  readonly baseLimitations: readonly string[];
}): Promise<SafeRefactorOutcome> {
  const { ports, meta, tx } = params;
  const baseLimits = [...params.baseLimitations, ...tx.dependencyContext.limitations];
  const candidateInput = buildCandidateInput(
    meta.input,
    tx,
    params.tsconfigPath,
    params.plan,
    params.baseline,
  );

  let candidate: CandidateExecutionResult;
  try {
    candidate = await runCandidateInWorktree(ports, candidateInput, meta.cleanupDiagnostics);
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Unexpected candidate execution failure.";
    candidate = { ok: false, receipt: null, failure: { code: "UNEXPECTED_EXECUTION_ERROR", message } };
  }

  if (!candidate.ok) {
    const finalization = await finalizeAfterExecutionFailure(
      tx,
      candidate.failure,
      meta.cleanupDiagnostics,
    );
    return assembleTransactionOutcome(ports, meta, {
      ...params,
      baseSha: tx.baseSha,
      worktreePath: tx.worktreePath,
      receipt: candidate.receipt,
      gateReport: null,
      finalization,
      limitations: baseLimits,
    });
  }

  const finalization = await finalizeAfterVerification(
    tx,
    candidate.gateReport,
    buildCommitMeta(meta.input, params.plan),
    meta.cleanupDiagnostics,
  );
  return assembleTransactionOutcome(ports, meta, {
    ...params,
    baseSha: tx.baseSha,
    worktreePath: tx.worktreePath,
    receipt: candidate.receipt,
    gateReport: candidate.gateReport,
    finalization,
    limitations: [...baseLimits, ...candidate.gateReport.limitations],
  });
}

async function beginAndRunTransaction(
  ports: ExecuteSafeRefactorPorts,
  meta: ExecutionContextMeta,
  preflight: Extract<Awaited<ReturnType<typeof runPreflightCheck>>, { readonly ok: true }>,
  baseline: BaselineEvidence,
): Promise<SafeRefactorOutcome> {
  const txResult = await ports.sandboxManager.begin({
    workspacePath: meta.input.targetPath,
    ...(meta.input.dependencyStrategy !== undefined
      ? { dependencyStrategy: meta.input.dependencyStrategy }
      : {}),
    ...(meta.input.signal !== undefined ? { signal: meta.input.signal } : {}),
  });
  if (!txResult.ok) {
    return assembleBlockedOutcome(ports, meta, {
      workspace: preflight.workspace,
      plan: preflight.plan,
      approvals: preflight.approvals,
      failure: { code: txResult.error.code, message: txResult.error.message },
      limitations: preflight.limitations,
    });
  }

  return executeCandidateAndFinalize({
    ports,
    meta,
    tx: txResult.value,
    workspace: preflight.workspace,
    tsconfigPath: preflight.tsconfigPath,
    plan: preflight.plan,
    approvals: preflight.approvals,
    baseline,
    baseLimitations: preflight.limitations,
  });
}

export async function executeSafeRefactorStep(
  ports: ExecuteSafeRefactorPorts,
  input: ExecuteSafeRefactorStepInput,
): Promise<SafeRefactorOutcome> {
  const meta: ExecutionContextMeta = {
    evidenceId: (ports.generateEvidenceId ?? defaultEvidenceId)(),
    createdAt: (ports.now ?? (() => new Date()))().toISOString(),
    input,
    cleanupDiagnostics: [],
  };

  const preflight = await runPreflightCheck(ports, input, meta.cleanupDiagnostics);
  if (!preflight.ok) {
    return assembleBlockedOutcome(ports, meta, {
      workspace: preflight.workspace,
      plan: preflight.plan,
      approvals: preflight.approvals,
      failure: preflight.failure,
      limitations: [],
    });
  }

  if (input.dryRun === true) {
    return assembleDryRunOutcome(ports, meta, {
      workspace: preflight.workspace,
      plan: preflight.plan,
      approvals: preflight.approvals,
      limitations: preflight.limitations,
    });
  }

  const baselineResult = captureBaselineEvidence(
    ports,
    {
      targetPath: input.targetPath,
      tsconfigPath: preflight.tsconfigPath,
      ...(input.publicApiEntryFiles !== undefined
        ? { publicApiEntryFiles: input.publicApiEntryFiles }
        : {}),
    },
    meta.cleanupDiagnostics,
  );
  if (!baselineResult.ok) {
    return assembleBaselineFailedOutcome(ports, meta, {
      workspace: preflight.workspace,
      plan: preflight.plan,
      approvals: preflight.approvals,
      failure: baselineResult.failure,
      limitations: preflight.limitations,
    });
  }

  return beginAndRunTransaction(ports, meta, preflight, baselineResult.baseline);
}
