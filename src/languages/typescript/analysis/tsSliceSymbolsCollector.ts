import { Node, SyntaxKind, ts } from "ts-morph";
import type { ExportDeclaration, ImportDeclaration, SourceFile } from "ts-morph";
import type {
  RawKnownCycleRef,
  RawSliceCycleSymbolEdge,
  RawSliceInternalEdge,
  RawSliceSymbolNode,
} from "../../contracts/public.js";
import { compareSymbolIds } from "../../../shared/symbolId.js";
import type { SymbolId } from "../../../shared/symbolId.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";
import { extractFileSymbols } from "../runtime/symbolRegistry.js";
import type { IndexedTsSymbol } from "../runtime/symbolRegistry.js";
import {
  collectEffectiveCodeLines,
  countLinesInRange,
  measureNodeMaxComplexity,
} from "./tsComplexityCollector.js";

const MUTATING_METHODS = new Set([
  "set",
  "add",
  "delete",
  "clear",
  "push",
  "pop",
  "shift",
  "unshift",
  "splice",
  "sort",
  "reverse",
]);
const ASSIGN_OPS = new Set<SyntaxKind>([
  SyntaxKind.EqualsToken,
  SyntaxKind.PlusEqualsToken,
  SyntaxKind.MinusEqualsToken,
  SyntaxKind.AsteriskEqualsToken,
  SyntaxKind.SlashEqualsToken,
  SyntaxKind.AmpersandAmpersandEqualsToken,
  SyntaxKind.BarBarEqualsToken,
  SyntaxKind.QuestionQuestionEqualsToken,
]);

function isMutableContainerInit(init: Node | undefined): boolean {
  if (init === undefined) return false;
  if (Node.isArrayLiteralExpression(init) || Node.isObjectLiteralExpression(init)) return true;
  if (!Node.isNewExpression(init)) return false;
  const expr = init.getExpression().getText();
  return expr === "Map" || expr === "Set" || expr === "WeakMap" || expr === "WeakSet";
}

function isAssignmentTarget(node: Node): boolean {
  const p = node.getParent();
  return (
    p !== undefined &&
    Node.isBinaryExpression(p) &&
    p.getLeft() === node &&
    ASSIGN_OPS.has(p.getOperatorToken().getKind())
  );
}

function isMutatingUsage(idNode: Node): boolean {
  const parent = idNode.getParent();
  if (parent === undefined) return false;
  if (Node.isPrefixUnaryExpression(parent) || Node.isPostfixUnaryExpression(parent)) {
    const op = parent.getOperatorToken();
    return op === SyntaxKind.PlusPlusToken || op === SyntaxKind.MinusMinusToken;
  }
  if (isAssignmentTarget(idNode)) return true;
  if (Node.isPropertyAccessExpression(parent) && parent.getExpression() === idNode) {
    if (isAssignmentTarget(parent)) return true;
    const grand = parent.getParent();
    return (
      grand !== undefined &&
      Node.isCallExpression(grand) &&
      grand.getExpression() === parent &&
      MUTATING_METHODS.has(parent.getName())
    );
  }
  return (
    Node.isElementAccessExpression(parent) &&
    parent.getExpression() === idNode &&
    isAssignmentTarget(parent)
  );
}

function hasTopLevelSideEffectInDecl(sym: IndexedTsSymbol): boolean {
  if (sym.kind !== "variable" || !Node.isVariableDeclaration(sym.declarationNode)) return false;
  const init = sym.declarationNode.getInitializer();
  if (init === undefined || Node.isArrowFunction(init) || Node.isFunctionExpression(init)) {
    return false;
  }
  if (Node.isCallExpression(init) && init.getExpression().getText() !== "Object.freeze") {
    return true;
  }
  let found = false;
  init.forEachDescendant((child) => {
    if (Node.isArrowFunction(child) || Node.isFunctionExpression(child)) return;
    if (Node.isCallExpression(child) && child.getExpression().getText() !== "Object.freeze") {
      found = true;
    }
  });
  return found;
}

