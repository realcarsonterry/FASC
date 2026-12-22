import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { summarizeUnknownsByCategoryAndDirectory } from "../../../modules/analysis/public.js";
import type { AnalyzeWorkspaceReport } from "../../../workflows/analyze-workspace/index.js";
import { buildCanonicalCacheScope } from "../readCache.js";
import {
  formatToolError,
  formatToolSuccess,
  formatUnexpectedToolError,
  formatValidationError,
} from "../responseFormatter.js";
import {
  findReferencesArgsSchema,
  findReferencesWireSchema,
  listSymbolsArgsSchema,
  listSymbolsWireSchema,
  listUnknownsArgsSchema,
  listUnknownsWireSchema,
} from "../schemas/index.js";
import type { ListUnknownsArgs } from "../schemas/index.js";
import type { McpToolContext } from "../types.js";
import { executeCachedRead } from "./readCacheHelper.js";

const DEFAULT_UNKNOWN_LIST_LIMIT = 100;

async function handleListSymbols(
  ctx: McpToolContext,
  rawArgs: unknown,
  signal: AbortSignal | undefined,
): Promise<CallToolResult> {
  const parsed = listSymbolsArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return formatValidationError(parsed.error);
  }
  const args = parsed.data;

  try {
    const scope = buildCanonicalCacheScope("listSymbols", {
      file: args.file,
      kind: args.kind,
      exportedOnly: args.exportedOnly,
      offset: args.offset,
      limit: args.limit,
    });
    const input = {
      targetPath: args.workspacePath,
      ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
      ...(args.tsconfigPath !== undefined ? { tsconfigPath: args.tsconfigPath } : {}),
      ...(args.file !== undefined ? { file: args.file } : {}),
      ...(args.kind !== undefined ? { kind: args.kind } : {}),
      ...(args.exportedOnly !== undefined ? { exportedOnly: args.exportedOnly } : {}),
      ...(args.offset !== undefined ? { offset: args.offset } : {}),
      ...(args.limit !== undefined ? { limit: args.limit } : {}),
    };

    const cachedResult = await executeCachedRead(ctx, {
      workspacePath: args.workspacePath,
      projectId: args.projectId,
      tsconfigPath: args.tsconfigPath,
      scope,
      signal,
      compute: () => ctx.app.listSymbols(input),
    });

    if (!cachedResult.ok) {
      return formatToolError(cachedResult.error.code, cachedResult.error.message);
    }

    return formatToolSuccess({
      schemaVersion: "1.0",
      cached: cachedResult.value.cached,
      workspace: cachedResult.value.value.workspace,
      symbols: cachedResult.value.value.symbols,
    });
  } catch (error: unknown) {
    return formatUnexpectedToolError(error, ctx.logger, "list_symbols");
  }
}

async function handleFindReferences(
  ctx: McpToolContext,
  rawArgs: unknown,
  signal: AbortSignal | undefined,
): Promise<CallToolResult> {
  const parsed = findReferencesArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return formatValidationError(parsed.error);
  }
  const args = parsed.data;

  try {
    const scope = buildCanonicalCacheScope("findReferences", {
      symbolId: args.symbolId,
      includeDeclaration: args.includeDeclaration,
    });
    const input = {
      targetPath: args.workspacePath,
      symbolId: args.symbolId,
      ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
      ...(args.tsconfigPath !== undefined ? { tsconfigPath: args.tsconfigPath } : {}),
      ...(args.includeDeclaration !== undefined
        ? { includeDeclaration: args.includeDeclaration }
        : {}),
    };

    const cachedResult = await executeCachedRead(ctx, {
      workspacePath: args.workspacePath,
      projectId: args.projectId,
      tsconfigPath: args.tsconfigPath,
      scope,
      signal,
      compute: () => ctx.app.findReferences(input),
    });

    if (!cachedResult.ok) {
      return formatToolError(cachedResult.error.code, cachedResult.error.message);
    }

    return formatToolSuccess({
      schemaVersion: "1.0",
      cached: cachedResult.value.cached,
      workspace: cachedResult.value.value.workspace,
      references: cachedResult.value.value.references,
    });
  } catch (error: unknown) {
    return formatUnexpectedToolError(error, ctx.logger, "find_references");
  }
}

