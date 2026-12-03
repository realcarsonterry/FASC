import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { AnalyzeWorkspaceReport } from "../../../workflows/analyze-workspace/index.js";
import {
  formatToolError,
  formatToolSuccess,
  formatUnexpectedToolError,
  formatValidationError,
} from "../responseFormatter.js";
import {
  dependencySummaryArgsSchema,
  dependencySummaryWireSchema,
  openWorkspaceArgsSchema,
  openWorkspaceWireSchema,
} from "../schemas/index.js";
import type { DependencySummaryArgs } from "../schemas/index.js";
import type { McpToolContext } from "../types.js";
import { executeCachedRead } from "./readCacheHelper.js";

const DEFAULT_TOP_HOTSPOTS_LIMIT = 20;

async function handleOpenWorkspace(
  ctx: McpToolContext,
  rawArgs: unknown,
  signal: AbortSignal | undefined,
): Promise<CallToolResult> {
  const parsed = openWorkspaceArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return formatValidationError(parsed.error);
  }

  const leaseResult = ctx.guard.acquireRead(signal);
  if (!leaseResult.ok) {
    return formatToolError(leaseResult.error.code, leaseResult.error.message);
  }
  const lease = leaseResult.value;

  try {
    const input =
      parsed.data.tsconfigPath !== undefined
        ? { targetPath: parsed.data.workspacePath, tsconfigPath: parsed.data.tsconfigPath }
        : { targetPath: parsed.data.workspacePath };

    const report = await ctx.app.doctorWorkspace(input);
    if (lease.signal.aborted) {
      return formatToolError("REQUEST_CANCELLED", "Request was cancelled before completion.");
    }
    if (!report.ok) {
      return formatToolError(report.error.code, report.error.message);
    }

    return formatToolSuccess({
      schemaVersion: "1.0",
      workspace: report.value.descriptor,
      status: report.value.status,
      checks: report.value.checks,
    });
  } catch (error: unknown) {
    return formatUnexpectedToolError(error, ctx.logger, "open_workspace");
  } finally {
    lease.release();
  }
}

function projectDependencySummary(
  report: AnalyzeWorkspaceReport,
  args: DependencySummaryArgs,
  cached: boolean,
) {
  const topLimit = args.topHotspotsLimit ?? DEFAULT_TOP_HOTSPOTS_LIMIT;
  const includeEdges = args.includeEdges === true;
  return {
    schemaVersion: "1.0" as const,
    cached,
    workspace: report.workspace,
    health: report.health,
    hotspotFormula: report.dependencyGraph.hotspotFormula,
    summary: report.dependencyGraph.summary,
    cycles: report.dependencyGraph.cycles,
    topHotspots: report.dependencyGraph.hotspots.slice(0, topLimit),
    unknownsSummary: report.unknowns.summary,
    ...(includeEdges ? { edges: report.dependencyGraph.edges } : {}),
    limitations: report.limitations,
  };
}

async function handleGetDependencySummary(
  ctx: McpToolContext,
  rawArgs: unknown,
  signal: AbortSignal | undefined,
): Promise<CallToolResult> {
  const parsed = dependencySummaryArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return formatValidationError(parsed.error);
  }

  try {
    const analyzeInput =
      parsed.data.tsconfigPath !== undefined
        ? { targetPath: parsed.data.workspacePath, tsconfigPath: parsed.data.tsconfigPath }
        : { targetPath: parsed.data.workspacePath };

    const cachedResult = await executeCachedRead(ctx, {
      workspacePath: parsed.data.workspacePath,
      tsconfigPath: parsed.data.tsconfigPath,
      scope: "analyzeWorkspace",
      signal,
      compute: () => ctx.app.analyzeWorkspace(analyzeInput),
    });

    if (!cachedResult.ok) {
      return formatToolError(cachedResult.error.code, cachedResult.error.message);
    }

    return formatToolSuccess(
      projectDependencySummary(cachedResult.value.value, parsed.data, cachedResult.value.cached),
    );
  } catch (error: unknown) {
    return formatUnexpectedToolError(error, ctx.logger, "get_dependency_summary");
  }
}

export function registerWorkspaceTools(server: McpServer, ctx: McpToolContext): void {
  server.registerTool(
    "open_workspace",
    {
      description:
        "Read-only. Validates workspace path boundaries and tsconfig readability, returning immutable WorkspaceDescriptor, health checks, and current revision fingerprint. Never modifies files or executes target project scripts.",
      inputSchema: openWorkspaceWireSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (args, extra) => handleOpenWorkspace(ctx, args, extra.signal),
  );

  server.registerTool(
    "get_dependency_summary",
    {
      description:
        "Read-only. Computes TypeScript dependency graph summary, Tarjan SCC cycles, top hotspot metrics, and static unknown counts (never returns full source files). Never modifies files or executes target project scripts.",
      inputSchema: dependencySummaryWireSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (args, extra) => handleGetDependencySummary(ctx, args, extra.signal),
  );
}
