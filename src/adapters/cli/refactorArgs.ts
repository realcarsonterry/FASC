import type {
  ExecuteSafeRefactorStepInput,
  UnknownApprovalRecord,
} from "../../workflows/execute-safe-step/index.js";
import {
  refactorExtractCommandArgsSchema,
  refactorMoveCommandArgsSchema,
  refactorRenameCommandArgsSchema,
  unknownApprovalRecordSchema,
} from "./schemas.js";
import type {
  RefactorExtractCommandArgs,
  RefactorMoveCommandArgs,
  RefactorRenameCommandArgs,
} from "./schemas.js";
import type { CliIo } from "./types.js";

export interface RawSharedRefactorOptions {
  readonly symbol?: unknown;
  readonly tsconfig?: unknown;
  readonly dryRun?: unknown;
  readonly allowExec?: unknown;
  readonly allowLocalToolchain?: unknown;
  readonly typecheckEngine?: unknown;
  readonly dependencyStrategy?: unknown;
  readonly packageManager?: unknown;
  readonly allowInstall?: unknown;
  readonly allowOnlineInstall?: unknown;
  readonly expectedRevision?: unknown;
  readonly commitMessage?: unknown;
  readonly approveUnknown?: readonly string[];
  readonly publicApiMode?: unknown;
  readonly entryFiles?: readonly string[];
  readonly passEnv?: readonly string[];
  readonly testTarget?: string;
  readonly serviceProfileId?: string;
  readonly serviceProfileFile?: string;
  readonly externalProofRef?: string;
  readonly allowBuild?: boolean;
  readonly allowManagedService?: boolean;
  readonly alternativeVerification?: string;
  readonly json?: unknown;
}

export interface RawRefactorMoveOptions extends RawSharedRefactorOptions {
  readonly to?: unknown;
  readonly reexport?: unknown;
  readonly includePrivateClosure?: unknown;
  readonly closureMaxSymbols?: unknown;
  readonly allowPlainClass?: unknown;
}

export interface RawRefactorRenameOptions extends RawSharedRefactorOptions {
  readonly newName?: unknown;
}

export interface RawRefactorExtractOptions extends RawSharedRefactorOptions {
  readonly name?: unknown;
  readonly startLine?: unknown;
  readonly endLine?: unknown;
  readonly method?: unknown;
  readonly verifyComplexityDrop?: unknown;
}

type DependencyStrategyInput = NonNullable<ExecuteSafeRefactorStepInput["dependencyStrategy"]>;

export function parseApprovals(
  rawJsonList: readonly string[],
  io: CliIo,
): readonly UnknownApprovalRecord[] | null {
  const parsedList: UnknownApprovalRecord[] = [];
  for (const rawJson of rawJsonList) {
    let decoded: unknown;
    try {
      decoded = JSON.parse(rawJson);
    } catch {
      io.writeStderr("Error [INVALID_ARGUMENTS]: --approve-unknown must be valid JSON.\n");
      return null;
    }

    const validated = unknownApprovalRecordSchema.safeParse(decoded);
    if (!validated.success) {
      const msg = validated.error.issues.map((issue) => issue.message).join("; ");
      io.writeStderr(`Error [INVALID_ARGUMENTS]: Invalid --approve-unknown record: ${msg}\n`);
      return null;
    }

    const data = validated.data;
    const scope =
      data.scope.operation === "verifiedPatch"
        ? {
            operation: "verifiedPatch" as const,
            ...(data.scope.planFingerprint !== undefined
              ? { planFingerprint: data.scope.planFingerprint }
              : {}),
            ...(data.scope.touchedFiles !== undefined
              ? { touchedFiles: data.scope.touchedFiles }
              : {}),
          }
        : data.scope;
    parsedList.push({
      unknownId: data.unknownId,
      sourceFingerprint: data.sourceFingerprint,
      scope,
      approvedBy: data.approvedBy,
      reason: data.reason,
      ...(data.approvedAt !== undefined ? { approvedAt: data.approvedAt } : {}),
    });
  }
  return parsedList;
}

