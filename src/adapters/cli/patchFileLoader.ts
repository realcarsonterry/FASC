import fs from "node:fs";
import { z } from "zod";
import type {
  PatchBlastRadiusPolicy,
  PatchExecutionMode,
  PatchFileOperationInput,
  PatchIntent,
} from "../../modules/patching/public.js";
import type { CliIo } from "./types.js";

const PATCH_MODES = ["refactor", "lock_behavior"] as const;
const PATCH_INTENTS = [
  "extract_function",
  "split_module",
  "decouple_class",
  "decouple_state",
  "break_cycle",
  "add_characterization_tests",
  "general_refactor",
] as const;
const DEPENDENCY_STRATEGY_KINDS = ["none", "node-path-readonly", "explicit-install"] as const;
const SUPPORTED_PACKAGE_MANAGERS = ["npm", "pnpm", "yarn"] as const;

const patchHunkSchema = z.strictObject({
  oldText: z.string(),
  newText: z.string(),
});

const patchOperationSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("create"), path: z.string().trim().min(1), content: z.string() }),
  z.strictObject({
    kind: z.literal("replace_full"),
    path: z.string().trim().min(1),
    expectedBeforeFingerprint: z.string().trim().min(1),
    content: z.string(),
  }),
  z.strictObject({
    kind: z.literal("edit_hunks"),
    path: z.string().trim().min(1),
    expectedBeforeFingerprint: z.string().trim().min(1),
    hunks: z.array(patchHunkSchema).min(1),
  }),
  z.strictObject({
    kind: z.literal("delete"),
    path: z.string().trim().min(1),
    expectedBeforeFingerprint: z.string().trim().min(1),
  }),
]);

const patchFileObjectSchema = z.strictObject({
  mode: z.enum(PATCH_MODES).optional(),
  intent: z.enum(PATCH_INTENTS).optional(),
  operations: z.array(patchOperationSchema).min(1),
  policy: z
    .strictObject({
      maxFiles: z.number().int().positive().optional(),
      maxTotalChangedLines: z.number().int().positive().optional(),
      allowDeleteFiles: z.boolean().optional(),
      allowTestFileEdits: z.boolean().optional(),
    })
    .optional(),
});

const patchFileSchema = z.union([z.array(patchOperationSchema).min(1), patchFileObjectSchema]);

export const patchCliOptionsSchema = z
  .object({
    workspace: z.string().trim().min(1, "Workspace path must be non-empty."),
    patchFile: z.string().trim().min(1, "--patch-file must be a non-empty path."),
    project: z.string().trim().min(1).optional(),
    tsconfig: z.string().trim().min(1).optional(),
    mode: z.enum(PATCH_MODES).optional(),
    intent: z.enum(PATCH_INTENTS).optional(),
    allowDelete: z.boolean().default(false),
    allowTestEdits: z.boolean().default(false),
    dryRun: z.boolean().default(false),
    allowExec: z.boolean().default(false),
    dependencyStrategy: z.enum(DEPENDENCY_STRATEGY_KINDS).default("none"),
    packageManager: z.enum(SUPPORTED_PACKAGE_MANAGERS).optional(),
    allowInstall: z.boolean().default(false),
    allowOnlineInstall: z.boolean().default(false),
    expectedRevision: z.string().trim().min(1).optional(),
    commitMessage: z.string().trim().min(1).optional(),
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

export function readPatchFile(patchFilePath: string, io: CliIo): DecodedPatchFile | null {
  let rawText: string;
  try {
    rawText = fs.readFileSync(patchFilePath, "utf8");
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : "Unknown read error.";
    io.writeStderr(`Error [INVALID_ARGUMENTS]: Failed to read --patch-file: ${detail}\n`);
    return null;
  }

  let jsonValue: unknown;
  try {
    jsonValue = JSON.parse(rawText);
  } catch {
    io.writeStderr("Error [INVALID_ARGUMENTS]: --patch-file must contain valid JSON.\n");
    return null;
  }

  const parsed = patchFileSchema.safeParse(jsonValue);
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => issue.message).join("; ");
    io.writeStderr(`Error [INVALID_ARGUMENTS]: Invalid --patch-file schema: ${message}\n`);
    return null;
  }

  if (Array.isArray(parsed.data)) {
    return { operations: parsed.data };
  }
  const fp = parsed.data.policy;
  const policy: Partial<PatchBlastRadiusPolicy> | undefined =
    fp !== undefined
      ? {
          ...(fp.maxFiles !== undefined ? { maxFiles: fp.maxFiles } : {}),
          ...(fp.maxTotalChangedLines !== undefined
            ? { maxTotalChangedLines: fp.maxTotalChangedLines }
            : {}),
          ...(fp.allowDeleteFiles !== undefined ? { allowDeleteFiles: fp.allowDeleteFiles } : {}),
          ...(fp.allowTestFileEdits !== undefined
            ? { allowTestFileEdits: fp.allowTestFileEdits }
            : {}),
        }
      : undefined;
  return {
    mode: parsed.data.mode,
    intent: parsed.data.intent,
    operations: parsed.data.operations,
    policy,
  };
}
