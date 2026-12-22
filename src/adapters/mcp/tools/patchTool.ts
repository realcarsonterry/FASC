import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { ZodError } from "zod";
import { formatPatchInputIssues, toPatchInputIssues } from "../../contracts/public.js";
import type {
  PatchBlastRadiusPolicy,
  PatchExecutionMode,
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
  sanitizeMcpMessage,
} from "../responseFormatter.js";
import { buildPublicApiScopeInput, buildTestExecutionInput } from "../schemas/common.js";
import { applyVerifiedPatchArgsSchema, applyVerifiedPatchWireSchema } from "../schemas/index.js";
import type { ApplyVerifiedPatchArgs } from "../schemas/index.js";
import type { McpToolContext } from "../types.js";
import { buildMcpExecutionAuthorization } from "./mcpExecutionAuth.js";

type DependencyStrategyInput = NonNullable<ExecuteSafeRefactorStepInput["dependencyStrategy"]>;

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
    scope:
      record.scope.operation === "delete"
        ? {
            operation: "delete" as const,
            projectId: record.scope.projectId,
            revision: record.scope.revision,
            file: record.scope.file,
            riskReasons: record.scope.riskReasons,
          }
        : {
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

function buildPatchTransform(args: ApplyVerifiedPatchArgs): ExecuteSafeRefactorStepInput["transform"] {
  const mode: PatchExecutionMode = args.mode ?? "refactor";
  const intent: PatchIntent =
    args.intent ?? (mode === "lock_behavior" ? "add_characterization_tests" : "general_refactor");
  const policy = mapPolicy(args.policy);
  return {
    kind: "verifiedPatch",
    mode,
    intent,
    operations: args.operations,
    ...(policy !== undefined ? { policy } : {}),
  };
}

function buildStepInput(
  args: ApplyVerifiedPatchArgs,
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
    toolName: "apply_verified_patch",
    ...(args.testExecutionReason !== undefined ? { testReason: args.testExecutionReason } : {}),
  });

  return {
    targetPath: args.workspacePath,
    transform: buildPatchTransform(args),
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
    ...(args.typecheckEngine !== undefined ? { typecheckEngine: args.typecheckEngine } : {}),
    ...(executionAuthorization !== undefined ? { executionAuthorization } : {}),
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
  if (outcome.status === "blocked" && outcome.reason.code === "REPO_WRITE_LOCKED") {
    return formatToolError("WORKSPACE_BUSY", outcome.reason.message);
  }
  return formatToolJsonError(outcome);
}

/**
 * Renders entry-argument violations as the SAME structured issue shape that
 * `describe_patch_contract` returns (`pointer` + `code` + `message`), so a client can
 * consume one error model.
 *
 * Reachability is deliberately narrow: `operations` violations never reach this function
 * because the advertised `inputSchema` already carries the full per-branch `oneOf` union and
 * the MCP SDK rejects them with JSON-RPC `-32602` before the handler runs. Only arguments
 * that the advertised wire schema accepts but the stricter internal schema rejects (for
 * example an empty `workspacePath`, or an approval scope missing both `planFingerprint` and
 * `touchedFiles`) land here.
 */
function formatArgsIssues(error: ZodError): CallToolResult {
  const issues = toPatchInputIssues(error, "");
  return formatToolJsonError({
    schemaVersion: "1.0",
    ok: false,
    error: {
      code: "INVALID_ARGUMENTS",
      message: sanitizeMcpMessage(formatPatchInputIssues(issues)),
    },
    issues,
  });
}

async function handleApplyVerifiedPatch(
  ctx: McpToolContext,
  rawArgs: unknown,
  signal: AbortSignal | undefined,
): Promise<CallToolResult> {
  const parsed = applyVerifiedPatchArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return formatArgsIssues(parsed.error);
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
        "WRITE OPERATION (rollback-safe Git worktree transaction; supports dryRun: true for zero-write preview). Applies a bounded, fingerprint-verified multi-file patch (create, replace_full, edit_hunks, delete) inside an isolated temporary Git worktree with TypeCheckGate, PublicApiGate, and ProjectTestGate verification. Supports mode='refactor' (default: forbids editing test files and deleting files unless explicitly allowed in policy) and mode='lock_behavior' (characterization-test-only mode that forbids non-test edits and requires all 3 gates including an executable package.json#scripts.test). Never executes tests unless allowProjectTestExecution is explicitly true. Fast-forward merges only if all required gates pass; otherwise rolls back cleanly. Never runs git push. Rejects concurrent writes to the same workspace with WORKSPACE_BUSY. ERROR SURFACE: the advertised inputSchema enforces the full per-branch union, so `operations` violations are rejected by the MCP SDK with JSON-RPC -32602 before this handler runs (the SDK surfaces it as an isError tool result whose text is the raw protocol message with dot-separated paths and no issue code). Arguments that pass the wire schema but fail the stricter internal schema return an isError tool result carrying `issues[{pointer, code, message}]` identical in shape to describe_patch_contract. Structured JSON Pointer errors for `operations` are only available from describe_patch_contract and the CLI `--patch-file` entry.",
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
