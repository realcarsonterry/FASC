import type { WorkspacePath } from "../../../../shared/workspacePath.js";
import type {
  ArchitectureDebtFinding,
  AssessArchitectureInput,
  SharedContractImpactSignal,
} from "../architectureAssessmentTypes.js";
import { isNonCodeArtifactFile } from "../evolutionMetrics.js";
import {
  computeFileEvolutionBoost,
  createDebtFinding,
  isTestLikeFile,
} from "./assessmentContext.js";
import type { AssessmentIndex } from "./assessmentContext.js";
import {
  collectComplexityHotspots,
  collectCycleFindings,
  collectUntestedRisks,
} from "./structuralDebtCollectors.js";

export type ArchitectureDebtCollector = (
  input: AssessArchitectureInput,
  idx: AssessmentIndex,
) => readonly ArchitectureDebtFinding[];

function collectEvolutionFindings(
  input: AssessArchitectureInput,
  idx: AssessmentIndex,
): readonly ArchitectureDebtFinding[] {
  if (!idx.evolutionAvailable) return [];
  const findings: ArchitectureDebtFinding[] = [];
  for (const pair of input.evolution.coChangePairs) {
    if (isNonCodeArtifactFile(pair.fileA) || isNonCodeArtifactFile(pair.fileB)) continue;
    const scopeBonus = pair.isCrossLanguage ? 20 : pair.isCrossDirectory ? 10 : 0;
    findings.push(
      createDebtFinding(
        {
          id: `debt:cochange:${pair.fileA}::${pair.fileB}`,
          category: "evolution_churn_coupling",
          rawScore: 35 + pair.coChangeCount * 6 + pair.couplingRatio * 20 + scopeBonus,
          title: `${pair.isCrossLanguage ? "Cross-language" : "Temporal"} co-change coupling: ${pair.fileA} <-> ${pair.fileB}`,
          files: [pair.fileA, pair.fileB],
          evidence: {
            coChangeCount: pair.coChangeCount,
            couplingRatio: pair.couplingRatio,
            isCrossLanguage: pair.isCrossLanguage,
          },
          whyPrioritize: `Changed together in ${pair.coChangeCount} commits (coupling=${pair.couplingRatio}); exposes implicit ${pair.isCrossLanguage ? "cross-language" : "logical"} coupling invisible to static import graphs.`,
        },
        idx,
      ),
    );
  }
  for (const churn of idx.churnByFile.values()) {
    if (churn.commitCount < 4 || isTestLikeFile(churn.file) || isNonCodeArtifactFile(churn.file)) {
      continue;
    }
    const testCount = (idx.relatedTests[churn.file] ?? []).length;
    findings.push(
      createDebtFinding(
        {
          id: `debt:churn:${churn.file}`,
          category: "evolution_churn_coupling",
          rawScore: 25 + churn.commitCount * 7 + churn.recencyScore * 8 + (testCount === 0 ? 15 : 0),
          title: `High-churn file ${churn.file} (${churn.commitCount} commits)`,
          files: [churn.file],
          evidence: {
            churnCommits: churn.commitCount,
            recencyScore: churn.recencyScore,
            relatedTestCount: testCount,
          },
          whyPrioritize: `Modified ${churn.commitCount} times within the evolution window (${churn.totalChurnLines} churn lines) with ${testCount} related test(s).`,
        },
        idx,
      ),
    );
  }
  return findings;
}

function collectEscapeHatchFindings(
  _input: AssessArchitectureInput,
  idx: AssessmentIndex,
): readonly ArchitectureDebtFinding[] {
  const findings: ArchitectureDebtFinding[] = [];
  for (const [file, hatches] of idx.hatchesByFile) {
    if (hatches.length === 0) continue;
    const hasSuppression = hatches.some(
      (hatch) => hatch.category === "checker_suppression" || hatch.category === "linter_suppression",
    );
    const rawScore = 18 + hatches.length * 7 + (hasSuppression ? 6 : 0) + computeFileEvolutionBoost(file, idx) * 0.5;
    findings.push(
      createDebtFinding(
        {
          id: `debt:escape:${file}`,
          category: "escape_hatch_erosion",
          rawScore,
          title: `Escape hatch erosion in ${file} (${hatches.length} finding(s))`,
          files: [file],
          evidence: {
            escapeHatchCount: hatches.length,
            relatedTestCount: (idx.relatedTests[file] ?? []).length,
          },
          whyPrioritize: `${hatches.length} type/linter/error escape hatch(es) weaken static safety guarantees during refactoring.`,
        },
        idx,
      ),
    );
  }
  return findings;
}

function collectSharedContractFindings(
  input: AssessArchitectureInput,
  idx: AssessmentIndex,
): readonly ArchitectureDebtFinding[] {
  const byAsset = new Map<WorkspacePath, SharedContractImpactSignal[]>();
  for (const link of input.contractImpacts ?? []) {
    const list = byAsset.get(link.assetPath);
    if (list !== undefined) {
      list.push(link);
    } else {
      byAsset.set(link.assetPath, [link]);
    }
  }
  const findings: ArchitectureDebtFinding[] = [];
  for (const [assetPath, links] of byAsset) {
    const projects = [...new Set(links.map((link) => link.projectId))].sort();
    const inferredCount = links.filter((link) => link.confidence === "inferred").length;
    if (projects.length < 2 && inferredCount === 0) continue;
    const files = [...new Set([assetPath, ...links.map((link) => link.file)])].sort();
    const maxEvoBoost = Math.max(0, ...files.map((file) => computeFileEvolutionBoost(file, idx)));
    findings.push(
      createDebtFinding(
        {
          id: `debt:contract:${assetPath}`,
          category: "shared_contract_risk",
          rawScore: 28 + projects.length * 10 + inferredCount * 5 + maxEvoBoost,
          title: `Shared contract risk on ${assetPath} (${projects.length} project(s), ${links.length} link(s))`,
          files,
          projects,
          evidence: { contractAssetPath: assetPath, impactedProjectCount: projects.length },
          whyPrioritize: `Contract '${assetPath}' spans ${projects.length} project unit(s) with ${inferredCount} inferred link(s); uncoordinated edits risk cross-service regressions.`,
        },
        idx,
      ),
    );
  }
  return findings;
}

export const BUILTIN_DEBT_COLLECTORS: readonly ArchitectureDebtCollector[] = [
  collectCycleFindings,
  collectComplexityHotspots,
  collectUntestedRisks,
  collectEvolutionFindings,
  collectEscapeHatchFindings,
  collectSharedContractFindings,
];
