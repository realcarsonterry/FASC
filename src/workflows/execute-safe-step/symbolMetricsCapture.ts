import type {
  StructuralGoalRequest,
  VerificationArchitectureFitnessSnapshot,
  VerificationSymbolComplexityMetric,
} from "../../modules/verification/public.js";
import { parseSymbolId } from "../../shared/symbolId.js";
import { compareWorkspacePaths } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { SafeRefactorAnalysisSessionPort } from "./ports.js";

function collectGoalTargetFiles(
  goal: StructuralGoalRequest,
  affectedFiles: readonly WorkspacePath[],
): readonly WorkspacePath[] {
  const files = new Set<WorkspacePath>(affectedFiles);
  const parsed = parseSymbolId(goal.target);
  if (parsed.ok) files.add(parsed.value.file);
  for (const symId of goal.extractedSymbols ?? []) {
    const extParsed = parseSymbolId(symId);
    if (extParsed.ok) files.add(extParsed.value.file);
  }
  return [...files].sort(compareWorkspacePaths);
}

export async function enrichFitnessWithSymbolMetrics(params: {
  readonly session: SafeRefactorAnalysisSessionPort;
  readonly snapshot: VerificationArchitectureFitnessSnapshot;
  readonly structuralGoal: StructuralGoalRequest | undefined;
  readonly affectedFiles: readonly WorkspacePath[];
}): Promise<VerificationArchitectureFitnessSnapshot> {
  const { session, snapshot, structuralGoal, affectedFiles } = params;
  if (structuralGoal === undefined || session.extractRefactorSlice === undefined) {
    return snapshot;
  }
  const files = collectGoalTargetFiles(structuralGoal, affectedFiles);
  const metrics: VerificationSymbolComplexityMetric[] = [];
  for (const file of files) {
    const sliceRes = await session.extractRefactorSlice({ file, maxConsumers: 1 });
    if (!sliceRes.ok) continue;
    for (const sym of sliceRes.value.symbols) {
      metrics.push({
        symbolId: sym.symbolId,
        file,
        name: sym.name,
        kind: sym.kind,
        effectiveLines: sym.effectiveLines,
        maxComplexity: sym.maxComplexity,
      });
    }
  }
  return { ...snapshot, symbolMetrics: metrics };
}
