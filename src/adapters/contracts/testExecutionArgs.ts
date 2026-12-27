import { z } from "zod";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";

export const verificationModeSchema = z.enum(["standard", "strict"]);

export function resolveVerificationMode(
  mode: string | undefined,
  legacy: boolean | undefined,
): Result<boolean | undefined, string> {
  if (mode === undefined) return ok(legacy);
  const parsed = verificationModeSchema.safeParse(mode);
  if (!parsed.success) return err("Verification mode must be standard or strict.");
  const strict = parsed.data === "strict";
  if (legacy !== undefined && legacy !== strict) {
    return err("Verification mode conflicts with the full toolchain flag.");
  }
  return ok(strict);
}

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SHELL_META_PATTERN = /[;&|`$<>()\r\n\0]/;
const MAX_PASS_ENV_KEYS = 32;

function isSafeCommandExecutable(value: string): boolean {
  if (value.length === 0 || SHELL_META_PATTERN.test(value)) {
    return false;
  }
  const lastSep = Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\"));
  if (lastSep === -1) {
    return !/\s/.test(value);
  }
  const baseName = value.slice(lastSep + 1);
  return baseName.length > 0 && !/\s/.test(baseName);
}

export const TEST_TARGET_KINDS = [
  "self-contained",
  "managed-service",
  "external-service",
] as const;

export type TestTargetKindArg = (typeof TEST_TARGET_KINDS)[number];

export const ALTERNATIVE_VERIFICATION_KINDS = ["project_tests"] as const;

export type AlternativeVerificationKindArg = (typeof ALTERNATIVE_VERIFICATION_KINDS)[number];

export interface CommandArgvContract {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwdRelative?: string;
}

export interface ManagedServiceReadyProbeContract {
  readonly path: string;
  readonly timeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly identityHeaderInstanceId?: string;
  readonly identityHeaderFingerprint?: string;
  readonly identityJsonInstanceIdField?: string;
  readonly identityJsonFingerprintField?: string;
}

export interface ManagedServiceProfileContract {
  readonly profileId: string;
  readonly build?: CommandArgvContract;
  readonly start: CommandArgvContract;
  readonly readyProbe: ManagedServiceReadyProbeContract;
  readonly port?: number;
  readonly portEnvKey?: string;
  readonly baseUrlEnvKey?: string;
  readonly buildOutputDirs?: readonly string[];
  readonly extraReservedEnvKeys?: readonly string[];
}

export type TestTargetContract =
  | { readonly kind: "self-contained" }
  | { readonly kind: "managed-service"; readonly profileId: string }
  | { readonly kind: "external-service"; readonly proofRef?: string };

const envKeySchema = z
  .string()
  .trim()
  .min(1, "Environment variable key must be non-empty.")
  .refine(
    (value) => !value.includes("="),
    "passEnv accepts environment variable key names only (no KEY=VALUE assignments).",
  )
  .refine(
    (value) => ENV_KEY_PATTERN.test(value),
    "Environment variable key must match ^[A-Za-z_][A-Za-z0-9_]*$ (no spaces or shell syntax).",
  );

export const passEnvWireSchema = z.array(z.string()).max(MAX_PASS_ENV_KEYS).optional();
export const passEnvStrictSchema = z.array(envKeySchema).max(MAX_PASS_ENV_KEYS).optional();

const safeRelativePathSchema = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) =>
      !value.includes("\0") &&
      !value.startsWith("/") &&
      !value.startsWith("\\") &&
      !/^[A-Za-z]:/.test(value) &&
      !value.split(/[\\/]+/).includes(".."),
    "Relative path must stay inside the workspace (no absolute paths or '..' segments).",
  );

export const commandArgvSpecSchema = z.strictObject({
  command: z
    .string()
    .trim()
    .min(1, "Command executable must be non-empty.")
    .refine(
      isSafeCommandExecutable,
      "Command must be a single executable name or path without arguments or shell metacharacters.",
    ),
  args: z
    .array(
      z
        .string()
        .refine((arg) => !arg.includes("\0"), "Command arguments must not contain null bytes."),
    )
    .max(64),
  cwdRelative: safeRelativePathSchema.optional(),
});

const readyProbeSchema = z.strictObject({
  path: z
    .string()
    .trim()
    .min(1)
    .refine((value) => value.startsWith("/") && !value.includes("\0"), "readyProbe.path must start with '/'."),
  timeoutMs: z.number().int().min(100).max(120_000).optional(),
  pollIntervalMs: z.number().int().min(10).max(5_000).optional(),
  identityHeaderInstanceId: z.string().trim().min(1).optional(),
  identityHeaderFingerprint: z.string().trim().min(1).optional(),
  identityJsonInstanceIdField: z.string().trim().min(1).optional(),
  identityJsonFingerprintField: z.string().trim().min(1).optional(),
});

export const managedServiceProfileSchema = z.strictObject({
  profileId: z.string().trim().min(1, "profileId must be a non-empty string."),
  build: commandArgvSpecSchema.optional(),
  start: commandArgvSpecSchema,
  readyProbe: readyProbeSchema,
  port: z.number().int().min(1).max(65_535).optional(),
  portEnvKey: envKeySchema.optional(),
  baseUrlEnvKey: envKeySchema.optional(),
  buildOutputDirs: z.array(safeRelativePathSchema).max(16).optional(),
  extraReservedEnvKeys: z.array(envKeySchema).max(32).optional(),
});

export const testTargetWireSchema = z.strictObject({
  kind: z.enum(TEST_TARGET_KINDS),
  profileId: z.string().optional(),
  proofRef: z.string().optional(),
});

export const testTargetStrictSchema = z
  .strictObject({
    kind: z.enum(TEST_TARGET_KINDS),
    profileId: z.string().trim().min(1).optional(),
    proofRef: z.string().trim().min(1).optional(),
  })
  .superRefine((target, ctx) => {
    if (target.kind === "managed-service") {
      if (target.profileId === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["profileId"],
          message: "profileId is required when testTarget.kind is 'managed-service'.",
        });
      }
      if (target.proofRef !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["proofRef"],
          message: "proofRef is only allowed when testTarget.kind is 'external-service'.",
        });
      }
      return;
    }
    if (target.profileId !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["profileId"],
        message: "profileId is only allowed when testTarget.kind is 'managed-service'.",
      });
    }
    if (target.kind === "self-contained" && target.proofRef !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["proofRef"],
        message: "proofRef is only allowed when testTarget.kind is 'external-service'.",
      });
    }
  });

export const alternativeVerificationSchema = z.enum(ALTERNATIVE_VERIFICATION_KINDS).optional();

export function parsePassEnvCliArgs(
  rawValues: readonly string[] | undefined,
): Result<readonly string[], string> {
  if (rawValues === undefined || rawValues.length === 0) {
    return ok([]);
  }
  const keys: string[] = [];
  for (const rawEntry of rawValues) {
    const parts = rawEntry.split(",");
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed.length === 0) {
        return err("--pass-env contains an empty key entry.");
      }
      if (trimmed.includes("=")) {
        return err(
          `--pass-env accepts key names only (got '${trimmed}'); passing KEY=VALUE pairs is forbidden.`,
        );
      }
      if (!ENV_KEY_PATTERN.test(trimmed)) {
        return err(
          `Invalid --pass-env key '${trimmed}'; keys must match ^[A-Za-z_][A-Za-z0-9_]*$.`,
        );
      }
      keys.push(trimmed);
    }
  }
  if (keys.length > MAX_PASS_ENV_KEYS) {
    return err(`--pass-env supports at most ${String(MAX_PASS_ENV_KEYS)} keys.`);
  }
  return ok(keys);
}

export function normalizeTestTargetArg(raw: {
  readonly kind: TestTargetKindArg;
  readonly profileId?: string | undefined;
  readonly proofRef?: string | undefined;
}): TestTargetContract {
  if (raw.kind === "managed-service") {
    return { kind: "managed-service", profileId: raw.profileId as string };
  }
  if (raw.kind === "external-service") {
    return raw.proofRef !== undefined
      ? { kind: "external-service", proofRef: raw.proofRef }
      : { kind: "external-service" };
  }
  return { kind: "self-contained" };
}

export function parseTestTargetCliArgs(raw: {
  readonly testTarget?: string | undefined;
  readonly serviceProfileId?: string | undefined;
  readonly externalProofRef?: string | undefined;
}): Result<TestTargetContract | undefined, string> {
  if (raw.testTarget === undefined) {
    if (raw.serviceProfileId !== undefined) {
      return err("--service-profile-id requires --test-target managed-service.");
    }
    if (raw.externalProofRef !== undefined) {
      return err("--external-proof-ref requires --test-target external-service.");
    }
    return ok(undefined);
  }
  const parsed = testTargetStrictSchema.safeParse({
    kind: raw.testTarget,
    ...(raw.serviceProfileId !== undefined ? { profileId: raw.serviceProfileId } : {}),
    ...(raw.externalProofRef !== undefined ? { proofRef: raw.externalProofRef } : {}),
  });
  if (!parsed.success) {
    return err(parsed.error.issues.map((issue) => issue.message).join("; "));
  }
  return ok(normalizeTestTargetArg(parsed.data));
}

export function validateAlternativeVerificationCombination(
  publicApiMode: string | undefined,
  alternativeVerification: string | undefined,
): string | null {
  if (alternativeVerification === undefined) {
    return null;
  }
  if (!(ALTERNATIVE_VERIFICATION_KINDS as readonly string[]).includes(alternativeVerification)) {
    return `alternativeVerification must be one of ${ALTERNATIVE_VERIFICATION_KINDS.join("|")}; got '${alternativeVerification}'.`;
  }
  if (publicApiMode !== "application") {
    return "alternativeVerification is only allowed when publicApiMode is 'application'.";
  }
  return null;
}

function stripUndefinedCommand(spec: z.infer<typeof commandArgvSpecSchema>): CommandArgvContract {
  return {
    command: spec.command,
    args: spec.args,
    ...(spec.cwdRelative !== undefined ? { cwdRelative: spec.cwdRelative } : {}),
  };
}

function stripUndefinedReadyProbe(
  probe: z.infer<typeof readyProbeSchema>,
): ManagedServiceReadyProbeContract {
  return {
    path: probe.path,
    ...(probe.timeoutMs !== undefined ? { timeoutMs: probe.timeoutMs } : {}),
    ...(probe.pollIntervalMs !== undefined ? { pollIntervalMs: probe.pollIntervalMs } : {}),
    ...(probe.identityHeaderInstanceId !== undefined
      ? { identityHeaderInstanceId: probe.identityHeaderInstanceId }
      : {}),
    ...(probe.identityHeaderFingerprint !== undefined
      ? { identityHeaderFingerprint: probe.identityHeaderFingerprint }
      : {}),
    ...(probe.identityJsonInstanceIdField !== undefined
      ? { identityJsonInstanceIdField: probe.identityJsonInstanceIdField }
      : {}),
    ...(probe.identityJsonFingerprintField !== undefined
      ? { identityJsonFingerprintField: probe.identityJsonFingerprintField }
      : {}),
  };
}

export function normalizeManagedServiceProfile(
  raw: z.infer<typeof managedServiceProfileSchema>,
): ManagedServiceProfileContract {
  return {
    profileId: raw.profileId,
    ...(raw.build !== undefined ? { build: stripUndefinedCommand(raw.build) } : {}),
    start: stripUndefinedCommand(raw.start),
    readyProbe: stripUndefinedReadyProbe(raw.readyProbe),
    ...(raw.port !== undefined ? { port: raw.port } : {}),
    ...(raw.portEnvKey !== undefined ? { portEnvKey: raw.portEnvKey } : {}),
    ...(raw.baseUrlEnvKey !== undefined ? { baseUrlEnvKey: raw.baseUrlEnvKey } : {}),
    ...(raw.buildOutputDirs !== undefined ? { buildOutputDirs: raw.buildOutputDirs } : {}),
    ...(raw.extraReservedEnvKeys !== undefined
      ? { extraReservedEnvKeys: raw.extraReservedEnvKeys }
      : {}),
  };
}
