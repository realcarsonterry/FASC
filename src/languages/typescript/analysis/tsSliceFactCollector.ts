import type { ExportDeclaration, ImportDeclaration } from "ts-morph";
import type {
  ExtractSliceFactsInput,
  LanguagePortError,
  ProjectUnitDescriptor,
  RawExternalConsumerSummary,
  RawExternalConsumersSlice,
  RawExternalImportMode,
  RawFileDependencyFact,
  RawSliceFacts,
} from "../../contracts/public.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { SymbolId } from "../../../shared/symbolId.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";
import { resolveSymbolDeclaration } from "../runtime/symbolRegistry.js";
import { measureTsFileComplexity } from "./tsComplexityCollector.js";
import { scanTsSourceFileEscapeHatches } from "./tsEscapeHatchScanner.js";
import { discoverTsRelatedTestsByFile } from "./tsRelatedTestDiscovery.js";
import {
  collectTsCycleSymbolEdges,
  collectTsSliceSymbolsAndEdges,
} from "./tsSliceSymbolsCollector.js";
import { scanTsFileUnknowns } from "./tsUnknownScanner.js";

const DEFAULT_MAX_CONSUMERS = 50;
const MAX_ALLOWED_CONSUMERS = 200;

const SLICE_LIMITATIONS: readonly string[] = [
  "Refactor slice advice uses static TypeScript AST and symbol resolution; dynamic property access or reflection is not tracked.",
  "Related test discovery combines static dependency edges with workspace test-file heuristics and does not prove runtime line coverage.",
];

const IMPORT_MODE_ORDER: readonly RawExternalImportMode[] = [
  "named",
  "default",
  "namespace",
  "type_only",
  "export_star",
];

function recordImportConsumer(
  decl: ImportDeclaration,
  modes: Set<RawExternalImportMode>,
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
  modes: Set<RawExternalImportMode>,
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
): RawExternalConsumerSummary | null {
  const modes = new Set<RawExternalImportMode>();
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
    const matched =
      exportsSet.has(focusSymbolName) ||
      exportsSet.has("*") ||
      (focusIsDefault && exportsSet.has("default"));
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
): RawExternalConsumersSlice {
  const summaries: RawExternalConsumerSummary[] = [];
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

interface FocusSymbolResolution {
  readonly focusSymbolId: SymbolId | null;
  readonly focusSymbolName: string | null;
  readonly focusIsDefault: boolean;
}

function resolveFocusSymbol(
  managedProject: ManagedTsProject,
  projectUnit: ProjectUnitDescriptor,
  input: ExtractSliceFactsInput,
): Result<FocusSymbolResolution, LanguagePortError> {
  if (input.symbolId === undefined) {
    return ok({ focusSymbolId: null, focusSymbolName: null, focusIsDefault: false });
  }
  const resolved = resolveSymbolDeclaration(managedProject, input.symbolId);
  if (!resolved.ok) {
    return err({
      code: resolved.error.code === "INVALID_SYMBOL_ID" ? "INVALID_INPUT" : "SYMBOL_NOT_FOUND",
      languageId: projectUnit.language,
      causeCode: resolved.error.code,
      message: resolved.error.message,
    });
  }
  if (resolved.value.file !== input.file) {
    return err({
      code: "SYMBOL_NOT_FOUND",
      languageId: projectUnit.language,
      causeCode: "SYMBOL_NOT_FOUND",
      message: `Symbol '${input.symbolId}' does not belong to target file '${input.file}'.`,
    });
  }
  return ok({
    focusSymbolId: resolved.value.symbolId,
    focusSymbolName: resolved.value.name,
    focusIsDefault: resolved.value.isDefaultExport,
  });
}

function buildTsProjectConfigSummary(
  managedProject: ManagedTsProject,
  projectUnit: ProjectUnitDescriptor,
): RawSliceFacts["projectConfigSummary"] {
  const moduleConfig = managedProject.getModuleResolutionConfig();
  return {
    languageId: projectUnit.language,
    projectId: projectUnit.projectId,
    rootPath: projectUnit.rootPath,
    configFiles:
      projectUnit.configFiles.length > 0 ? projectUnit.configFiles : [managedProject.tsconfigPath],
    moduleResolutionStyle: moduleConfig.moduleResolution,
    languageMetadata: {
      tsconfigPath: managedProject.tsconfigPath,
      ...moduleConfig,
    },
  };
}

export function extractTsSliceFacts(params: {
  readonly managedProject: ManagedTsProject;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly input: ExtractSliceFactsInput;
  readonly knownFiles: readonly WorkspacePath[];
  readonly dependencies: readonly RawFileDependencyFact[];
}): Result<RawSliceFacts, LanguagePortError> {
  const { managedProject, projectUnit, input, knownFiles, dependencies } = params;
  const maxConsumers = input.maxConsumers ?? DEFAULT_MAX_CONSUMERS;
  if (!Number.isInteger(maxConsumers) || maxConsumers < 1 || maxConsumers > MAX_ALLOWED_CONSUMERS) {
    return err({
      code: "INVALID_INPUT",
      languageId: projectUnit.language,
      causeCode: "INVALID_SLICE_LIMIT",
      message: `maxConsumers must be an integer between 1 and ${MAX_ALLOWED_CONSUMERS}.`,
    });
  }

  const sourceFile = managedProject.getSourceFile(input.file);
  if (sourceFile === null) {
    return err({
      code: "FILE_NOT_IN_PROJECT",
      languageId: projectUnit.language,
      causeCode: "FILE_NOT_IN_PROJECT",
      message: `Source file '${input.file}' is not part of the active TypeScript project.`,
    });
  }

  const focusResult = resolveFocusSymbol(managedProject, projectUnit, input);
  if (!focusResult.ok) return focusResult;
  const { focusSymbolId, focusSymbolName, focusIsDefault } = focusResult.value;

  const { symbols, internalEdges } = collectTsSliceSymbolsAndEdges(
    input.file,
    sourceFile,
    managedProject,
  );
  const relatedMap = discoverTsRelatedTestsByFile(managedProject, knownFiles, dependencies);

  return ok({
    file: input.file,
    focusSymbolId,
    complexity: measureTsFileComplexity(input.file, sourceFile),
    escapeHatches: scanTsSourceFileEscapeHatches(input.file, sourceFile),
    symbols,
    internalEdges,
    cycleSymbolEdges: collectTsCycleSymbolEdges(input.file, input.knownCycles ?? [], managedProject),
    externalConsumers: collectExternalConsumers(
      input.file,
      focusSymbolName,
      focusIsDefault,
      maxConsumers,
      managedProject,
    ),
    projectConfigSummary: buildTsProjectConfigSummary(managedProject, projectUnit),
    relatedTestFiles: relatedMap[input.file] ?? [],
    unknowns: scanTsFileUnknowns(input.file, sourceFile),
    limitations: SLICE_LIMITATIONS,
  });
}
