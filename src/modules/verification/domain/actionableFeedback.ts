import type {
  ArchitectureFitnessGateDetails,
  ExternalChecksGateDetails,
  ProjectTestGateDetails,
  PublicApiGateDetails,
  TypeCheckGateDetails,
  VerificationFeedbackItem,
  VerificationGateReport,
} from "./verificationTypes.js";

export const DEFAULT_MAX_FEEDBACK_ITEMS = 20;
const MAX_TEST_SNIPPET_CHARS = 320;

function formatDiagnosticCode(code: string | number, source?: string): string {
  if (
    typeof code === "number" &&
    (source === undefined || source === "typescript" || source === "builtin" || source === "local_tsc")
  ) {
    return `TS${String(code)}`;
  }
  return String(code);
}

function extractTypeCheckFeedback(
  details: TypeCheckGateDetails,
  items: VerificationFeedbackItem[],
): void {
  const sourceTag = details.toolchainSource !== undefined ? `[${details.toolchainSource}] ` : "";
  for (const diag of details.newErrors) {
    const formattedCode = formatDiagnosticCode(diag.code, diag.source);
    items.push({
      gateId: "typecheck",
      code: formattedCode,
      file: diag.file,
      line: diag.position?.line ?? null,
      message: `${sourceTag}${diag.message}`,
      suggestedFix: `Resolve type check error '${formattedCode}' cleanly without introducing escape hatches or suppressions.`,
    });
  }
}

function extractPublicApiFeedback(
  details: PublicApiGateDetails,
  reasonCode: string,
  items: VerificationFeedbackItem[],
): void {
  for (const entry of details.removed) {
    items.push({
      gateId: "public_api",
      code: "PUBLIC_API_EXPORT_REMOVED",
      file: entry.entryFile,
      line: null,
      message: `Public export '${entry.name}' (${entry.category}) was removed from '${entry.entryFile}'.`,
      suggestedFix: `Restore export '${entry.name}' or re-export it from '${entry.entryFile}' to preserve Public API compatibility.`,
    });
  }
  for (const change of details.changed) {
    items.push({
      gateId: "public_api",
      code: "PUBLIC_API_SIGNATURE_CHANGED",
      file: change.entryFile,
      line: null,
      message: `Public export '${change.name}' in '${change.entryFile}' changed signature or category (${change.beforeCategory} -> ${change.afterCategory}).`,
      suggestedFix: `Preserve the baseline signature of '${change.name}' in '${change.entryFile}'.`,
    });
  }
  if (reasonCode === "PUBLIC_API_ADDED_EXPORTS") {
    for (const entry of details.added) {
      items.push({
        gateId: "public_api",
        code: "PUBLIC_API_ADDED_EXPORTS",
        file: entry.entryFile,
        line: null,
        message: `Public export '${entry.name}' was added to '${entry.entryFile}' while policy forbids added exports.`,
        suggestedFix: `Keep '${entry.name}' internal instead of exporting it from '${entry.entryFile}'.`,
      });
    }
  }
}

function extractArchitectureFitnessFeedback(
  details: ArchitectureFitnessGateDetails,
  items: VerificationFeedbackItem[],
): void {
  for (const violation of details.violations) {
    items.push({
      gateId: "architecture_fitness",
      code: violation.code,
      file: violation.file,
      line: violation.line,
      message: violation.message,
      suggestedFix: violation.suggestedFix,
    });
  }
}

function extractFirstFailureExcerpt(details: ProjectTestGateDetails): string {
  const source = details.stderrSummary.trim() || details.stdoutSummary.trim();
  if (source.length === 0) {
    return "";
  }
  const lines = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 4)
    .join(" | ");
  return lines.length > MAX_TEST_SNIPPET_CHARS
    ? `${lines.slice(0, MAX_TEST_SNIPPET_CHARS)}...`
    : lines;
}

function extractExternalChecksFeedback(
  details: ExternalChecksGateDetails,
  items: VerificationFeedbackItem[],
): void {
  for (const violation of details.netNewViolations) {
    items.push({
      gateId: "external_checks",
      code: `${violation.tool}:${violation.ruleId}`,
      file: violation.file,
      line: violation.line,
      message: `${violation.file}:${String(violation.line)}:${violation.ruleId} [${violation.tool}/${violation.category}] ${violation.message}`,
      suggestedFix: `Resolve net-new ${violation.category} rule '${violation.ruleId}' reported by '${violation.tool}' in '${violation.file}' without adding suppressions.`,
    });
  }
}

function extractProjectTestFeedback(
  gate: VerificationGateReport,
  details: ProjectTestGateDetails,
  items: VerificationFeedbackItem[],
): void {
  const excerpt = extractFirstFailureExcerpt(details);
  const detailSuffix = excerpt.length > 0 ? ` Excerpt: ${excerpt}` : "";
  const suggestedFix =
    gate.reasonCode === "TEST_TIMEOUT"
      ? "Investigate hanging async handles or slow loops in the failing test suite."
      : gate.reasonCode === "CANDIDATE_DRIFT"
        ? "Prevent project tests from modifying protected candidate source files inside the worktree."
        : gate.reasonCode === "TEST_TARGET_UNVERIFIED"
          ? "Configure a managed-service profile that echoes instanceId and candidateFingerprint on its ready probe and ensure tests direct requests to BASE/PORT."
          : "Fix the behavioral regression reported by the project test suite without weakening or deleting existing tests.";

  items.push({
    gateId: "project_tests",
    code: gate.reasonCode,
    file: null,
    line: null,
    message: `${gate.summary}${detailSuffix}`,
    suggestedFix,
  });
}

export function buildActionableFeedback(
  gates: readonly VerificationGateReport[],
  maxItems: number = DEFAULT_MAX_FEEDBACK_ITEMS,
): readonly VerificationFeedbackItem[] {
  const limit = Math.max(0, Math.floor(maxItems));
  if (limit === 0) {
    return [];
  }

  const items: VerificationFeedbackItem[] = [];
  for (const gate of gates) {
    if (gate.status !== "failed") {
      continue;
    }
    const { details } = gate;
    switch (details.kind) {
      case "typecheck":
        extractTypeCheckFeedback(details, items);
        break;
      case "public_api":
        extractPublicApiFeedback(details, gate.reasonCode, items);
        break;
      case "architecture_fitness":
        extractArchitectureFitnessFeedback(details, items);
        break;
      case "external_checks":
        extractExternalChecksFeedback(details, items);
        break;
      case "project_tests":
        extractProjectTestFeedback(gate, details, items);
        break;
    }
    if (items.length >= limit) {
      return items.slice(0, limit);
    }
  }
  return items.slice(0, limit);
}
