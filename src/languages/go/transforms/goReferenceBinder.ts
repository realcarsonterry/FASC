import { toOneBasedPosition } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type {
  PlannedRenameEdit,
  RefactoringError,
  RenameEditKind,
} from "../../contracts/public.js";
import type { ParsedGoFile } from "../runtime/goProjectContext.js";
import {
  GoLexicalScopeStack,
  createGoScopeContext,
  resolveGoExpressionType,
  resolveMethodExpressionTargetType,
} from "./goLexicalScope.js";
import { getGoPackageKey } from "./goPackageIndex.js";
import type { GoModuleIndex, GoTopLevelDecl } from "./goPackageIndex.js";
import {
  visitGoCompositeLiteral,
  visitGoFunctionLike,
  visitGoRangeClause,
  visitGoReceiveStatement,
  visitGoShortVarDeclaration,
  visitGoTypeSpecOrAlias,
  visitGoTypeSwitchStatement,
  visitGoValueSpec,
} from "./goScopeStatementVisitors.js";
import type { GoBinderState, GoNodeVisitorFn } from "./goScopeStatementVisitors.js";

function toLfOffset(content: string, rawOffset: number): number {
  if (!content.includes("\r\n")) return rawOffset;
  let crCount = 0;
  for (let i = 0; i < rawOffset && i < content.length; i += 1) {
    if (content[i] === "\r" && content[i + 1] === "\n") crCount += 1;
  }
  return rawOffset - crCount;
}

function recordGoRenameEdit(
  state: GoBinderState,
  node: SyntaxNode,
  kind: RenameEditKind,
): void {
  if (state.error !== null || state.seenOffsets.has(node.startIndex)) return;
  const content = state.ctx.file.content;
  const rawSlice = content.slice(node.startIndex, node.endIndex);
  if (rawSlice !== state.target.shortName) {
    state.error = {
      code: "UNSAFE_REFERENCE_PATTERN",
      message: `AST span mismatch in '${state.ctx.file.workspacePath}' (expected '${state.target.shortName}', found '${rawSlice}').`,
      evidence: { symbolId: state.target.symbolId, file: state.ctx.file.workspacePath },
    };
    return;
  }
  state.seenOffsets.add(node.startIndex);
  const pos = toOneBasedPosition(node.startPosition);
  state.edits.push({
    file: state.ctx.file.workspacePath,
    start: toLfOffset(content, node.startIndex),
    end: toLfOffset(content, node.endIndex),
    line: pos.line,
    column: pos.column,
    oldText: state.target.shortName,
    replacementText: state.newName,
    kind,
  });
}

function checkMethodSelector(node: SyntaxNode, state: GoBinderState): void {
  const operand = node.childForFieldName("operand");
  const field = node.childForFieldName("field");
  if (operand === null || field === null || field.text !== state.target.shortName) return;

  const methodExprType = resolveMethodExpressionTargetType(operand, state.scope, state.ctx);
  if (methodExprType !== null) {
    if (
      methodExprType.kind === "named" &&
      methodExprType.pkgDir === state.targetFile.packageDir &&
      methodExprType.typeName === state.target.ownerName
    ) {
      recordGoRenameEdit(state, field, "namespace-member");
    }
    return;
  }

  if (operand.type === "identifier" && !state.scope.isLocallyBound(operand.text)) {
    if (state.ctx.fileImports.some((imp) => imp.localName === operand.text)) return;
  }

  const recvType = resolveGoExpressionType(operand, state.scope, state.ctx);
  if (
    recvType.kind === "named" &&
    recvType.pkgDir === state.targetFile.packageDir &&
    recvType.typeName === state.target.ownerName
  ) {
    recordGoRenameEdit(state, field, "namespace-member");
    return;
  }
  if (recvType.kind === "unknown") {
    state.error = {
      code: "UNSAFE_REFERENCE_PATTERN",
      message: `Cannot statically prove receiver type for selector '.${field.text}' in '${state.ctx.file.workspacePath}'; refusing Go method rename fail-closed.`,
      evidence: {
        symbolId: state.target.symbolId,
        file: state.ctx.file.workspacePath,
        position: toOneBasedPosition(field.startPosition),
      },
    };
  }
}

