import { compareLanguageIds } from "../../shared/languageId.js";
import type { LanguageId } from "../../shared/languageId.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { getCapabilityEntry } from "../contracts/public.js";
import type {
  CapabilityEntry,
  CapabilityId,
  LanguageAdapter,
  LanguageCapabilityMatrix,
} from "../contracts/public.js";

export type LanguageRegistryErrorCode =
  | "DUPLICATE_LANGUAGE_ID"
  | "ADAPTER_LANGUAGE_MISMATCH"
  | "LANGUAGE_NOT_REGISTERED"
  | "CAPABILITY_UNSUPPORTED"
  | "CAPABILITY_REQUIRES_TOOLCHAIN";

export interface LanguageRegistryError {
  readonly code: LanguageRegistryErrorCode;
  readonly languageId: LanguageId;
  readonly capabilityId?: CapabilityId;
  readonly requiredTools?: readonly string[];
  readonly message: string;
}

export interface LanguageRegistry {
  getAdapter(languageId: LanguageId): LanguageAdapter | null;
  listAdapters(): readonly LanguageAdapter[];
  listCapabilityMatrices(): readonly LanguageCapabilityMatrix[];
  requireCapability(
    languageId: LanguageId,
    capabilityId: CapabilityId,
  ): Result<CapabilityEntry, LanguageRegistryError>;
}

function validateAdapterIdentity(adapter: LanguageAdapter): LanguageRegistryError | null {
  const expected = adapter.languageId;
  const mismatchedParts: string[] = [];

  if (adapter.capabilities.languageId !== expected) {
    mismatchedParts.push(`capabilities(${adapter.capabilities.languageId})`);
  }
  if (adapter.detector.languageId !== expected) {
    mismatchedParts.push(`detector(${adapter.detector.languageId})`);
  }
  if (adapter.analysis.languageId !== expected) {
    mismatchedParts.push(`analysis(${adapter.analysis.languageId})`);
  }
  if (adapter.syntaxAndPatch.languageId !== expected) {
    mismatchedParts.push(`syntaxAndPatch(${adapter.syntaxAndPatch.languageId})`);
  }
  if (adapter.verification.languageId !== expected) {
    mismatchedParts.push(`verification(${adapter.verification.languageId})`);
  }
  if (
    adapter.worktreeDependency !== undefined &&
    adapter.worktreeDependency !== null &&
    adapter.worktreeDependency.languageId !== expected
  ) {
    mismatchedParts.push(`worktreeDependency(${adapter.worktreeDependency.languageId})`);
  }
  if (adapter.nativeTransform !== null && adapter.nativeTransform.languageId !== expected) {
    mismatchedParts.push(`nativeTransform(${adapter.nativeTransform.languageId})`);
  }

  if (mismatchedParts.length === 0) {
    return null;
  }
  return {
    code: "ADAPTER_LANGUAGE_MISMATCH",
    languageId: expected,
    message: `Language adapter '${expected}' has mismatched port languageId(s): ${mismatchedParts.join(", ")}.`,
  };
}

function evaluateCapabilityEntry(
  languageId: LanguageId,
  capabilityId: CapabilityId,
  entry: CapabilityEntry,
): Result<CapabilityEntry, LanguageRegistryError> {
  if (entry.status === "unsupported") {
    return err({
      code: "CAPABILITY_UNSUPPORTED",
      languageId,
      capabilityId,
      message: `Language '${languageId}' does not support capability '${capabilityId}'.`,
    });
  }
  if (entry.status === "requires_toolchain") {
    const baseError: LanguageRegistryError = {
      code: "CAPABILITY_REQUIRES_TOOLCHAIN",
      languageId,
      capabilityId,
      message: `Capability '${capabilityId}' for language '${languageId}' requires an external toolchain.`,
      ...(entry.requiredTools !== undefined ? { requiredTools: entry.requiredTools } : {}),
    };
    return err(baseError);
  }
  return ok(entry);
}

export function createLanguageRegistry(
  adapters: readonly LanguageAdapter[],
): Result<LanguageRegistry, LanguageRegistryError> {
  const byId = new Map<LanguageId, LanguageAdapter>();

  for (const adapter of adapters) {
    const identityError = validateAdapterIdentity(adapter);
    if (identityError !== null) {
      return err(identityError);
    }
    if (byId.has(adapter.languageId)) {
      return err({
        code: "DUPLICATE_LANGUAGE_ID",
        languageId: adapter.languageId,
        message: `Language adapter '${adapter.languageId}' is already registered.`,
      });
    }
    byId.set(adapter.languageId, adapter);
  }

  const sortedAdapters: readonly LanguageAdapter[] = Object.freeze(
    [...byId.values()].sort((left, right) => compareLanguageIds(left.languageId, right.languageId)),
  );
  const sortedMatrices: readonly LanguageCapabilityMatrix[] = Object.freeze(
    sortedAdapters.map((adapter) => adapter.capabilities),
  );

  const registry: LanguageRegistry = {
    getAdapter(languageId: LanguageId): LanguageAdapter | null {
      return byId.get(languageId) ?? null;
    },
    listAdapters(): readonly LanguageAdapter[] {
      return sortedAdapters;
    },
    listCapabilityMatrices(): readonly LanguageCapabilityMatrix[] {
      return sortedMatrices;
    },
    requireCapability(
      languageId: LanguageId,
      capabilityId: CapabilityId,
    ): Result<CapabilityEntry, LanguageRegistryError> {
      const adapter = byId.get(languageId);
      if (adapter === undefined) {
        return err({
          code: "LANGUAGE_NOT_REGISTERED",
          languageId,
          capabilityId,
          message: `Language '${languageId}' is not registered in the language registry.`,
        });
      }
      const entry = getCapabilityEntry(adapter.capabilities, capabilityId);
      return evaluateCapabilityEntry(languageId, capabilityId, entry);
    },
  };

  return ok(registry);
}
