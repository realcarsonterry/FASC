import { ts } from "ts-morph";
import type { WorkspacePath } from "../../../shared/workspacePath.js";

/**
 * Member, signature, readonly-ness, and module-namespace canonicalisation helpers
 * for TypeScript public API comparison (R2v-01, R2v-02, R2v-03, R2v-04).
 *
 * Extracted from `tsTypeCanonicalizer.ts` to keep each file focused and below the
 * 350-effective-line limit (B4) with a strictly one-way dependency.
 */

export const TS_CANONICAL_TYPE_MAX_NODES = 8000;
export const TS_CANONICAL_TYPE_MAX_DEPTH = 40;

const ANONYMOUS_SYMBOL_NAMES = new Set(["__type", "__object", "__function", "default"]);
const TYPE_NODE_FLAGS =
  ts.NodeBuilderFlags.NoTruncation |
  ts.NodeBuilderFlags.IgnoreErrors |
  ts.NodeBuilderFlags.InTypeAlias;
const MODULE_SYMBOL_FLAGS = ts.SymbolFlags.ValueModule | ts.SymbolFlags.NamespaceModule;

export interface CanonicalContext {
  readonly checker: ts.TypeChecker;
  readonly active: Set<ts.Type>;
  readonly activeTargets: Set<ts.Type>;
  readonly activeSymbols: Set<ts.Symbol>;
  readonly resolveSourceFilePath: ((sourceFile: ts.SourceFile) => WorkspacePath | null) | undefined;
  readonly sanitizeText: ((text: string) => string) | undefined;
  nodes: number;
  indeterminateReason: string | null;
}

export type RenderTypeFn = (ctx: CanonicalContext, type: ts.Type, depth: number) => string | null;

export function markIndeterminate(ctx: CanonicalContext, reason: string): null {
  if (ctx.indeterminateReason === null) {
    ctx.indeterminateReason = reason;
  }
  return null;
}

export function consumeBudget(ctx: CanonicalContext, depth: number): boolean {
  ctx.nodes += 1;
  if (ctx.nodes > TS_CANONICAL_TYPE_MAX_NODES) {
    markIndeterminate(
      ctx,
      `Canonical type traversal exceeded the ${String(TS_CANONICAL_TYPE_MAX_NODES)}-node budget.`,
    );
    return false;
  }
  if (depth > TS_CANONICAL_TYPE_MAX_DEPTH) {
    markIndeterminate(
      ctx,
      `Canonical type traversal exceeded the ${String(TS_CANONICAL_TYPE_MAX_DEPTH)}-level depth budget.`,
    );
    return false;
  }
  return true;
}

export function isModuleSymbol(symbol: ts.Symbol | undefined): boolean {
  return symbol !== undefined && (symbol.flags & MODULE_SYMBOL_FLAGS) !== 0;
}

function isQuotedPathName(name: string): boolean {
  return name.length >= 2 && name.startsWith('"') && name.endsWith('"');
}

export function resolveSymbolWorkspacePath(
  ctx: CanonicalContext,
  symbol: ts.Symbol,
): WorkspacePath | null {
  if (ctx.resolveSourceFilePath === undefined) {
    return null;
  }
  for (const decl of symbol.getDeclarations() ?? []) {
    const wp = ctx.resolveSourceFilePath(decl.getSourceFile());
    if (wp !== null) {
      return wp;
    }
  }
  return null;
}

function sanitizeExternalModuleLabel(ctx: CanonicalContext, rawName: string): string {
  const unwrapped = isQuotedPathName(rawName) ? rawName.slice(1, -1) : rawName;
  const cleaned = ctx.sanitizeText !== undefined ? ctx.sanitizeText(unwrapped) : unwrapped;
  if (/^[a-zA-Z]:[\\/]/.test(cleaned) || cleaned.startsWith("/")) {
    return "module(<external>)";
  }
  return `module(${JSON.stringify(cleaned)})`;
}

/**
 * Resolves a stable, host-path-free symbol name. Module symbols whose raw TS name
 * is a quoted host path (`"C:/.../src/payment"`) are mapped to their workspace-relative
 * POSIX path (`module("src/payment.ts")`) so main-repo and worktree snapshots match byte-for-byte.
 */
export function resolveCanonicalSymbolName(
  ctx: CanonicalContext,
  symbol: ts.Symbol | undefined,
): string | null {
  if (symbol === undefined) {
    return null;
  }
  const rawName = symbol.getName();
  if (isModuleSymbol(symbol) || isQuotedPathName(rawName)) {
    const wp = resolveSymbolWorkspacePath(ctx, symbol);
    if (wp !== null) {
      return `module(${JSON.stringify(wp)})`;
    }
    if (!isQuotedPathName(rawName) && !ANONYMOUS_SYMBOL_NAMES.has(rawName)) {
      return rawName;
    }
    return sanitizeExternalModuleLabel(ctx, rawName);
  }
  return ANONYMOUS_SYMBOL_NAMES.has(rawName) ? null : rawName;
}

