import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type {
  AnalyzeWorkspaceReport,
  DoctorWorkspaceInput,
} from "../../../workflows/analyze-workspace/index.js";
import { buildCanonicalCacheScope } from "../readCache.js";
import {
  formatToolError,
  formatToolSuccess,
  formatUnexpectedToolError,
  formatValidationError,
} from "../responseFormatter.js";
import { buildPublicApiScopeInput } from "../schemas/common.js";
import {
  dependencySummaryArgsSchema,
  dependencySummaryWireSchema,
  discoverWorkspaceArgsSchema,
  discoverWorkspaceWireSchema,
  openWorkspaceArgsSchema,
  openWorkspaceWireSchema,
} from "../schemas/index.js";
import type { DependencySummaryArgs, OpenWorkspaceArgs } from "../schemas/index.js";
import type { McpToolContext } from "../types.js";
import { buildMcpExecutionAuthorization } from "./mcpExecutionAuth.js";
import { executeCachedRead } from "./readCacheHelper.js";

const DEFAULT_TOP_HOTSPOTS_LIMIT = 20;

function mapOpenWorkspaceDependencyStrategy(
  raw: OpenWorkspaceArgs["dependencyStrategy"],
): DoctorWorkspaceInput["dependencyStrategy"] {
  if (raw === undefined) return undefined;
  if (raw.kind === "none") return { kind: "none" };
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

function buildDoctorInputFromOpenWorkspace(args: OpenWorkspaceArgs): DoctorWorkspaceInput {
  const dependencyStrategy = mapOpenWorkspaceDependencyStrategy(args.dependencyStrategy);
  const executionAuthorization = buildMcpExecutionAuthorization({
    allowProjectTests: args.allowProjectTestExecution === true,
    allowLocalToolchain: args.allowLocalToolchainExecution === true,
    toolName: "open_workspace",
  });
  return {
    targetPath: args.workspacePath,
    ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
    ...(args.tsconfigPath !== undefined ? { tsconfigPath: args.tsconfigPath } : {}),
    ...(args.explainGates === true ? { explainGates: true } : {}),
    ...(dependencyStrategy !== undefined ? { dependencyStrategy } : {}),
    ...buildPublicApiScopeInput(args),
    ...(args.typecheckEngine !== undefined ? { typecheckEngine: args.typecheckEngine } : {}),
    ...(executionAuthorization !== undefined ? { executionAuthorization } : {}),
  };
}

async function handleOpenWorkspace(
  ctx: McpToolContext,
  rawArgs: unknown,
  signal: AbortSignal | undefined,
): Promise<CallToolResult> {
  const parsed = openWorkspaceArgsSchema.safeParse(rawArgs);
  if (!parsed.success) return formatValidationError(parsed.error);

  const leaseResult = ctx.guard.acquireRead(signal);
  if (!leaseResult.ok) {
    return formatToolError(leaseResult.error.code, leaseResult.error.message);
  }
  const lease = leaseResult.value;

  try {
    const input = buildDoctorInputFromOpenWorkspace(parsed.data);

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
      ...(report.value.capabilities !== undefined ? { capabilities: report.value.capabilities } : {}),
      ...(report.value.gatePlan !== undefined ? { gatePlan: report.value.gatePlan } : {}),
    });
  } catch (error: unknown) {
    return formatUnexpectedToolError(error, ctx.logger, "open_workspace");
  } finally {
    lease.release();
  }
}

async function handleDiscoverWorkspace(
  ctx: McpToolContext,
  rawArgs: unknown,
  signal: AbortSignal | undefined,
): Promise<CallToolResult> {
  const parsed = discoverWorkspaceArgsSchema.safeParse(rawArgs);
  if (!parsed.success) return formatValidationError(parsed.error);

  try {
    const discoverInput =
      parsed.data.tsconfigPath !== undefined
        ? { targetPath: parsed.data.workspacePath, tsconfigPath: parsed.data.tsconfigPath }
        : { targetPath: parsed.data.workspacePath };

    const cachedResult = await executeCachedRead(ctx, {
      workspacePath: parsed.data.workspacePath,
      tsconfigPath: parsed.data.tsconfigPath,
      scope: "discoverWorkspace",
      signal,
      compute: () => ctx.app.discoverWorkspace(discoverInput),
    });

    if (!cachedResult.ok) {
      return formatToolError(cachedResult.error.code, cachedResult.error.message);
    }

    return formatToolSuccess({
      cached: cachedResult.value.cached,
      ...cachedResult.value.value,
    });
  } catch (error: unknown) {
    return formatUnexpectedToolError(error, ctx.logger, "discover_workspace");
  }
}

