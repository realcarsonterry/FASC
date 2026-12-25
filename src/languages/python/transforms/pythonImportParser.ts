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
export { analyzePythonDunderAll } from "./pythonDunderAll.js";
export type { PythonDunderAllEntry, PythonDunderAllInfo } from "./pythonDunderAll.js";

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
  readonly stmtNode: SyntaxNode;
  readonly itemNode: SyntaxNode | null;
  readonly isTopLevel: boolean;
  readonly isTypeChecking: boolean;
  readonly isFutureImport: boolean;
  readonly isUnresolvedInternal: boolean;
  readonly position: RefactoringSourcePosition;
}

function inspectImportPosition(node: SyntaxNode): {
  readonly isTopLevel: boolean;
  readonly isTypeChecking: boolean;
} {
  const parent = node.parent;
  if (parent === null) return { isTopLevel: false, isTypeChecking: false };
  if (parent.type === "module") return { isTopLevel: true, isTypeChecking: false };
  if (parent.type === "block" && parent.parent?.type === "if_statement" && parent.parent.parent?.type === "module") {
    const cond = parent.parent.childForFieldName("condition")?.text.trim() ?? "";
    const isTc = cond === "TYPE_CHECKING" || cond.endsWith(".TYPE_CHECKING");
    return { isTopLevel: isTc, isTypeChecking: isTc };
  }
  return { isTopLevel: false, isTypeChecking: false };
}

function isLocalInternalDotted(dotted: string | null, index: PythonModuleIndex, isRelative: boolean): boolean {
  if (isRelative) return true;
  if (dotted === null || dotted.length === 0) return false;
  const top = dotted.split(".")[0] ?? "";
  return index.localTopLevelModules.has(top);
}

function buildSingleModuleImport(
  file: ParsedPythonFile,
  stmt: SyntaxNode,
  nameNode: SyntaxNode,
  isTopLevel: boolean,
  isTypeChecking: boolean,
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
    stmtNode: stmt,
    itemNode: nameNode,
    isTopLevel,
    isTypeChecking,
    isFutureImport: false,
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
  const { isTopLevel, isTypeChecking } = inspectImportPosition(stmt);
  const position = toOneBasedPosition(stmt.startPosition);
  for (const nameNode of stmt.childrenForFieldName("name")) {
    if (nameNode === null) continue;
    const built = buildSingleModuleImport(file, stmt, nameNode, isTopLevel, isTypeChecking, position, index);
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
  readonly stmt: SyntaxNode;
  readonly nameNode: SyntaxNode;
  readonly header: ParsedFromHeader;
  readonly baseFile: WorkspacePath | null;
  readonly isTopLevel: boolean;
  readonly isTypeChecking: boolean;
  readonly position: RefactoringSourcePosition;
  readonly index: PythonModuleIndex;
}): PythonParsedImport | null {
  const { file, stmt, nameNode, header, baseFile, isTopLevel, isTypeChecking, position, index } = params;
  const isAliased = nameNode.type === "aliased_import";
  const origNode = isAliased ? nameNode.childForFieldName("name") : nameNode;
  const aliasNode = isAliased ? nameNode.childForFieldName("alias") : null;
  if (origNode === null) return null;

  const origName = origNode.text.trim();
  const localName = isAliased ? (aliasNode?.text.trim() ?? origName) : origName;
  const subMod = header.resolvedBase !== null ? `${header.resolvedBase}.${origName}` : origName;
  const subFile = index.moduleToFile.get(subMod) ?? null;
  const common = {
    fromFile: file.workspacePath,
    rawSpecifier: header.rawSpec,
    origName,
    localName,
    isAliased,
    origNameNode: origNode,
    stmtNode: stmt,
    itemNode: nameNode,
    isTopLevel,
    isTypeChecking,
    isFutureImport: !header.isRelative && header.rawSpec === "__future__",
    position,
  };

  if (subFile !== null) {
    return {
      ...common,
      kind: "from_submodule",
      targetFile: subFile,
      dottedModule: subMod,
      dottedAccessPath: [localName],
      isUnresolvedInternal: false,
    };
  }
  return {
    ...common,
    kind: "from_symbol",
    targetFile: baseFile,
    dottedModule: header.resolvedBase,
    dottedAccessPath: [],
    isUnresolvedInternal:
      baseFile === null && isLocalInternalDotted(header.resolvedBase, index, header.isRelative),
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
  const { isTopLevel, isTypeChecking } = inspectImportPosition(stmt);
  const position = toOneBasedPosition(stmt.startPosition);
  const header = parseFromHeader(file, modNode, index);
  const baseFile = header.resolvedBase !== null ? (index.moduleToFile.get(header.resolvedBase) ?? null) : null;
  const isFutureImport = !header.isRelative && header.rawSpec === "__future__";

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
      stmtNode: stmt,
      itemNode: null,
      isTopLevel,
      isTypeChecking,
      isFutureImport,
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
      stmt,
      nameNode,
      header,
      baseFile,
      isTopLevel,
      isTypeChecking,
      position,
      index,
    });
    if (item !== null) out.push(item);
  }
}

function parseFutureImportStatement(
  file: ParsedPythonFile,
  stmt: SyntaxNode,
  out: PythonParsedImport[],
): void {
  const { isTopLevel, isTypeChecking } = inspectImportPosition(stmt);
  const position = toOneBasedPosition(stmt.startPosition);
  for (const nameNode of stmt.childrenForFieldName("name")) {
    if (nameNode === null) continue;
    const isAliased = nameNode.type === "aliased_import";
    const origNode = isAliased ? nameNode.childForFieldName("name") : nameNode;
    const aliasNode = isAliased ? nameNode.childForFieldName("alias") : null;
    if (origNode === null) continue;
    const origName = origNode.text.trim();
    out.push({
      kind: "from_symbol",
      fromFile: file.workspacePath,
      targetFile: null,
      dottedModule: "__future__",
      rawSpecifier: "__future__",
      origName,
      localName: isAliased ? (aliasNode?.text.trim() ?? origName) : origName,
      dottedAccessPath: [],
      isAliased,
      origNameNode: origNode,
      stmtNode: stmt,
      itemNode: nameNode,
      isTopLevel,
      isTypeChecking,
      isFutureImport: true,
      isUnresolvedInternal: false,
      position,
    });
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
    if (node.type === "future_import_statement") {
      parseFutureImportStatement(file, node, imports);
      return false;
    }
    return true;
  });
  return imports;
}
