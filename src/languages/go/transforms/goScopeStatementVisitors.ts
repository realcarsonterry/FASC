import { toOneBasedPosition } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import type { PlannedRenameEdit, RefactoringError } from "../../contracts/public.js";
import type { ParsedGoFile } from "../runtime/goProjectContext.js";
import {
  findPackageIndexByDir,
  resolveGoExpressionListTypes,
  resolveGoExpressionType,
} from "./goLexicalScope.js";
import type { GoLexicalScopeStack, GoScopeContext } from "./goLexicalScope.js";
import { UNKNOWN_GO_TYPE, resolveGoTypeNode } from "./goPackageIndex.js";
import type { GoStaticType, GoTopLevelDecl } from "./goPackageIndex.js";

export interface GoBinderState {
  readonly target: GoTopLevelDecl;
  readonly targetFile: ParsedGoFile;
  readonly targetPkgKey: string;
  readonly newName: string;
  readonly ctx: GoScopeContext;
  readonly isSamePackage: boolean;
  readonly fileImportAliases: ReadonlySet<string>;
  readonly targetImportAliases: ReadonlySet<string>;
  readonly scope: GoLexicalScopeStack;
  readonly edits: PlannedRenameEdit[];
  readonly seenOffsets: Set<number>;
  error: RefactoringError | null;
}

export type GoNodeVisitorFn = (node: SyntaxNode, state: GoBinderState) => void;

function bindParameterList(
  paramList: SyntaxNode | null,
  state: GoBinderState,
  visit: GoNodeVisitorFn,
): void {
  if (paramList === null) return;
  for (let i = 0; i < paramList.namedChildCount; i += 1) {
    const param = paramList.namedChild(i);
    if (param === null) continue;
    if (param.type !== "parameter_declaration" && param.type !== "variadic_parameter_declaration") {
      visit(param, state);
      continue;
    }
    const typeNode = param.childForFieldName("type");
    if (typeNode !== null) visit(typeNode, state);
    const resolvedType = resolveGoTypeNode(typeNode, state.ctx.file, state.ctx.fileImports);
    const effectiveType: GoStaticType =
      param.type === "variadic_parameter_declaration"
        ? { kind: "slice", elem: resolvedType }
        : resolvedType;
    for (let j = 0; j < param.namedChildCount; j += 1) {
      const child = param.namedChild(j);
      if (child !== null && child.type === "identifier") {
        state.scope.bindLocal(child.text, effectiveType);
      }
    }
  }
}

function bindTypeParameters(
  typeParams: SyntaxNode | null,
  state: GoBinderState,
  visit: GoNodeVisitorFn,
): void {
  if (typeParams === null) return;
  for (let i = 0; i < typeParams.namedChildCount; i += 1) {
    const decl = typeParams.namedChild(i);
    if (decl === null || decl.type !== "type_parameter_declaration") continue;
    for (let j = 0; j < decl.namedChildCount; j += 1) {
      const ch = decl.namedChild(j);
      if (ch !== null && ch.type === "identifier") state.scope.bindLocal(ch.text, UNKNOWN_GO_TYPE);
    }
    const constraint = decl.childForFieldName("type");
    if (constraint !== null) visit(constraint, state);
  }
}

export function visitGoFunctionLike(
  node: SyntaxNode,
  state: GoBinderState,
  visit: GoNodeVisitorFn,
): void {
  state.scope.pushFrame();
  try {
    bindTypeParameters(node.childForFieldName("type_parameters"), state, visit);
    if (node.type === "method_declaration") {
      bindParameterList(node.childForFieldName("receiver"), state, visit);
    }
    bindParameterList(node.childForFieldName("parameters"), state, visit);
    const resultNode = node.childForFieldName("result");
    if (resultNode !== null) {
      if (resultNode.type === "parameter_list") bindParameterList(resultNode, state, visit);
      else visit(resultNode, state);
    }
    const body = node.childForFieldName("body");
    if (body !== null) visit(body, state);
  } finally {
    state.scope.popFrame();
  }
}

export function visitGoShortVarDeclaration(
  node: SyntaxNode,
  state: GoBinderState,
  visit: GoNodeVisitorFn,
): void {
  const left = node.childForFieldName("left");
  const right = node.childForFieldName("right");
  if (right !== null) visit(right, state);
  if (left === null) return;
  const lhsNames: string[] = [];
  for (let i = 0; i < left.namedChildCount; i += 1) {
    const ch = left.namedChild(i);
    if (ch !== null && ch.type === "identifier") lhsNames.push(ch.text);
  }
  const rhsTypes = resolveGoExpressionListTypes(right, lhsNames.length, state.scope, state.ctx);
  for (let i = 0; i < lhsNames.length; i += 1) {
    state.scope.bindLocal(lhsNames[i]!, rhsTypes[i] ?? UNKNOWN_GO_TYPE);
  }
}