function projectDependencySummary(
  report: AnalyzeWorkspaceReport,
  args: DependencySummaryArgs,
  cached: boolean,
) {
  const topLimit = args.topHotspotsLimit ?? DEFAULT_TOP_HOTSPOTS_LIMIT;
  const includeEdges = args.includeEdges === true;
  const graph = report.dependencyGraph;
  return {
    schemaVersion: "1.0" as const,
    cached,
    ...(report.projectScope !== undefined ? { projectScope: report.projectScope } : {}),
    workspace: report.workspace,
    health: report.health,
    ...(graph.view !== undefined ? { view: graph.view } : {}),
    hotspotFormula: graph.hotspotFormula,
    summary: graph.summary,
    cycles: graph.cycles,
    ...(graph.selfLoops !== undefined ? { selfLoops: graph.selfLoops } : {}),
    ...(graph.packageEdges !== undefined ? { packageEdges: graph.packageEdges } : {}),
    ...(graph.fileToPackageEdges !== undefined
      ? { fileToPackageEdges: graph.fileToPackageEdges }
      : {}),
    ...(graph.fileLevelImpactIncomplete === true ? { fileLevelImpactIncomplete: true } : {}),
    topHotspots: graph.hotspots.slice(0, topLimit),
    unknownsSummary: report.unknowns.summary,
    ...(report.workspaceSummary !== undefined ? { workspaceSummary: report.workspaceSummary } : {}),
    ...(report.byProject !== undefined ? { byProject: report.byProject } : {}),
    ...(report.contractSummary !== undefined ? { contractSummary: report.contractSummary } : {}),
    ...(includeEdges ? { edges: graph.edges } : {}),
    limitations: report.limitations,
  };
}

async function handleGetDependencySummary(
  ctx: McpToolContext,
  rawArgs: unknown,
  signal: AbortSignal | undefined,
): Promise<CallToolResult> {
  const parsed = dependencySummaryArgsSchema.safeParse(rawArgs);
  if (!parsed.success) return formatValidationError(parsed.error);

  try {
    const analyzeInput = {
      targetPath: parsed.data.workspacePath,
      ...(parsed.data.projectId !== undefined ? { projectId: parsed.data.projectId } : {}),
      ...(parsed.data.tsconfigPath !== undefined ? { tsconfigPath: parsed.data.tsconfigPath } : {}),
      ...(parsed.data.view !== undefined ? { view: parsed.data.view } : {}),
      ...(parsed.data.unknownsLimit !== undefined ? { unknownsLimit: parsed.data.unknownsLimit } : {}),
      ...(parsed.data.onlyBlocking === true ? { onlyBlocking: true } : {}),
    };
    const scope = buildCanonicalCacheScope("analyzeWorkspace", {
      view: parsed.data.view,
      unknownsLimit: parsed.data.unknownsLimit,
      onlyBlocking: parsed.data.onlyBlocking,
    });

    const cachedResult = await executeCachedRead(ctx, {
      workspacePath: parsed.data.workspacePath,
      projectId: parsed.data.projectId,
      tsconfigPath: parsed.data.tsconfigPath,
      scope,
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
        "Read-only. Validates workspace path boundaries and project configs, returning immutable WorkspaceDescriptor, health checks, capabilities, stack inventory, and current revision fingerprint. Never modifies files or executes target project scripts.",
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
    "discover_workspace",
    {
      description:
        "Read-only. Performs Tier 0 static polyglot workspace discovery: all detected ProjectUnits, full-repo language composition & ratios, declarative stack fingerprints, honest supportLevel ('full_control_plane', 'readonly_graph', or 'inventory_only'), capabilities, deterministic cross-language contracts (OpenAPI/Protobuf/SQL), and unmanagedPaths. Never modifies files or executes target code.",
      inputSchema: discoverWorkspaceWireSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (args, extra) => handleDiscoverWorkspace(ctx, args, extra.signal),
  );

  server.registerTool(
    "get_dependency_summary",
    {
      description:
        "Read-only. Computes dependency graph summary, Tarjan SCC cycles, top hotspot metrics, and static unknown counts for a single projectId or aggregated across a polyglot workspace (with fault isolation and contract impact links). Never modifies files or executes target project scripts.",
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
