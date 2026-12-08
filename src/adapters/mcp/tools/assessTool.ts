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
    const assessInput = {
      targetPath: parsed.data.workspacePath,
      ...(parsed.data.projectId !== undefined ? { projectId: parsed.data.projectId } : {}),
      ...(parsed.data.tsconfigPath !== undefined ? { tsconfigPath: parsed.data.tsconfigPath } : {}),
      ...(parsed.data.sinceDays !== undefined ? { sinceDays: parsed.data.sinceDays } : {}),
      ...(parsed.data.moduleDepth !== undefined ? { moduleDepth: parsed.data.moduleDepth } : {}),
    };

    const scope = buildCanonicalCacheScope("assessArchitecture", {
      sinceDays: parsed.data.sinceDays,
      moduleDepth: parsed.data.moduleDepth,
    });

    const cachedResult = await executeCachedRead(ctx, {
      workspacePath: parsed.data.workspacePath,
      projectId: parsed.data.projectId,
      tsconfigPath: parsed.data.tsconfigPath,
      scope,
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
        "Read-only. Runs language-agnostic evidence-driven architecture quality and technical debt assessment combining static dependency graph/cycles, complexity, escape hatches, untested risks, shared contracts, module topology rollup (Ca/Ce/instability), and bounded read-only Git evolution churn & co-change coupling. Never modifies files or executes target project scripts.",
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