function extractPropertyNameText(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  if (ts.isPrivateIdentifier(name)) {
    return name.text;
  }
  return null;
}

function recordTypeLiteralReadonly(
  node: ts.TypeNode | undefined,
  into: Map<string, boolean>,
  overwrite: boolean,
): void {
  if (node === undefined || !ts.isTypeLiteralNode(node)) {
    return;
  }
  for (const member of node.members) {
    if (!ts.isPropertySignature(member)) {
      continue;
    }
    const name = extractPropertyNameText(member.name);
    if (name === null || (!overwrite && into.has(name))) {
      continue;
    }
    const isReadonly = member.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.ReadonlyKeyword) ?? false;
    into.set(name, isReadonly);
  }
}

function collectBaseReadonlyFlags(
  checker: ts.TypeChecker,
  type: ts.InterfaceType,
  into: Map<string, boolean>,
  visited: Set<ts.Type>,
): void {
  for (const base of checker.getBaseTypes(type)) {
    if (visited.has(base)) {
      continue;
    }
    visited.add(base);
    recordTypeLiteralReadonly(checker.typeToTypeNode(base, undefined, TYPE_NODE_FLAGS), into, false);
    if (
      (base.flags & ts.TypeFlags.Object) !== 0 &&
      ((base as ts.ObjectType).objectFlags & ts.ObjectFlags.ClassOrInterface) !== 0
    ) {
      collectBaseReadonlyFlags(checker, base as ts.InterfaceType, into, visited);
    }
  }
}

/**
 * Extracts semantic `readonly` flags from TypeScript's resolved type representation so
 * `Readonly<T>`, mapped `{ readonly [K in keyof T] }`, `{ -readonly [K in keyof T] }`,
 * `Object.freeze(...)`, and `as const` objects are distinguished accurately.
 */
function collectPropertyReadonlyMap(
  checker: ts.TypeChecker,
  ownerType: ts.Type,
): ReadonlyMap<string, boolean> {
  const readonlyByName = new Map<string, boolean>();
  const ownNode = checker.typeToTypeNode(ownerType, undefined, TYPE_NODE_FLAGS);
  recordTypeLiteralReadonly(ownNode, readonlyByName, true);
  if (
    (ownerType.flags & ts.TypeFlags.Object) !== 0 &&
    ((ownerType as ts.ObjectType).objectFlags & ts.ObjectFlags.ClassOrInterface) !== 0
  ) {
    collectBaseReadonlyFlags(checker, ownerType as ts.InterfaceType, readonlyByName, new Set([ownerType]));
  }
  return readonlyByName;
}

function isDeclarationReadonly(prop: ts.Symbol): boolean {
  if ((prop.flags & ts.SymbolFlags.GetAccessor) !== 0 && (prop.flags & ts.SymbolFlags.SetAccessor) === 0) {
    return true;
  }
  for (const decl of prop.getDeclarations() ?? []) {
    if (
      ts.isPropertySignature(decl) ||
      ts.isPropertyDeclaration(decl) ||
      ts.isPropertyAssignment(decl) ||
      ts.isParameter(decl)
    ) {
      if ((ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Readonly) !== 0) {
        return true;
      }
    }
  }
  return false;
}

function isReadonlyProperty(
  prop: ts.Symbol,
  readonlyByName: ReadonlyMap<string, boolean>,
): boolean {
  const fromType = readonlyByName.get(prop.getName());
  if (fromType !== undefined) {
    return fromType;
  }
  return isDeclarationReadonly(prop);
}

function getTypeParameterDefaultNode(tp: ts.TypeParameter): ts.TypeNode | undefined {
  for (const decl of tp.getSymbol()?.getDeclarations() ?? []) {
    if (ts.isTypeParameterDeclaration(decl) && decl.default !== undefined) {
      return decl.default;
    }
  }
  return undefined;
}

export function renderTypeParameterList(
  ctx: CanonicalContext,
  typeParams: readonly ts.TypeParameter[],
  depth: number,
  renderType: RenderTypeFn,
): readonly string[] | null {
  const rendered: string[] = [];
  for (const tp of typeParams) {
    const constraint = ctx.checker.getBaseConstraintOfType(tp);
    const hasConstraint = constraint !== undefined && constraint !== tp;
    const constraintValue = hasConstraint ? renderType(ctx, constraint, depth + 1) : null;
    if (hasConstraint && constraintValue === null) return null;

    const defaultNode = getTypeParameterDefaultNode(tp);
    const defaultValue =
      defaultNode !== undefined
        ? renderType(ctx, ctx.checker.getTypeFromTypeNode(defaultNode), depth + 1)
        : null;
    if (defaultNode !== undefined && defaultValue === null) return null;

    const name = tp.getSymbol()?.getName() ?? "?";
    const extPart = constraintValue === null ? "" : ` extends ${constraintValue}`;
    const defPart = defaultValue === null ? "" : ` = ${defaultValue}`;
    rendered.push(`${name}${extPart}${defPart}`);
  }
  return rendered;
}

