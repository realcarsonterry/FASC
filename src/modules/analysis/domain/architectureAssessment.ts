import type { ProjectUnitId } from "../../../shared/languageId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import { ASSESSMENT_PRIORITY_FORMULA } from "./architectureAssessmentTypes.js";
import type {
  ArchitectureAssessmentReport,
  ArchitectureDebtCategory,
  ArchitectureDebtFinding,
  ArchitectureDebtSeverity,
  AssessArchitectureInput,
  CoChangePair,
  FileChurnMetrics,
  FileProjectOwner,
  SharedContractImpactSignal,
} from "./architectureAssessmentTypes.js";
import { isNonCodeArtifactFile } from "./evolutionMetrics.js";
import type { EscapeHatchFinding, FileComplexityMetrics } from "./fitnessTypes.js";
import type { FileMetrics } from "./types.js";

interface AssessmentIndex {
  readonly metricsByFile: ReadonlyMap<WorkspacePath, FileMetrics>;
  readonly cxByFile: ReadonlyMap<WorkspacePath, FileComplexityMetrics>;
  readonly churnByFile: ReadonlyMap<WorkspacePath, FileChurnMetrics>;
  readonly maxCouplingByFile: ReadonlyMap<WorkspacePath, number>;
  readonly hatchesByFile: ReadonlyMap<WorkspacePath, readonly EscapeHatchFinding[]>;
  readonly evolutionAvailable: boolean;
  readonly relatedTests: Readonly<Record<WorkspacePath, readonly WorkspacePath[]>>;
  readonly projectByFile: Readonly<Record<WorkspacePath, FileProjectOwner>>;
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function toSeverity(score: number): ArchitectureDebtSeverity {
  if (score >= 80) return "critical";
  if (score >= 55) return "high";
  if (score >= 30) return "medium";
  return "low";
}

function isTestLikeFile(filePath: WorkspacePath): boolean {
  const segs = filePath.toLowerCase().split("/");
  const base = segs[segs.length - 1] ?? "";
  return segs.some((s) => s === "__tests__" || s === "test" || s === "tests") ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(base) || /^test_.*\.py$/.test(base) || /_test\.(py|go)$/.test(base) || base === "conftest.py";
}

function resolveProjects(files: readonly WorkspacePath[], projectByFile: Readonly<Record<WorkspacePath, FileProjectOwner>>): readonly ProjectUnitId[] {
  const ids = new Set<ProjectUnitId>();
  for (const file of files) { const owner = projectByFile[file]; if (owner !== undefined) ids.add(owner.projectId); }
  return [...ids].sort();
}

function computeFileEvolutionBoost(file: WorkspacePath, idx: AssessmentIndex): number {
  if (!idx.evolutionAvailable) return 0;
  const churn = idx.churnByFile.get(file);
  return round2((churn?.commitCount ?? 0) * 8 + (churn?.recencyScore ?? 0) * 6 + (idx.maxCouplingByFile.get(file) ?? 0) * 10);
}

function buildIndex(input: AssessArchitectureInput): AssessmentIndex {
  const maxCouplingByFile = new Map<WorkspacePath, number>();
  for (const pair of input.evolution.coChangePairs) {
    maxCouplingByFile.set(pair.fileA, Math.max(maxCouplingByFile.get(pair.fileA) ?? 0, pair.couplingRatio));
    maxCouplingByFile.set(pair.fileB, Math.max(maxCouplingByFile.get(pair.fileB) ?? 0, pair.couplingRatio));
  }
  const hatchesByFile = new Map<WorkspacePath, EscapeHatchFinding[]>();
  for (const finding of input.architectureFitness.escapeHatches) {
    const list = hatchesByFile.get(finding.file);
    if (list !== undefined) list.push(finding); else hatchesByFile.set(finding.file, [finding]);
  }
  return {
    metricsByFile: new Map(input.dependencyGraph.files.map((f) => [f.path, f])),
    cxByFile: new Map(input.architectureFitness.fileComplexity.map((c) => [c.file, c])),
    churnByFile: new Map(input.evolution.fileChurn.map((c) => [c.file, c])),
    maxCouplingByFile, hatchesByFile, evolutionAvailable: input.evolution.available,
    relatedTests: input.relatedTestFilesByFile, projectByFile: input.projectByFile ?? {},
  };
}

function readFileSignals(file: WorkspacePath, metrics: FileMetrics, idx: AssessmentIndex) {
  const cx = idx.cxByFile.get(file);
  const churn = idx.churnByFile.get(file);
  return {
    lines: cx?.effectiveLines ?? metrics.effectiveLines, maxFn: cx?.maxFunctionLines ?? 0,
    maxCc: cx?.maxCyclomaticComplexity ?? 0, testCount: (idx.relatedTests[file] ?? []).length,
    churn, commits: churn?.commitCount ?? 0,
  };
}

function collectCycleFindings(input: AssessArchitectureInput, idx: AssessmentIndex, out: ArchitectureDebtFinding[]): void {
  for (const cycle of input.dependencyGraph.cycles) {
    const relatedTestCount = new Set(cycle.files.flatMap((f) => idx.relatedTests[f] ?? [])).size;
    const maxChurn = Math.max(0, ...cycle.files.map((f) => idx.churnByFile.get(f)?.commitCount ?? 0));
    const maxEvoBoost = Math.max(0, ...cycle.files.map((f) => computeFileEvolutionBoost(f, idx)));
    const score = round2(30 + cycle.files.length * 8 + cycle.runtimeEdgeCount * 5 + (relatedTestCount === 0 ? 15 : 0) + maxEvoBoost);
    out.push({
      id: `debt:cycle:${cycle.id}`, category: "cyclic_architecture", severity: toSeverity(score), priorityScore: score,
      title: `Dependency cycle across ${cycle.files.length} file(s) (${cycle.runtimeEdgeCount} runtime edge(s))`,
      files: cycle.files, projects: resolveProjects(cycle.files, idx.projectByFile),
      evidence: { cycleSize: cycle.files.length, relatedTestCount, ...(idx.evolutionAvailable ? { churnCommits: maxChurn } : {}) },
      whyPrioritize: `Static dependency cycle blocks safe extraction${relatedTestCount === 0 ? " with 0 discovered tests" : ""}${maxChurn > 0 ? ` and ${maxChurn} recent commit(s)` : ""}.`,
    });
  }
  for (const modCycle of input.moduleDependencies.cycles) {
    const score = round2(38 + modCycle.modules.length * 9 + modCycle.runtimeEdgeCount * 3);
    out.push({
      id: `debt:mod-cycle:${modCycle.id}`, category: "cyclic_architecture", severity: toSeverity(score), priorityScore: score,
      title: `Cross-module cycle across ${modCycle.modules.length} module(s): ${modCycle.modules.join(" <-> ")}`,
      files: [], projects: [], evidence: { cycleSize: modCycle.modules.length },
      whyPrioritize: `Module-level cycle couples ${modCycle.modules.length} boundaries (${modCycle.edgeCount} cross-module edges).`,
    });
  }
}

function collectComplexityHotspots(idx: AssessmentIndex, out: ArchitectureDebtFinding[]): void {
  for (const [file, metrics] of idx.metricsByFile) {
    if (isTestLikeFile(file)) continue;
    const sig = readFileSignals(file, metrics, idx);
    if (sig.lines < 280 && sig.maxFn < 70 && sig.maxCc < 15) continue;
    const fanInScore = Math.min(metrics.fanIn * 1.5, 20);
    const score = round2(
      sig.lines * 0.08 + sig.maxFn * 0.25 + sig.maxCc * 1.5 + fanInScore +
        (metrics.inCycle ? 12 : 0) + (sig.testCount === 0 ? 15 : 0) + computeFileEvolutionBoost(file, idx),
    );
    const churnNote = sig.commits > 0 ? ` and ${sig.commits} recent commit(s)` : "";
    out.push({
      id: `debt:hotspot:${file}`, category: "complexity_hotspot", severity: toSeverity(score), priorityScore: score,
      title: `Complexity hotspot in ${file} (${sig.lines} lines, max CC=${sig.maxCc})`,
      files: [file], projects: resolveProjects([file], idx.projectByFile),
      evidence: {
        effectiveLines: sig.lines, maxFunctionLines: sig.maxFn, maxCyclomaticComplexity: sig.maxCc,
        fanIn: metrics.fanIn, relatedTestCount: sig.testCount,
        ...(sig.churn !== undefined ? { churnCommits: sig.commits, recencyScore: sig.churn.recencyScore } : {}),
      },
      whyPrioritize: `High structural complexity (${sig.lines} lines, max fn ${sig.maxFn} lines, CC=${sig.maxCc}) with ${sig.testCount} related test(s)${churnNote}.`,
    });
  }
}

function collectUntestedRisks(idx: AssessmentIndex, out: ArchitectureDebtFinding[]): void {
  for (const [file, metrics] of idx.metricsByFile) {
    if (isTestLikeFile(file)) continue;
    const sig = readFileSignals(file, metrics, idx);
    if (sig.testCount > 0) continue;
    if (sig.lines < 80 && sig.maxCc < 8 && metrics.fanIn < 2 && !metrics.inCycle && sig.commits < 2) continue;
    const fanInScore = Math.min(metrics.fanIn * 2, 24);
    const score = round2(20 + sig.lines * 0.06 + sig.maxCc * 1.2 + fanInScore + (metrics.inCycle ? 12 : 0) + computeFileEvolutionBoost(file, idx));
    const commitNote = sig.commits > 0 ? `, ${sig.commits} commits` : "";
    out.push({
      id: `debt:untested:${file}`, category: "untested_risk", severity: toSeverity(score), priorityScore: score,
      title: `Untested high-risk module ${file} (0 discovered tests)`,
      files: [file], projects: resolveProjects([file], idx.projectByFile),
      evidence: {
        effectiveLines: sig.lines, maxCyclomaticComplexity: sig.maxCc, fanIn: metrics.fanIn, relatedTestCount: 0,
        ...(sig.churn !== undefined ? { churnCommits: sig.commits, recencyScore: sig.churn.recencyScore } : {}),
      },
      whyPrioritize: `0 discovered related tests on active/complex module (${sig.lines} lines, fanIn=${metrics.fanIn}${commitNote}); lock behavior before editing.`,
    });
  }
}

function collectEvolutionFindings(pairs: readonly CoChangePair[], idx: AssessmentIndex, out: ArchitectureDebtFinding[]): void {
  if (!idx.evolutionAvailable) return;
  for (const pair of pairs) {
    if (isNonCodeArtifactFile(pair.fileA) || isNonCodeArtifactFile(pair.fileB)) continue;
    const scopeBonus = pair.isCrossLanguage ? 20 : pair.isCrossDirectory ? 10 : 0;
    const score = round2(35 + pair.coChangeCount * 6 + pair.couplingRatio * 20 + scopeBonus);
    out.push({
      id: `debt:cochange:${pair.fileA}::${pair.fileB}`, category: "evolution_churn_coupling", severity: toSeverity(score), priorityScore: score,
      title: `${pair.isCrossLanguage ? "Cross-language" : "Temporal"} co-change coupling: ${pair.fileA} <-> ${pair.fileB}`,
      files: [pair.fileA, pair.fileB], projects: resolveProjects([pair.fileA, pair.fileB], idx.projectByFile),
      evidence: { coChangeCount: pair.coChangeCount, couplingRatio: pair.couplingRatio, isCrossLanguage: pair.isCrossLanguage },
      whyPrioritize: `Changed together in ${pair.coChangeCount} commits (coupling=${pair.couplingRatio}); exposes implicit ${pair.isCrossLanguage ? "cross-language" : "logical"} coupling invisible to static import graphs.`,
    });
  }
  for (const churn of idx.churnByFile.values()) {
    if (churn.commitCount < 4 || isTestLikeFile(churn.file) || isNonCodeArtifactFile(churn.file)) continue;
    const testCount = (idx.relatedTests[churn.file] ?? []).length;
    const score = round2(25 + churn.commitCount * 7 + churn.recencyScore * 8 + (testCount === 0 ? 15 : 0));
    out.push({
      id: `debt:churn:${churn.file}`, category: "evolution_churn_coupling", severity: toSeverity(score), priorityScore: score,
      title: `High-churn file ${churn.file} (${churn.commitCount} commits)`,
      files: [churn.file], projects: resolveProjects([churn.file], idx.projectByFile),
      evidence: { churnCommits: churn.commitCount, recencyScore: churn.recencyScore, relatedTestCount: testCount },
      whyPrioritize: `Modified ${churn.commitCount} times within the evolution window (${churn.totalChurnLines} churn lines) with ${testCount} related test(s).`,
    });
  }
}

function collectEscapeAndContractFindings(input: AssessArchitectureInput, idx: AssessmentIndex, out: ArchitectureDebtFinding[]): void {
  for (const [file, hatches] of idx.hatchesByFile) {
    if (hatches.length === 0) continue;
    const hasSuppression = hatches.some((h) => h.category === "checker_suppression" || h.category === "linter_suppression");
    const score = round2(18 + hatches.length * 7 + (hasSuppression ? 6 : 0) + computeFileEvolutionBoost(file, idx) * 0.5);
    out.push({
      id: `debt:escape:${file}`, category: "escape_hatch_erosion", severity: toSeverity(score), priorityScore: score,
      title: `Escape hatch erosion in ${file} (${hatches.length} finding(s))`,
      files: [file], projects: resolveProjects([file], idx.projectByFile),
      evidence: { escapeHatchCount: hatches.length, relatedTestCount: (idx.relatedTests[file] ?? []).length },
      whyPrioritize: `${hatches.length} type/linter/error escape hatch(es) weaken static safety guarantees during refactoring.`,
    });
  }
  const byAsset = new Map<WorkspacePath, SharedContractImpactSignal[]>();
  for (const link of input.contractImpacts ?? []) {
    const list = byAsset.get(link.assetPath);
    if (list !== undefined) list.push(link);
    else byAsset.set(link.assetPath, [link]);
  }
  for (const [assetPath, links] of byAsset) {
    const projects = [...new Set(links.map((l) => l.projectId))].sort();
    const inferredCount = links.filter((l) => l.confidence === "inferred").length;
    if (projects.length < 2 && inferredCount === 0) continue;
    const files = [...new Set([assetPath, ...links.map((l) => l.file)])].sort();
    const score = round2(28 + projects.length * 10 + inferredCount * 5 + Math.max(0, ...files.map((f) => computeFileEvolutionBoost(f, idx))));
    out.push({
      id: `debt:contract:${assetPath}`, category: "shared_contract_risk", severity: toSeverity(score), priorityScore: score,
      title: `Shared contract risk on ${assetPath} (${projects.length} project(s), ${links.length} link(s))`,
      files, projects, evidence: { contractAssetPath: assetPath, impactedProjectCount: projects.length },
      whyPrioritize: `Contract '${assetPath}' spans ${projects.length} project unit(s) with ${inferredCount} inferred link(s); uncoordinated edits risk cross-service regressions.`,
    });
  }
}

export function assessArchitecture(input: AssessArchitectureInput): ArchitectureAssessmentReport {
  const idx = buildIndex(input);
  const findings: ArchitectureDebtFinding[] = [];
  collectCycleFindings(input, idx, findings);
  collectComplexityHotspots(idx, findings);
  collectUntestedRisks(idx, findings);
  collectEvolutionFindings(input.evolution.coChangePairs, idx, findings);
  collectEscapeAndContractFindings(input, idx, findings);
  findings.sort((l, r) => (r.priorityScore !== l.priorityScore ? r.priorityScore - l.priorityScore : l.id < r.id ? -1 : l.id > r.id ? 1 : 0));

  const byCategory: Record<ArchitectureDebtCategory, number> = {
    cyclic_architecture: 0, complexity_hotspot: 0, evolution_churn_coupling: 0,
    untested_risk: 0, escape_hatch_erosion: 0, shared_contract_risk: 0,
  };
  const bySeverity: Record<ArchitectureDebtSeverity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const f of findings) {
    byCategory[f.category] += 1;
    bySeverity[f.severity] += 1;
  }
  const topScores = findings.slice(0, 5).map((f) => f.priorityScore);
  const overallRiskScore = topScores.length === 0 ? 0 : round2(topScores.reduce((s, v) => s + v, 0) / topScores.length);
  return {
    priorityFormula: ASSESSMENT_PRIORITY_FORMULA,
    summary: { totalFindings: findings.length, byCategory, bySeverity, overallRiskScore, evolutionAvailable: idx.evolutionAvailable },
    findings,
    limitations: [...new Set([...input.unknowns.limitations, ...input.evolution.limitations])],
  };
}
