import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import type { ProjectRootPath } from "../../../shared/languageId.js";
import type { ParsedGoFile } from "../runtime/goProjectContext.js";
import {
  UNKNOWN_GO_TYPE,
  getGoPackageKey,
  resolveGoTypeNode,
} from "./goPackageIndex.js";
import type {
  GoModuleIndex,
  GoPackageScopeIndex,
  GoParsedImportSpec,
  GoStaticType,
} from "./goPackageIndex.js";

export interface GoScopeContext {
  readonly file: ParsedGoFile;
  readonly fileImports: readonly GoParsedImportSpec[];
  readonly moduleIndex: GoModuleIndex;
  readonly filePackage: GoPackageScopeIndex | undefined;
}

export class GoLexicalScopeStack {
  private readonly frames: Map<string, GoStaticType>[] = [];

  pushFrame(): void {
    this.frames.push(new Map<string, GoStaticType>());
  }

  popFrame(): void {
    this.frames.pop();
  }

  bindLocal(name: string, type: GoStaticType): void {
    if (name.length === 0 || name === "_") return;
    const top = this.frames[this.frames.length - 1];
    if (top !== undefined) top.set(name, type);
  }

  isLocallyBound(name: string): boolean {
    for (let i = this.frames.length - 1; i >= 0; i -= 1) {
      if (this.frames[i]?.has(name) === true) return true;
    }
    return false;
  }

  lookupLocalType(name: string): GoStaticType | undefined {
    for (let i = this.frames.length - 1; i >= 0; i -= 1) {
      const frame = this.frames[i];
      if (frame !== undefined && frame.has(name)) return frame.get(name);
    }
    return undefined;
  }
}

export function findPackageIndexByDir(
  moduleIndex: GoModuleIndex,
  pkgDir: ProjectRootPath,
): GoPackageScopeIndex | undefined {
  const pkgName = moduleIndex.packageNameByDir.get(pkgDir);
  if (pkgName === undefined) return undefined;
  return moduleIndex.packageByKey.get(`${pkgDir}::${pkgName}`);
}

function unwrapParensAndAddress(node: SyntaxNode): SyntaxNode {
  let current = node;
  for (;;) {
    if (current.type === "parenthesized_expression") {
      const inner = current.namedChild(0);
      if (inner !== null) {
        current = inner;
        continue;
      }
    }
    if (current.type === "unary_expression") {
      const op = current.childForFieldName("operator")?.text;
      const operand = current.childForFieldName("operand");
      if ((op === "&" || op === "*") && operand !== null) {
        current = operand;
        continue;
      }
    }
    return current;
  }
}

function isNamedTypeDeclInPackage(pkg: GoPackageScopeIndex | undefined, name: string): boolean {
  const decls = pkg?.topLevelDeclsByName.get(name);
  return decls?.some((d) => d.kind === "struct" || d.kind === "type" || d.kind === "interface") === true;
}

function resolveBuiltinCallType(
  funcName: string,
  argsNode: SyntaxNode | null,
  ctx: GoScopeContext,
): GoStaticType {
  const firstArg = argsNode?.namedChild(0) ?? null;
  if (firstArg === null) return UNKNOWN_GO_TYPE;
  if (funcName === "new" || funcName === "make") {
    return resolveGoTypeNode(firstArg, ctx.file, ctx.fileImports);
  }
  return UNKNOWN_GO_TYPE;
}

function resolveIdentifierCallResultTypes(
  fnNode: SyntaxNode,
  argsNode: SyntaxNode | null,
  scope: GoLexicalScopeStack,
  ctx: GoScopeContext,
): readonly GoStaticType[] {
  if (fnNode.text === "new" || fnNode.text === "make") {
    return [resolveBuiltinCallType(fnNode.text, argsNode, ctx)];
  }
  if (scope.isLocallyBound(fnNode.text)) return [];
  const fnRet = ctx.filePackage?.funcReturnTypes.get(fnNode.text);
  if (fnRet !== undefined) return fnRet;
  if (isNamedTypeDeclInPackage(ctx.filePackage, fnNode.text)) {
    return [{ kind: "named", pkgDir: ctx.file.packageDir, typeName: fnNode.text }];
  }
  return [];
}