function visitSelectorExpression(node: SyntaxNode, state: GoBinderState): void {
  const operand = node.childForFieldName("operand");
  const field = node.childForFieldName("field");
  if (operand !== null) visitNode(operand, state);
  if (state.error !== null || field === null) return;

  if (state.target.kind === "method") {
    checkMethodSelector(node, state);
    return;
  }
  if (
    !state.isSamePackage &&
    operand !== null &&
    operand.type === "identifier" &&
    state.targetImportAliases.has(operand.text) &&
    !state.scope.isLocallyBound(operand.text) &&
    field.text === state.target.shortName
  ) {
    recordGoRenameEdit(state, field, "namespace-member");
  }
}

function visitQualifiedType(node: SyntaxNode, state: GoBinderState): void {
  if (state.target.kind === "method" || state.isSamePackage) return;
  const pkgNode = node.childForFieldName("package");
  const nameNode = node.childForFieldName("name");
  if (
    pkgNode !== null &&
    nameNode !== null &&
    state.targetImportAliases.has(pkgNode.text) &&
    !state.scope.isLocallyBound(pkgNode.text) &&
    nameNode.text === state.target.shortName
  ) {
    recordGoRenameEdit(state, nameNode, "namespace-member");
  }
}

function visitIdentifierOrTypeIdent(node: SyntaxNode, state: GoBinderState): void {
  if (state.target.kind === "method" || !state.isSamePackage) return;
  if (
    node.text !== state.target.shortName ||
    state.scope.isLocallyBound(node.text) ||
    state.fileImportAliases.has(node.text)
  ) {
    return;
  }

  if (state.scope.isLocallyBound(state.newName)) {
    state.error = {
      code: "SYMBOL_NAME_CONFLICT",
      message: `Renaming '${state.target.shortName}' to '${state.newName}' would be captured by local binding '${state.newName}' in '${state.ctx.file.workspacePath}'.`,
      evidence: {
        symbolId: state.target.symbolId,
        file: state.ctx.file.workspacePath,
        position: toOneBasedPosition(node.startPosition),
      },
    };
    return;
  }
  recordGoRenameEdit(state, node, "reference");
}

function visitBlockOrControlScope(node: SyntaxNode, state: GoBinderState): void {
  state.scope.pushFrame();
  try {
    for (let i = 0; i < node.namedChildCount; i += 1) {
      const child = node.namedChild(i);
      if (child !== null) visitNode(child, state);
      if (state.error !== null) return;
    }
  } finally {
    state.scope.popFrame();
  }
}

function isLocalDeclarationSpec(node: SyntaxNode): boolean {
  const parentType = node.parent?.type;
  const grandType = node.parent?.parent?.type;
  return parentType !== "source_file" && grandType !== "source_file";
}

const SKIP_NODE: GoNodeVisitorFn = () => undefined;

const NODE_VISITORS: Readonly<Record<string, GoNodeVisitorFn>> = {
  package_clause: SKIP_NODE,
  import_declaration: SKIP_NODE,
  comment: SKIP_NODE,
  selector_expression: visitSelectorExpression,
  qualified_type: visitQualifiedType,
  identifier: visitIdentifierOrTypeIdent,
  type_identifier: visitIdentifierOrTypeIdent,
  function_declaration: (node, state) => visitGoFunctionLike(node, state, visitNode),
  method_declaration: (node, state) => visitGoFunctionLike(node, state, visitNode),
  func_literal: (node, state) => visitGoFunctionLike(node, state, visitNode),
  short_var_declaration: (node, state) => visitGoShortVarDeclaration(node, state, visitNode),
  var_spec: (node, state) => visitGoValueSpec(node, isLocalDeclarationSpec(node), state, visitNode),
  const_spec: (node, state) => visitGoValueSpec(node, isLocalDeclarationSpec(node), state, visitNode),
  type_spec: (node, state) => visitGoTypeSpecOrAlias(node, isLocalDeclarationSpec(node), state, visitNode),
  type_alias: (node, state) => visitGoTypeSpecOrAlias(node, isLocalDeclarationSpec(node), state, visitNode),
  composite_literal: (node, state) => visitGoCompositeLiteral(node, state, visitNode),
  range_clause: (node, state) => visitGoRangeClause(node, state, visitNode),
  receive_statement: (node, state) => visitGoReceiveStatement(node, state, visitNode),
  type_switch_statement: (node, state) => visitGoTypeSwitchStatement(node, state, visitNode),
  block: visitBlockOrControlScope,
  if_statement: visitBlockOrControlScope,
  for_statement: visitBlockOrControlScope,
  expression_switch_statement: visitBlockOrControlScope,
  expression_case: visitBlockOrControlScope,
  default_case: visitBlockOrControlScope,
  communication_case: visitBlockOrControlScope,
};

