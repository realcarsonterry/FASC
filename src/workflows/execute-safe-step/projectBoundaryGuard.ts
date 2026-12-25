import type { ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import type { ContractDiscoveryReport } from "../../modules/contracts/public.js";
import type { PatchFileOperationInput } from "../../modules/patching/public.js";
import { isPathInsideProjectRoot } from "../../shared/languageId.js";
import type { ProjectUnitId } from "../../shared/languageId.js";
import { parseSymbolId } from "../../shared/symbolId.js";
import { createWorkspacePath } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { ExecuteSafeRefactorPorts } from "./ports.js";
import type {
  ExecuteSafeRefactorStepInput,
  SafeRefactorFailureDetail,
  UnknownApprovalRecord,
} from "./types.js";

export type ProjectBoundaryGuardResult =
  | {
      readonly ok: true;
      readonly resolvedProjectId?: ProjectUnitId;
      readonly contractLimitations: readonly string[];
    }
  | {
      readonly ok: false;
      readonly failure: SafeRefactorFailureDetail;
      readonly contractLimitations: readonly string[];
    };

interface TargetPathEntry {
  readonly path: WorkspacePath;
  readonly expectedBeforeFingerprint?: string;
}

function normalizePath(raw: string): WorkspacePath | null {
  const parsed = createWorkspacePath(raw);
  return parsed.ok ? parsed.value : null;
}

/**
 * Compile-time exhaustiveness guard for `PatchFileOperationInput["kind"]`: a new operation
 * kind must be classified explicitly here instead of silently fail-open (no fingerprint
 * recorded, therefore no contract-impact approval check).
 */
function readExpectedBeforeFingerprint(op: PatchFileOperationInput): string | undefined {
  switch (op.kind) {
    case "create":
      return undefined;
    case "replace_full":
    case "edit_hunks":
    case "delete":
      return op.expectedBeforeFingerprint;
    default: {
      const unsupportedOperation: never = op;
      throw new Error(
        `Unsupported patch operation kind: ${JSON.stringify(unsupportedOperation)}`,
      );
    }
  }
}

function extractSingleTransformPaths(
  transform:
    | ExecuteSafeRefactorStepInput["transform"]
    | Extract<ExecuteSafeRefactorStepInput["transform"], { readonly kind: "compositeChangeset" }>["steps"][number]["transform"],
): readonly TargetPathEntry[] {
  if (transform.kind === "compositeChangeset") {
    return transform.steps.flatMap((step) => extractSingleTransformPaths(step.transform));
  }
  if (transform.kind === "verifiedPatch") {
    const entries: TargetPathEntry[] = [];
    for (const op of transform.operations) {
      const normalized = normalizePath(op.path);
      if (normalized === null) continue;
      const fp = readExpectedBeforeFingerprint(op);
      entries.push({
        path: normalized,
        ...(fp !== undefined ? { expectedBeforeFingerprint: fp } : {}),
      });
    }
    return entries;
  }

  const entries: TargetPathEntry[] = [];
  const parsedSym = parseSymbolId(transform.symbolId);
  if (parsedSym.ok) entries.push({ path: parsedSym.value.file });
  if (transform.kind === "moveSymbol") {
    const target = normalizePath(transform.targetFile);
    if (target !== null) entries.push({ path: target });
  }
  return entries;
}

export function extractTransformTargetPaths(
  input: ExecuteSafeRefactorStepInput,
): readonly TargetPathEntry[] {
  return extractSingleTransformPaths(input.transform);
}

function isContractAssetApproved(
  assetPath: WorkspacePath,
  expectedFingerprint: string | undefined,
  approvals: readonly UnknownApprovalRecord[],
): boolean {
  const requiredId = `contract_impact:${assetPath}`;
  const matching = approvals.find((record) => record.unknownId === requiredId);
  if (matching === undefined) return false;
  if (matching.approvedBy.trim().length === 0 || matching.reason.trim().length === 0) {
    return false;
  }
  if (expectedFingerprint !== undefined && matching.sourceFingerprint !== expectedFingerprint) {
    return false;
  }
  if (matching.scope.operation !== "verifiedPatch") return false;
  const hasTouched = matching.scope.touchedFiles?.includes(assetPath) ?? false;
  const hasPlanFp = (matching.scope.planFingerprint?.trim().length ?? 0) > 0;
  return hasTouched || hasPlanFp;
}

function evaluateContractImpact(
  targetEntries: readonly TargetPathEntry[],
  report: ContractDiscoveryReport,
  approvals: readonly UnknownApprovalRecord[],
): {
  readonly blockedFailure: SafeRefactorFailureDetail | null;
  readonly warnings: readonly string[];
  readonly hitContractPaths: ReadonlySet<WorkspacePath>;
} {
  const assetByPath = new Map(report.assets.map((asset) => [asset.path, asset]));
  const warnings: string[] = [];
  const hitContractPaths = new Set<WorkspacePath>();
  let unapprovedMessage: string | null = null;

  for (const entry of targetEntries) {
    const asset = assetByPath.get(entry.path);
    if (asset === undefined) continue;
    hitContractPaths.add(entry.path);
    const affectedProjects = [
      ...new Set(
        report.impactLinks
          .filter((link) => link.assetPath === asset.path)
          .map((link) => link.projectId),
      ),
    ].sort();
    const projectSummary = affectedProjects.length > 0 ? affectedProjects.join(", ") : "none";
    const warning = `CONTRACT_IMPACT_WARNING: Modifying shared contract '${asset.path}' impacts project unit(s): [${projectSummary}].`;
    warnings.push(warning);

    if (!isContractAssetApproved(asset.path, entry.expectedBeforeFingerprint, approvals)) {
      unapprovedMessage ??= `${warning} Explicit approval (unknownId='contract_impact:${asset.path}') is required before proceeding.`;
    }
  }

  return {
    blockedFailure:
      unapprovedMessage !== null
        ? { code: "CONTRACT_IMPACT_WARNING", message: unapprovedMessage }
        : null,
    warnings,
    hitContractPaths,
  };
}

function matchesPreferredLanguageForFile(
  filePath: WorkspacePath,
  language: ProjectUnitDescriptor["language"],
): boolean {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".ts") || lower.endsWith(".tsx") || lower.endsWith(".mts") || lower.endsWith(".cts")) {
    return language === "typescript";
  }
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    return language === "javascript";
  }
  if (lower.endsWith(".py") || lower.endsWith(".pyi")) {
    return language === "python";
  }
  if (lower.endsWith(".go")) {
    return language === "go";
  }
  return false;
}

