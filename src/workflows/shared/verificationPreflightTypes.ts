import type {
  DependencyLookupSource,
  DiagnosticToolchainSource,
  WorktreeDependencyCapabilities,
} from "../../languages/contracts/public.js";
import type { VerificationGateId } from "../../modules/verification/public.js";
import type { LanguageId, ProjectRootPath, ProjectUnitId } from "../../shared/languageId.js";

export interface PreflightBlockerItem {
  readonly code: string;
  readonly message: string;
}

export type GatePlanNecessity = "required" | "optional" | "skipped";

export type GatePlanReadiness =
  | "ready"
  | "needs_authorization"
  | "needs_selection"
  | "blocked"
  | "skipped";

export interface GateExplanationItem {
  readonly gateId: VerificationGateId;
  readonly necessity: GatePlanNecessity;
  readonly readiness: GatePlanReadiness;
  readonly wouldBlockWrite: boolean;
  readonly detectionBasis: readonly string[];
  readonly missingItems: readonly string[];
  readonly authorizationGaps: readonly string[];
  readonly unverifiableItems: readonly string[];
  readonly suggestedParams: readonly string[];
}

export interface DependencyPreflightSummary {
  readonly strategyKind: "none" | "node-path-readonly" | "explicit-install";
  readonly available: boolean;
  readonly capabilities: WorktreeDependencyCapabilities;
  readonly lookupSources: readonly DependencyLookupSource[];
  readonly limitations: readonly string[];
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

export interface ToolchainPreflightSummary {
  readonly defaultSource: DiagnosticToolchainSource;
  readonly requestedEngine: "builtin" | "local" | "auto";
  readonly localToolchainDetected: boolean;
  readonly localToolchainVersion: string | null;
  readonly localToolchainAuthorized: boolean;
  readonly detail: string;
}

export type StaticTestClassificationStatus =
  | "none"
  | "requires_selection"
  | "static_manifest_invalid";

export interface StaticTestClassificationSummary {
  readonly status: StaticTestClassificationStatus;
  readonly runnerHint: string | null;
  readonly note: string;
}

export interface ProjectVerificationPreflightPlan {
  readonly policyDisclosure: {
    readonly originallyRequired: readonly VerificationGateId[];
    readonly effectivelyRequired: null;
    readonly resolution: "pending_runtime";
  };
  readonly projectId: ProjectUnitId;
  readonly language: LanguageId;
  readonly rootPath: ProjectRootPath;
  readonly wouldBlockWrite: boolean;
  readonly writeBlockers: readonly PreflightBlockerItem[];
  readonly dependencyPlan: DependencyPreflightSummary;
  readonly toolchainPlan: ToolchainPreflightSummary;
  readonly testClassification: StaticTestClassificationSummary;
  readonly gates: readonly GateExplanationItem[];
  readonly suggestedParams: readonly string[];
  readonly unverifiableItems: readonly string[];
  readonly limitations: readonly string[];
}

export interface VerificationPreflightPlanReport {
  readonly schemaVersion: "1.0";
  readonly tier: "tier0_static";
  readonly wouldBlockWrite: boolean;
  readonly workspaceBlockers: readonly PreflightBlockerItem[];
  readonly projects: readonly ProjectVerificationPreflightPlan[];
}
