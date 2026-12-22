import { toOneBasedPosition, walkSyntaxTree } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  ImportForm,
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
  readonly form: ImportForm;
  readonly sideEffectOnly: boolean;
  readonly isRelative: boolean;
  readonly relativeDepth: number;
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
      form: "static",
      sideEffectOnly: false,
      isRelative: false,
      relativeDepth: 0,
      position,
    });
  }
}

interface ParsedFromHeader {
  readonly isRelative: boolean;
  readonly relativeDepth: number;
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
    return { isRelative: false, relativeDepth: 0, rawSpec, resolvedBaseModule: rawSpec };
  }
  const prefix = modNode.namedChildren.find((c) => c?.type === "import_prefix");
  const dotted = modNode.namedChildren.find((c) => c?.type === "dotted_name");
  const dots = prefix?.text.length ?? 1;
  const tail = dotted?.text.trim() ?? "";
  return {
    isRelative: true,
    relativeDepth: dots,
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
      form: "static",
      sideEffectOnly: false,
      isRelative: header.isRelative,
      relativeDepth: header.relativeDepth,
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
    const subFile = index.moduleToFile.get(subMod);
    const targetFile = subFile ?? (baseFile !== file.workspacePath ? baseFile : null);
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
      form: "static",
      sideEffectOnly: false,
      isRelative: header.isRelative,
      relativeDepth: header.relativeDepth,
      position,
    });
  }
}

function extractSimplePythonStringLiteral(node: SyntaxNode | null | undefined): string | null {
  if (node === null || node === undefined || node.type !== "string") {
    return null;
  }
  const raw = node.text.trim();
  if (raw.length < 2) return null;
  const first = raw[0];
  const last = raw[raw.length - 1];
  if ((first === "'" && last === "'") || (first === "\"" && last === "\"")) {
    if (raw.startsWith("'''") || raw.startsWith("\"\"\"")) return null;
    return raw.slice(1, -1);
  }
  return null;
}

function isDynamicImportCallNode(callNode: SyntaxNode): boolean {
  const fnNode = callNode.childForFieldName("function");
  if (fnNode === null) return false;
  if (fnNode.type === "identifier") {
    return fnNode.text === "__import__" || fnNode.text === "import_module";
  }
  if (fnNode.type === "attribute") {
    return fnNode.childForFieldName("attribute")?.text === "import_module";
  }
  return false;
}

function collectDynamicImportRecord(
  file: ParsedPythonFile,
  callNode: SyntaxNode,
  index: PythonModuleIndex,
  out: ParsedPythonImportRecord[],
): void {
  if (!isDynamicImportCallNode(callNode)) return;
  const argsNode = callNode.childForFieldName("arguments");
  const firstArg = argsNode?.namedChildren[0];
  const spec = extractSimplePythonStringLiteral(firstArg);
  if (spec === null || spec.length === 0) return;

  const isRelative = spec.startsWith(".");
  let dots = 0;
  while (dots < spec.length && spec[dots] === ".") {
    dots += 1;
  }
  const tail = spec.slice(dots);
  const resolvedModule = isRelative
    ? resolveRelativePythonModule(file.workspacePath, index, dots, tail)
    : spec;
  const targetFile =
    resolvedModule !== null ? resolvePythonModuleOrParent(resolvedModule, index) : null;
  if (targetFile === null) return;

  out.push({
    fromFile: file.workspacePath,
    targetFile,
    moduleSpecifier: spec,
    importedNames: [spec],
    kind: isTypeCheckingIfBranch(callNode) ? "type-only" : "runtime",
    mode: "module_import",
    form: "dynamic",
    sideEffectOnly: callNode.parent?.type === "expression_statement",
    isRelative,
    relativeDepth: isRelative ? dots : 0,
    position: toOneBasedPosition(callNode.startPosition),
  });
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

function compareRawDependencies(left: RawFileDependencyFact, right: RawFileDependencyFact): number {
  const byFrom = compareWorkspacePaths(left.from, right.from);
  if (byFrom !== 0) return byFrom;
  const byTo = compareWorkspacePaths(left.to, right.to);
  if (byTo !== 0) return byTo;
  if (left.kind !== right.kind) return left.kind === "runtime" ? -1 : 1;
  return (left.detail?.position.line ?? 0) - (right.detail?.position.line ?? 0);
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
      if (node.type === "call") {
        collectDynamicImportRecord(file, node, index, records);
      }
      return true;
    });
  }

  const dependencies: RawFileDependencyFact[] = [];
  const unresolvedUnknowns: UnifiedResidualUnknown[] = [];

  for (const record of records) {
    if (record.targetFile !== null) {
      dependencies.push({
        from: record.fromFile,
        to: record.targetFile,
        kind: record.kind,
        detail: {
          form: record.form,
          sideEffectOnly: record.sideEffectOnly,
          relativeDepth: record.relativeDepth,
          position: record.position,
        },
      });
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

  dependencies.sort(compareRawDependencies);
  return { dependencies, records, unresolvedUnknowns };
}
