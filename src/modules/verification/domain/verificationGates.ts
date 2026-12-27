export const ALL_GATE_IDS = [
  "typecheck",
  "public_api",
  "architecture_fitness",
  "external_checks",
  "project_tests",
] as const;

export type VerificationGateId = (typeof ALL_GATE_IDS)[number];

export interface PolicyDisclosure {
  readonly originallyRequired: readonly VerificationGateId[];
  readonly effectivelyRequired: readonly VerificationGateId[];
  readonly degradedGates: readonly VerificationGateId[];
  readonly degraded: boolean;
  readonly requireFullToolchain: boolean;
}
