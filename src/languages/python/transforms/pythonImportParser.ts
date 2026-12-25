import { toOneBasedPosition, walkSyntaxTree } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { RefactoringSourcePosition } from "../../contracts/public.js";
import {
  resolvePythonModuleOrParent,
  resolveRelativePythonModule,
} from "../runtime/pythonModuleResolver.js";
import type { PythonModuleIndex } from "../runtime/pythonModuleResolver.js";
import type { ParsedPythonFile } from "../runtime/pythonProjectContext.js";

export interface PythonDunderAllEntry {
  readonly value: string;
  readonly innerStart: number;
  readonly innerEnd: number;
  readonly line: number;
  readonly column: number;
}

export type PythonDunderAllInfo =
  | { readonly kind: "none" }
  | { readonly kind: "dynamic"; readonly position: RefactoringSourcePosition; readonly reason: string }
  | { readonly kind: "static"; readonly entries: readonly PythonDunderAllEntry[] };

export interface PythonParsedImport {
  readonly kind: "module_import" | "from_symbol" | "from_submodule" | "wildcard";
  readonly fromFile: WorkspacePath;
  readonly targetFile: WorkspacePath | null;
  readonly dottedModule: string | null;
  readonly rawSpecifier: string;
  readonly origName: string | null;
  readonly localName: string | null;
  readonly dottedAccessPath: readonly string[];
  readonly isAliased: boolean;
  readonly origNameNode: SyntaxNode | null;
  readonly isTopLevel: boolean;
  readonly isUnresolvedInternal: boolean;
  readonly position: RefactoringSourcePosition;
}

function parseStaticAllStringNode(node: SyntaxNode): PythonDunderAllEntry | null {
  if (node.type !== "string") return null;
  const text = node.text;
  if (text.length < 2) return null;
  const first = text[0];
  const last = text[text.length - 1];
  if ((first !== "'" && first !== '"') || first !== last) return null;
  if (text.startsWith("'''") || text.startsWith('"""')) return null;
  const inner = text.slice(1, -1);
  if (inner.length === 0 || inner.includes("\\") || inner.includes("\n") || inner.includes("\r")) {
    return null;
  }
  const pos = toOneBasedPosition(node.startPosition);
  return {
    value: inner,
    innerStart: node.startIndex + 1,
    innerEnd: node.endIndex - 1,
    line: pos.line,
    column: pos.column,
  };
}

function inspectDunderAllAssignment(assign: SyntaxNode): PythonDunderAllInfo {
  const pos = toOneBasedPosition(assign.startPosition);
  const right = assign.childForFieldName("right");
  if (right === null || (right.type !== "list" && right.type !== "tuple")) {
    return { kind: "dynamic", position: pos, reason: "__all__ is not a static list or tuple literal." };
  }
  const entries: PythonDunderAllEntry[] = [];
  for (const child of right.namedChildren) {
    if (child === null || child.type === "comment") continue;
    const parsed = parseStaticAllStringNode(child);
    if (parsed === null) {
      return {
        kind: "dynamic",
        position: toOneBasedPosition(child.startPosition),
        reason: "__all__ contains a non-literal or non-simple string element.",
      };
    }
    entries.push(parsed);
  }
  return { kind: "static", entries };
}

function scanDunderAllMutations(root: SyntaxNode): PythonDunderAllInfo | null {
  let mutation: PythonDunderAllInfo | null = null;
  walkSyntaxTree(root, (node) => {
    if (mutation !== null) return false;
    if (node.type === "augmented_assignment" && node.childForFieldName("left")?.text === "__all__") {
      mutation = { kind: "dynamic", position: toOneBasedPosition(node.startPosition), reason: "__all__ is dynamically augmented." };
      return false;
    }
    if (node.type === "attribute" && node.childForFieldName("object")?.text === "__all__") {
      mutation = { kind: "dynamic", position: toOneBasedPosition(node.startPosition), reason: "__all__ is mutated via attribute access." };
      return false;
    }
    if (node.type === "assignment" && node.childForFieldName("left")?.text === "__all__") {
      const parentIsTopExpr = node.parent?.type === "expression_statement" && node.parent.parent?.type === "module";
      if (!parentIsTopExpr) {
        mutation = { kind: "dynamic", position: toOneBasedPosition(node.startPosition), reason: "__all__ is assigned outside module top level." };
        return false;
      }
    }
    return true;
  });
  return mutation;
}

