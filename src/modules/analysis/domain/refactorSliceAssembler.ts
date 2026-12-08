import type {
  ProjectConfigSliceSummary,
  RawKnownCycleRef,
  RawSliceFacts,
  StandardEscapeHatchCategory,
} from "../../../languages/contracts/public.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { EscapeHatchFinding } from "./fitnessTypes.js";
import { adviseRefactorSlice } from "./refactorSliceAdvisor.js";
import type {
  RefactorSliceReport,
  SliceCycleContext,
  SliceEscapeHatchSummary,
  TsconfigSliceSummary,
} from "./refactorSliceTypes.js";
import { normalizeUnifiedUnknown } from "./unknowns.js";

const ESCAPE_HATCH_CATEGORIES: readonly StandardEscapeHatchCategory[] = [
  "type_bypass",
  "checker_suppression",
  "linter_suppression",
  "unsafe_cast",
  "swallowed_error",
];

function buildSliceEscapeHatchSummary(
  findings: readonly EscapeHatchFinding[],
): SliceEscapeHatchSummary {
  const byCategory = Object.fromEntries(
    ESCAPE_HATCH_CATEGORIES.map((category) => [category, 0]),
  ) as Record<StandardEscapeHatchCategory, number>;
  const byKind: Record<string, number> = {};
  for (const item of findings) {
    byCategory[item.category] += 1;
    byKind[item.rawKind] = (byKind[item.rawKind] ?? 0) + 1;
  }
  return { total: findings.length, byCategory, byKind, findings };
}

function projectOptionalTsconfigSummary(
  summary: ProjectConfigSliceSummary,
): TsconfigSliceSummary | undefined {
  if (summary.languageId !== "typescript" || summary.languageMetadata === undefined) {
    return undefined;
  }
  const meta = summary.languageMetadata;
  const tsconfigPath =
    typeof meta.tsconfigPath === "string"
      ? (meta.tsconfigPath as WorkspacePath)
      : summary.configFiles[0];
  if (tsconfigPath === undefined) return undefined;
  const paths =
    typeof meta.paths === "object" && meta.paths !== null
      ? (meta.paths as Readonly<Record<string, readonly string[]>>)
      : {};
  return {
    tsconfigPath,
    baseUrl: typeof meta.baseUrl === "string" ? meta.baseUrl : null,
    paths,
    module: typeof meta.module === "string" ? meta.module : null,
    moduleResolution:
      typeof meta.moduleResolution === "string"
        ? meta.moduleResolution
        : summary.moduleResolutionStyle,
    verbatimModuleSyntax:
      typeof meta.verbatimModuleSyntax === "boolean" ? meta.verbatimModuleSyntax : null,
    allowImportingTsExtensions:
      typeof meta.allowImportingTsExtensions === "boolean"
        ? meta.allowImportingTsExtensions
        : null,
  };
}

export function assembleRefactorSliceReport(
  rawSlice: RawSliceFacts,
  knownCycles: readonly RawKnownCycleRef[],
): RefactorSliceReport {
  const cycleContexts: readonly SliceCycleContext[] = knownCycles.map((cycle) => {
    const members = new Set<WorkspacePath>(cycle.files);
    return {
      cycleId: cycle.id,
      files: cycle.files,
      symbolEdges: rawSlice.cycleSymbolEdges.filter(
        (edge) => members.has(edge.fromFile) && members.has(edge.toFile),
      ),
    };
  });
  const advice = adviseRefactorSlice({
    file: rawSlice.file,
    symbols: rawSlice.symbols,
    internalEdges: rawSlice.internalEdges,
    cycles: cycleContexts,
  });
  const tsconfigSummary = projectOptionalTsconfigSummary(rawSlice.projectConfigSummary);

  return {
    schemaVersion: "1.0",
    file: rawSlice.file,
    focusSymbolId: rawSlice.focusSymbolId,
    complexity: rawSlice.complexity,
    escapeHatchSummary: buildSliceEscapeHatchSummary(rawSlice.escapeHatches),
    symbols: rawSlice.symbols,
    internalEdges: rawSlice.internalEdges,
    advice,
    externalConsumers: rawSlice.externalConsumers,
    projectConfigSummary: rawSlice.projectConfigSummary,
    ...(tsconfigSummary !== undefined ? { tsconfigSummary } : {}),
    relatedTestFiles: rawSlice.relatedTestFiles,
    unknowns: rawSlice.unknowns.map(normalizeUnifiedUnknown),
    limitations: rawSlice.limitations,
  };
}