function isTypeRefContext(node: Node): boolean {
  let cur: Node | undefined = node.getParent();
  while (cur !== undefined) {
    const k = cur.getKind();
    if (
      k === SyntaxKind.TypeReference ||
      k === SyntaxKind.TypeAliasDeclaration ||
      k === SyntaxKind.InterfaceDeclaration ||
      k === SyntaxKind.TypeQuery
    ) {
      return true;
    }
    if (Node.isBlock(cur) || Node.isCallExpression(cur) || Node.isBinaryExpression(cur)) {
      return false;
    }
    cur = cur.getParent();
  }
  return false;
}

function detectMutableStateIds(
  symbols: readonly IndexedTsSymbol[],
  declToId: ReadonlyMap<ts.Node, SymbolId>,
  sourceFile: SourceFile,
  managedProject: ManagedTsProject,
): ReadonlySet<SymbolId> {
  const mutableIds = new Set<SymbolId>();
  const constContainers = new Set<SymbolId>();
  for (const sym of symbols) {
    if (sym.kind !== "variable" || !Node.isVariableDeclaration(sym.declarationNode)) continue;
    const list = sym.declarationNode.getParent();
    if (Node.isVariableDeclarationList(list) && (list.compilerNode.flags & ts.NodeFlags.Const) === 0) {
      mutableIds.add(sym.symbolId);
    } else if (isMutableContainerInit(sym.declarationNode.getInitializer())) {
      constContainers.add(sym.symbolId);
    }
  }
  if (constContainers.size === 0) return mutableIds;
  const checker = managedProject.getTypeChecker();
  for (const id of sourceFile.getDescendantsOfKind(SyntaxKind.Identifier)) {
    if (!isMutatingUsage(id)) continue;
    for (const decl of checker.getSymbolAtLocation(id)?.getDeclarations() ?? []) {
      const targetId = declToId.get(decl.compilerNode);
      if (targetId !== undefined && constContainers.has(targetId)) mutableIds.add(targetId);
    }
  }
  return mutableIds;
}

export function collectTsSliceSymbolsAndEdges(
  file: WorkspacePath,
  sourceFile: SourceFile,
  managedProject: ManagedTsProject,
): {
  readonly symbols: readonly RawSliceSymbolNode[];
  readonly internalEdges: readonly RawSliceInternalEdge[];
} {
  const indexed = extractFileSymbols(file, sourceFile);
  const compilerSf = sourceFile.compilerNode;
  const lineSet = collectEffectiveCodeLines(compilerSf);
  const declToId = new Map<ts.Node, SymbolId>(
    indexed.map((s) => [s.declarationNode.compilerNode, s.symbolId]),
  );
  const mutableIds = detectMutableStateIds(indexed, declToId, sourceFile, managedProject);
  const checker = managedProject.getTypeChecker();
  const edgeMap = new Map<string, RawSliceInternalEdge>();

  for (const sym of indexed) {
    for (const id of sym.declarationNode.getDescendantsOfKind(SyntaxKind.Identifier)) {
      if (id === sym.referenceTargetNode) continue;
      for (const decl of checker.getSymbolAtLocation(id)?.getDeclarations() ?? []) {
        const targetId = declToId.get(decl.compilerNode);
        if (targetId === undefined || targetId === sym.symbolId) continue;
        const kind: "value" | "type" = isTypeRefContext(id) ? "type" : "value";
        const key = `${sym.symbolId}\u0000${targetId}`;
        const prev = edgeMap.get(key);
        if (prev === undefined || (prev.kind === "type" && kind === "value")) {
          edgeMap.set(key, { fromSymbolId: sym.symbolId, toSymbolId: targetId, kind });
        }
      }
    }
  }

  const symbols: RawSliceSymbolNode[] = indexed.map((sym) => {
    const cNode = sym.declarationNode.compilerNode;
    const start = cNode.getStart(compilerSf);
    const startLine = compilerSf.getLineAndCharacterOfPosition(start).line + 1;
    const endLine =
      compilerSf.getLineAndCharacterOfPosition(Math.max(start, cNode.end - 1)).line + 1;
    return {
      symbolId: sym.symbolId,
      name: sym.name,
      kind: sym.kind,
      isExported: sym.isExported,
      isDefaultExport: sym.isDefaultExport,
      position: sym.position,
      effectiveLines: countLinesInRange(lineSet, startLine, endLine),
      maxComplexity: measureNodeMaxComplexity(cNode),
      hasMutableModuleState: mutableIds.has(sym.symbolId),
      hasTopLevelSideEffect: hasTopLevelSideEffectInDecl(sym),
    };
  });

  const internalEdges = [...edgeMap.values()].sort(
    (a, b) =>
      compareSymbolIds(a.fromSymbolId, b.fromSymbolId) ||
      compareSymbolIds(a.toSymbolId, b.toSymbolId),
  );
  return { symbols, internalEdges };
}