export function analyzePythonDunderAll(root: SyntaxNode): PythonDunderAllInfo {
  const mutation = scanDunderAllMutations(root);
  if (mutation !== null) return mutation;

  let result: PythonDunderAllInfo = { kind: "none" };
  for (const child of root.namedChildren) {
    if (child?.type !== "expression_statement") continue;
    const assign = child.firstNamedChild;
    if (assign?.type !== "assignment" || assign.childForFieldName("left")?.text !== "__all__") continue;
    if (result.kind !== "none") {
      return { kind: "dynamic", position: toOneBasedPosition(assign.startPosition), reason: "__all__ is assigned multiple times." };
    }
    result = inspectDunderAllAssignment(assign);
  }
  return result;
}

function isTopLevelImportPosition(node: SyntaxNode): boolean {
  const parent = node.parent;
  if (parent === null) return false;
  if (parent.type === "module") return true;
  if (parent.type === "block" && parent.parent?.type === "if_statement" && parent.parent.parent?.type === "module") {
    const cond = parent.parent.childForFieldName("condition")?.text.trim() ?? "";
    return cond === "TYPE_CHECKING" || cond.endsWith(".TYPE_CHECKING");
  }
  return false;
}

function isLocalInternalDotted(dotted: string | null, index: PythonModuleIndex, isRelative: boolean): boolean {
  if (isRelative) return true;
  if (dotted === null || dotted.length === 0) return false;
  const top = dotted.split(".")[0] ?? "";
  return index.localTopLevelModules.has(top);
}

function buildSingleModuleImport(
  file: ParsedPythonFile,
  nameNode: SyntaxNode,
  isTopLevel: boolean,
  position: RefactoringSourcePosition,
  index: PythonModuleIndex,
): PythonParsedImport | null {
  const isAliased = nameNode.type === "aliased_import";
  const dottedNode = isAliased ? nameNode.childForFieldName("name") : nameNode;
  const aliasNode = isAliased ? nameNode.childForFieldName("alias") : null;
  const rawSpec = dottedNode?.text.trim() ?? "";
  if (rawSpec.length === 0) return null;

  const targetFile = index.moduleToFile.get(rawSpec) ?? resolvePythonModuleOrParent(rawSpec, index);
  const localName = isAliased ? (aliasNode?.text ?? null) : (rawSpec.split(".")[0] ?? rawSpec);
  const dottedAccessPath = isAliased
    ? localName !== null
      ? [localName]
      : []
    : rawSpec.split(".").filter((seg) => seg.length > 0);
  return {
    kind: "module_import",
    fromFile: file.workspacePath,
    targetFile,
    dottedModule: rawSpec,
    rawSpecifier: rawSpec,
    origName: null,
    localName,
    dottedAccessPath,
    isAliased,
    origNameNode: null,
    isTopLevel,
    isUnresolvedInternal: targetFile === null && isLocalInternalDotted(rawSpec, index, false),
    position,
  };
}

function parseImportStatement(
  file: ParsedPythonFile,
  stmt: SyntaxNode,
  index: PythonModuleIndex,
  out: PythonParsedImport[],
): void {
  const isTopLevel = isTopLevelImportPosition(stmt);
  const position = toOneBasedPosition(stmt.startPosition);
  for (const nameNode of stmt.childrenForFieldName("name")) {
    if (nameNode === null) continue;
    const built = buildSingleModuleImport(file, nameNode, isTopLevel, position, index);
    if (built !== null) out.push(built);
  }
}

interface ParsedFromHeader {
  readonly isRelative: boolean;
  readonly rawSpec: string;
  readonly resolvedBase: string | null;
}

function parseFromHeader(
  file: ParsedPythonFile,
  modNode: SyntaxNode,
  index: PythonModuleIndex,
): ParsedFromHeader {
  if (modNode.type !== "relative_import") {
    const rawSpec = modNode.text.trim();
    return { isRelative: false, rawSpec, resolvedBase: rawSpec };
  }
  const prefix = modNode.namedChildren.find((c) => c?.type === "import_prefix");
  const dotted = modNode.namedChildren.find((c) => c?.type === "dotted_name");
  const dots = prefix?.text.length ?? 1;
  const tail = dotted?.text.trim() ?? "";
  return {
    isRelative: true,
    rawSpec: `${".".repeat(dots)}${tail}`,
    resolvedBase: resolveRelativePythonModule(file.workspacePath, index, dots, tail),
  };
}

