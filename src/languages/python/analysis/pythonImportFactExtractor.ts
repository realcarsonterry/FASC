import { toOneBasedPosition, walkSyntaxTree } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  RawDependencyEdgeKind,
  RawFileDependencyFact,
  UnifiedResidualUnknown,
  UnifiedSourcePosition,
} from "../../contracts/public.js";
import type { ParsedPythonFile, PythonProjectContext } from "../runtime/pythonProjectContext.js";
import {
  buildPythonModuleIndex,
  resolvePythonModuleOrParent,
  resolveRelativePythonModule,
} from "../runtime/pythonModuleResolver.js";
import type { PythonModuleIndex } from "../runtime/pythonModuleResolver.js";

export interface ParsedPythonImportRecord {
  readonly fromFile: WorkspacePath;
  readonly targetFile: WorkspacePath | null;
  readonly moduleSpecifier: string;
  readonly importedNames: readonly string[];
  readonly kind: RawDependencyEdgeKind;
  readonly mode: "module_import" | "named" | "wildcard";
  readonly isRelative: boolean;
  readonly position: UnifiedSourcePosition;
}

export interface PythonImportFactsResult {
  readonly dependencies: readonly RawFileDependencyFact[];
  readonly records: readonly ParsedPythonImportRecord[];
  readonly unresolvedUnknowns: readonly UnifiedResidualUnknown[];
}

function isTypeCheckingIfBranch(node: SyntaxNode): boolean {
  let current: SyntaxNode | null = node.parent;
  while (current !== null) {
    if (current.type === "if_statement") {
      const cond = current.childForFieldName("condition")?.text.trim() ?? "";
      if (cond === "TYPE_CHECKING" || cond.endsWith(".TYPE_CHECKING")) return true;
    }
    current = current.parent;
  }
  return false;
}

function extractAliasedName(node: SyntaxNode): string | null {
  if (node.type === "dotted_name" || node.type === "identifier") return node.text.trim();
  if (node.type === "aliased_import") {
    return node.childForFieldName("name")?.text.trim() ?? null;
  }
  return null;
}

function collectImportStatementRecords(
  file: ParsedPythonFile,
  node: SyntaxNode,
  index: PythonModuleIndex,
  out: ParsedPythonImportRecord[],
): void {
  const kind: RawDependencyEdgeKind = isTypeCheckingIfBranch(node) ? "type-only" : "runtime";
  const position = toOneBasedPosition(node.startPosition);
  for (const nameNode of node.childrenForFieldName("name")) {
    if (nameNode === null) continue;
    const modName = extractAliasedName(nameNode);
    if (modName === null || modName.length === 0) continue;
    out.push({
      fromFile: file.workspacePath,
      targetFile: resolvePythonModuleOrParent(modName, index),
      moduleSpecifier: modName,
      importedNames: [modName],
      kind,
      mode: "module_import",
      isRelative: false,
      position,
    });
  }
}

interface ParsedFromHeader {
  readonly isRelative: boolean;
  readonly rawSpec: string;
  readonly resolvedBaseModule: string | null;
}

function parseFromImportHeader(
  file: ParsedPythonFile,
  modNode: SyntaxNode,
  index: PythonModuleIndex,
): ParsedFromHeader {
  if (modNode.type !== "relative_import") {
    const rawSpec = modNode.text.trim();
    return { isRelative: false, rawSpec, resolvedBaseModule: rawSpec };
  }
  const prefix = modNode.namedChildren.find((c) => c?.type === "import_prefix");
  const dotted = modNode.namedChildren.find((c) => c?.type === "dotted_name");
  const dots = prefix?.text.length ?? 1;
  const tail = dotted?.text.trim() ?? "";
  return {
    isRelative: true,
    rawSpec: `${".".repeat(dots)}${tail}`,
    resolvedBaseModule: resolveRelativePythonModule(file.workspacePath, index, dots, tail),
  };
}

function collectNamedImports(node: SyntaxNode): readonly string[] {
  const names: string[] = [];
  for (const nameNode of node.childrenForFieldName("name")) {
    if (nameNode === null) continue;
    const imported = extractAliasedName(nameNode);
    if (imported !== null && imported.length > 0) names.push(imported);
  }
  return names;
}

