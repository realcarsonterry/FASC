import type {
  GateExplanationItem,
  ProjectVerificationPreflightPlan,
  VerificationPreflightPlanReport,
} from "../../workflows/analyze-workspace/index.js";

function appendSingleGateExplanation(gate: GateExplanationItem, lines: string[]): void {
  const blockTag = gate.wouldBlockWrite ? "BLOCKS_WRITE" : "non-blocking";
  lines.push(
    `    - ${gate.gateId}: [${gate.necessity.toUpperCase()} / ${gate.readiness.toUpperCase()}] (${blockTag})`,
  );
  if (gate.detectionBasis.length > 0) {
    lines.push(`        basis: ${gate.detectionBasis.join(" | ")}`);
  }
  for (const missing of gate.missingItems) {
    lines.push(`        missing: ${missing}`);
  }
  for (const gap of gate.authorizationGaps) {
    lines.push(`        auth_gap: ${gap}`);
  }
  for (const unv of gate.unverifiableItems) {
    lines.push(`        unverifiable: ${unv}`);
  }
  if (gate.suggestedParams.length > 0) {
    lines.push(`        suggested: ${gate.suggestedParams.join(" | ")}`);
  }
}

function appendProjectGatePlan(project: ProjectVerificationPreflightPlan, lines: string[]): void {
  const caps = project.dependencyPlan.capabilities;
  lines.push(
    `  Project ${project.projectId} [${project.language}] (wouldBlockWrite=${String(project.wouldBlockWrite)})`,
  );
  lines.push(
    `    Dependencies (${project.dependencyPlan.strategyKind}, available=${String(project.dependencyPlan.available)}): static=${caps.staticResolution.status}, runtime=${caps.runtimeResolution.status}, recovery=${caps.isolatedRecovery.status}`,
  );
  if (project.dependencyPlan.lookupSources.length > 0) {
    const srcText = project.dependencyPlan.lookupSources.map((s) => s.label).join(", ");
    lines.push(`    Lookup Sources: ${srcText}`);
  }
  lines.push(
    `    Toolchain: source=${project.toolchainPlan.defaultSource}, localDetected=${String(project.toolchainPlan.localToolchainDetected)}${project.toolchainPlan.localToolchainVersion !== null ? ` (${project.toolchainPlan.localToolchainVersion})` : ""}, localAuthorized=${String(project.toolchainPlan.localToolchainAuthorized)}`,
  );
  lines.push(
    `    Tests: status=${project.testClassification.status}${project.testClassification.runnerHint !== null ? ` (${project.testClassification.runnerHint})` : ""}`,
  );
  lines.push("    Gates:");
  for (const gate of project.gates) {
    appendSingleGateExplanation(gate, lines);
  }
  if (project.suggestedParams.length > 0) {
    lines.push(`    Suggested Params: ${project.suggestedParams.join(" | ")}`);
  }
}

export function appendDoctorGatePlanLines(
  gatePlan: VerificationPreflightPlanReport,
  lines: string[],
): void {
  lines.push(
    `Verification Gate Plan (tier=${gatePlan.tier}, wouldBlockWrite=${String(gatePlan.wouldBlockWrite)}):`,
  );
  if (gatePlan.workspaceBlockers.length > 0) {
    lines.push("  Workspace Write Blockers:");
    for (const blocker of gatePlan.workspaceBlockers) {
      lines.push(`    - [${blocker.code}] ${blocker.message}`);
    }
  }
  for (const project of gatePlan.projects) {
    appendProjectGatePlan(project, lines);
  }
}