function buildSingleFromItem(params: {
  readonly file: ParsedPythonFile;
  readonly nameNode: SyntaxNode;
  readonly header: ParsedFromHeader;
  readonly baseFile: WorkspacePath | null;
  readonly isTopLevel: boolean;
  readonly position: RefactoringSourcePosition;
  readonly index: PythonModuleIndex;
}): PythonParsedImport | null {
  const { file, nameNode, header, baseFile, isTopLevel, position, index } = params;
  const isAliased = nameNode.type === "aliased_import";
  const origNode = isAliased ? nameNode.childForFieldName("name") : nameNode;
  const aliasNode = isAliased ? nameNode.childForFieldName("alias") : null;
  if (origNode === null) return null;

  const origName = origNode.text.trim();
  const localName = isAliased ? (aliasNode?.text.trim() ?? origName) : origName;
  const subMod = header.resolvedBase !== null ? `${header.resolvedBase}.${origName}` : origName;
  const subFile = index.moduleToFile.get(subMod) ?? null;

  if (subFile !== null) {
    return {
      kind: "from_submodule",
      fromFile: file.workspacePath,
      targetFile: subFile,
      dottedModule: subMod,
      rawSpecifier: header.rawSpec,
      origName,
      localName,
      dottedAccessPath: [localName],
      isAliased,
      origNameNode: origNode,
      isTopLevel,
      isUnresolvedInternal: false,
      position,
    };
  }
  return {
    kind: "from_symbol",
    fromFile: file.workspacePath,
    targetFile: baseFile,
    dottedModule: header.resolvedBase,
    rawSpecifier: header.rawSpec,
    origName,
    localName,
    dottedAccessPath: [],
    isAliased,
    origNameNode: origNode,
    isTopLevel,
    isUnresolvedInternal:
      baseFile === null && isLocalInternalDotted(header.resolvedBase, index, header.isRelative),
    position,
  };
}

function parseFromImportStatement(
  file: ParsedPythonFile,
  stmt: SyntaxNode,
  index: PythonModuleIndex,
  out: PythonParsedImport[],
): void {
  const modNode = stmt.childForFieldName("module_name");
  if (modNode === null) return;
  const isTopLevel = isTopLevelImportPosition(stmt);
  const position = toOneBasedPosition(stmt.startPosition);
  const header = parseFromHeader(file, modNode, index);
  const baseFile = header.resolvedBase !== null ? (index.moduleToFile.get(header.resolvedBase) ?? null) : null;

  if (stmt.namedChildren.some((c) => c?.type === "wildcard_import")) {
    out.push({
      kind: "wildcard",
      fromFile: file.workspacePath,
      targetFile: baseFile,
      dottedModule: header.resolvedBase,
      rawSpecifier: header.rawSpec,
      origName: "*",
      localName: null,
      dottedAccessPath: [],
      isAliased: false,
      origNameNode: null,
      isTopLevel,
      isUnresolvedInternal:
        baseFile === null && isLocalInternalDotted(header.resolvedBase, index, header.isRelative),
      position,
    });
    return;
  }

  for (const nameNode of stmt.childrenForFieldName("name")) {
    if (nameNode === null) continue;
    const item = buildSingleFromItem({
      file,
      nameNode,
      header,
      baseFile,
      isTopLevel,
      position,
      index,
    });
    if (item !== null) out.push(item);
  }
}

export function collectFilePythonImports(
  file: ParsedPythonFile,
  index: PythonModuleIndex,
): readonly PythonParsedImport[] {
  const imports: PythonParsedImport[] = [];
  walkSyntaxTree(file.tree.rootNode, (node) => {
    if (node.type === "import_statement") {
      parseImportStatement(file, node, index, imports);
      return false;
    }
    if (node.type === "import_from_statement") {
      parseFromImportStatement(file, node, index, imports);
      return false;
    }
    return true;
  });
  return imports;
}