function findOwningProjectUnit(
  filePath: WorkspacePath,
  projects: readonly ProjectUnitDescriptor[],
): ProjectUnitDescriptor | null {
  let best: ProjectUnitDescriptor | null = null;
  for (const unit of projects) {
    if (!isPathInsideProjectRoot(filePath, unit.rootPath)) continue;
    if (best === null || unit.rootPath.length > best.rootPath.length) {
      best = unit;
      continue;
    }
    if (unit.rootPath.length === best.rootPath.length) {
      const unitMatches = matchesPreferredLanguageForFile(filePath, unit.language);
      const bestMatches = matchesPreferredLanguageForFile(filePath, best.language);
      if (unitMatches && !bestMatches) {
        best = unit;
      } else if (!unitMatches && !bestMatches && best.language === "javascript" && unit.language !== "javascript") {
        best = unit;
      }
    }
  }
  return best;
}

function resolveOwnerWithExplicitProject(
  filePath: WorkspacePath,
  projects: readonly ProjectUnitDescriptor[],
  explicitProjectId: string | undefined,
): ProjectUnitDescriptor | null {
  const owner = findOwningProjectUnit(filePath, projects);
  if (owner === null || explicitProjectId === undefined || owner.projectId === explicitProjectId) {
    return owner;
  }
  const explicitUnit = projects.find((u) => u.projectId === explicitProjectId);
  if (
    explicitUnit !== undefined &&
    owner.language === "javascript" &&
    explicitUnit.language === "typescript" &&
    explicitUnit.rootPath === owner.rootPath &&
    isPathInsideProjectRoot(filePath, explicitUnit.rootPath)
  ) {
    return explicitUnit;
  }
  return owner;
}

