import { z } from "zod";
import type {
  PatchExecutionMode,
  PatchFileOperationInput,
  PatchIntent,
} from "../../modules/patching/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";

/**
 * Single owner of the patch operation entry contract.
 *
 * Both `adapters/cli` and `adapters/mcp` MUST consume these schemas; no adapter may
 * re-declare an operation union, because a second declaration silently drifts and
 * re-creates the "loose structure that lost the union branch conditions" defect.
 *
 * Domain policy (blast radius, path boundary, fingerprint staleness) stays in
 * `modules/patching/`; this module only owns entry shape validation.
 */

export const PATCH_OPERATION_KINDS = [
  "create",
  "replace_full",
  "edit_hunks",
  "delete",
] as const satisfies readonly PatchFileOperationInput["kind"][];
export type PatchOperationKind = (typeof PATCH_OPERATION_KINDS)[number];

export const PATCH_EXECUTION_MODES = [
  "refactor",
  "lock_behavior",
] as const satisfies readonly PatchExecutionMode[];

export const PATCH_INTENTS = [
  "extract_function",
  "split_module",
  "decouple_class",
  "decouple_state",
  "break_cycle",
  "add_characterization_tests",
  "general_refactor",
] as const satisfies readonly PatchIntent[];

const patchPathSchema = z
  .string()
  .trim()
  .regex(/\S/, "path must contain at least one non-whitespace character.")
  .describe("Workspace-relative POSIX path of the file this operation targets.");

const patchFingerprintSchema = z
  .string()
  .trim()
  .regex(/\S/, "expectedBeforeFingerprint must contain at least one non-whitespace character.")
  .describe(
    "SHA-256 fingerprint of the file's current UTF-8 content (CRLF normalized to LF). Read it with `fasc patch fingerprint <workspace> <file>` or the get_patch_fingerprint MCP tool.",
  );

const patchContentSchema = z.string().describe("Complete UTF-8 file content to write.");

const patchHunkSchema = z.strictObject({
  oldText: z.string().describe("Exact existing text; it must occur exactly once in the file."),
  newText: z.string().describe("Replacement text for oldText."),
});

const patchHunksSchema = z
  .array(patchHunkSchema)
  .min(1, "hunks must contain at least one entry.")
  .describe("Ordered, non-empty list of exact text replacements applied in sequence.");

export const patchOperationSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("create"),
    path: patchPathSchema,
    content: patchContentSchema,
  }),
  z.strictObject({
    kind: z.literal("replace_full"),
    path: patchPathSchema,
    expectedBeforeFingerprint: patchFingerprintSchema,
    content: patchContentSchema,
  }),
  z.strictObject({
    kind: z.literal("edit_hunks"),
    path: patchPathSchema,
    expectedBeforeFingerprint: patchFingerprintSchema,
    hunks: patchHunksSchema,
  }),
  z.strictObject({
    kind: z.literal("delete"),
    path: patchPathSchema,
    expectedBeforeFingerprint: patchFingerprintSchema,
  }),
]);

export const patchOperationsSchema = z
  .array(patchOperationSchema)
  .min(1, "operations must contain at least one entry.")
  .describe("Non-empty list of patch operations; exactly one union branch applies per entry.");

export const patchPolicySchema = z
  .strictObject({
    maxFiles: z.number().int().positive().optional(),
    maxTotalChangedLines: z.number().int().positive().optional(),
    allowDeleteFiles: z.boolean().optional(),
    allowTestFileEdits: z.boolean().optional(),
  })
  .describe("Optional blast-radius policy overrides; unset fields keep the module defaults.");

export type PatchInputIssueCode =
  | "INVALID_TYPE"
  | "UNEXPECTED_FIELD"
  | "VALUE_TOO_SMALL"
  | "UNKNOWN_OPERATION_KIND"
  | "INVALID_VALUE";

export interface PatchInputIssue {
  /** RFC 6901 JSON Pointer relative to the caller-supplied base pointer. */
  readonly pointer: string;
  readonly code: PatchInputIssueCode;
  readonly message: string;
}

interface ZodIssueLike {
  readonly code: string;
  readonly path: readonly PropertyKey[];
  readonly message: string;
  readonly keys?: readonly string[];
}

function escapePointerSegment(segment: string): string {
  return segment.replaceAll("~", "~0").replaceAll("/", "~1");
}

export function toJsonPointer(basePointer: string, path: readonly PropertyKey[]): string {
  let pointer = basePointer;
  for (const segment of path) {
    pointer = `${pointer}/${escapePointerSegment(String(segment))}`;
  }
  return pointer;
}

function mapIssueCode(code: string): PatchInputIssueCode {
  switch (code) {
    case "invalid_type":
      return "INVALID_TYPE";
    case "unrecognized_keys":
      return "UNEXPECTED_FIELD";
    case "too_small":
      return "VALUE_TOO_SMALL";
    case "invalid_union":
      return "UNKNOWN_OPERATION_KIND";
    default:
      return "INVALID_VALUE";
  }
}

export function toPatchInputIssues(
  error: z.ZodError,
  basePointer: string,
): readonly PatchInputIssue[] {
  const issues: PatchInputIssue[] = [];
  for (const issue of error.issues as readonly ZodIssueLike[]) {
    const pointer = toJsonPointer(basePointer, issue.path);
    const unexpectedKeys = issue.code === "unrecognized_keys" ? (issue.keys ?? []) : [];
    if (unexpectedKeys.length > 0) {
      for (const key of unexpectedKeys) {
        issues.push({
          pointer: `${pointer}/${escapePointerSegment(key)}`,
          code: "UNEXPECTED_FIELD",
          message: `Unrecognized field '${key}'.`,
        });
      }
      continue;
    }
    issues.push({ pointer, code: mapIssueCode(issue.code), message: issue.message });
  }
  return issues;
}

export function parsePatchOperations(
  value: unknown,
  basePointer: string,
): Result<readonly PatchFileOperationInput[], readonly PatchInputIssue[]> {
  const parsed = patchOperationsSchema.safeParse(value);
  if (!parsed.success) {
    return err(toPatchInputIssues(parsed.error, basePointer));
  }
  return ok(parsed.data);
}

export function formatPatchInputIssues(issues: readonly PatchInputIssue[]): string {
  return issues
    .map((issue) => `${issue.pointer.length > 0 ? issue.pointer : "<root>"}: ${issue.message}`)
    .join("; ");
}
