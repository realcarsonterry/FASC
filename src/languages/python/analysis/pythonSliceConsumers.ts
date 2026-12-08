import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { parseSymbolId } from "../../../shared/symbolId.js";
import type { SymbolId } from "../../../shared/symbolId.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  LanguagePortError,
  ProjectConfigSliceSummary,
  RawExternalConsumerSummary,
  RawExternalConsumersSlice,
  RawExternalImportMode,
  RawKnownCycleRef,
  RawSliceCycleSymbolEdge,
} from "../../contracts/public.js";
import { PYTHON_LANGUAGE_ID } from "../runtime/pythonConfigParser.js";
import type { PythonProjectContext } from "../runtime/pythonProjectContext.js";
import type { ParsedPythonImportRecord } from "./pythonImportFactExtractor.js";
import type { ExtractedPythonSymbol } from "./pythonSymbolExtractor.js";

export function resolvePythonFocusSymbolId(
  file: WorkspacePath,
  rawSymbolId: string | undefined,
  allSymbols: readonly ExtractedPythonSymbol[],
): Result<SymbolId | null, LanguagePortError> {
  if (rawSymbolId === undefined) return ok(null);
  const parsed = parseSymbolId(rawSymbolId);
  if (!parsed.ok) {
    return err({
      code: "INVALID_INPUT",
      languageId: PYTHON_LANGUAGE_ID,
      causeCode: "INVALID_SYMBOL_ID",
      message: parsed.error.message,
    });
  }
  const found = allSymbols.find((s) => s.summary.symbolId === parsed.value.raw);
  if (found === undefined) {
    return err({
      code: "SYMBOL_NOT_FOUND",
      languageId: PYTHON_LANGUAGE_ID,
      causeCode: "SYMBOL_NOT_FOUND",
      message: `Symbol '${rawSymbolId}' was not found in '${file}'.`,
    });
  }
  return ok(found.summary.symbolId);
}

export function buildPythonProjectConfigSummary(
  context: PythonProjectContext,
): ProjectConfigSliceSummary {
  return {
    languageId: PYTHON_LANGUAGE_ID,
    projectId: context.projectUnit.projectId,
    rootPath: context.projectUnit.rootPath,
    configFiles: context.projectUnit.configFiles,
    moduleResolutionStyle:
      context.config.layout === "src" ? "python-src-layout" : "python-flat-layout",
    languageMetadata: {
      layout: context.config.layout,
      sourceRoots: context.config.sourceRoots,
      projectName: context.config.pyproject?.projectName ?? null,
      hasPytestSection: context.config.pyproject?.hasPytestSection ?? false,
    },
  };
}

export function buildPythonExternalConsumers(
  targetFile: WorkspacePath,
  importRecords: readonly ParsedPythonImportRecord[],
  maxConsumers: number,
): RawExternalConsumersSlice {
  const byFile = new Map<
    WorkspacePath,
    { readonly modes: Set<RawExternalImportMode>; readonly names: Set<string> }
  >();

  for (const rec of importRecords) {
    if (rec.targetFile !== targetFile || rec.fromFile === targetFile) continue;
    const entry = byFile.get(rec.fromFile) ?? { modes: new Set(), names: new Set() };
    entry.modes.add(rec.kind === "type-only" ? "type_only" : rec.mode);
    for (const name of rec.importedNames) entry.names.add(name);
    byFile.set(rec.fromFile, entry);
  }

  const allItems: RawExternalConsumerSummary[] = [...byFile.entries()]
    .sort(([left], [right]) => compareWorkspacePaths(left, right))
    .map(([file, entry]) => ({
      file,
      importModes: [...entry.modes].sort(),
      referencedExports: [...entry.names].sort(),
    }));

  return {
    totalConsumers: allItems.length,
    maxConsumers,
    truncated: allItems.length > maxConsumers,
    items: allItems.slice(0, maxConsumers),
  };
}

export function buildPythonCycleSymbolEdges(
  knownCycles: readonly RawKnownCycleRef[],
  importRecords: readonly ParsedPythonImportRecord[],
): readonly RawSliceCycleSymbolEdge[] {
  const edges: RawSliceCycleSymbolEdge[] = [];
  const seen = new Set<string>();

  for (const cycle of knownCycles) {
    const members = new Set<WorkspacePath>(cycle.files);
    for (const rec of importRecords) {
      if (rec.targetFile === null || rec.fromFile === rec.targetFile) continue;
      if (!members.has(rec.fromFile) || !members.has(rec.targetFile)) continue;
      const key = `${rec.fromFile}->${rec.targetFile}:${rec.kind}:${rec.importedNames.join(",")}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({
        fromFile: rec.fromFile,
        toFile: rec.targetFile,
        importedSymbols: [...rec.importedNames].sort(),
        kind: rec.kind,
      });
    }
  }
  return edges;
}