function visitNode(node: SyntaxNode, state: GoBinderState): void {
  if (state.error !== null) return;
  const handler = NODE_VISITORS[node.type];
  if (handler !== undefined) {
    handler(node, state);
    return;
  }
  for (let i = 0; i < node.namedChildCount; i += 1) {
    const child = node.namedChild(i);
    if (child !== null) visitNode(child, state);
    if (state.error !== null) return;
  }
}

function collectEditsInFile(params: {
  readonly file: ParsedGoFile;
  readonly targetFile: ParsedGoFile;
  readonly target: GoTopLevelDecl;
  readonly newName: string;
  readonly moduleIndex: GoModuleIndex;
}): Result<readonly PlannedRenameEdit[], RefactoringError> {
  const { file, targetFile, target, newName, moduleIndex } = params;
  const ctx = createGoScopeContext(file, moduleIndex);
  const targetPkgKey = getGoPackageKey(targetFile);
  const isSamePackage = getGoPackageKey(file) === targetPkgKey;

  const fileImportAliases = new Set<string>();
  const targetImportAliases = new Set<string>();
  for (const imp of ctx.fileImports) {
    if (imp.localName !== null) {
      fileImportAliases.add(imp.localName);
      if (!isSamePackage && imp.resolvedPackageDir === targetFile.packageDir) {
        targetImportAliases.add(imp.localName);
      }
    }
  }

  const state: GoBinderState = {
    target,
    targetFile,
    targetPkgKey,
    newName,
    ctx,
    isSamePackage,
    fileImportAliases,
    targetImportAliases,
    scope: new GoLexicalScopeStack(),
    edits: [],
    seenOffsets: new Set<number>(),
    error: null,
  };

  if (file.workspacePath === target.file) {
    recordGoRenameEdit(state, target.nameNode, "declaration");
  }

  visitNode(file.tree.rootNode, state);

  return state.error !== null ? err(state.error) : ok(state.edits);
}

export function bindGoRenameEdits(params: {
  readonly scopeFiles: readonly ParsedGoFile[];
  readonly targetFile: ParsedGoFile;
  readonly target: GoTopLevelDecl;
  readonly newName: string;
  readonly moduleIndex: GoModuleIndex;
}): Result<readonly PlannedRenameEdit[], RefactoringError> {
  const allEdits: PlannedRenameEdit[] = [];
  for (const file of params.scopeFiles) {
    const res = collectEditsInFile({
      file,
      targetFile: params.targetFile,
      target: params.target,
      newName: params.newName,
      moduleIndex: params.moduleIndex,
    });
    if (!res.ok) return res;
    allEdits.push(...res.value);
  }

  allEdits.sort(
    (left, right) =>
      compareWorkspacePaths(left.file, right.file) ||
      (left.start !== right.start ? left.start - right.start : left.end - right.end),
  );

  for (let i = 1; i < allEdits.length; i += 1) {
    const prev = allEdits[i - 1]!;
    const curr = allEdits[i]!;
    if (prev.file === curr.file && prev.end > curr.start) {
      return err({
        code: "UNSAFE_REFERENCE_PATTERN",
        message: `Overlapping semantic rename spans detected in '${curr.file}'.`,
        evidence: { symbolId: params.target.symbolId, file: curr.file },
      });
    }
  }

  return ok(allEdits);
}
