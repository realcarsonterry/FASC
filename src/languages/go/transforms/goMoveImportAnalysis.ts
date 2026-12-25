import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import { GoLexicalScopeStack } from "./goLexicalScope.js";
import { UNKNOWN_GO_TYPE } from "./goPackageIndex.js";
import { isGoPredeclaredIdentifier } from "./goRenameValidation.js";

export interface GoSubtreeReferenceSummary {
  readonly usedImportLocalNames: ReadonlySet<string>;
  readonly freePackageIdentifiers: ReadonlySet<string>;
}

interface RefCollectorState {
  readonly importLocalNames: ReadonlySet<string>;
  readonly skipNode: SyntaxNode | null;
  readonly scope: GoLexicalScopeStack;
  readonly usedImportLocalNames: Set<string>;
  readonly freePackageIdentifiers: Set<string>;
}

type RefVisitorFn = (node: SyntaxNode, state: RefCollectorState) => void;

function bindParamListNames(paramList: SyntaxNode | null, state: RefCollectorState): void {
  if (paramList === null) return;
  for (let i = 0; i < paramList.namedChildCount; i += 1) {
    const param = paramList.namedChild(i);
    if (param === null) continue;
    if (param.type !== "parameter_declaration" && param.type !== "variadic_parameter_declaration") {
      visitRefNode(param, state);
      continue;
    }
    const typeNode = param.childForFieldName("type");
    if (typeNode !== null) visitRefNode(typeNode, state);
    for (let j = 0; j < param.namedChildCount; j += 1) {
      const ch = param.namedChild(j);
      if (ch !== null && ch.type === "identifier") state.scope.bindLocal(ch.text, UNKNOWN_GO_TYPE);
    }
  }
}

function bindTypeParamNames(typeParams: SyntaxNode | null, state: RefCollectorState): void {
  if (typeParams === null) return;
  for (let i = 0; i < typeParams.namedChildCount; i += 1) {
    const decl = typeParams.namedChild(i);
    if (decl === null || decl.type !== "type_parameter_declaration") continue;
    for (let j = 0; j < decl.namedChildCount; j += 1) {
      const ch = decl.namedChild(j);
      if (ch !== null && ch.type === "identifier") state.scope.bindLocal(ch.text, UNKNOWN_GO_TYPE);
    }
    const constraint = decl.childForFieldName("type");
    if (constraint !== null) visitRefNode(constraint, state);
  }
}

function visitFuncLikeForRefs(node: SyntaxNode, state: RefCollectorState): void {
  state.scope.pushFrame();
  try {
    bindTypeParamNames(node.childForFieldName("type_parameters"), state);
    if (node.type === "method_declaration") {
      bindParamListNames(node.childForFieldName("receiver"), state);
    }
    bindParamListNames(node.childForFieldName("parameters"), state);
    const resultNode = node.childForFieldName("result");
    if (resultNode !== null) {
      if (resultNode.type === "parameter_list") bindParamListNames(resultNode, state);
      else visitRefNode(resultNode, state);
    }
    const body = node.childForFieldName("body");
    if (body !== null) visitRefNode(body, state);
  } finally {
    state.scope.popFrame();
  }
}

function hasShortAssign(node: SyntaxNode): boolean {
  for (let i = 0; i < node.childCount; i += 1) {
    if (node.child(i)?.text === ":=") return true;
  }
  return false;
}

function bindIdentifierList(listNode: SyntaxNode | null, state: RefCollectorState): void {
  if (listNode === null) return;
  for (let i = 0; i < listNode.namedChildCount; i += 1) {
    const ch = listNode.namedChild(i);
    if (ch !== null && ch.type === "identifier") state.scope.bindLocal(ch.text, UNKNOWN_GO_TYPE);
  }
}

function visitShortVarOrRange(node: SyntaxNode, state: RefCollectorState): void {
  const right = node.childForFieldName("right");
  const left = node.childForFieldName("left");
  if (right !== null) visitRefNode(right, state);
  if (left === null) return;
  if (node.type === "short_var_declaration" || hasShortAssign(node)) {
    bindIdentifierList(left, state);
  } else {
    visitRefNode(left, state);
  }
}