function renderProperty(
  ctx: CanonicalContext,
  prop: ts.Symbol,
  readonlyByName: ReadonlyMap<string, boolean>,
  depth: number,
  renderType: RenderTypeFn,
): string | null {
  const location = prop.getDeclarations()?.[0];
  const propType =
    location !== undefined
      ? ctx.checker.getTypeOfSymbolAtLocation(prop, location)
      : ctx.checker.getDeclaredTypeOfSymbol(prop);
  const value = renderType(ctx, propType, depth + 1);
  if (value === null) return null;
  const optional = (prop.flags & ts.SymbolFlags.Optional) !== 0 ? "?" : "";
  const readonly = isReadonlyProperty(prop, readonlyByName) ? "readonly " : "";
  return `${readonly}${prop.getName()}${optional}: ${value};`;
}

function renderParameter(
  ctx: CanonicalContext,
  param: ts.Symbol,
  declaration: ts.SignatureDeclaration | undefined,
  depth: number,
  renderType: RenderTypeFn,
): string | null {
  const paramType =
    declaration !== undefined
      ? ctx.checker.getTypeOfSymbolAtLocation(param, declaration)
      : ctx.checker.getDeclaredTypeOfSymbol(param);
  const value = renderType(ctx, paramType, depth + 1);
  if (value === null) return null;
  const optional = (param.flags & ts.SymbolFlags.Optional) !== 0 ? "?" : "";
  const paramDecl = param.valueDeclaration;
  const isRest =
    paramDecl !== undefined && ts.isParameter(paramDecl) && paramDecl.dotDotDotToken !== undefined;
  return `${isRest ? "..." : ""}${param.getName()}${optional}: ${value}`;
}

function renderSignature(
  ctx: CanonicalContext,
  sig: ts.Signature,
  depth: number,
  renderType: RenderTypeFn,
): string | null {
  const typeParams = renderTypeParameterList(ctx, sig.getTypeParameters() ?? [], depth, renderType);
  if (typeParams === null) return null;
  const declaration = sig.getDeclaration();
  const params: string[] = [];
  for (const param of sig.getParameters()) {
    const value = renderParameter(ctx, param, declaration, depth, renderType);
    if (value === null) return null;
    params.push(value);
  }
  const returnValue = renderType(ctx, sig.getReturnType(), depth + 1);
  if (returnValue === null) return null;
  const prefix = typeParams.length > 0 ? `<${typeParams.join(", ")}>` : "";
  return `${prefix}(${params.join(", ")}) => ${returnValue}`;
}

function renderSignatureList(
  ctx: CanonicalContext,
  signatures: readonly ts.Signature[],
  label: string,
  depth: number,
  renderType: RenderTypeFn,
): string | null {
  const rendered: string[] = [];
  for (const sig of signatures) {
    const value = renderSignature(ctx, sig, depth + 1, renderType);
    if (value === null) return null;
    rendered.push(value);
  }
  return rendered.length === 0 ? null : `${label}{ ${rendered.join("; ")} }`;
}

export function renderObjectMembers(
  ctx: CanonicalContext,
  type: ts.Type,
  depth: number,
  renderType: RenderTypeFn,
  explicitHeader?: string | null,
): string | null {
  const readonlyByName = collectPropertyReadonlyMap(ctx.checker, type);
  const props = ctx.checker
    .getPropertiesOfType(type)
    .slice()
    .sort((left, right) => (left.getName() < right.getName() ? -1 : left.getName() > right.getName() ? 1 : 0));
  const members: string[] = [];
  for (const prop of props) {
    const value = renderProperty(ctx, prop, readonlyByName, depth, renderType);
    if (value === null) return null;
    members.push(value);
  }

  const callSigs = type.getCallSignatures();
  const renderedCalls = renderSignatureList(ctx, callSigs, "call ", depth, renderType);
  if (callSigs.length > 0 && renderedCalls === null) return null;
  if (renderedCalls !== null) members.push(renderedCalls);

  const constructSigs = type.getConstructSignatures();
  const renderedConstructs = renderSignatureList(ctx, constructSigs, "new ", depth, renderType);
  if (constructSigs.length > 0 && renderedConstructs === null) return null;
  if (renderedConstructs !== null) members.push(renderedConstructs);

  const stringIndex = type.getStringIndexType();
  if (stringIndex !== undefined) {
    const value = renderType(ctx, stringIndex, depth + 1);
    if (value === null) return null;
    members.push(`[key: string]: ${value};`);
  }
  const numberIndex = type.getNumberIndexType();
  if (numberIndex !== undefined) {
    const value = renderType(ctx, numberIndex, depth + 1);
    if (value === null) return null;
    members.push(`[key: number]: ${value};`);
  }

  const header =
    explicitHeader !== undefined ? explicitHeader : resolveCanonicalSymbolName(ctx, type.getSymbol());
  return `${header === null ? "" : `${header} `}{ ${members.join(" ")} }`;
}