function projectUnknownsPage(
  report: AnalyzeWorkspaceReport,
  args: ListUnknownsArgs,
  cached: boolean,
) {
  const filtered = report.unknowns.items.filter((item) => {
    if (args.onlyBlocking === true && item.severity !== "blocking") {
      return false;
    }
    if (args.severity !== undefined && item.severity !== args.severity) {
      return false;
    }
    if (args.file !== undefined && item.file !== args.file) {
      return false;
    }
    return true;
  });

  const offset = args.offset ?? 0;
  const limit = args.limit ?? DEFAULT_UNKNOWN_LIST_LIMIT;
  const items = filtered.slice(offset, offset + limit);
  const { byDirectory, groups } = summarizeUnknownsByCategoryAndDirectory(filtered);
  const truncatedCount = Math.max(0, filtered.length - (offset + items.length));

  return {
    schemaVersion: "1.0" as const,
    cached,
    workspace: report.workspace,
    summary: {
      ...report.unknowns.summary,
      totalCount: report.unknowns.items.length,
      matchedCount: filtered.length,
      returnedCount: items.length,
      truncatedCount,
      byDirectory,
      groups,
    },
    total: filtered.length,
    offset,
    limit,
    hasMore: offset + items.length < filtered.length,
    items,
    limitations: report.limitations,
  };
}

async function handleListUnknowns(
  ctx: McpToolContext,
  rawArgs: unknown,
  signal: AbortSignal | undefined,
): Promise<CallToolResult> {
  const parsed = listUnknownsArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return formatValidationError(parsed.error);
  }
  const args = parsed.data;

  try {
    const analyzeInput = {
      targetPath: args.workspacePath,
      ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
      ...(args.tsconfigPath !== undefined ? { tsconfigPath: args.tsconfigPath } : {}),
    };

    const cachedResult = await executeCachedRead(ctx, {
      workspacePath: args.workspacePath,
      projectId: args.projectId,
      tsconfigPath: args.tsconfigPath,
      scope: "analyzeWorkspace",
      signal,
      compute: () => ctx.app.analyzeWorkspace(analyzeInput),
    });

    if (!cachedResult.ok) {
      return formatToolError(cachedResult.error.code, cachedResult.error.message);
    }

    return formatToolSuccess(
      projectUnknownsPage(cachedResult.value.value, args, cachedResult.value.cached),
    );
  } catch (error: unknown) {
    return formatUnexpectedToolError(error, ctx.logger, "list_unknowns");
  }
}

export function registerSymbolTools(server: McpServer, ctx: McpToolContext): void {
  server.registerTool(
    "list_symbols",
    {
      description:
        "Read-only. Lists top-level TypeScript declarations with line-independent SymbolIds, supporting file/kind/export filtering and bounded pagination. Never modifies files or executes target project scripts.",
      inputSchema: listSymbolsWireSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (args, extra) => handleListSymbols(ctx, args, extra.signal),
  );

  server.registerTool(
    "find_references",
    {
      description:
        "Read-only. Finds semantic TypeScript references (import/type/value/export) for a stable SymbolId with workspace-relative locations and single-line previews (never full source files). Never modifies files or executes target project scripts.",
      inputSchema: findReferencesWireSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (args, extra) => handleFindReferences(ctx, args, extra.signal),
  );

  server.registerTool(
    "list_unknowns",
    {
      description:
        "Read-only. Lists static analysis blind spots (dynamic_import, eval_call, new_function, unresolved_import, explicit_any) with severity and deterministic unknownIds. Never modifies files or executes target project scripts.",
      inputSchema: listUnknownsWireSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (args, extra) => handleListUnknowns(ctx, args, extra.signal),
  );
}
