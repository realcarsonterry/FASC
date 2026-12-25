import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type {
  ExecuteSafeRefactorStepInput,
  SafeRefactorOutcome,
  SafeRefactorTransformRequest,
  UnknownApprovalRecord,
} from "../../../workflows/execute-safe-step/index.js";
import {
  normalizeCompositeChangesetContract,
  normalizeStructuralGoalContract,
} from "../../contracts/public.js";
import {
  formatToolError,
  formatToolJsonError,
  formatToolSuccess,
  formatUnexpectedToolError,
  formatValidationError,
} from "../responseFormatter.js";
import { buildPublicApiScopeInput, buildTestExecutionInput } from "../schemas/common.js";
import { applySafeRefactorArgsSchema, applySafeRefactorWireSchema } from "../schemas/index.js";
import type { ApplySafeRefactorArgs } from "../schemas/index.js";
import type { McpToolContext } from "../types.js";
import { buildMcpExecutionAuthorization } from "./mcpExecutionAuth.js";

function buildTransformRequest(args: ApplySafeRefactorArgs): SafeRefactorTransformRequest {
  if (args.operation === "compositeChangeset") {
    return normalizeCompositeChangesetContract(
      args.compositeChangeset as NonNullable<ApplySafeRefactorArgs["compositeChangeset"]>,
    );
  }
  if (args.operation === "moveSymbol") {
    return {
      kind: "moveSymbol",
      symbolId: args.symbolId as string,
      targetFile: args.targetFile as string,
      preserveReExport: args.preserveReExport ?? true,
      ...(args.closure !== undefined ? { closure: args.closure } : {}),
      ...(args.allowPlainClass !== undefined ? { allowPlainClass: args.allowPlainClass } : {}),
    };
  }
  return {
    kind: "renameSymbol",
    symbolId: args.symbolId as string,
    newName: args.newName as string,
  };
}

function mapApprovals(
  approvals: ApplySafeRefactorArgs["approvedUnknowns"],
): readonly UnknownApprovalRecord[] | undefined {
  if (approvals === undefined || approvals.length === 0) {
    return undefined;
  }
  return approvals.map((record) => ({
    unknownId: record.unknownId,
    sourceFingerprint: record.sourceFingerprint,
    scope: record.scope,
    approvedBy: record.approvedBy,
    reason: record.reason,
    ...(record.approvedAt !== undefined ? { approvedAt: record.approvedAt } : {}),
  }));
}

type DependencyStrategyInput = NonNullable<ExecuteSafeRefactorStepInput["dependencyStrategy"]>;

function mapDependencyStrategy(
  raw: ApplySafeRefactorArgs["dependencyStrategy"],
): DependencyStrategyInput | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (raw.kind === "none") {
    return { kind: "none" };
  }
  if (raw.kind === "node-path-readonly") {
    return raw.includeTypeRoots !== undefined
      ? { kind: "node-path-readonly", includeTypeRoots: raw.includeTypeRoots }
      : { kind: "node-path-readonly" };
  }
  return {
    kind: "explicit-install",
    packageManager: raw.packageManager as "npm" | "pnpm" | "yarn",
    ...(raw.authorization !== undefined ? { authorization: raw.authorization } : {}),
  };
}

function buildStepInput(
  args: ApplySafeRefactorArgs,
  signal: AbortSignal,
): ExecuteSafeRefactorStepInput {
  const approvals = mapApprovals(args.approvedUnknowns);
  const dependencyStrategy = mapDependencyStrategy(args.dependencyStrategy);
  const executionAuthorization = buildMcpExecutionAuthorization({
    allowProjectTests: args.allowProjectTestExecution === true,
    allowLocalToolchain: args.allowLocalToolchainExecution === true,
    allowCandidateBuild: args.allowCandidateBuildExecution === true,
    allowManagedService: args.allowManagedServiceExecution === true,
    ...(args.passEnv !== undefined ? { passEnvKeys: args.passEnv } : {}),
    toolName: "apply_safe_refactor_step",
    ...(args.testExecutionReason !== undefined ? { testReason: args.testExecutionReason } : {}),
  });
  return {
    targetPath: args.workspacePath,
    transform: buildTransformRequest(args),
    dryRun: args.dryRun ?? false,
    signal,
    ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
    ...(args.tsconfigPath !== undefined ? { tsconfigPath: args.tsconfigPath } : {}),
    ...(args.expectedRevision !== undefined ? { expectedRevision: args.expectedRevision } : {}),
    ...(args.commitMessage !== undefined ? { commitMessage: args.commitMessage } : {}),
    ...(approvals !== undefined ? { approvals } : {}),
    ...(dependencyStrategy !== undefined ? { dependencyStrategy } : {}),
    ...buildPublicApiScopeInput(args),
    ...buildTestExecutionInput(args),
    ...(args.structuralGoal !== undefined
      ? { structuralGoal: normalizeStructuralGoalContract(args.structuralGoal) }
      : {}),
    ...(args.typecheckEngine !== undefined ? { typecheckEngine: args.typecheckEngine } : {}),
    ...(executionAuthorization !== undefined ? { executionAuthorization } : {}),
  };
}

