import type { ExportDeclaration, ImportDeclaration } from "ts-morph";
import type { ManagedTsProject } from "../../platform/ts-project/managedTsProject.js";
import { resolveSymbolDeclaration } from "../../platform/ts-project/symbolRegistry.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { SymbolId } from "../../shared/symbolId.js";
import { compareWorkspacePaths } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import { scanSourceFileEscapeHatches } from "./astEscapeHatchScanner.js";
import { discoverRelatedTestsByFile } from "./discoverRelatedTests.js";
import { ALL_ESCAPE_HATCH_KINDS } from "./domain/fitnessTypes.js";
import type { EscapeHatchFinding, EscapeHatchKind } from "./domain/fitnessTypes.js";
import { adviseRefactorSlice } from "./domain/refactorSliceAdvisor.js";
import {
  DEFAULT_SLICE_MAX_CONSUMERS,
  MAX_SLICE_MAX_CONSUMERS,
} from "./domain/refactorSliceTypes.js";
import type {
  ExternalConsumerSummary,
  ExternalConsumersSlice,
  ExternalImportMode,
  ExtractRefactorSliceInput,
  RefactorSliceReport,
  SliceEscapeHatchSummary,
} from "./domain/refactorSliceTypes.js";
import { extractDependencyGraph } from "./extractDependencyGraph.js";
import { measureFileComplexity } from "./measureFileComplexity.js";
import { scanFileUnknowns } from "./scanUnknowns.js";
import { collectCycleSymbolEdges, collectSliceSymbolsAndEdges } from "./sliceAstCollector.js";

export interface RefactorSliceError {
  readonly code:
    | "FILE_NOT_IN_PROJECT"
    | "INVALID_SLICE_LIMIT"
    | "INVALID_SYMBOL_ID"
    | "SYMBOL_NOT_FOUND";
  readonly message: string;
}

const SLICE_LIMITATIONS: readonly string[] = [
  "Refactor slice advice uses static TypeScript AST and symbol resolution; dynamic property access or reflection is not tracked.",
  "Related test discovery combines static dependency edges with workspace test-file heuristics and does not prove runtime line coverage.",
];

const IMPORT_MODE_ORDER: readonly ExternalImportMode[] = [
  "named",
  "default",
  "namespace",
  "type_only",
  "export_star",
];

function buildEscapeHatchSummary(findings: readonly EscapeHatchFinding[]): SliceEscapeHatchSummary {
  const byKind = Object.fromEntries(ALL_ESCAPE_HATCH_KINDS.map((k) => [k, 0])) as Record<EscapeHatchKind, number>;
  for (const item of findings) {
    byKind[item.kind] += 1;
  }
  return { total: findings.length, byKind, findings };
}

function recordImportConsumer(
  decl: ImportDeclaration,
  modes: Set<ExternalImportMode>,
  exportsSet: Set<string>,
): void {
  const hasDefault = decl.getDefaultImport() !== undefined;
  const hasNs = decl.getNamespaceImport() !== undefined;
  const named = decl.getNamedImports();
  if (decl.isTypeOnly()) modes.add("type_only");
  if (hasDefault) {
    modes.add("default");
    exportsSet.add("default");
  }
  if (hasNs) {
    modes.add("namespace");
    exportsSet.add("*");
  }
  if (named.length > 0) {
    const allType = decl.isTypeOnly() || named.every((s) => s.isTypeOnly());
    modes.add(allType ? "type_only" : "named");
    for (const spec of named) exportsSet.add(spec.getName());
  }
}

function recordExportConsumer(
  decl: ExportDeclaration,
  modes: Set<ExternalImportMode>,
  exportsSet: Set<string>,
): void {
  if (decl.isNamespaceExport()) {
    modes.add("export_star");
    exportsSet.add("*");
    return;
  }
  const named = decl.getNamedExports();
  if (named.length > 0) {
    modes.add(decl.isTypeOnly() || named.every((s) => s.isTypeOnly()) ? "type_only" : "named");
    for (const spec of named) exportsSet.add(spec.getName());
  }
}