function resolvePackageQualifiedCallTypes(
  pkgAlias: string,
  field: string,
  ctx: GoScopeContext,
): readonly GoStaticType[] | null {
  const imp = ctx.fileImports.find((item) => item.localName === pkgAlias);
  if (imp === undefined) return null;
  if (imp.resolvedPackageDir === null) return [];
  const targetPkg = findPackageIndexByDir(ctx.moduleIndex, imp.resolvedPackageDir);
  const fnRet = targetPkg?.funcReturnTypes.get(field);
  if (fnRet !== undefined) return fnRet;
  if (isNamedTypeDeclInPackage(targetPkg, field)) {
    return [{ kind: "named", pkgDir: imp.resolvedPackageDir, typeName: field }];
  }
  return [];
}

function resolveSelectorCallResultTypes(
  fnNode: SyntaxNode,
  scope: GoLexicalScopeStack,
  ctx: GoScopeContext,
): readonly GoStaticType[] {
  const operand = fnNode.childForFieldName("operand");
  const field = fnNode.childForFieldName("field")?.text;
  if (operand === null || field === undefined) return [];
  if (operand.type === "identifier" && !scope.isLocallyBound(operand.text)) {
    const pkgTypes = resolvePackageQualifiedCallTypes(operand.text, field, ctx);
    if (pkgTypes !== null) return pkgTypes;
  }
  const recvType = resolveGoExpressionType(operand, scope, ctx);
  if (recvType.kind !== "named") return [];
  const recvPkg = findPackageIndexByDir(ctx.moduleIndex, recvType.pkgDir);
  return recvPkg?.methodReturnTypes.get(`${recvType.typeName}.${field}`) ?? [];
}

function resolveCallResultTypes(
  callNode: SyntaxNode,
  scope: GoLexicalScopeStack,
  ctx: GoScopeContext,
): readonly GoStaticType[] {
  const fnNode = callNode.childForFieldName("function");
  if (fnNode === null) return [];
  if (fnNode.type === "identifier") {
    return resolveIdentifierCallResultTypes(fnNode, callNode.childForFieldName("arguments"), scope, ctx);
  }
  if (fnNode.type === "selector_expression") {
    return resolveSelectorCallResultTypes(fnNode, scope, ctx);
  }
  return [];
}

function resolveSelectorFieldType(
  selectorNode: SyntaxNode,
  scope: GoLexicalScopeStack,
  ctx: GoScopeContext,
): GoStaticType {
  const operand = selectorNode.childForFieldName("operand");
  const field = selectorNode.childForFieldName("field")?.text;
  if (operand === null || field === undefined) return UNKNOWN_GO_TYPE;

  if (operand.type === "identifier" && !scope.isLocallyBound(operand.text)) {
    const imp = ctx.fileImports.find((item) => item.localName === operand.text);
    if (imp !== undefined && imp.resolvedPackageDir !== null) {
      return findPackageIndexByDir(ctx.moduleIndex, imp.resolvedPackageDir)?.varTypes.get(field) ?? UNKNOWN_GO_TYPE;
    }
  }

  const recvType = resolveGoExpressionType(operand, scope, ctx);
  if (recvType.kind === "named") {
    const structInfo = findPackageIndexByDir(ctx.moduleIndex, recvType.pkgDir)?.structsByName.get(recvType.typeName);
    return structInfo?.fieldTypes.get(field) ?? UNKNOWN_GO_TYPE;
  }
  return UNKNOWN_GO_TYPE;
}

function resolveLiteralExpressionType(nodeType: string): GoStaticType {
  if (nodeType === "interpreted_string_literal" || nodeType === "raw_string_literal") {
    return { kind: "builtin", name: "string" };
  }
  if (nodeType === "int_literal" || nodeType === "float_literal") {
    return { kind: "builtin", name: "int" };
  }
  if (nodeType === "true" || nodeType === "false") {
    return { kind: "builtin", name: "bool" };
  }
  return UNKNOWN_GO_TYPE;
}

function resolveIndexExpressionType(
  indexNode: SyntaxNode,
  scope: GoLexicalScopeStack,
  ctx: GoScopeContext,
): GoStaticType {
  const container = resolveGoExpressionType(indexNode.childForFieldName("operand"), scope, ctx);
  if (container.kind === "slice") return container.elem;
  if (container.kind === "map") return container.value;
  return UNKNOWN_GO_TYPE;
}

