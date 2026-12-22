import {
  collectEffectiveCodeLineSet,
  countLinesInRange,
  toOneBasedPosition,
  walkSyntaxTree,
} from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import { compareSymbolIds } from "../../../shared/symbolId.js";
import type { SymbolId } from "../../../shared/symbolId.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  ProjectConfigSliceSummary,
  RawExternalConsumerSummary,
  RawExternalConsumersSlice,
  RawExternalImportMode,
  RawKnownCycleRef,
  RawSliceCycleSymbolEdge,
  RawSliceFacts,
  RawSliceInternalEdge,
  RawSliceSymbolNode,
  UnifiedEscapeHatchFinding,
  UnifiedFileComplexityMetrics,
  UnifiedResidualUnknown,
} from "../../contracts/public.js";
import type { GoProjectContext, ParsedGoFile } from "../runtime/goProjectContext.js";
import { computeGoCallableComplexity } from "./goComplexityAndEscapeHatches.js";
import type { ParsedGoImport } from "./goImportFactExtractor.js";
import { extractGoFileSymbols } from "./goSymbolExtractor.js";
import type { ExtractedGoSymbolRecord } from "./goSymbolExtractor.js";

function buildSliceSymbolNodes(
  file: ParsedGoFile,
  records: readonly ExtractedGoSymbolRecord[],
): readonly RawSliceSymbolNode[] {
  const effectiveLineSet = collectEffectiveCodeLineSet(file.tree.rootNode);
  return records.map((record) => {
    const startLine = toOneBasedPosition(record.node.startPosition).line;
    const endLine = toOneBasedPosition(record.node.endPosition).line;
    const lines = countLinesInRange(effectiveLineSet, startLine, endLine);
    const maxComplexity =
      record.summary.kind === "function" || record.summary.kind === "method"
        ? computeGoCallableComplexity(record.node)
        : 1;
    const hasMutableModuleState = record.summary.kind === "variable";
    const hasTopLevelSideEffect =
      record.summary.kind === "function" && record.shortName === "init";

    return {
      symbolId: record.summary.symbolId,
      name: record.summary.name,
      ...(record.summary.ownerName !== undefined ? { ownerName: record.summary.ownerName } : {}),
      kind: record.summary.kind,
      isExported: record.summary.isExported,
      isDefaultExport: false,
      position: record.summary.position,
      effectiveLines: lines,
      maxComplexity,
      hasMutableModuleState,
      hasTopLevelSideEffect,
    };
  });
}

function collectInternalSymbolEdges(
  records: readonly ExtractedGoSymbolRecord[],
): readonly RawSliceInternalEdge[] {
  const byShortName = new Map<string, readonly SymbolId[]>();
  for (const record of records) {
    const existing = byShortName.get(record.shortName);
    byShortName.set(
      record.shortName,
      existing !== undefined ? [...existing, record.summary.symbolId] : [record.summary.symbolId],
    );
  }

  const edges = new Map<string, RawSliceInternalEdge>();
  for (const record of records) {
    const fromId = record.summary.symbolId;
    walkSyntaxTree(record.node, (node: SyntaxNode) => {
      if (node.type !== "identifier" && node.type !== "type_identifier" && node.type !== "field_identifier") {
        return;
      }
      const targets = byShortName.get(node.text);
      if (targets === undefined) return;
      const edgeKind = node.type === "type_identifier" ? "type" : "value";
      for (const toId of targets) {
        if (toId === fromId) continue;
        const key = `${fromId}\0${toId}\0${edgeKind}`;
        if (!edges.has(key)) {
          edges.set(key, { fromSymbolId: fromId, toSymbolId: toId, kind: edgeKind });
        }
      }
    });
  }

  return [...edges.values()].sort(
    (left, right) =>
      compareSymbolIds(left.fromSymbolId, right.fromSymbolId) ||
      compareSymbolIds(left.toSymbolId, right.toSymbolId),
  );
}

function collectReferencedExportedNames(
  consumerFile: ParsedGoFile,
  aliases: ReadonlySet<string>,
  exportedNames: ReadonlySet<string>,
): readonly string[] {
  const referenced = new Set<string>();
  walkSyntaxTree(consumerFile.tree.rootNode, (node: SyntaxNode) => {
    if (node.type === "selector_expression") {
      const operand = node.childForFieldName("operand")?.text;
      const field = node.childForFieldName("field")?.text;
      if (operand !== undefined && field !== undefined && aliases.has(operand) && exportedNames.has(field)) {
        referenced.add(field);
      }
      return;
    }
    if (node.type === "qualified_type") {
      const pkg = node.childForFieldName("package")?.text;
      const name = node.childForFieldName("name")?.text;
      if (pkg !== undefined && name !== undefined && aliases.has(pkg) && exportedNames.has(name)) {
        referenced.add(name);
      }
    }
  });
  return [...referenced].sort();
}

