import type { ExecutionTier, GraphGranularity, LanguageId } from "../../shared/languageId.js";

export const CAPABILITY_IDS = [
  "dependency_graph",
  "symbols_and_references",
  "refactor_slice",
  "verified_patch",
  "native_move_symbol",
  "native_rename_symbol",
  "gate_typecheck",
  "gate_public_api",
  "gate_architecture_fitness",
  "gate_project_tests",
  "gate_external_checks",
  "dead_code_analysis",
] as const;

export type CapabilityId = (typeof CAPABILITY_IDS)[number];

export const CAPABILITY_STATUSES = [
  "supported",
  "partial",
  "requires_toolchain",
  "unsupported",
] as const;

export type CapabilityStatus = (typeof CAPABILITY_STATUSES)[number];

export const TYPECHECK_SOURCES = ["builtin_session", "external_toolchain", "none"] as const;
export type TypeCheckSource = (typeof TYPECHECK_SOURCES)[number];

export interface CapabilityEntry {
  readonly id: CapabilityId;
  readonly status: CapabilityStatus;
  readonly executionTier: ExecutionTier;
  readonly requiredTools?: readonly string[];
  readonly notes?: string;
}

export interface LanguageCapabilityMatrix {
  readonly languageId: LanguageId;
  readonly displayName: string;
  readonly graphGranularity: GraphGranularity;
  readonly typecheckSource: TypeCheckSource;
  readonly capabilities: Readonly<Record<CapabilityId, CapabilityEntry>>;
}

export function getCapabilityEntry(
  matrix: LanguageCapabilityMatrix,
  capabilityId: CapabilityId,
): CapabilityEntry {
  return matrix.capabilities[capabilityId];
}

export function isCapabilityUsable(status: CapabilityStatus): boolean {
  return status === "supported" || status === "partial";
}

export function hasUsableCapability(
  matrix: LanguageCapabilityMatrix,
  capabilityId: CapabilityId,
): boolean {
  return isCapabilityUsable(matrix.capabilities[capabilityId].status);
}

export function listCapabilitiesByStatus(
  matrix: LanguageCapabilityMatrix,
  status: CapabilityStatus,
): readonly CapabilityEntry[] {
  const matched: CapabilityEntry[] = [];
  for (const id of CAPABILITY_IDS) {
    const entry = matrix.capabilities[id];
    if (entry.status === status) {
      matched.push(entry);
    }
  }
  return matched;
}

export function listRequiredToolchainCapabilities(
  matrix: LanguageCapabilityMatrix,
): readonly CapabilityEntry[] {
  return listCapabilitiesByStatus(matrix, "requires_toolchain");
}
