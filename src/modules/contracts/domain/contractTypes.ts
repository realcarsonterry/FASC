import type {
  ProjectUnitDescriptor,
  UnifiedResidualUnknown,
} from "../../../languages/contracts/public.js";
import type { ProjectUnitId } from "../../../shared/languageId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";

export const CONTRACT_ASSET_KINDS = ["openapi", "protobuf", "sql_schema"] as const;
export type ContractAssetKind = (typeof CONTRACT_ASSET_KINDS)[number];

export type ContractSymbolKind =
  | "endpoint"
  | "schema"
  | "service"
  | "rpc"
  | "message"
  | "table";

export interface ContractSymbol {
  readonly kind: ContractSymbolKind;
  readonly name: string;
  readonly method?: string;
  readonly packageName?: string;
  readonly line: number;
}

export interface ContractAsset {
  readonly kind: ContractAssetKind;
  readonly path: WorkspacePath;
  readonly title?: string;
  readonly packageName?: string;
  readonly symbols: readonly ContractSymbol[];
}

export type ContractImpactConfidence = "deterministic" | "inferred";

export interface ContractImpactLink {
  readonly assetPath: WorkspacePath;
  readonly assetKind: ContractAssetKind;
  readonly projectId: ProjectUnitId;
  readonly file: WorkspacePath;
  readonly line: number;
  readonly confidence: ContractImpactConfidence;
  readonly matchedSymbol: string;
  readonly evidence: string;
}

export interface ContractDiscoveryReport {
  readonly assets: readonly ContractAsset[];
  readonly impactLinks: readonly ContractImpactLink[];
  readonly unknowns: readonly UnifiedResidualUnknown[];
  readonly limitations: readonly string[];
}

export interface DiscoverContractsInput {
  readonly workspaceRootAbs: string;
  readonly projects: readonly ProjectUnitDescriptor[];
}

export type ContractErrorCode =
  | "WORKSPACE_ROOT_NOT_FOUND"
  | "WORKSPACE_ROOT_NOT_DIRECTORY"
  | "SYMLINK_ESCAPE"
  | "CONTRACT_IO_ERROR";

export interface ContractError {
  readonly code: ContractErrorCode;
  readonly message: string;
}
