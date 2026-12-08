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
  assessArchitectureArgsSchema,
  assessArchitectureWireSchema,
} from "../schemas/index.js";
import type { McpToolContext } from "../types.js";
import { executeCachedRead } from "./readCacheHelper.js";

async function handleAssessArchitecture(
  ctx: McpToolContext,
  rawArgs: unknown,
  signal: AbortSignal | undefined,
): Promise<CallToolResult> {
  const parsed = assessArchitectureArgsSchema.safeParse(rawArgs);
  if (!parsed.success) return formatValidationError(parsed.error);

  try {
    const sarifPaths = parsed.data.sarifPaths;
    const hasSarif = sarifPaths !== undefined && sarifPaths.length > 0;
    const includeDeadCode = parsed.data.includeDeadCode === true;
    const assessInput = {
      targetPath: parsed.data.workspacePath,
      ...(parsed.data.projectId !== undefined ? { projectId: parsed.data.projectId } : {}),
      ...(parsed.data.tsconfigPath !== undefined ? { tsconfigPath: parsed.data.tsconfigPath } : {}),
      ...(parsed.data.sinceDays !== undefined ? { sinceDays: parsed.data.sinceDays } : {}),
      ...(parsed.data.moduleDepth !== undefined ? { moduleDepth: parsed.data.moduleDepth } : {}),
      ...(hasSarif ? { sarifPaths } : {}),
      ...(includeDeadCode ? { includeDeadCode: true } : {}),
    };

    const scope = buildCanonicalCacheScope("assessArchitecture", {
      sinceDays: parsed.data.sinceDays,
      moduleDepth: parsed.data.moduleDepth,
      includeDeadCode: includeDeadCode ? true : undefined,
    });

    const cachedResult = await executeCachedRead(ctx, {
      workspacePath: parsed.data.workspacePath,
      projectId: parsed.data.projectId,
      tsconfigPath: parsed.data.tsconfigPath,
      scope,
      ...(hasSarif ? { bypassCache: true } : {}),
      signal,
      compute: () => ctx.app.assessArchitecture(assessInput),
    });

    if (!cachedResult.ok) {
      return formatToolError(cachedResult.error.code, cachedResult.error.message);
    }

    return formatToolSuccess({
      cached: cachedResult.value.cached,
      ...cachedResult.value.value,
    });
  } catch (error: unknown) {
    return formatUnexpectedToolError(error, ctx.logger, "assess_architecture");
  }
}

export function registerAssessTool(server: McpServer, ctx: McpToolContext): void {
  server.registerTool(
    "assess_architecture",
    {
      description:
        "Read-only. Defaults to pure Tier 0 static architecture quality and technical debt assessment (dependency graph/cycles, complexity, escape hatches, untested risks, shared contracts, module topology rollup, and bounded read-only Git evolution churn & co-change coupling). When includeDeadCode=true, runs opt-in read-only L2 dead-code scanning (knip / Go deadcode) to emit dead_code_bloat debt items. Never modifies files or executes target project scripts.",
      inputSchema: assessArchitectureWireSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (args, extra) => handleAssessArchitecture(ctx, args, extra.signal),
  );
}