function summarizeImportDecl(decl: ImportDeclaration): {
  readonly symbols: readonly string[];
  readonly kind: "runtime" | "type-only";
} {
  const names: string[] = [];
  if (decl.getDefaultImport() !== undefined) names.push("default");
  const ns = decl.getNamespaceImport();
  if (ns !== undefined) names.push(`* as ${ns.getText()}`);
  const named = decl.getNamedImports();
  for (const spec of named) names.push(spec.getName());
  const isType =
    decl.isTypeOnly() ||
    (decl.getDefaultImport() === undefined &&
      ns === undefined &&
      named.length > 0 &&
      named.every((s) => s.isTypeOnly()));
  return { symbols: [...new Set(names)].sort(), kind: isType ? "type-only" : "runtime" };
}

function summarizeExportDecl(decl: ExportDeclaration): {
  readonly symbols: readonly string[];
  readonly kind: "runtime" | "type-only";
} {
  const named = decl.getNamedExports();
  const names = decl.isNamespaceExport() ? ["*"] : named.map((s) => s.getName());
  const isType = decl.isTypeOnly() || (named.length > 0 && named.every((s) => s.isTypeOnly()));
  return { symbols: [...new Set(names)].sort(), kind: isType ? "type-only" : "runtime" };
}

function collectMemberCycleEdges(
  member: WorkspacePath,
  sf: SourceFile,
  memberSet: ReadonlySet<WorkspacePath>,
  managedProject: ManagedTsProject,
  seenEdgeKey: Set<string>,
  edges: RawSliceCycleSymbolEdge[],
): void {
  for (const decl of sf.getImportDeclarations()) {
    const targetSf = decl.getModuleSpecifierSourceFile();
    const to = targetSf !== undefined ? managedProject.resolveWorkspacePath(targetSf) : null;
    if (to === null || !memberSet.has(to)) continue;
    const info = summarizeImportDecl(decl);
    const key = `imp:${member}:${to}:${info.kind}:${info.symbols.join(",")}`;
    if (!seenEdgeKey.has(key)) {
      seenEdgeKey.add(key);
      edges.push({ fromFile: member, toFile: to, importedSymbols: info.symbols, kind: info.kind });
    }
  }
  for (const decl of sf.getExportDeclarations()) {
    if (!decl.hasModuleSpecifier()) continue;
    const targetSf = decl.getModuleSpecifierSourceFile();
    const to = targetSf !== undefined ? managedProject.resolveWorkspacePath(targetSf) : null;
    if (to === null || !memberSet.has(to)) continue;
    const info = summarizeExportDecl(decl);
    const key = `exp:${member}:${to}:${info.kind}:${info.symbols.join(",")}`;
    if (!seenEdgeKey.has(key)) {
      seenEdgeKey.add(key);
      edges.push({ fromFile: member, toFile: to, importedSymbols: info.symbols, kind: info.kind });
    }
  }
}

export function collectTsCycleSymbolEdges(
  file: WorkspacePath,
  knownCycles: readonly RawKnownCycleRef[],
  managedProject: ManagedTsProject,
): readonly RawSliceCycleSymbolEdge[] {
  const edges: RawSliceCycleSymbolEdge[] = [];
  const seenEdgeKey = new Set<string>();

  for (const cycle of knownCycles) {
    if (!cycle.files.includes(file)) continue;
    const memberSet = new Set<WorkspacePath>(cycle.files);
    for (const member of cycle.files) {
      const sf = managedProject.getSourceFile(member);
      if (sf !== null) {
        collectMemberCycleEdges(member, sf, memberSet, managedProject, seenEdgeKey, edges);
      }
    }
  }

  edges.sort(
    (a, b) => compareWorkspacePaths(a.fromFile, b.fromFile) || compareWorkspacePaths(a.toFile, b.toFile),
  );
  return edges;
}