function summarizeFileConsumption(
  workspacePath: WorkspacePath,
  sourceFile: ReturnType<ManagedTsProject["getWorkspaceSourceFiles"]>[number]["sourceFile"],
  targetFile: WorkspacePath,
  focusSymbolName: string | null,
  focusIsDefault: boolean,
  managedProject: ManagedTsProject,
): ExternalConsumerSummary | null {
  const modes = new Set<ExternalImportMode>();
  const exportsSet = new Set<string>();
  for (const decl of sourceFile.getImportDeclarations()) {
    const targetSf = decl.getModuleSpecifierSourceFile();
    if (targetSf !== undefined && managedProject.resolveWorkspacePath(targetSf) === targetFile) {
      recordImportConsumer(decl, modes, exportsSet);
    }
  }
  for (const decl of sourceFile.getExportDeclarations()) {
    if (!decl.hasModuleSpecifier()) continue;
    const targetSf = decl.getModuleSpecifierSourceFile();
    if (targetSf !== undefined && managedProject.resolveWorkspacePath(targetSf) === targetFile) {
      recordExportConsumer(decl, modes, exportsSet);
    }
  }
  if (modes.size === 0) return null;
  if (focusSymbolName !== null) {
    const matched = exportsSet.has(focusSymbolName) || exportsSet.has("*") || (focusIsDefault && exportsSet.has("default"));
    if (!matched) return null;
  }
  return {
    file: workspacePath,
    importModes: IMPORT_MODE_ORDER.filter((m) => modes.has(m)),
    referencedExports: [...exportsSet].sort(),
  };
}

function collectExternalConsumers(
  targetFile: WorkspacePath,
  focusSymbolName: string | null,
  focusIsDefault: boolean,
  maxConsumers: number,
  managedProject: ManagedTsProject,
): ExternalConsumersSlice {
  const summaries: ExternalConsumerSummary[] = [];
  for (const { workspacePath, sourceFile } of managedProject.getWorkspaceSourceFiles()) {
    if (workspacePath === targetFile) continue;
    const summary = summarizeFileConsumption(
      workspacePath,
      sourceFile,
      targetFile,
      focusSymbolName,
      focusIsDefault,
      managedProject,
    );
    if (summary !== null) summaries.push(summary);
  }

  summaries.sort((a, b) => compareWorkspacePaths(a.file, b.file));
  return {
    totalConsumers: summaries.length,
    maxConsumers,
    truncated: summaries.length > maxConsumers,
    items: summaries.slice(0, maxConsumers),
  };
}

export function extractProjectRefactorSlice(
  managedProject: ManagedTsProject,
  input: ExtractRefactorSliceInput,
): Result<RefactorSliceReport, RefactorSliceError> {
  const maxConsumers = input.maxConsumers ?? DEFAULT_SLICE_MAX_CONSUMERS;
  if (!Number.isInteger(maxConsumers) || maxConsumers < 1 || maxConsumers > MAX_SLICE_MAX_CONSUMERS) {
    return err({
      code: "INVALID_SLICE_LIMIT",
      message: `maxConsumers must be an integer between 1 and ${MAX_SLICE_MAX_CONSUMERS}.`,
    });
  }

  const sourceFile = managedProject.getSourceFile(input.file);
  if (sourceFile === null) {
    return err({
      code: "FILE_NOT_IN_PROJECT",
      message: `Source file '${input.file}' is not part of the active TypeScript project.`,
    });
  }

  let focusSymbolId: SymbolId | null = null;
  let focusSymbolName: string | null = null;
  let focusIsDefault = false;
  if (input.symbolId !== undefined) {
    const resolved = resolveSymbolDeclaration(managedProject, input.symbolId);
    if (!resolved.ok) return err(resolved.error);
    if (resolved.value.file !== input.file) {
      return err({
        code: "SYMBOL_NOT_FOUND",
        message: `Symbol '${input.symbolId}' does not belong to target file '${input.file}'.`,
      });
    }
    focusSymbolId = resolved.value.symbolId;
    focusSymbolName = resolved.value.name;
    focusIsDefault = resolved.value.isDefaultExport;
  }

  const complexity = measureFileComplexity(input.file, sourceFile);
  const escapeHatchSummary = buildEscapeHatchSummary(scanSourceFileEscapeHatches(input.file, sourceFile));
  const graph = extractDependencyGraph(managedProject);
  const { symbols, internalEdges } = collectSliceSymbolsAndEdges(input.file, sourceFile, managedProject);
  const cycles = collectCycleSymbolEdges(input.file, graph, managedProject);
  const advice = adviseRefactorSlice({ file: input.file, symbols, internalEdges, cycles });
  const externalConsumers = collectExternalConsumers(
    input.file,
    focusSymbolName,
    focusIsDefault,
    maxConsumers,
    managedProject,
  );
  const relatedMap = discoverRelatedTestsByFile(managedProject, graph);
  const fileUnknowns = scanFileUnknowns(input.file, sourceFile);
  const moduleConfig = managedProject.getModuleResolutionConfig();

  return ok({
    schemaVersion: "1.0",
    file: input.file,
    focusSymbolId,
    complexity,
    escapeHatchSummary,
    symbols,
    internalEdges,
    advice,
    externalConsumers,
    tsconfigSummary: {
      tsconfigPath: managedProject.tsconfigPath,
      ...moduleConfig,
    },
    relatedTestFiles: relatedMap[input.file] ?? [],
    unknowns: fileUnknowns.items,
    limitations: SLICE_LIMITATIONS,
  });
}