function validateProjectOwnership(
  targetEntries: readonly TargetPathEntry[],
  projects: readonly ProjectUnitDescriptor[],
  hitContractPaths: ReadonlySet<WorkspacePath>,
  input: ExecuteSafeRefactorStepInput,
  contractWarnings: readonly string[],
): ProjectBoundaryGuardResult {
  const ownedProjectIds = new Set<ProjectUnitId>();
  let hasUnownedNonContractPath = false;

  for (const entry of targetEntries) {
    const owner = resolveOwnerWithExplicitProject(entry.path, projects, input.projectId);
    if (owner === null) {
      if (!hitContractPaths.has(entry.path)) hasUnownedNonContractPath = true;
      continue;
    }
    ownedProjectIds.add(owner.projectId);
    if (input.projectId !== undefined && owner.projectId !== input.projectId) {
      return {
        ok: false,
        failure: {
          code: "CROSS_PROJECT_PATCH_BLOCKED",
          message: `Patch targets '${entry.path}' owned by project '${owner.projectId}', conflicting with explicit projectId '${input.projectId}'.`,
        },
        contractLimitations: contractWarnings,
      };
    }
  }

  if (ownedProjectIds.size >= 2) {
    const crossed = [...ownedProjectIds].sort().join(", ");
    return {
      ok: false,
      failure: {
        code: "CROSS_PROJECT_PATCH_BLOCKED",
        message: `Single patch spans multiple ProjectUnit boundaries (${crossed}); split changes into separate per-project transactions.`,
      },
      contractLimitations: contractWarnings,
    };
  }

  const canAutoDerive =
    input.projectId === undefined &&
    input.tsconfigPath === undefined &&
    !hasUnownedNonContractPath &&
    ownedProjectIds.size === 1;
  const derivedId = canAutoDerive ? [...ownedProjectIds][0] : undefined;

  return {
    ok: true,
    ...(derivedId !== undefined ? { resolvedProjectId: derivedId } : {}),
    contractLimitations: contractWarnings,
  };
}

const CONTRACT_ASSET_EXTENSIONS = new Set([".yaml", ".yml", ".json", ".proto", ".sql"]);

function isPotentialContractAssetPath(filePath: WorkspacePath): boolean {
  const dot = filePath.lastIndexOf(".");
  return dot >= 0 && CONTRACT_ASSET_EXTENSIONS.has(filePath.slice(dot).toLowerCase());
}

export async function runProjectBoundaryGuard(
  ports: ExecuteSafeRefactorPorts,
  input: ExecuteSafeRefactorStepInput,
  projects: readonly ProjectUnitDescriptor[],
): Promise<ProjectBoundaryGuardResult> {
  const targetEntries = extractTransformTargetPaths(input);
  let contractWarnings: readonly string[] = [];
  let hitContractPaths: ReadonlySet<WorkspacePath> = new Set();

  if (
    ports.discoverContracts !== undefined &&
    targetEntries.some((entry) => isPotentialContractAssetPath(entry.path))
  ) {
    const discovered = await ports.discoverContracts({
      workspaceRootAbs: input.targetPath,
      projects,
    });
    if (discovered.ok && discovered.value.assets.length > 0) {
      const evaluated = evaluateContractImpact(
        targetEntries,
        discovered.value,
        input.approvals ?? [],
      );
      contractWarnings = evaluated.warnings;
      hitContractPaths = evaluated.hitContractPaths;
      if (evaluated.blockedFailure !== null) {
        return {
          ok: false,
          failure: evaluated.blockedFailure,
          contractLimitations: contractWarnings,
        };
      }
    }
  }

  if (projects.length < 2 || targetEntries.length === 0) {
    return { ok: true, contractLimitations: contractWarnings };
  }

  return validateProjectOwnership(
    targetEntries,
    projects,
    hitContractPaths,
    input,
    contractWarnings,
  );
}
