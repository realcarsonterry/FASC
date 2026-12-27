import { z } from "zod";
import {
  PUBLIC_API_SCOPE_MODES,
  alternativeVerificationSchema,
  managedServiceProfileSchema,
  normalizeManagedServiceProfile,
  normalizeTestTargetArg,
  resolveVerificationMode,
  passEnvStrictSchema,
  passEnvWireSchema,
  testTargetStrictSchema,
  testTargetWireSchema,
  validateAlternativeVerificationCombination,
  validatePublicApiScopeCombination,
} from "../../contracts/public.js";
import type {
  AlternativeVerificationKindArg,
  ManagedServiceProfileContract,
  PublicApiScopeMode,
  TestTargetContract,
} from "../../contracts/public.js";
import type { ApiScopeRequest } from "../../../languages/contracts/public.js";
import { createWorkspacePath } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";

export const UNKNOWN_SEVERITIES = ["blocking", "warning", "info"] as const;
export const REFACTOR_OPERATIONS = ["moveSymbol", "renameSymbol", "compositeChangeset"] as const;

export const nonEmptyTrimmedString = (label: string) =>
  z.string().trim().min(1, `${label} must be a non-empty string.`);

export const workspacePathTransformSchema = z
  .string()
  .trim()
  .min(1, "Workspace-relative path must be a non-empty string.")
  .transform((raw, ctx): WorkspacePath => {
    const parsed = createWorkspacePath(raw);
    if (!parsed.ok) {
      ctx.addIssue({ code: "custom", message: parsed.error.message });
      return z.NEVER;
    }
    return parsed.value;
  });

export const publicApiModeSchema = z.enum(PUBLIC_API_SCOPE_MODES).optional();

export interface PublicApiScopeFields {
  readonly publicApiMode?: PublicApiScopeMode | undefined;
  readonly entryFiles?: readonly WorkspacePath[] | undefined;
}

/**
 * Rejects every conflicting or unusable Public API scope combination before the tool runs,
 * delegating directly to the single-source validator in `adapters/contracts/`.
 */
export function validatePublicApiScopeFields(
  data: PublicApiScopeFields,
  ctx: z.RefinementCtx,
): void {
  const issue = validatePublicApiScopeCombination(
    data.publicApiMode,
    data.entryFiles === undefined ? undefined : data.entryFiles.length,
  );
  if (issue !== null) {
    ctx.addIssue({
      code: "custom",
      path: [issue.field],
      message: issue.message,
    });
  }
}

/**
 * Maps validated MCP scope fields onto exactly one workflow parameter. Supplying both would
 * be a parameter conflict rejected by the language pack.
 */
export function buildPublicApiScopeInput(fields: PublicApiScopeFields): {
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
  readonly publicApiScope?: ApiScopeRequest;
} {
  if (fields.publicApiMode !== undefined) {
    const scope: ApiScopeRequest =
      fields.publicApiMode === "explicit-entries"
        ? { mode: "explicit-entries", entries: fields.entryFiles ?? [] }
        : { mode: fields.publicApiMode };
    return { publicApiScope: scope };
  }
  if (fields.entryFiles !== undefined) {
    return { publicApiEntryFiles: fields.entryFiles };
  }
  return {};
}

export {
  alternativeVerificationSchema,
  managedServiceProfileSchema,
  passEnvStrictSchema,
  passEnvWireSchema,
  testTargetStrictSchema,
  testTargetWireSchema,
};

export interface TestExecutionMcpFields {
  readonly publicApiMode?: PublicApiScopeMode | undefined;
  readonly verificationMode?: string | undefined;
  readonly requireFullToolchain?: boolean | undefined;
  readonly passEnv?: readonly string[] | undefined;
  readonly testTarget?: {
    readonly kind: "self-contained" | "managed-service" | "external-service";
    readonly profileId?: string | undefined;
    readonly proofRef?: string | undefined;
  } | undefined;
  readonly serviceProfile?: Parameters<typeof normalizeManagedServiceProfile>[0] | undefined;
  readonly alternativeVerification?: AlternativeVerificationKindArg | undefined;
}

export function validateTestExecutionFields(
  data: TestExecutionMcpFields,
  ctx: z.RefinementCtx,
): void {
  const mode = resolveVerificationMode(data.verificationMode, data.requireFullToolchain);
  if (!mode.ok) ctx.addIssue({ code: "custom", path: ["verificationMode"], message: mode.error });
  const altIssue = validateAlternativeVerificationCombination(
    data.publicApiMode,
    data.alternativeVerification,
  );
  if (altIssue !== null) {
    ctx.addIssue({
      code: "custom",
      path: ["alternativeVerification"],
      message: altIssue,
    });
  }
  if (data.serviceProfile !== undefined && data.testTarget?.kind !== "managed-service") {
    ctx.addIssue({
      code: "custom",
      path: ["serviceProfile"],
      message: "serviceProfile is only allowed when testTarget.kind is 'managed-service'.",
    });
  }
}

export function buildTestExecutionInput(fields: TestExecutionMcpFields): {
  readonly requireFullToolchain?: boolean;
  readonly passEnv?: readonly string[];
  readonly testTarget?: TestTargetContract;
  readonly serviceProfile?: ManagedServiceProfileContract;
  readonly alternativeVerification?: AlternativeVerificationKindArg;
} {
  const mode = resolveVerificationMode(fields.verificationMode, fields.requireFullToolchain);
  if (!mode.ok) throw new Error(mode.error);
  return {
    ...(mode.value !== undefined ? { requireFullToolchain: mode.value } : {}),
    ...(fields.passEnv !== undefined && fields.passEnv.length > 0 ? { passEnv: fields.passEnv } : {}),
    ...(fields.testTarget !== undefined ? { testTarget: normalizeTestTargetArg(fields.testTarget) } : {}),
    ...(fields.serviceProfile !== undefined
      ? { serviceProfile: normalizeManagedServiceProfile(fields.serviceProfile) }
      : {}),
    ...(fields.alternativeVerification !== undefined
      ? { alternativeVerification: fields.alternativeVerification }
      : {}),
  };
}
