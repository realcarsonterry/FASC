import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { buildCanonicalCacheScope } from "../readCache.js";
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
  getRefactorSliceArgsSchema,
  getRefactorSliceWireSchema,
} from "../schemas/index.js";
import type { McpToolContext } from "../types.js";
import { executeCachedRead } from "./readCacheHelper.js";

const DEFAULT_SLICE_MAX_CONSUMERS = 50;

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
    const sarifPaths = args.sarifPaths;
    const hasSarif = sarifPaths !== undefined && sarifPaths.length > 0;
    const planInput = {
      targetPath: args.workspacePath,
      ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
      ...(args.tsconfigPath !== undefined ? { tsconfigPath: args.tsconfigPath } : {}),
      ...(hasSarif ? { sarifPaths } : {}),
    };

    const cachedResult = await executeCachedRead(ctx, {
      workspacePath: args.workspacePath,
      projectId: args.projectId,
      tsconfigPath: args.tsconfigPath,
      scope: "planRefactor",
      ...(hasSarif ? { bypassCache: true } : {}),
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
      const recordResult = await ctx.app.getEvidence({ evidenceId: args.evidenceId });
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
    const pageResult = await ctx.app.listEvidenceSummaries(listInput);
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

async function handleGetRefactorSlice(
  ctx: McpToolContext,
  rawArgs: unknown,
  signal: AbortSignal | undefined,
): Promise<CallToolResult> {
  const parsed = getRefactorSliceArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return formatValidationError(parsed.error);
  }
  const args = parsed.data;

  try {
    const effectiveMaxConsumers = args.maxConsumers ?? DEFAULT_SLICE_MAX_CONSUMERS;
    const scope = buildCanonicalCacheScope("getRefactorSlice", {
      file: args.file,
      symbolId: args.symbolId,
      maxConsumers: effectiveMaxConsumers,
    });
    const sliceInput = {
      targetPath: args.workspacePath,
      file: args.file,
      maxConsumers: effectiveMaxConsumers,
      ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
      ...(args.tsconfigPath !== undefined ? { tsconfigPath: args.tsconfigPath } : {}),
      ...(args.symbolId !== undefined ? { symbolId: args.symbolId } : {}),
    };

    const cachedResult = await executeCachedRead(ctx, {
      workspacePath: args.workspacePath,
      projectId: args.projectId,
      tsconfigPath: args.tsconfigPath,
      scope,
      signal,
      compute: () => ctx.app.getRefactorSlice(sliceInput),
    });

    if (!cachedResult.ok) {
      return formatToolError(cachedResult.error.code, cachedResult.error.message);
    }

    return formatToolSuccess({
      schemaVersion: "1.0",
      cached: cachedResult.value.cached,
      workspace: cachedResult.value.value.workspace,
      slice: cachedResult.value.value.slice,
    });
  } catch (error: unknown) {
    return formatUnexpectedToolError(error, ctx.logger, "get_refactor_slice");
  }
}

export function registerPlanAndEvidenceTools(server: McpServer, ctx: McpToolContext): void {
  server.registerTool(
    "generate_refactor_plan",
    {
      description:
        "Read-only. Builds a conservative bottom-up TypeScript micro-refactoring plan with ordered executable workOrders (auto-prepending lock_behavior characterization test orders for untested hotspots/cycles), isolating static dependency cycles and blocking unknowns. Never modifies files or executes target project scripts.",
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
    "get_refactor_slice",
    {
      description:
        "Read-only. Extracts a high-signal surgical refactor slice for one TypeScript file: complexity & escape hatch summary, top-level symbols, cohesive split clusters, shared mutable state / helper bottlenecks, minimal cycle-break hints, bounded external consumers (including export *), tsconfig paths/baseUrl summary, discovered related test files, and file unknowns. Never returns raw source code blocks or modifies files.",
      inputSchema: getRefactorSliceWireSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (args, extra) => handleGetRefactorSlice(ctx, args, extra.signal),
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