function collectFromImportRecords(
  file: ParsedPythonFile,
  node: SyntaxNode,
  index: PythonModuleIndex,
  out: ParsedPythonImportRecord[],
): void {
  const modNode = node.childForFieldName("module_name");
  if (modNode === null) return;

  const kind: RawDependencyEdgeKind = isTypeCheckingIfBranch(node) ? "type-only" : "runtime";
  const position = toOneBasedPosition(node.startPosition);
  const header = parseFromImportHeader(file, modNode, index);
  const hasWildcard = node.namedChildren.some((c) => c?.type === "wildcard_import");

  if (hasWildcard) {
    const targetFile =
      header.resolvedBaseModule !== null
        ? (index.moduleToFile.get(header.resolvedBaseModule) ?? null)
        : null;
    out.push({
      fromFile: file.workspacePath,
      targetFile,
      moduleSpecifier: header.rawSpec,
      importedNames: ["*"],
      kind,
      mode: "wildcard",
      isRelative: header.isRelative,
      position,
    });
    return;
  }

  const targetToNames = new Map<WorkspacePath | null, string[]>();
  for (const sym of collectNamedImports(node)) {
    const subMod = header.resolvedBaseModule !== null ? `${header.resolvedBaseModule}.${sym}` : sym;
    const baseFile =
      header.resolvedBaseModule !== null
        ? (index.moduleToFile.get(header.resolvedBaseModule) ?? null)
        : null;
    const targetFile = index.moduleToFile.get(subMod) ?? baseFile;
    const bucket = targetToNames.get(targetFile) ?? [];
    bucket.push(sym);
    targetToNames.set(targetFile, bucket);
  }

  for (const [targetFile, names] of targetToNames.entries()) {
    out.push({
      fromFile: file.workspacePath,
      targetFile,
      moduleSpecifier: header.rawSpec,
      importedNames: names,
      kind,
      mode: "named",
      isRelative: header.isRelative,
      position,
    });
  }
}

function isLikelyInternalUnresolved(
  record: ParsedPythonImportRecord,
  index: PythonModuleIndex,
): boolean {
  if (record.targetFile !== null) return false;
  if (record.isRelative) return true;
  const top = record.moduleSpecifier.split(".")[0] ?? "";
  return index.localTopLevelModules.has(top);
}

export function extractPythonImportFacts(
  context: PythonProjectContext,
): PythonImportFactsResult {
  const index = buildPythonModuleIndex(context);
  const records: ParsedPythonImportRecord[] = [];

  for (const file of context.files) {
    walkSyntaxTree(file.tree.rootNode, (node) => {
      if (node.type === "import_statement") {
        collectImportStatementRecords(file, node, index, records);
        return false;
      }
      if (node.type === "import_from_statement") {
        collectFromImportRecords(file, node, index, records);
        return false;
      }
      return true;
    });
  }

  const edgeMap = new Map<string, RawFileDependencyFact>();
  const unresolvedUnknowns: UnifiedResidualUnknown[] = [];

  for (const record of records) {
    if (record.targetFile !== null && record.targetFile !== record.fromFile) {
      const key = `${record.fromFile}->${record.targetFile}`;
      const existing = edgeMap.get(key);
      if (existing === undefined || (existing.kind === "type-only" && record.kind === "runtime")) {
        edgeMap.set(key, { from: record.fromFile, to: record.targetFile, kind: record.kind });
      }
      continue;
    }

    if (isLikelyInternalUnresolved(record, index)) {
      unresolvedUnknowns.push({
        id: `unk:py_unresolved_import:${record.fromFile}:${record.position.line}:${record.position.column}`,
        category: "unresolved_import",
        rawCategory: "py_unresolved_import",
        severity: "warning",
        file: record.fromFile,
        position: record.position,
        reason: `Internal Python import '${record.moduleSpecifier}' could not be resolved to a project source file.`,
        impact: "Dependency graph and slice external consumers may miss edges from this import.",
        suggestedAction: "Verify the module path, package __init__.py, or pyproject.toml source roots.",
      });
    }
  }

  const dependencies = [...edgeMap.values()].sort((left, right) => {
    const byFrom = compareWorkspacePaths(left.from, right.from);
    return byFrom !== 0 ? byFrom : compareWorkspacePaths(left.to, right.to);
  });

  return { dependencies, records, unresolvedUnknowns };
}