function isLocalSpec(node: SyntaxNode): boolean {
  const parentType = node.parent?.type;
  const grandType = node.parent?.parent?.type;
  return parentType !== "source_file" && grandType !== "source_file";
}

function visitValueSpecForRefs(spec: SyntaxNode, state: RefCollectorState): void {
  const typeNode = spec.childForFieldName("type");
  const valueNode = spec.childForFieldName("value");
  if (typeNode !== null) visitRefNode(typeNode, state);
  if (valueNode !== null) visitRefNode(valueNode, state);
  if (!isLocalSpec(spec)) return;
  for (let i = 0; i < spec.namedChildCount; i += 1) {
    const ch = spec.namedChild(i);
    if (ch !== null && ch.type === "identifier" && ch !== valueNode) {
      state.scope.bindLocal(ch.text, UNKNOWN_GO_TYPE);
    }
  }
}

function visitTypeSpecForRefs(spec: SyntaxNode, state: RefCollectorState): void {
  const nameNode = spec.childForFieldName("name");
  if (isLocalSpec(spec) && nameNode !== null) state.scope.bindLocal(nameNode.text, UNKNOWN_GO_TYPE);
  state.scope.pushFrame();
  try {
    bindTypeParamNames(spec.childForFieldName("type_parameters"), state);
    const typeNode = spec.childForFieldName("type");
    if (typeNode !== null) visitRefNode(typeNode, state);
  } finally {
    state.scope.popFrame();
  }
}

function visitTypeSwitchCaseForRefs(
  caseNode: SyntaxNode,
  aliasIdent: string | null,
  state: RefCollectorState,
): void {
  state.scope.pushFrame();
  try {
    for (let j = 0; j < caseNode.namedChildCount; j += 1) {
      const item = caseNode.namedChild(j);
      if (item !== null && item.type !== "statement_list") visitRefNode(item, state);
    }
    if (aliasIdent !== null) state.scope.bindLocal(aliasIdent, UNKNOWN_GO_TYPE);
    for (let j = 0; j < caseNode.namedChildCount; j += 1) {
      const item = caseNode.namedChild(j);
      if (item !== null && item.type === "statement_list") visitRefNode(item, state);
    }
  } finally {
    state.scope.popFrame();
  }
}

function visitTypeSwitchForRefs(node: SyntaxNode, state: RefCollectorState): void {
  state.scope.pushFrame();
  try {
    const initNode = node.childForFieldName("initializer");
    if (initNode !== null) visitRefNode(initNode, state);
    const valNode = node.childForFieldName("value");
    if (valNode !== null) visitRefNode(valNode, state);
    const aliasIdent = node.childForFieldName("alias")?.namedChild(0)?.text ?? null;
    for (let i = 0; i < node.namedChildCount; i += 1) {
      const child = node.namedChild(i);
      if (child !== null && (child.type === "type_case" || child.type === "default_case")) {
        visitTypeSwitchCaseForRefs(child, aliasIdent, state);
      }
    }
  } finally {
    state.scope.popFrame();
  }
}

function isMapOrSliceLiteralType(typeNode: SyntaxNode | null): boolean {
  return (
    typeNode?.type === "map_type" ||
    typeNode?.type === "slice_type" ||
    typeNode?.type === "array_type"
  );
}

function visitCompositeItemForRefs(
  item: SyntaxNode,
  isMapOrSlice: boolean,
  state: RefCollectorState,
): void {
  if (item.type !== "keyed_element") {
    visitRefNode(item, state);
    return;
  }
  const keyElem = item.namedChild(0);
  const valElem = item.namedChild(1);
  const innerKey = keyElem?.namedChild(0) ?? null;
  if (keyElem !== null && (isMapOrSlice || innerKey?.type !== "identifier")) {
    visitRefNode(keyElem, state);
  }
  if (valElem !== null) visitRefNode(valElem, state);
}

function visitCompositeLiteralForRefs(node: SyntaxNode, state: RefCollectorState): void {
  const typeNode = node.childForFieldName("type");
  if (typeNode !== null) visitRefNode(typeNode, state);
  const body = node.childForFieldName("body");
  if (body === null) return;
  const isMapOrSlice = isMapOrSliceLiteralType(typeNode);

  for (let i = 0; i < body.namedChildCount; i += 1) {
    const item = body.namedChild(i);
    if (item !== null) visitCompositeItemForRefs(item, isMapOrSlice, state);
  }
}

