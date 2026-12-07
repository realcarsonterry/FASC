import type {
  GraphGranularity,
  LanguageId,
  ProjectRootPath,
  ProjectUnitId,
} from "../../shared/languageId.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";

export const PROJECT_ECOSYSTEM_KINDS = [
  "node",
  "python",
  "go",
  "rust",
  "jvm",
  "dotnet",
  "generic",
] as const;

export type ProjectEcosystemKind = (typeof PROJECT_ECOSYSTEM_KINDS)[number];

export interface ProjectUnitDescriptor {
  readonly projectId: ProjectUnitId;
  readonly language: LanguageId;
  readonly ecosystem: ProjectEcosystemKind;
  readonly displayName: string;
  readonly rootPath: ProjectRootPath;
  readonly configFiles: readonly WorkspacePath[];
  readonly sourceRoots: readonly ProjectRootPath[];
  readonly manifestPath: WorkspacePath | null;
  readonly graphGranularity: GraphGranularity;
}

export interface ProjectDiscoveryWarning {
  readonly language: LanguageId;
  readonly code: string;
  readonly message: string;
  readonly path?: WorkspacePath;
}

export interface WorkspaceDiscoveryResult {
  readonly projects: readonly ProjectUnitDescriptor[];
  readonly warnings: readonly ProjectDiscoveryWarning[];
  readonly limitations: readonly string[];
}
