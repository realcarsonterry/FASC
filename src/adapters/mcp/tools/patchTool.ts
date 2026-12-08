import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type {
  PatchBlastRadiusPolicy,
  PatchExecutionMode,
  PatchFileOperationInput,
  PatchIntent,
} from "../../../modules/patching/public.js";
import type {
  ExecuteSafeRefactorStepInput,
  SafeRefactorOutcome,
  UnknownApprovalRecord,
} from "../../../workflows/execute-safe-step/index.js";
import {
  formatToolError,
  formatToolJsonError,
  formatToolSuccess,
  formatUnexpectedToolError,
  formatValidationError,
} from "../responseFormatter.js";
import { applyVerifiedPatchArgsSchema, applyVerifiedPatchWireSchema } from "../schemas/index.js";
import type { ApplyVerifiedPatchArgs } from "../schemas/index.js";
import type { McpToolContext } from "../types.js";

type DependencyStrategyInput = NonNullable<ExecuteSafeRefactorStepInput["dependencyStrategy"]>;

function mapOperations(
  ops: ApplyVerifiedPatchArgs["operations"],
): readonly PatchFileOperationInput[] {
  return ops.map((op) => {
    if (op.kind === "create") {
      return { kind: "create", path: op.path, content: op.content as string };
    }
    if (op.kind === "replace_full") {
      return {
        kind: "replace_full",
        path: op.path,
        expectedBeforeFingerprint: op.expectedBeforeFingerprint as string,
        content: op.content as string,
      };
    }
    if (op.kind === "edit_hunks") {
      return {
        kind: "edit_hunks",
        path: op.path,
        expectedBeforeFingerprint: op.expectedBeforeFingerprint as string,
        hunks: op.hunks as readonly { readonly oldText: string; readonly newText: string }[],
      };
    }
    return {
      kind: "delete",
      path: op.path,
      expectedBeforeFingerprint: op.expectedBeforeFingerprint as string,
    };
  });
}

function mapPolicy(
  raw: ApplyVerifiedPatchArgs["policy"],
): Partial<PatchBlastRadiusPolicy> | undefined {
  if (raw === undefined) {
    return undefined;
  }
  return {
    ...(raw.maxFiles !== undefined ? { maxFiles: raw.maxFiles } : {}),
    ...(raw.maxTotalChangedLines !== undefined
      ? { maxTotalChangedLines: raw.maxTotalChangedLines }
      : {}),
    ...(raw.allowDeleteFiles !== undefined ? { allowDeleteFiles: raw.allowDeleteFiles } : {}),
    ...(raw.allowTestFileEdits !== undefined ? { allowTestFileEdits: raw.allowTestFileEdits } : {}),
  };
}

function mapApprovals(
  approvals: ApplyVerifiedPatchArgs["approvedUnknowns"],
): readonly UnknownApprovalRecord[] | undefined {
  if (approvals === undefined || approvals.length === 0) {
    return undefined;
  }
  return approvals.map((record) => ({
    unknownId: record.unknownId,
    sourceFingerprint: record.sourceFingerprint,
    scope: {
      operation: "verifiedPatch" as const,
      ...(record.scope.planFingerprint !== undefined
        ? { planFingerprint: record.scope.planFingerprint }
        : {}),
      ...(record.scope.touchedFiles !== undefined
        ? { touchedFiles: record.scope.touchedFiles }
        : {}),
    },
    approvedBy: record.approvedBy,
    reason: record.reason,
    ...(record.approvedAt !== undefined ? { approvedAt: record.approvedAt } : {}),
  }));
}

function mapDependencyStrategy(
  raw: ApplyVerifiedPatchArgs["dependencyStrategy"],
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
  args: ApplyVerifiedPatchArgs,
  signal: AbortSignal,
): ExecuteSafeRefactorStepInput {
  const mode: PatchExecutionMode = args.mode ?? "refactor";
  const intent: PatchIntent =
    args.intent ?? (mode === "lock_behavior" ? "add_characterization_tests" : "general_refactor");
  const policy = mapPolicy(args.policy);
  const approvals = mapApprovals(args.approvedUnknowns);
  const dependencyStrategy = mapDependencyStrategy(args.dependencyStrategy);

  return {
    targetPath: args.workspacePath,
    transform: {
      kind: "verifiedPatch",
      mode,
      intent,
      operations: mapOperations(args.operations),
      ...(policy !== undefined ? { policy } : {}),
    },
    dryRun: args.dryRun ?? false,
    signal,
    ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
    ...(args.tsconfigPath !== undefined ? { tsconfigPath: args.tsconfigPath } : {}),
    ...(args.expectedRevision !== undefined ? { expectedRevision: args.expectedRevision } : {}),
    ...(args.commitMessage !== undefined ? { commitMessage: args.commitMessage } : {}),
    ...(approvals !== undefined ? { approvals } : {}),
    ...(dependencyStrategy !== undefined ? { dependencyStrategy } : {}),
    ...(args.allowProjectTestExecution === true
      ? {
          executionAuthorization: {
            granted: true as const,
            scope: "project_test_execution" as const,
            grantedBy: "mcp:apply_verified_patch",
            reason:
              args.testExecutionReason ??
              "Explicitly authorized via MCP allowProjectTestExecution=true.",
          },
        }
      : {}),
  };
}

function formatPatchOutcome(outcome: SafeRefactorOutcome): CallToolResult {
  if (
    outcome.status === "dry_run_ready" ||
    outcome.status === "committed" ||
    outcome.status === "committed_with_cleanup_warning"
  ) {
    return formatToolSuccess(outcome);
  }
  return formatToolJsonError(outcome);
}

async function handleApplyVerifiedPatch(
  ctx: McpToolContext,
  rawArgs: unknown,
  signal: AbortSignal | undefined,
): Promise<CallToolResult> {
  const parsed = applyVerifiedPatchArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return formatValidationError(parsed.error);
  }
  const args = parsed.data;

  try {
    const doctor = await ctx.app.doctorWorkspace(
      args.tsconfigPath !== undefined
        ? {
            targetPath: args.workspacePath,
            tsconfigPath: args.tsconfigPath,
            includeStackInventory: false,
          }
        : { targetPath: args.workspacePath, includeStackInventory: false },
    );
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
      return formatPatchOutcome(outcome);
    } finally {
      lease.release();
    }
  } catch (error: unknown) {
    return formatUnexpectedToolError(error, ctx.logger, "apply_verified_patch");
  }
}

export function registerPatchTool(server: McpServer, ctx: McpToolContext): void {
  server.registerTool(
    "apply_verified_patch",
    {
      description:
        "WRITE OPERATION (rollback-safe Git worktree transaction; supports dryRun: true for zero-write preview). Applies a bounded, fingerprint-verified multi-file patch (create, replace_full, edit_hunks, delete) inside an isolated temporary Git worktree with TypeCheckGate, PublicApiGate, and ProjectTestGate verification. Supports mode='refactor' (default: forbids editing test files and deleting files unless explicitly allowed in policy) and mode='lock_behavior' (characterization-test-only mode that forbids non-test edits and requires all 3 gates including an executable package.json#scripts.test). Never executes tests unless allowProjectTestExecution is explicitly true. Fast-forward merges only if all required gates pass; otherwise rolls back cleanly. Never runs git push. Rejects concurrent writes to the same workspace with WORKSPACE_BUSY.",
      inputSchema: applyVerifiedPatchWireSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (args, extra) => handleApplyVerifiedPatch(ctx, args, extra.signal),
  );
}