function visitSelectorForRefs(node: SyntaxNode, state: RefCollectorState): void {
  const operand = node.childForFieldName("operand");
  if (operand === null) return;
  if (
    operand.type === "identifier" &&
    state.importLocalNames.has(operand.text) &&
    !state.scope.isLocallyBound(operand.text)
  ) {
    state.usedImportLocalNames.add(operand.text);
    return;
  }
  visitRefNode(operand, state);
}

function visitQualifiedTypeForRefs(node: SyntaxNode, state: RefCollectorState): void {
  const pkgNode = node.childForFieldName("package");
  if (
    pkgNode !== null &&
    state.importLocalNames.has(pkgNode.text) &&
    !state.scope.isLocallyBound(pkgNode.text)
  ) {
    state.usedImportLocalNames.add(pkgNode.text);
  }
}

function visitIdentForRefs(node: SyntaxNode, state: RefCollectorState): void {
  const name = node.text;
  if (
    name.length === 0 ||
    name === "_" ||
    isGoPredeclaredIdentifier(name) ||
    state.scope.isLocallyBound(name) ||
    state.importLocalNames.has(name)
  ) {
    return;
  }
  state.freePackageIdentifiers.add(name);
}

function visitScopedBlock(node: SyntaxNode, state: RefCollectorState): void {
  state.scope.pushFrame();
  try {
    for (let i = 0; i < node.namedChildCount; i += 1) {
      const ch = node.namedChild(i);
      if (ch !== null) visitRefNode(ch, state);
    }
  } finally {
    state.scope.popFrame();
  }
}

const SKIP_REF: RefVisitorFn = () => undefined;

const REF_VISITORS: Readonly<Record<string, RefVisitorFn>> = {
  package_clause: SKIP_REF,
  import_declaration: SKIP_REF,
  comment: SKIP_REF,
  selector_expression: visitSelectorForRefs,
  qualified_type: visitQualifiedTypeForRefs,
  identifier: visitIdentForRefs,
  type_identifier: visitIdentForRefs,
  function_declaration: visitFuncLikeForRefs,
  method_declaration: visitFuncLikeForRefs,
  func_literal: visitFuncLikeForRefs,
  short_var_declaration: visitShortVarOrRange,
  range_clause: visitShortVarOrRange,
  receive_statement: visitShortVarOrRange,
  var_spec: visitValueSpecForRefs,
  const_spec: visitValueSpecForRefs,
  type_spec: visitTypeSpecForRefs,
  type_alias: visitTypeSpecForRefs,
  composite_literal: visitCompositeLiteralForRefs,
  type_switch_statement: visitTypeSwitchForRefs,
  block: visitScopedBlock,
  if_statement: visitScopedBlock,
  for_statement: visitScopedBlock,
  expression_switch_statement: visitScopedBlock,
  expression_case: visitScopedBlock,
  default_case: visitScopedBlock,
  communication_case: visitScopedBlock,
};

function visitRefNode(node: SyntaxNode, state: RefCollectorState): void {
  if (state.skipNode !== null && node.id === state.skipNode.id) return;
  const handler = REF_VISITORS[node.type];
  if (handler !== undefined) {
    handler(node, state);
    return;
  }
  for (let i = 0; i < node.namedChildCount; i += 1) {
    const ch = node.namedChild(i);
    if (ch !== null) visitRefNode(ch, state);
  }
}

export function collectGoSubtreeReferences(
  rootNode: SyntaxNode,
  importLocalNames: ReadonlySet<string>,
  skipNode: SyntaxNode | null = null,
): GoSubtreeReferenceSummary {
  const state: RefCollectorState = {
    importLocalNames,
    skipNode,
    scope: new GoLexicalScopeStack(),
    usedImportLocalNames: new Set<string>(),
    freePackageIdentifiers: new Set<string>(),
  };
  visitRefNode(rootNode, state);
  return {
    usedImportLocalNames: state.usedImportLocalNames,
    freePackageIdentifiers: state.freePackageIdentifiers,
  };
}