function collectExternalConsumers(
  context: GoProjectContext,
  importsByFile: ReadonlyMap<WorkspacePath, readonly ParsedGoImport[]>,
  targetFile: ParsedGoFile,
  exportedNames: ReadonlySet<string>,
  maxConsumers: number,
): RawExternalConsumersSlice {
  const items: RawExternalConsumerSummary[] = [];

  for (const candidate of context.files) {
    if (candidate.workspacePath === targetFile.workspacePath) continue;
    if (candidate.packageDir === targetFile.packageDir && !candidate.isExternalTestPackage) {
      continue;
    }
    const matching = (importsByFile.get(candidate.workspacePath) ?? []).filter(
      (imp) => imp.resolvedPackageDir === targetFile.packageDir,
    );
    if (matching.length === 0) continue;

    const modes = new Set<RawExternalImportMode>();
    const aliases = new Set<string>();
    for (const imp of matching) {
      if (imp.isDot) modes.add("wildcard");
      else {
        modes.add("module_import");
        if (!imp.isBlank) aliases.add(imp.alias ?? targetFile.packageName);
      }
    }
    const referencedExports = collectReferencedExportedNames(candidate, aliases, exportedNames);
    items.push({
      file: candidate.workspacePath,
      importModes: [...modes].sort(),
      referencedExports,
    });
  }

  items.sort((left, right) => compareWorkspacePaths(left.file, right.file));
  return {
    totalConsumers: items.length,
    maxConsumers,
    truncated: items.length > maxConsumers,
    items: items.slice(0, maxConsumers),
  };
}

function findReferencedFilesInPackage(
  sourceFile: ParsedGoFile,
  targetPkgFiles: readonly ParsedGoFile[],
  alias: string | null,
  isDot: boolean,
): readonly WorkspacePath[] {
  const matched = new Set<WorkspacePath>();
  const aliases = alias !== null ? new Set([alias]) : new Set(targetPkgFiles.map((f) => f.packageName));
  for (const target of targetPkgFiles) {
    const exported = new Set(
      extractGoFileSymbols(target)
        .filter((sym) => sym.summary.isExported)
        .map((sym) => sym.shortName),
    );
    if (exported.size === 0) continue;
    if (isDot || collectReferencedExportedNames(sourceFile, aliases, exported).length > 0) {
      matched.add(target.workspacePath);
    }
  }
  return [...matched].sort(compareWorkspacePaths);
}

function collectCycleSymbolEdges(
  context: GoProjectContext,
  importsByFile: ReadonlyMap<WorkspacePath, readonly ParsedGoImport[]>,
  knownCycles: readonly RawKnownCycleRef[],
): readonly RawSliceCycleSymbolEdge[] {
  const memberFiles = new Set<WorkspacePath>(knownCycles.flatMap((cycle) => cycle.files));
  if (memberFiles.size === 0) return [];

  const edges = new Map<string, RawSliceCycleSymbolEdge>();
  for (const filePath of memberFiles) {
    const file = context.fileByPath.get(filePath);
    if (file === undefined) continue;
    for (const imp of importsByFile.get(filePath) ?? []) {
      if (imp.resolvedPackageDir === null || imp.resolvedPackageDir === file.packageDir) continue;
      const pkgFiles = context.filesByPackageDir.get(imp.resolvedPackageDir) ?? [];
      const referencedTargets = findReferencedFilesInPackage(file, pkgFiles, imp.alias, imp.isDot);
      for (const targetPath of referencedTargets) {
        if (!memberFiles.has(targetPath)) continue;
        const key = `${filePath}\0${targetPath}`;
        if (!edges.has(key)) {
          edges.set(key, {
            fromFile: filePath,
            toFile: targetPath,
            importedSymbols: [imp.importPath],
            kind: "runtime",
          });
        }
      }
    }
  }

  return [...edges.values()].sort(
    (left, right) =>
      compareWorkspacePaths(left.fromFile, right.fromFile) ||
      compareWorkspacePaths(left.toFile, right.toFile),
  );
}

export function buildGoRawSliceFacts(params: {
  readonly context: GoProjectContext;
  readonly importsByFile: ReadonlyMap<WorkspacePath, readonly ParsedGoImport[]>;
  readonly file: ParsedGoFile;
  readonly focusSymbolId: SymbolId | null;
  readonly complexity: UnifiedFileComplexityMetrics;
  readonly escapeHatches: readonly UnifiedEscapeHatchFinding[];
  readonly unknowns: readonly UnifiedResidualUnknown[];
  readonly relatedTestFiles: readonly WorkspacePath[];
  readonly knownCycles: readonly RawKnownCycleRef[];
  readonly maxConsumers: number;
  readonly limitations: readonly string[];
}): RawSliceFacts {
  const records = extractGoFileSymbols(params.file);
  const symbols = buildSliceSymbolNodes(params.file, records);
  const internalEdges = collectInternalSymbolEdges(records);
  const exportedNames = new Set(
    records.filter((r) => r.summary.isExported).map((r) => r.shortName),
  );
  const externalConsumers = collectExternalConsumers(
    params.context,
    params.importsByFile,
    params.file,
    exportedNames,
    params.maxConsumers,
  );
  const cycleSymbolEdges = collectCycleSymbolEdges(
    params.context,
    params.importsByFile,
    params.knownCycles,
  );

  const projectConfigSummary: ProjectConfigSliceSummary = {
    languageId: params.context.projectUnit.language,
    projectId: params.context.projectUnit.projectId,
    rootPath: params.context.projectUnit.rootPath,
    configFiles: params.context.projectUnit.configFiles,
    moduleResolutionStyle: "go-modules",
    languageMetadata: {
      modulePath: params.context.config.modulePath,
      goVersion: params.context.config.goVersion,
      packageName: params.file.packageName,
      packageDir: params.file.packageDir,
    },
  };

  return {
    file: params.file.workspacePath,
    focusSymbolId: params.focusSymbolId,
    complexity: params.complexity,
    escapeHatches: params.escapeHatches,
    symbols,
    internalEdges,
    cycleSymbolEdges,
    externalConsumers,
    projectConfigSummary,
    relatedTestFiles: params.relatedTestFiles,
    unknowns: params.unknowns,
    limitations: params.limitations,
  };
}