function formatRefactorOutcome(outcome: SafeRefactorOutcome): CallToolResult {
  if (
    outcome.status === "dry_run_ready" ||
    outcome.status === "committed" ||
    outcome.status === "committed_with_cleanup_warning"
  ) {
    return formatToolSuccess(outcome);
  }
  if (outcome.status === "blocked" && outcome.reason.code === "REPO_WRITE_LOCKED") {
    return formatToolError("WORKSPACE_BUSY", outcome.reason.message);
  }
  return formatToolJsonError(outcome);
}

async function handleApplySafeRefactorStep(
  ctx: McpToolContext,
  rawArgs: unknown,
  signal: AbortSignal | undefined,
): Promise<CallToolResult> {
  const parsed = applySafeRefactorArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return formatValidationError(parsed.error);
  }
  const args = parsed.data;

  try {
    const doctorInput =
      args.tsconfigPath !== undefined
        ? {
            targetPath: args.workspacePath,
            tsconfigPath: args.tsconfigPath,
            includeStackInventory: false,
          }
        : { targetPath: args.workspacePath, includeStackInventory: false };

    const doctor = await ctx.app.doctorWorkspace(doctorInput);
    if (signal?.aborted === true) {
      return formatToolError("REQUEST_CANCELLED", "Request was cancelled before transaction start.");
    }
    if (!doctor.ok) {
      return formatToolError(doctor.error.code, doctor.error.message);
    }

    const workspaceKey = doctor.value.descriptor.workspaceId;
    const leaseResult =
      args.dryRun === true
        ? ctx.guard.acquireRead(signal)
        : ctx.guard.acquireWrite(workspaceKey, signal);
    if (!leaseResult.ok) {
      return formatToolError(leaseResult.error.code, leaseResult.error.message);
    }
    const lease = leaseResult.value;

    try {
      const outcome = await ctx.app.executeSafeRefactorStep(buildStepInput(args, lease.signal));
      if (
        outcome.status === "committed" ||
        outcome.status === "committed_with_cleanup_warning"
      ) {
        ctx.readCache.invalidateWorkspace(workspaceKey);
        if (outcome.workspace.workspaceId !== workspaceKey) {
          ctx.readCache.invalidateWorkspace(outcome.workspace.workspaceId);
        }
      }
      return formatRefactorOutcome(outcome);
    } finally {
      lease.release();
    }
  } catch (error: unknown) {
    return formatUnexpectedToolError(error, ctx.logger, "apply_safe_refactor_step");
  }
}

export function registerRefactorTool(server: McpServer, ctx: McpToolContext): void {
  server.registerTool(
    "apply_safe_refactor_step",
    {
      description:
        "WRITE OPERATION (rollback-safe Git worktree transaction; supports dryRun: true for zero-write preview). Executes conservative moveSymbol, renameSymbol, or single-worktree compositeChangeset (e.g., extract_function, split_module, decouple_class with optional StructuralGoal verification) in an isolated temporary Git worktree, verifies TypeScript diagnostics, Public API preservation, architecture fitness, and ONLY executes the target project's package.json test script when allowProjectTestExecution is explicitly true. Defaults to dependencyStrategy.kind='none'; 'node-path-readonly' provides static-only TS fallback without symlinks, and 'explicit-install' requires explicit worktree_dependency_install authorization and runs with --ignore-scripts. Fast-forward merges to the main workspace only if all required gates pass; otherwise rolls back cleanly. Never runs git push. Rejects concurrent writes to the same workspace with WORKSPACE_BUSY.",
      inputSchema: applySafeRefactorWireSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (args, extra) => handleApplySafeRefactorStep(ctx, args, extra.signal),
  );
}
