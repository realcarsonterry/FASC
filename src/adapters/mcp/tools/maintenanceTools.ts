import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  formatToolError,
  formatToolSuccess,
  formatUnexpectedToolError,
  formatValidationError,
} from "../responseFormatter.js";
import {
  rollbackEvidenceArgsSchema,
  rollbackEvidenceWireSchema,
  sandboxMaintenanceArgsSchema,
  sandboxMaintenanceWireSchema,
} from "../schemas/index.js";
import type { McpToolContext } from "../types.js";

async function resolveWorkspaceKey(
  ctx: McpToolContext,
  workspacePath: string,
  tsconfigPath: string | undefined,
  signal: AbortSignal | undefined,
): Promise<
  | { readonly ok: true; readonly workspaceKey: string }
  | { readonly ok: false; readonly response: CallToolResult }
> {
  const doctor = await ctx.app.doctorWorkspace(
    tsconfigPath !== undefined
      ? { targetPath: workspacePath, tsconfigPath }
      : { targetPath: workspacePath },
  );
  if (signal?.aborted === true) {
    return {
      ok: false,
      response: formatToolError("REQUEST_CANCELLED", "Request was cancelled before execution."),
    };
  }
  if (!doctor.ok) {
    return { ok: false, response: formatToolError(doctor.error.code, doctor.error.message) };
  }
  return { ok: true, workspaceKey: doctor.value.descriptor.workspaceId };
}

async function handleSandboxMaintenance(
  ctx: McpToolContext,
  rawArgs: unknown,
  signal: AbortSignal | undefined,
): Promise<CallToolResult> {
  const parsed = sandboxMaintenanceArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return formatValidationError(parsed.error);
  }
  const args = parsed.data;
  const isWrite = args.action === "recover" && args.apply === true;

  try {
    let workspaceKey: string | null = null;
    if (isWrite) {
      const resolved = await resolveWorkspaceKey(ctx, args.workspacePath, args.tsconfigPath, signal);
      if (!resolved.ok) {
        return resolved.response;
      }
      workspaceKey = resolved.workspaceKey;
    }

    const leaseResult =
      isWrite && workspaceKey !== null
        ? ctx.guard.acquireWrite(workspaceKey, signal)
        : ctx.guard.acquireRead(signal);
    if (!leaseResult.ok) {
      return formatToolError(leaseResult.error.code, leaseResult.error.message);
    }
    const lease = leaseResult.value;

    try {
      if (args.action === "status") {
        const res = await ctx.app.sandboxStatus({
          workspacePath: args.workspacePath,
          ...(args.tsconfigPath !== undefined ? { tsconfigPath: args.tsconfigPath } : {}),
        });
        return res.ok
          ? formatToolSuccess(res.value)
          : formatToolError(res.error.code, res.error.message);
      }

      const res = await ctx.app.sandboxRecover({
        workspacePath: args.workspacePath,
        apply: args.apply === true,
        ...(args.tsconfigPath !== undefined ? { tsconfigPath: args.tsconfigPath } : {}),
        signal: lease.signal,
      });
      return res.ok
        ? formatToolSuccess(res.value)
        : formatToolError(res.error.code, res.error.message);
    } finally {
      lease.release();
    }
  } catch (error: unknown) {
    return formatUnexpectedToolError(error, ctx.logger, "sandbox_maintenance");
  }
}

async function handleRollbackEvidence(
  ctx: McpToolContext,
  rawArgs: unknown,
  signal: AbortSignal | undefined,
): Promise<CallToolResult> {
  const parsed = rollbackEvidenceArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return formatValidationError(parsed.error);
  }
  const args = parsed.data;
  const isWrite = args.apply === true;

  try {
    const resolved = await resolveWorkspaceKey(ctx, args.workspacePath, args.tsconfigPath, signal);
    if (!resolved.ok) {
      return resolved.response;
    }
    const workspaceKey = resolved.workspaceKey;

    const leaseResult = isWrite
      ? ctx.guard.acquireWrite(workspaceKey, signal)
      : ctx.guard.acquireRead(signal);
    if (!leaseResult.ok) {
      return formatToolError(leaseResult.error.code, leaseResult.error.message);
    }
    const lease = leaseResult.value;

    try {
      const res = await ctx.app.safeRollback({
        workspacePath: args.workspacePath,
        evidenceId: args.evidenceId,
        apply: isWrite,
        ...(args.tsconfigPath !== undefined ? { tsconfigPath: args.tsconfigPath } : {}),
        ...(args.authorName !== undefined ? { authorName: args.authorName } : {}),
        ...(args.authorEmail !== undefined ? { authorEmail: args.authorEmail } : {}),
        signal: lease.signal,
      });
      if (!res.ok) {
        return formatToolError(res.error.code, res.error.message);
      }
      if (!res.value.dryRun && res.value.revertCommitSha !== null) {
        ctx.readCache.invalidateWorkspace(workspaceKey);
        if (res.value.workspace.workspaceId !== workspaceKey) {
          ctx.readCache.invalidateWorkspace(res.value.workspace.workspaceId);
        }
      }
      return formatToolSuccess(res.value);
    } finally {
      lease.release();
    }
  } catch (error: unknown) {
    return formatUnexpectedToolError(error, ctx.logger, "rollback_evidence");
  }
}

export function registerMaintenanceTools(server: McpServer, ctx: McpToolContext): void {
  server.registerTool(
    "sandbox_maintenance",
    {
      description:
        "Inspects managed sandbox worktrees, orphan refact-mcp/tx/* branches, and cross-process write locks (action='status'), or recovers crash-orphaned managed resources (action='recover', defaults to read-only dryRun unless apply=true). When apply=true, only triple-verified managed worktrees, refact-mcp/tx/* branches, and stale dead-PID locks are cleaned; never touches user branches or unmanaged directories.",
      inputSchema: sandboxMaintenanceWireSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (args, extra) => handleSandboxMaintenance(ctx, args, extra.signal),
  );

  server.registerTool(
    "rollback_evidence",
    {
      description:
        "Non-destructively reverts a previously committed refactoring by evidenceId using git revert --no-edit (defaults to read-only dryRun preview unless apply=true). Verifies clean working tree, attached branch, workspace match, and commit ancestry. Automatically runs git revert --abort on conflict. Never runs git reset --hard or git push. Writes a new sanitized rollback evidence record on apply and invalidates read cache.",
      inputSchema: rollbackEvidenceWireSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (args, extra) => handleRollbackEvidence(ctx, args, extra.signal),
  );
}
