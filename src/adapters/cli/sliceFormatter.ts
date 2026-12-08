import type { GetRefactorSliceWorkflowReport } from "../../workflows/inspect-symbols/index.js";

function appendAdviceSections(
  lines: string[],
  slice: GetRefactorSliceWorkflowReport["slice"],
): void {
  if (slice.advice.cohesiveClusters.length > 0) {
    lines.push("Cohesive Clusters:");
    for (const cluster of slice.advice.cohesiveClusters) {
      lines.push(
        `  - ${cluster.clusterId} (~${cluster.estimatedLines} loc -> ${cluster.suggestedTargetStem}): seeds=[${cluster.seedNames.join(", ")}] helpers=[${cluster.exclusivePrivateHelperNames.join(", ")}]`,
      );
    }
  }
  if (slice.advice.sharedStateBottlenecks.length > 0) {
    lines.push("Shared State / Helper Bottlenecks:");
    for (const item of slice.advice.sharedStateBottlenecks) {
      lines.push(
        `  - [${item.bottleneckKind}] ${item.name} (used by: ${item.dependentSymbolNames.join(", ") || "none"})`,
      );
    }
  }
  if (slice.advice.cycleBreakHints.length > 0) {
    lines.push("Cycle Break Hints:");
    for (const hint of slice.advice.cycleBreakHints) {
      lines.push(
        `  - ${hint.cycleId} [${hint.edgeKind}]: ${hint.minimalCutFrom} -> ${hint.minimalCutTo} (${hint.symbolsToExtract.join(", ")})`,
      );
    }
  }
}

function appendConsumersSection(
  lines: string[],
  consumers: GetRefactorSliceWorkflowReport["slice"]["externalConsumers"],
): void {
  const note = consumers.truncated
    ? `${consumers.items.length}/${consumers.totalConsumers} (truncated)`
    : `${consumers.totalConsumers}`;
  lines.push(`External Consumers (${note}):`);
  if (consumers.items.length === 0) {
    lines.push("  none");
    return;
  }
  for (const consumer of consumers.items) {
    lines.push(
      `  - ${consumer.file} [${consumer.importModes.join(",")}] -> ${consumer.referencedExports.join(", ")}`,
    );
  }
}

export function formatSliceReportText(report: GetRefactorSliceWorkflowReport): string {
  const { slice } = report;
  const focus = slice.focusSymbolId !== null ? ` [focus: ${slice.focusSymbolId}]` : "";
  const tests =
    slice.relatedTestFiles.length > 0
      ? slice.relatedTestFiles.join(", ")
      : "none (consider lock_behavior first)";
  const configLine =
    slice.tsconfigSummary !== undefined
      ? `Tsconfig: ${slice.tsconfigSummary.tsconfigPath} | baseUrl=${slice.tsconfigSummary.baseUrl ?? "none"} | moduleResolution=${slice.tsconfigSummary.moduleResolution ?? "unknown"} | paths=${Object.keys(slice.tsconfigSummary.paths).length}`
      : `Project Config: ${slice.projectConfigSummary.projectId} (${slice.projectConfigSummary.languageId}) | files=${slice.projectConfigSummary.configFiles.join(", ") || "none"} | resolution=${slice.projectConfigSummary.moduleResolutionStyle ?? "default"}`;
  const lines: string[] = [
    `Workspace: ${report.workspace.name} (${report.workspace.workspaceId})`,
    `Slice File: ${slice.file}${focus}`,
    `Complexity: loc=${slice.complexity.effectiveLines} | maxFnLoc=${slice.complexity.maxFunctionLines} (${slice.complexity.maxFunctionLinesName ?? "n/a"}) | maxCC=${slice.complexity.maxCyclomaticComplexity} (${slice.complexity.maxComplexityFunctionName ?? "n/a"})`,
    `Escape Hatches: ${slice.escapeHatchSummary.total} | Unknowns: ${slice.unknowns.length} | Related Tests: ${tests}`,
    configLine,
  ];

  appendAdviceSections(lines, slice);
  appendConsumersSection(lines, slice.externalConsumers);
  return `${lines.join("\n")}\n`;
}