export function visitGoValueSpec(
  spec: SyntaxNode,
  isLocal: boolean,
  state: GoBinderState,
  visit: GoNodeVisitorFn,
): void {
  const typeNode = spec.childForFieldName("type");
  const valueNode = spec.childForFieldName("value");
  if (typeNode !== null) visit(typeNode, state);
  if (valueNode !== null) visit(valueNode, state);
  if (!isLocal) return;

  const lhsNames: string[] = [];
  for (let i = 0; i < spec.namedChildCount; i += 1) {
    const ch = spec.namedChild(i);
    if (ch !== null && ch.type === "identifier" && ch !== valueNode) lhsNames.push(ch.text);
  }
  const explicitType =
    typeNode !== null ? resolveGoTypeNode(typeNode, state.ctx.file, state.ctx.fileImports) : null;
  const inferredTypes =
    explicitType !== null
      ? lhsNames.map(() => explicitType)
      : resolveGoExpressionListTypes(valueNode, lhsNames.length, state.scope, state.ctx);
  for (let i = 0; i < lhsNames.length; i += 1) {
    state.scope.bindLocal(lhsNames[i]!, inferredTypes[i] ?? UNKNOWN_GO_TYPE);
  }
}

export function visitGoTypeSpecOrAlias(
  spec: SyntaxNode,
  isLocal: boolean,
  state: GoBinderState,
  visit: GoNodeVisitorFn,
): void {
  const nameNode = spec.childForFieldName("name");
  if (isLocal && nameNode !== null) state.scope.bindLocal(nameNode.text, UNKNOWN_GO_TYPE);
  state.scope.pushFrame();
  try {
    bindTypeParameters(spec.childForFieldName("type_parameters"), state, visit);
    const typeNode = spec.childForFieldName("type");
    if (typeNode !== null) visit(typeNode, state);
  } finally {
    state.scope.popFrame();
  }
}

function classifyCompositeLiteralKind(
  compositeNode: SyntaxNode,
  ctx: GoScopeContext,
): "struct" | "map_or_slice" | "unknown" {
  const typeNode = compositeNode.childForFieldName("type");
  if (typeNode === null) return "unknown";
  if (typeNode.type === "struct_type") return "struct";
  if (typeNode.type === "map_type" || typeNode.type === "slice_type" || typeNode.type === "array_type") {
    return "map_or_slice";
  }
  const resolved = resolveGoTypeNode(typeNode, ctx.file, ctx.fileImports);
  if (resolved.kind === "slice" || resolved.kind === "map") return "map_or_slice";
  if (resolved.kind === "named") {
    const kind = findPackageIndexByDir(ctx.moduleIndex, resolved.pkgDir)?.typeUnderlyingKind.get(
      resolved.typeName,
    );
    if (kind === "struct") return "struct";
    if (kind === "map" || kind === "slice") return "map_or_slice";
  }
  return "unknown";
}

function visitCompositeKeyElement(
  keyElem: SyntaxNode,
  litKind: "struct" | "map_or_slice" | "unknown",
  state: GoBinderState,
  visit: GoNodeVisitorFn,
): void {
  const innerKey = keyElem.namedChild(0);
  const isBareIdentKey = innerKey !== null && innerKey.type === "identifier";
  if (litKind === "map_or_slice" || !isBareIdentKey) {
    visit(keyElem, state);
    return;
  }
  if (
    litKind === "unknown" &&
    state.isSamePackage &&
    (state.target.kind === "constant" || state.target.kind === "variable") &&
    innerKey.text === state.target.shortName &&
    !state.scope.isLocallyBound(innerKey.text)
  ) {
    state.error = {
      code: "UNSAFE_REFERENCE_PATTERN",
      message: `Ambiguous composite literal key '${innerKey.text}' in '${state.ctx.file.workspacePath}' (cannot statically distinguish struct field vs map/slice key).`,
      evidence: {
        symbolId: state.target.symbolId,
        file: state.ctx.file.workspacePath,
        position: toOneBasedPosition(innerKey.startPosition),
      },
    };
  }
}

