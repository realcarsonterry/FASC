import crypto from "node:crypto";
import type {
  ProjectUnitDescriptor,
  RawProjectAnalysisFacts,
} from "../../languages/contracts/public.js";
import type {
  ArchitectureFitnessSnapshot,
  DependencyGraphReport,
  TypeDiagnosticsReport,
  UnknownScanReport,
} from "../../modules/analysis/public.js";
import type { WorkspaceDescriptor, WorkspaceRevision } from "../../modules/workspace/public.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";

export const ANALYSIS_SNAPSHOT_ANALYZER_VERSION = "2.2.0";

export interface ProjectSnapshotCacheKey {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly revisionFingerprint: string;
  readonly analyzerVersion: string;
  readonly configFingerprintHash: string;
}

/**
 * Serializable per-ProjectUnit read-only analysis snapshot cached across workflows.
 * - `builtinDiagnostics === undefined`: builtin diagnostics were not collected yet (e.g. saved by analyze/assess)
 * - `builtinDiagnostics === null`: language has no builtin session diagnostics (e.g. Python/Go)
 * - `builtinDiagnostics`: collected builtin session diagnostics (e.g. TypeScript)
 */
export interface CachedProjectAnalysisSnapshot {
  readonly dependencyGraph: DependencyGraphReport;
  readonly unknowns: UnknownScanReport;
  readonly rawFacts?: RawProjectAnalysisFacts;
  readonly architectureFitness?: ArchitectureFitnessSnapshot;
  readonly relatedTestsByFile?: Readonly<Record<WorkspacePath, readonly WorkspacePath[]>>;
  readonly builtinDiagnostics?: TypeDiagnosticsReport | null;
}

export interface AnalysisSnapshotCachePort {
  get(key: ProjectSnapshotCacheKey): Promise<CachedProjectAnalysisSnapshot | null>;
  set(key: ProjectSnapshotCacheKey, snapshot: CachedProjectAnalysisSnapshot): Promise<void>;
  invalidateWorkspace(workspaceId: string): Promise<number>;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasValidFitnessShape(fitness: unknown): boolean {
  if (fitness === undefined) return true;
  return (
    isObjectRecord(fitness) &&
    Array.isArray(fitness["cycles"]) &&
    Array.isArray(fitness["escapeHatches"]) &&
    Array.isArray(fitness["fileComplexity"])
  );
}

function hasValidDiagnosticsShape(diag: unknown): boolean {
  if (diag === undefined || diag === null) return true;
  return isObjectRecord(diag) && Array.isArray(diag["diagnostics"]);
}

function hasValidRawFactsShape(rawFacts: unknown): boolean {
  if (rawFacts === undefined) return true;
  return (
    isObjectRecord(rawFacts) &&
    typeof rawFacts["languageId"] === "string" &&
    typeof rawFacts["projectId"] === "string" &&
    Array.isArray(rawFacts["files"]) &&
    Array.isArray(rawFacts["dependencies"]) &&
    Array.isArray(rawFacts["unknowns"])
  );
}

export function isValidCachedProjectAnalysisSnapshot(
  raw: unknown,
): raw is CachedProjectAnalysisSnapshot {
  if (!isObjectRecord(raw)) return false;
  const graph = raw["dependencyGraph"];
  const unknowns = raw["unknowns"];
  if (!isObjectRecord(graph) || !isObjectRecord(unknowns)) return false;
  if (!Array.isArray(graph["files"]) || !Array.isArray(graph["edges"]) || !Array.isArray(graph["cycles"])) {
    return false;
  }
  if (!Array.isArray(unknowns["items"]) || !Array.isArray(unknowns["limitations"])) {
    return false;
  }
  const related = raw["relatedTestsByFile"];
  if (related !== undefined && !isObjectRecord(related)) return false;
  return (
    hasValidRawFactsShape(raw["rawFacts"]) &&
    hasValidFitnessShape(raw["architectureFitness"]) &&
    hasValidDiagnosticsShape(raw["builtinDiagnostics"])
  );
}

export function deriveSnapshotRevisionFingerprint(revision: WorkspaceRevision): string | null {
  if (revision.kind === "git") {
    return revision.dirty ? null : `git:${revision.value}`;
  }
  return `content:${revision.value}`;
}

export function computeProjectUnitConfigFingerprint(
  projectUnit: ProjectUnitDescriptor,
  extraTag?: string,
): string {
  const payload = JSON.stringify({
    projectId: projectUnit.projectId,
    language: projectUnit.language,
    ecosystem: projectUnit.ecosystem,
    rootPath: projectUnit.rootPath,
    graphGranularity: projectUnit.graphGranularity,
    manifestPath: projectUnit.manifestPath,
    configFiles: projectUnit.configFiles,
    sourceRoots: projectUnit.sourceRoots,
    ...(extraTag !== undefined ? { extraTag } : {}),
  });
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex").slice(0, 16);
}

export function buildProjectSnapshotCacheKey(
  workspace: WorkspaceDescriptor,
  projectUnit: ProjectUnitDescriptor,
  analyzerVersion: string = ANALYSIS_SNAPSHOT_ANALYZER_VERSION,
  extraConfigTag?: string,
): ProjectSnapshotCacheKey | null {
  const revisionFingerprint = deriveSnapshotRevisionFingerprint(workspace.revision);
  if (revisionFingerprint === null) {
    return null;
  }
  return {
    workspaceId: workspace.workspaceId,
    projectId: projectUnit.projectId,
    revisionFingerprint,
    analyzerVersion,
    configFingerprintHash: computeProjectUnitConfigFingerprint(projectUnit, extraConfigTag),
  };
}

export async function readCachedProjectSnapshotSafely(
  cache: AnalysisSnapshotCachePort | undefined,
  key: ProjectSnapshotCacheKey | null,
): Promise<CachedProjectAnalysisSnapshot | null> {
  if (cache === undefined || key === null) return null;
  try {
    return await cache.get(key);
  } catch {
    return null;
  }
}

export async function writeCachedProjectSnapshotSafely(
  cache: AnalysisSnapshotCachePort | undefined,
  key: ProjectSnapshotCacheKey | null,
  snapshot: CachedProjectAnalysisSnapshot,
): Promise<void> {
  if (cache === undefined || key === null) return;
  try {
    await cache.set(key, snapshot);
  } catch {
    return;
  }
}

export async function invalidateWorkspaceSnapshotCacheSafely(
  cache: AnalysisSnapshotCachePort | undefined,
  workspaceId: string | null | undefined,
): Promise<void> {
  if (cache === undefined || workspaceId === null || workspaceId === undefined) return;
  try {
    await cache.invalidateWorkspace(workspaceId);
  } catch {
    return;
  }
}