export function resolveGoExpressionType(
  node: SyntaxNode | null,
  scope: GoLexicalScopeStack,
  ctx: GoScopeContext,
): GoStaticType {
  if (node === null) return UNKNOWN_GO_TYPE;
  const unwrapped = unwrapParensAndAddress(node);
  switch (unwrapped.type) {
    case "identifier":
      return scope.lookupLocalType(unwrapped.text) ?? ctx.filePackage?.varTypes.get(unwrapped.text) ?? UNKNOWN_GO_TYPE;
    case "composite_literal":
      return resolveGoTypeNode(unwrapped.childForFieldName("type"), ctx.file, ctx.fileImports);
    case "call_expression":
      return resolveCallResultTypes(unwrapped, scope, ctx)[0] ?? UNKNOWN_GO_TYPE;
    case "selector_expression":
      return resolveSelectorFieldType(unwrapped, scope, ctx);
    case "type_assertion_expression":
      return resolveGoTypeNode(unwrapped.childForFieldName("type"), ctx.file, ctx.fileImports);
    case "index_expression":
      return resolveIndexExpressionType(unwrapped, scope, ctx);
    default:
      return resolveLiteralExpressionType(unwrapped.type);
  }
}

export function resolveGoExpressionListTypes(
  exprListNode: SyntaxNode | null,
  expectedCount: number,
  scope: GoLexicalScopeStack,
  ctx: GoScopeContext,
): readonly GoStaticType[] {
  if (exprListNode === null) return [];
  const exprs: SyntaxNode[] = [];
  for (let i = 0; i < exprListNode.namedChildCount; i += 1) {
    const child = exprListNode.namedChild(i);
    if (child !== null) exprs.push(child);
  }
  if (exprs.length === 1 && expectedCount > 1) {
    const single = exprs[0]!;
    if (single.type === "call_expression") {
      return resolveCallResultTypes(single, scope, ctx);
    }
    if (single.type === "type_assertion_expression") {
      return [
        resolveGoTypeNode(single.childForFieldName("type"), ctx.file, ctx.fileImports),
        { kind: "builtin", name: "bool" },
      ];
    }
  }
  return exprs.map((expr) => resolveGoExpressionType(expr, scope, ctx));
}

function resolveQualifiedMethodExprType(
  baseNode: SyntaxNode,
  scope: GoLexicalScopeStack,
  ctx: GoScopeContext,
): GoStaticType | null {
  const left = baseNode.childForFieldName("operand");
  const right = baseNode.childForFieldName("field")?.text;
  if (left === null || left.type !== "identifier" || right === undefined || scope.isLocallyBound(left.text)) {
    return null;
  }
  const imp = ctx.fileImports.find((item) => item.localName === left.text);
  if (imp === undefined || imp.resolvedPackageDir === null) return null;
  const pkg = findPackageIndexByDir(ctx.moduleIndex, imp.resolvedPackageDir);
  return isNamedTypeDeclInPackage(pkg, right)
    ? { kind: "named", pkgDir: imp.resolvedPackageDir, typeName: right }
    : null;
}

export function resolveMethodExpressionTargetType(
  operandNode: SyntaxNode,
  scope: GoLexicalScopeStack,
  ctx: GoScopeContext,
): GoStaticType | null {
  const unwrapped = unwrapParensAndAddress(operandNode);
  const baseNode =
    unwrapped.type === "index_expression"
      ? (unwrapped.childForFieldName("operand") ?? unwrapped)
      : unwrapped;

  if (baseNode.type === "identifier" && !scope.isLocallyBound(baseNode.text)) {
    return isNamedTypeDeclInPackage(ctx.filePackage, baseNode.text)
      ? { kind: "named", pkgDir: ctx.file.packageDir, typeName: baseNode.text }
      : null;
  }
  if (baseNode.type === "selector_expression") {
    return resolveQualifiedMethodExprType(baseNode, scope, ctx);
  }
  return null;
}

export function createGoScopeContext(
  file: ParsedGoFile,
  moduleIndex: GoModuleIndex,
): GoScopeContext {
  return {
    file,
    fileImports: moduleIndex.importsByFile.get(file.workspacePath) ?? [],
    moduleIndex,
    filePackage: moduleIndex.packageByKey.get(getGoPackageKey(file)),
  };
}