export function visitGoCompositeLiteral(
  node: SyntaxNode,
  state: GoBinderState,
  visit: GoNodeVisitorFn,
): void {
  const typeNode = node.childForFieldName("type");
  if (typeNode !== null) visit(typeNode, state);
  const body = node.childForFieldName("body");
  if (body === null) return;
  const litKind = classifyCompositeLiteralKind(node, state.ctx);

  for (let i = 0; i < body.namedChildCount; i += 1) {
    const item = body.namedChild(i);
    if (item === null) continue;
    if (item.type !== "keyed_element") {
      visit(item, state);
      continue;
    }
    const keyElem = item.namedChild(0);
    const valElem = item.namedChild(1);
    if (keyElem !== null) visitCompositeKeyElement(keyElem, litKind, state, visit);
    if (valElem !== null) visit(valElem, state);
  }
}

function hasShortAssignToken(node: SyntaxNode): boolean {
  for (let i = 0; i < node.childCount; i += 1) {
    if (node.child(i)?.text === ":=") return true;
  }
  return false;
}

export function visitGoRangeClause(
  node: SyntaxNode,
  state: GoBinderState,
  visit: GoNodeVisitorFn,
): void {
  const right = node.childForFieldName("right");
  const left = node.childForFieldName("left");
  if (right !== null) visit(right, state);
  if (left === null) return;
  if (!hasShortAssignToken(node)) {
    visit(left, state);
    return;
  }
  const containerType = resolveGoExpressionType(right, state.scope, state.ctx);
  const keyType: GoStaticType =
    containerType.kind === "map" ? containerType.key : { kind: "builtin", name: "int" };
  const valType: GoStaticType =
    containerType.kind === "slice"
      ? containerType.elem
      : containerType.kind === "map"
        ? containerType.value
        : UNKNOWN_GO_TYPE;
  for (let i = 0; i < left.namedChildCount; i += 1) {
    const ch = left.namedChild(i);
    if (ch !== null && ch.type === "identifier") state.scope.bindLocal(ch.text, i === 0 ? keyType : valType);
  }
}

export function visitGoReceiveStatement(
  node: SyntaxNode,
  state: GoBinderState,
  visit: GoNodeVisitorFn,
): void {
  const right = node.childForFieldName("right");
  const left = node.childForFieldName("left");
  if (right !== null) visit(right, state);
  if (left === null) return;
  if (!hasShortAssignToken(node)) {
    visit(left, state);
    return;
  }
  for (let i = 0; i < left.namedChildCount; i += 1) {
    const ch = left.namedChild(i);
    if (ch !== null && ch.type === "identifier") state.scope.bindLocal(ch.text, UNKNOWN_GO_TYPE);
  }
}

function visitGoTypeSwitchCase(
  caseNode: SyntaxNode,
  aliasIdent: string | null,
  state: GoBinderState,
  visit: GoNodeVisitorFn,
): void {
  state.scope.pushFrame();
  try {
    const typeNodes: SyntaxNode[] = [];
    for (let j = 0; j < caseNode.namedChildCount; j += 1) {
      const item = caseNode.namedChild(j);
      if (item === null || item.type === "statement_list") continue;
      visit(item, state);
      typeNodes.push(item);
    }
    if (aliasIdent !== null) {
      const boundType =
        caseNode.type === "type_case" && typeNodes.length === 1
          ? resolveGoTypeNode(typeNodes[0]!, state.ctx.file, state.ctx.fileImports)
          : UNKNOWN_GO_TYPE;
      state.scope.bindLocal(aliasIdent, boundType);
    }
    for (let j = 0; j < caseNode.namedChildCount; j += 1) {
      const item = caseNode.namedChild(j);
      if (item !== null && item.type === "statement_list") visit(item, state);
    }
  } finally {
    state.scope.popFrame();
  }
}

export function visitGoTypeSwitchStatement(
  node: SyntaxNode,
  state: GoBinderState,
  visit: GoNodeVisitorFn,
): void {
  state.scope.pushFrame();
  try {
    const initNode = node.childForFieldName("initializer");
    if (initNode !== null) visit(initNode, state);
    const valNode = node.childForFieldName("value");
    if (valNode !== null) visit(valNode, state);
    const aliasIdent = node.childForFieldName("alias")?.namedChild(0)?.text ?? null;

    for (let i = 0; i < node.namedChildCount; i += 1) {
      const child = node.namedChild(i);
      if (child !== null && (child.type === "type_case" || child.type === "default_case")) {
        visitGoTypeSwitchCase(child, aliasIdent, state, visit);
      }
    }
  } finally {
    state.scope.popFrame();
  }
}
