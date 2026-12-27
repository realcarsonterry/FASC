import fs from "node:fs";
import type { Command } from "commander";
import type {
  ApplicationAlternativeVerificationKind,
  ManagedServiceProfile,
  TestTarget,
} from "../../modules/verification/public.js";
import {
  managedServiceProfileSchema,
  normalizeManagedServiceProfile,
  parsePassEnvCliArgs,
  parseTestTargetCliArgs,
  resolveVerificationMode,
  validateAlternativeVerificationCombination,
} from "../contracts/public.js";
import type { CliIo } from "./types.js";

export interface RawCliTestExecutionOptions {
  readonly verificationMode?: string | undefined;
  readonly requireFullToolchain?: boolean | undefined;
  readonly passEnv?: readonly string[] | undefined;
  readonly testTarget?: string | undefined;
  readonly serviceProfileId?: string | undefined;
  readonly serviceProfileFile?: string | undefined;
  readonly externalProofRef?: string | undefined;
  readonly allowBuild?: boolean | undefined;
  readonly allowManagedService?: boolean | undefined;
  readonly alternativeVerification?: string | undefined;
}

export interface ParsedCliTestExecutionOptions {
  readonly requireFullToolchain: boolean;
  readonly passEnv: readonly string[];
  readonly testTarget?: TestTarget;
  readonly serviceProfile?: ManagedServiceProfile;
  readonly allowBuild: boolean;
  readonly allowManagedService: boolean;
  readonly alternativeVerification?: ApplicationAlternativeVerificationKind;
}

function collectRepeatableOption(value: string, previous: readonly string[] | undefined): string[] {
  return [...(previous ?? []), value];
}

function readServiceProfileFile(
  filePath: string,
  io: CliIo,
): ManagedServiceProfile | null {
  let rawText: string;
  try {
    rawText = fs.readFileSync(filePath, "utf8");
  } catch (error: unknown) {
    const code =
      typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
        ? error.code
        : "UNKNOWN";
    io.writeStderr(`Error [INVALID_ARGUMENTS]: Failed to read --service-profile-file (${code}).\n`);
    return null;
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(rawText);
  } catch {
    io.writeStderr("Error [INVALID_ARGUMENTS]: --service-profile-file must contain valid JSON.\n");
    return null;
  }
  const parsed = managedServiceProfileSchema.safeParse(decoded);
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => issue.message).join("; ");
    io.writeStderr(`Error [INVALID_ARGUMENTS]: Invalid --service-profile-file: ${message}\n`);
    return null;
  }
  return normalizeManagedServiceProfile(parsed.data);
}

export function parseCliTestExecutionOptions(
  raw: RawCliTestExecutionOptions,
  publicApiMode: string | undefined,
  io: CliIo,
): ParsedCliTestExecutionOptions | null {
  const mode = resolveVerificationMode(raw.verificationMode, raw.requireFullToolchain);
  if (!mode.ok) {
    io.writeStderr(`Error [INVALID_ARGUMENTS]: ${mode.error}\n`);
    return null;
  }
  const passEnvResult = parsePassEnvCliArgs(raw.passEnv);
  if (!passEnvResult.ok) {
    io.writeStderr(`Error [INVALID_ARGUMENTS]: ${passEnvResult.error}\n`);
    return null;
  }
  const targetResult = parseTestTargetCliArgs({
    testTarget: raw.testTarget,
    serviceProfileId: raw.serviceProfileId,
    externalProofRef: raw.externalProofRef,
  });
  if (!targetResult.ok) {
    io.writeStderr(`Error [INVALID_ARGUMENTS]: ${targetResult.error}\n`);
    return null;
  }
  const altIssue = validateAlternativeVerificationCombination(
    publicApiMode,
    raw.alternativeVerification,
  );
  if (altIssue !== null) {
    io.writeStderr(`Error [INVALID_ARGUMENTS]: ${altIssue}\n`);
    return null;
  }

  let serviceProfile: ManagedServiceProfile | undefined;
  if (raw.serviceProfileFile !== undefined) {
    if (targetResult.value?.kind !== "managed-service") {
      io.writeStderr(
        "Error [INVALID_ARGUMENTS]: --service-profile-file requires --test-target managed-service.\n",
      );
      return null;
    }
    const loaded = readServiceProfileFile(raw.serviceProfileFile, io);
    if (loaded === null) return null;
    serviceProfile = loaded;
  }

  return {
    requireFullToolchain: mode.value === true,
    passEnv: passEnvResult.value,
    ...(targetResult.value !== undefined ? { testTarget: targetResult.value } : {}),
    ...(serviceProfile !== undefined ? { serviceProfile } : {}),
    allowBuild: Boolean(raw.allowBuild),
    allowManagedService: Boolean(raw.allowManagedService),
    ...(raw.alternativeVerification === "project_tests"
      ? { alternativeVerification: "project_tests" as const }
      : {}),
  };
}

export function toWorkflowTestExecutionFields(parsed: ParsedCliTestExecutionOptions): {
  readonly requireFullToolchain?: boolean;
  readonly passEnv?: readonly string[];
  readonly testTarget?: TestTarget;
  readonly serviceProfile?: ManagedServiceProfile;
  readonly alternativeVerification?: ApplicationAlternativeVerificationKind;
} {
  return {
    ...(parsed.requireFullToolchain ? { requireFullToolchain: true } : {}),
    ...(parsed.passEnv.length > 0 ? { passEnv: parsed.passEnv } : {}),
    ...(parsed.testTarget !== undefined ? { testTarget: parsed.testTarget } : {}),
    ...(parsed.serviceProfile !== undefined ? { serviceProfile: parsed.serviceProfile } : {}),
    ...(parsed.alternativeVerification !== undefined
      ? { alternativeVerification: parsed.alternativeVerification }
      : {}),
  };
}

export function attachCliTestExecutionOptions(
  command: Command,
  options: { readonly includeAlternativeVerification: boolean },
): Command {
  command
    .option("--verification-mode <mode>", "standard (default) or strict. Strict keeps required gates mandatory without granting execution")
    .option("--require-full-toolchain", "Keep unavailable required gates mandatory without granting execution")
    .option(
      "--pass-env <keys>",
      "Allowlisted host environment variable key(s) to pass through (comma-separated or repeatable; key names only)",
      collectRepeatableOption,
    )
    .option(
      "--test-target <kind>",
      "Project test target mode: self-contained (default), managed-service, or external-service",
    )
    .option(
      "--service-profile-id <id>",
      "Managed service profile ID (requires --test-target managed-service)",
    )
    .option(
      "--service-profile-file <jsonPath>",
      "Path to structured JSON managed service profile (requires --test-target managed-service)",
    )
    .option(
      "--external-proof-ref <ref>",
      "External service proof reference (only with --test-target external-service)",
    )
    .option(
      "--allow-build",
      "Explicitly authorize executing the candidate build command for managed-service verification",
    )
    .option(
      "--allow-managed-service",
      "Explicitly authorize starting/stopping a managed candidate service inside the worktree",
    );
  if (options.includeAlternativeVerification) {
    command.option(
      "--alternative-verification <kind>",
      "Alternative verification evidence for --public-api-mode application: project_tests",
    );
  }
  return command;
}
