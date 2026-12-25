import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { ZodError } from "zod";
import {
  formatPatchContractHelp,
  formatPatchInputIssues,
  getPatchContractExample,
  getPatchContractSchemaDocument,
  parsePatchOperations,
  toPatchInputIssues,
} from "../../contracts/public.js";
import {
  formatToolError,
  formatToolJsonError,
  formatToolSuccess,
  formatUnexpectedToolError,
  sanitizeMcpMessage,
} from "../responseFormatter.js";
import {
  describePatchContractArgsSchema,
  describePatchContractWireSchema,
  getPatchFingerprintArgsSchema,
  getPatchFingerprintWireSchema,
} from "../schemas/index.js";
import type { McpToolContext } from "../types.js";

interface PatchContractValidation {
  readonly ok: boolean;
  readonly issues: readonly {
    readonly pointer: string;
    readonly code: string;
    readonly message: string;
  }[];
}

function buildContractPayload(candidate: unknown): Record<string, unknown> {
  const contract: Record<string, unknown> = {
    schemaVersion: "1.0",
    contract: getPatchContractSchemaDocument(),
    example: getPatchContractExample(),
    help: formatPatchContractHelp(),
  };
  if (candidate === undefined) {
    return { ...contract, validation: null };
  }
  const parsed = parsePatchOperations(candidate, "/operations");
  const validation: PatchContractValidation = parsed.ok
    ? { ok: true, issues: [] }
    : { ok: false, issues: parsed.error };
  return { ...contract, validation };
}

function handleDescribePatchContract(ctx: McpToolContext, rawArgs: unknown): CallToolResult {
  try {
    // The MCP SDK validates `rawArgs` against `describePatchContractWireSchema` before this
    // handler runs and rejects violations with JSON-RPC -32602 (see `validateToolInput`).
    // `describePatchContractArgsSchema` is that very same object (`patchSchemas.ts`), so this
    // re-parse can never fail and there is deliberately no validation-error branch here.
    const args = describePatchContractArgsSchema.parse(rawArgs);
    return formatToolSuccess(buildContractPayload(args.candidateOperations));
  } catch (error: unknown) {
    return formatUnexpectedToolError(error, ctx.logger, "describe_patch_contract");
  }
}

function formatFingerprintArgsIssues(error: ZodError): CallToolResult {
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

async function handleGetPatchFingerprint(
  ctx: McpToolContext,
  rawArgs: unknown,
  signal: AbortSignal | undefined,
): Promise<CallToolResult> {
  const parsed = getPatchFingerprintArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return formatFingerprintArgsIssues(parsed.error);
  }

  const leaseResult = ctx.guard.acquireRead(signal);
  if (!leaseResult.ok) {
    return formatToolError(leaseResult.error.code, leaseResult.error.message);
  }
  const lease = leaseResult.value;
  try {
    const result = ctx.app.readPatchFingerprint({
      workspacePath: parsed.data.workspacePath,
      filePath: parsed.data.filePath,
    });
    return result.ok
      ? formatToolSuccess(result.value)
      : formatToolError(result.error.code, result.error.message);
  } catch (error: unknown) {
    return formatUnexpectedToolError(error, ctx.logger, "get_patch_fingerprint");
  } finally {
    lease.release();
  }
}

export function registerPatchContractTools(server: McpServer, ctx: McpToolContext): void {
  server.registerTool(
    "describe_patch_contract",
    {
      description:
        "READ-ONLY. Returns the single shared CLI/MCP patch contract: the exact JSON Schema enforced by the real parser (per-branch oneOf with required fields and additionalProperties=false), a ready-to-edit example document, and derived help text. When candidateOperations is supplied, the response also carries structured validation issues with exact RFC 6901 JSON Pointers (for example /operations/0/expectedBeforeFingerprint) so clients can validate a patch without reading source. Never writes and never executes target code.",
      inputSchema: describePatchContractWireSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (args) => handleDescribePatchContract(ctx, args),
  );

  server.registerTool(
    "get_patch_fingerprint",
    {
      description:
        "READ-ONLY. Returns the SHA-256 content fingerprint (UTF-8, CRLF normalized to LF, no trailing-newline normalization) of a workspace-relative file — the exact value patch operations must pass as expectedBeforeFingerprint. Returns exists=false with a null fingerprint for an absent file and rejects paths that escape the workspace boundary. Never writes and never returns host absolute paths. ERROR SURFACE: wire-schema violations (missing/non-string/extra fields) are rejected by the MCP SDK with JSON-RPC -32602 before this handler runs; arguments that pass the wire schema but fail strict validation (for example empty or whitespace-only workspacePath/filePath) return an isError tool result carrying structured `issues[{pointer, code, message}]` identical in shape to apply_verified_patch; business failures (such as workspace-escaping paths) return `{ ok: false, error: { code, message } }` (for example INVALID_FILE_PATH).",
      inputSchema: getPatchFingerprintWireSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (args, extra) => handleGetPatchFingerprint(ctx, args, extra.signal),
  );
}
