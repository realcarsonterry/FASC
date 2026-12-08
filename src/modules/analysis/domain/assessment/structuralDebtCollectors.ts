import type {
  ArchitectureDebtFinding,
  AssessArchitectureInput,
} from "../architectureAssessmentTypes.js";
import {
  computeFileEvolutionBoost,
  createDebtFinding,
  isTestLikeFile,
  readFileSignals,
} from "./assessmentContext.js";
import type { AssessmentIndex } from "./assessmentContext.js";

export function collectCycleFindings(
  input: AssessArchitectureInput,
  idx: AssessmentIndex,
): readonly ArchitectureDebtFinding[] {
  const findings: ArchitectureDebtFinding[] = [];
  for (const cycle of input.dependencyGraph.cycles) {
    const relatedTestCount = new Set(cycle.files.flatMap((file) => idx.relatedTests[file] ?? [])).size;
    const maxChurn = Math.max(0, ...cycle.files.map((file) => idx.churnByFile.get(file)?.commitCount ?? 0));
    const maxEvoBoost = Math.max(0, ...cycle.files.map((file) => computeFileEvolutionBoost(file, idx)));
    const rawScore =
      30 + cycle.files.length * 8 + cycle.runtimeEdgeCount * 5 + (relatedTestCount === 0 ? 15 : 0) + maxEvoBoost;
    const testNote = relatedTestCount === 0 ? " with 0 discovered tests" : "";
    const churnNote = maxChurn > 0 ? ` and ${maxChurn} recent commit(s)` : "";
    findings.push(
      createDebtFinding(
        {
          id: `debt:cycle:${cycle.id}`,
          category: "cyclic_architecture",
          rawScore,
          title: `Dependency cycle across ${cycle.files.length} file(s) (${cycle.runtimeEdgeCount} runtime edge(s))`,
          files: cycle.files,
          evidence: {
            cycleSize: cycle.files.length,
            relatedTestCount,
            ...(idx.evolutionAvailable ? { churnCommits: maxChurn } : {}),
          },
          whyPrioritize: `Static dependency cycle blocks safe extraction${testNote}${churnNote}.`,
        },
        idx,
      ),
    );
  }
  for (const modCycle of input.moduleDependencies.cycles) {
    findings.push(
      createDebtFinding(
        {
          id: `debt:mod-cycle:${modCycle.id}`,
          category: "cyclic_architecture",
          rawScore: 38 + modCycle.modules.length * 9 + modCycle.runtimeEdgeCount * 3,
          title: `Cross-module cycle across ${modCycle.modules.length} module(s): ${modCycle.modules.join(" <-> ")}`,
          files: [],
          projects: [],
          evidence: { cycleSize: modCycle.modules.length },
          whyPrioritize: `Module-level cycle couples ${modCycle.modules.length} boundaries (${modCycle.edgeCount} cross-module edges).`,
        },
        idx,
      ),
    );
  }
  return findings;
}

export function collectComplexityHotspots(
  _input: AssessArchitectureInput,
  idx: AssessmentIndex,
): readonly ArchitectureDebtFinding[] {
  const findings: ArchitectureDebtFinding[] = [];
  for (const [file, metrics] of idx.metricsByFile) {
    if (isTestLikeFile(file)) continue;
    const sig = readFileSignals(file, metrics, idx);
    if (sig.lines < 280 && sig.maxFn < 70 && sig.maxCc < 15) continue;
    const fanInScore = Math.min(metrics.fanIn * 1.5, 20);
    const rawScore =
      sig.lines * 0.08 +
      sig.maxFn * 0.25 +
      sig.maxCc * 1.5 +
      fanInScore +
      (metrics.inCycle ? 12 : 0) +
      (sig.testCount === 0 ? 15 : 0) +
      computeFileEvolutionBoost(file, idx);
    const churnNote = sig.commits > 0 ? ` and ${sig.commits} recent commit(s)` : "";
    findings.push(
      createDebtFinding(
        {
          id: `debt:hotspot:${file}`,
          category: "complexity_hotspot",
          rawScore,
          title: `Complexity hotspot in ${file} (${sig.lines} lines, max CC=${sig.maxCc})`,
          files: [file],
          evidence: {
            effectiveLines: sig.lines,
            maxFunctionLines: sig.maxFn,
            maxCyclomaticComplexity: sig.maxCc,
            fanIn: metrics.fanIn,
            relatedTestCount: sig.testCount,
            ...(sig.churn !== undefined ? { churnCommits: sig.commits, recencyScore: sig.churn.recencyScore } : {}),
          },
          whyPrioritize: `High structural complexity (${sig.lines} lines, max fn ${sig.maxFn} lines, CC=${sig.maxCc}) with ${sig.testCount} related test(s)${churnNote}.`,
        },
        idx,
      ),
    );
  }
  return findings;
}

export function collectUntestedRisks(
  _input: AssessArchitectureInput,
  idx: AssessmentIndex,
): readonly ArchitectureDebtFinding[] {
  const findings: ArchitectureDebtFinding[] = [];
  for (const [file, metrics] of idx.metricsByFile) {
    if (isTestLikeFile(file)) continue;
    const sig = readFileSignals(file, metrics, idx);
    if (sig.testCount > 0) continue;
    if (sig.lines < 80 && sig.maxCc < 8 && metrics.fanIn < 2 && !metrics.inCycle && sig.commits < 2) {
      continue;
    }
    const fanInScore = Math.min(metrics.fanIn * 2, 24);
    const rawScore =
      20 +
      sig.lines * 0.06 +
      sig.maxCc * 1.2 +
      fanInScore +
      (metrics.inCycle ? 12 : 0) +
      computeFileEvolutionBoost(file, idx);
    const commitNote = sig.commits > 0 ? `, ${sig.commits} commits` : "";
    findings.push(
      createDebtFinding(
        {
          id: `debt:untested:${file}`,
          category: "untested_risk",
          rawScore,
          title: `Untested high-risk module ${file} (0 discovered tests)`,
          files: [file],
          evidence: {
            effectiveLines: sig.lines,
            maxCyclomaticComplexity: sig.maxCc,
            fanIn: metrics.fanIn,
            relatedTestCount: 0,
            ...(sig.churn !== undefined ? { churnCommits: sig.commits, recencyScore: sig.churn.recencyScore } : {}),
          },
          whyPrioritize: `0 discovered related tests on active/complex module (${sig.lines} lines, fanIn=${metrics.fanIn}${commitNote}); lock behavior before editing.`,
        },
        idx,
      ),
    );
  }
  return findings;
}
