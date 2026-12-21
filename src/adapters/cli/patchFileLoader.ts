import fs from "node:fs";
import { z } from "zod";
import type {
  PatchBlastRadiusPolicy,
  PatchExecutionMode,
  PatchFileOperationInput,
  PatchIntent,
} from "../../modules/patching/public.js";
import {
  PATCH_EXECUTION_MODES,
  PATCH_INTENTS,
  formatPatchInputIssues,
  parsePatchOperations,
  patchPolicySchema,
  toPatchInputIssues,
} from "../contracts/public.js";
import type { PatchInputIssue } from "../contracts/public.js";
import type { CliIo } from "./types.js";

const DEPENDENCY_STRATEGY_KINDS = ["none", "node-path-readonly", "explicit-install"] as const;
const SUPPORTED_PACKAGE_MANAGERS = ["npm", "pnpm", "yarn"] as const;

/**
 * CLI-only patch-file envelope.
 *
 * The operation union itself is NOT declared here: it is owned by
 * `src/adapters/contracts/` and consumed through `parsePatchOperations`, so the CLI
 * array short form and the MCP shell cannot drift into two different contracts.
 * `operations` stays `unknown` on purpose so the shared parser (not this envelope)
 * owns operation-level pointers and messages.
 */
const patchFileEnvelopeSchema = z.strictObject({
  mode: z.enum(PATCH_EXECUTION_MODES).optional(),
  intent: z.enum(PATCH_INTENTS).optional(),
  operations: z.unknown(),
  policy: patchPolicySchema.optional(),
});

export const patchCliOptionsSchema = z
  .object({
    workspace: z.string().trim().min(1, "Workspace path must be non-empty."),
    patchFile: z.string().trim().min(1, "--patch-file must be a non-empty path."),
    project: z.string().trim().min(1).optional(),
    tsconfig: z.string().trim().min(1).optional(),
    mode: z.enum(PATCH_EXECUTION_MODES).optional(),
    intent: z.enum(PATCH_INTENTS).optional(),
    allowDelete: z.boolean().default(false),
    allowTestEdits: z.boolean().default(false),
    dryRun: z.boolean().default(false),
    allowExec: z.boolean().default(false),
    allowLocalToolchain: z.boolean().default(false),
    typecheckEngine: z.enum(["builtin", "local"]).optional(),
    dependencyStrategy: z.enum(DEPENDENCY_STRATEGY_KINDS).default("none"),
    packageManager: z.enum(SUPPORTED_PACKAGE_MANAGERS).optional(),
    allowInstall: z.boolean().default(false),
    allowOnlineInstall: z.boolean().default(false),
    expectedRevision: z.string().trim().min(1).optional(),
    commitMessage: z.string().trim().min(1).optional(),
    entryFiles: z
      .array(z.string().trim().min(1, "--entry-files must be a non-empty workspace-relative path."))
      .default([]),
    publicApiMode: z.string().trim().min(1).optional(),
    approveUnknown: z.array(z.string()).default([]),
    json: z.boolean().default(false),
  })
  .superRefine((data, ctx) => {
    if (data.dependencyStrategy === "explicit-install" && data.packageManager === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["packageManager"],
        message: "--package-manager is required when --dependency-strategy is 'explicit-install'.",
      });
    }
    if (data.dependencyStrategy !== "explicit-install" && data.packageManager !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["packageManager"],
        message: "--package-manager is only allowed when --dependency-strategy is 'explicit-install'.",
      });
    }
  });

export type ParsedPatchCliArgs = z.infer<typeof patchCliOptionsSchema>;

export interface DecodedPatchFile {
  readonly mode?: PatchExecutionMode | undefined;
  readonly intent?: PatchIntent | undefined;
  readonly operations: readonly PatchFileOperationInput[];
  readonly policy?: Partial<PatchBlastRadiusPolicy> | undefined;
}

function readNodeErrorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { readonly code?: unknown }).code;
    if (typeof code === "string") {
      return code;
    }
  }
  return "UNKNOWN";
}

/**
 * Node read failures embed the host absolute path in `error.message`; only the stable
 * error code is surfaced so CLI output never leaks a machine path.
 */
function reportReadFailure(io: CliIo, error: unknown): void {
  io.writeStderr(
    `Error [INVALID_ARGUMENTS]: Failed to read --patch-file (${readNodeErrorCode(error)}).\n`,
  );
}

function reportIssues(io: CliIo, issues: readonly PatchInputIssue[]): void {
  io.writeStderr(
    `Error [INVALID_ARGUMENTS]: Invalid --patch-file: ${formatPatchInputIssues(issues)} (accepted shape: fasc schema patch)\n`,
  );
}

function mapPolicy(
  raw: z.infer<typeof patchPolicySchema> | undefined,
): Partial<PatchBlastRadiusPolicy> | undefined {
  if (raw === undefined) {
    return undefined;
  }
  return {
    ...(raw.maxFiles !== undefined ? { maxFiles: raw.maxFiles } : {}),
    ...(raw.maxTotalChangedLines !== undefined
      ? { maxTotalChangedLines: raw.maxTotalChangedLines }
      : {}),
    ...(raw.allowDeleteFiles !== undefined ? { allowDeleteFiles: raw.allowDeleteFiles } : {}),
    ...(raw.allowTestFileEdits !== undefined ? { allowTestFileEdits: raw.allowTestFileEdits } : {}),
  };
}

function readRawJson(patchFilePath: string, io: CliIo): unknown | null {
  let rawText: string;
  try {
    rawText = fs.readFileSync(patchFilePath, "utf8");
  } catch (error: unknown) {
    reportReadFailure(io, error);
    return null;
  }
  try {
    return JSON.parse(rawText);
  } catch {
    io.writeStderr("Error [INVALID_ARGUMENTS]: --patch-file must contain valid JSON.\n");
    return null;
  }
}

export function readPatchFile(patchFilePath: string, io: CliIo): DecodedPatchFile | null {
  const jsonValue = readRawJson(patchFilePath, io);
  if (jsonValue === null) {
    return null;
  }

  // Array short form: pointers stay relative to the original input document.
  if (Array.isArray(jsonValue)) {
    const operations = parsePatchOperations(jsonValue, "");
    if (!operations.ok) {
      reportIssues(io, operations.error);
      return null;
    }
    return { operations: operations.value };
  }

  const envelope = patchFileEnvelopeSchema.safeParse(jsonValue);
  if (!envelope.success) {
    reportIssues(io, toPatchInputIssues(envelope.error, ""));
    return null;
  }
  const operations = parsePatchOperations(envelope.data.operations, "/operations");
  if (!operations.ok) {
    reportIssues(io, operations.error);
    return null;
  }
  return {
    mode: envelope.data.mode,
    intent: envelope.data.intent,
    operations: operations.value,
    policy: mapPolicy(envelope.data.policy),
  };
}
