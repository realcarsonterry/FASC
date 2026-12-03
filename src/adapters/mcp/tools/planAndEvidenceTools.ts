import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  formatToolError,
  formatToolSuccess,
  formatUnexpectedToolError,
  formatValidationError,
} from "../responseFormatter.js";
import {
  generateRefactorPlanArgsSchema,
  generateRefactorPlanWireSchema,
  getEvidenceArgsSchema,
  getEvidenceWireSchema,
} from "../schemas/index.js";
import type { McpToolContext } from "../types.js";
import { executeCachedRead } from "./readCacheHelper.js";

async function handleGenerateRefactorPlan(
  ctx: McpToolContext,
  rawArgs: unknown,
  signal: AbortSignal | undefined,
): Promise<CallToolResult> {
  const parsed = generateRefactorPlanArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return formatValidationError(parsed.error);
  }
  const args = parsed.data;

  try {
    const planInput =
      args.tsconfigPath !== undefined
        ? { targetPath: args.workspacePath, tsconfigPath: args.tsconfigPath }
        : { targetPath: args.workspacePath };

    const cachedResult = await executeCachedRead(ctx, {
      workspacePath: args.workspacePath,
      tsconfigPath: args.tsconfigPath,
      scope: "planRefactor",
      signal,
      compute: () => ctx.app.planRefactor(planInput),
    });

    if (!cachedResult.ok) {
      return formatToolError(cachedResult.error.code, cachedResult.error.message);
    }

    return formatToolSuccess({
      cached: cachedResult.value.cached,
      ...cachedResult.value.value,
    });
  } catch (error: unknown) {
    return formatUnexpectedToolError(error, ctx.logger, "generate_refactor_plan");
  }
}

async function handleGetEvidence(
  ctx: McpToolContext,
  rawArgs: unknown,
  signal: AbortSignal | undefined,
): Promise<CallToolResult> {
  const parsed = getEvidenceArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return formatValidationError(parsed.error);
  }
  const args = parsed.data;

  const leaseResult = ctx.guard.acquireRead(signal);
  if (!leaseResult.ok) {
    return formatToolError(leaseResult.error.code, leaseResult.error.message);
  }
  const lease = leaseResult.value;

  try {
    if (args.evidenceId !== undefined) {
      const recordResult = ctx.app.getEvidence({ evidenceId: args.evidenceId });
      if (!recordResult.ok) {
        return formatToolError(recordResult.error.code, recordResult.error.message);
      }
      return formatToolSuccess({
        schemaVersion: "1.0",
        mode: "record",
        record: recordResult.value,
      });
    }

    const listInput = {
      ...(args.offset !== undefined ? { offset: args.offset } : {}),
      ...(args.limit !== undefined ? { limit: args.limit } : {}),
    };
    const pageResult = ctx.app.listEvidenceSummaries(listInput);
    if (!pageResult.ok) {
      return formatToolError(pageResult.error.code, pageResult.error.message);
    }
    return formatToolSuccess({
      schemaVersion: "1.0",
      mode: "list",
      page: pageResult.value,
    });
  } catch (error: unknown) {
    return formatUnexpectedToolError(error, ctx.logger, "get_evidence");
  } finally {
    lease.release();
  }
}

export function registerPlanAndEvidenceTools(server: McpServer, ctx: McpToolContext): void {
  server.registerTool(
    "generate_refactor_plan",
    {
      description:
        "Read-only. Builds a conservative bottom-up TypeScript micro-refactoring plan that isolates static dependency cycles and blocking unknowns, including current type diagnostics. Never modifies files or executes target project scripts.",
      inputSchema: generateRefactorPlanWireSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (args, extra) => handleGenerateRefactorPlan(ctx, args, extra.signal),
  );

  server.registerTool(
    "get_evidence",
    {
      description:
        "Read-only. Reads sanitized refactoring audit evidence by evidenceId, or lists paginated evidence summaries when evidenceId is omitted. Contains only metadata, gate reports, and redacted paths (never source code or secrets).",
      inputSchema: getEvidenceWireSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (args, extra) => handleGetEvidence(ctx, args, extra.signal),
  );
}