function buildSharedRawPayload(rawWorkspace: unknown, rawOptions: RawSharedRefactorOptions) {
  return {
    workspace: rawWorkspace,
    symbol: rawOptions.symbol,
    tsconfig: rawOptions.tsconfig,
    dryRun: Boolean(rawOptions.dryRun),
    allowExec: Boolean(rawOptions.allowExec),
    allowLocalToolchain: Boolean(rawOptions.allowLocalToolchain),
    typecheckEngine: rawOptions.typecheckEngine,
    dependencyStrategy: rawOptions.dependencyStrategy ?? "none",
    packageManager: rawOptions.packageManager,
    allowInstall: Boolean(rawOptions.allowInstall),
    allowOnlineInstall: Boolean(rawOptions.allowOnlineInstall),
    expectedRevision: rawOptions.expectedRevision,
    commitMessage: rawOptions.commitMessage,
    approveUnknown: rawOptions.approveUnknown ?? [],
    publicApiMode: rawOptions.publicApiMode,
    entryFiles: rawOptions.entryFiles,
    json: Boolean(rawOptions.json),
  };
}

export function parseMoveArgs(
  rawWorkspace: unknown,
  rawOptions: RawRefactorMoveOptions,
  io: CliIo,
): RefactorMoveCommandArgs | null {
  const parsed = refactorMoveCommandArgsSchema.safeParse({
    ...buildSharedRawPayload(rawWorkspace, rawOptions),
    to: rawOptions.to,
    preserveReExport: rawOptions.reexport !== false,
    includePrivateClosure: Boolean(rawOptions.includePrivateClosure),
    closureMaxSymbols: rawOptions.closureMaxSymbols,
    allowPlainClass: Boolean(rawOptions.allowPlainClass),
  });
  if (!parsed.success) {
    const issueMessage = parsed.error.issues.map((issue) => issue.message).join("; ");
    io.writeStderr(`Error [INVALID_ARGUMENTS]: ${issueMessage}\n`);
    return null;
  }
  return parsed.data;
}

export function parseRenameArgs(
  rawWorkspace: unknown,
  rawOptions: RawRefactorRenameOptions,
  io: CliIo,
): RefactorRenameCommandArgs | null {
  const parsed = refactorRenameCommandArgsSchema.safeParse({
    ...buildSharedRawPayload(rawWorkspace, rawOptions),
    newName: rawOptions.newName,
  });
  if (!parsed.success) {
    const issueMessage = parsed.error.issues.map((issue) => issue.message).join("; ");
    io.writeStderr(`Error [INVALID_ARGUMENTS]: ${issueMessage}\n`);
    return null;
  }
  return parsed.data;
}

export function parseExtractArgs(
  rawWorkspace: unknown,
  rawOptions: RawRefactorExtractOptions,
  io: CliIo,
): RefactorExtractCommandArgs | null {
  const parsed = refactorExtractCommandArgsSchema.safeParse({
    ...buildSharedRawPayload(rawWorkspace, rawOptions),
    name: rawOptions.name,
    startLine: rawOptions.startLine,
    endLine: rawOptions.endLine,
    method: rawOptions.method,
    verifyComplexityDrop: Boolean(rawOptions.verifyComplexityDrop),
  });
  if (!parsed.success) {
    const issueMessage = parsed.error.issues.map((issue) => issue.message).join("; ");
    io.writeStderr(`Error [INVALID_ARGUMENTS]: ${issueMessage}\n`);
    return null;
  }
  return parsed.data;
}

export function buildCliDependencyStrategy(args: {
  readonly dependencyStrategy: "none" | "node-path-readonly" | "explicit-install";
  readonly packageManager?: "npm" | "pnpm" | "yarn" | undefined;
  readonly allowInstall: boolean;
  readonly allowOnlineInstall: boolean;
}): DependencyStrategyInput {
  if (args.dependencyStrategy === "none") {
    return { kind: "none" };
  }
  if (args.dependencyStrategy === "node-path-readonly") {
    return { kind: "node-path-readonly" };
  }
  const packageManager = args.packageManager ?? "npm";
  if (!args.allowInstall) {
    // Deliberately omit authorization so sandbox validateDependencyStrategy fails closed
    // with EXECUTION_AUTHORIZATION_REQUIRED.
    return { kind: "explicit-install", packageManager };
  }
  return {
    kind: "explicit-install",
    packageManager,
    authorization: {
      grantedBy: "cli:--allow-install",
      scope: "worktree_dependency_install",
      allowOfflineInstallOnly: !args.allowOnlineInstall,
    },
  };
}
