import { ts } from "ts-morph";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import {
  collectPropertyReadonlyMap,
  getConstructSignatureVisibilityPrefix,
  getMemberVisibilityPrefix,
  isAbstractClassSymbol,
  isAbstractConstructSignature,
  isAbstractMember,
  isReadonlyProperty,
} from "./tsTypeModifiers.js";

/**
 * Member, signature, and module-symbol canonicalisation helpers
 * for TypeScript public API comparison (R2v-01..R2v-04, R2v2-01, R2v3-01).
 *
 * Extracted from `tsTypeCanonicalizer.ts` to keep each file focused and below the
 * 350-effective-line limit (B4) with a strictly one-way dependency.
 */

export const TS_CANONICAL_TYPE_MAX_NODES = 8000;
export const TS_CANONICAL_TYPE_MAX_DEPTH = 40;

const ANONYMOUS_SYMBOL_NAMES = new Set(["__type", "__object", "__function", "default"]);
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
  const visibility = getMemberVisibilityPrefix(prop);
  const abstractMod = isAbstractMember(prop) ? "abstract " : "";
  const optional = (prop.flags & ts.SymbolFlags.Optional) !== 0 ? "?" : "";
  const readonly = isReadonlyProperty(prop, readonlyByName) ? "readonly " : "";
  return `${visibility}${abstractMod}${readonly}${prop.getName()}${optional}: ${value};`;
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
  isAbstract = false,
  visibility: "" | "private " | "protected " = "",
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
  const abstractPrefix = isAbstract ? "abstract " : "";
  const prefix = typeParams.length > 0 ? `<${typeParams.join(", ")}>` : "";
  return `${visibility}${abstractPrefix}${prefix}(${params.join(", ")}) => ${returnValue}`;
}

function renderSignatureList(
  ctx: CanonicalContext,
  signatures: readonly ts.Signature[],
  label: string,
  depth: number,
  renderType: RenderTypeFn,
  constructOwnerType?: ts.Type,
): string | null {
  const rendered: string[] = [];
  for (const sig of signatures) {
    const isAbstract =
      constructOwnerType !== undefined && isAbstractConstructSignature(sig, constructOwnerType);
    const visibility =
      constructOwnerType !== undefined ? getConstructSignatureVisibilityPrefix(sig) : "";
    const value = renderSignature(ctx, sig, depth + 1, renderType, isAbstract, visibility);
    if (value === null) return null;
    rendered.push(value);
  }
  return rendered.length === 0 ? null : `${label}{ ${rendered.join("; ")} }`;
}

function formatObjectHeader(
  ctx: CanonicalContext,
  type: ts.Type,
  explicitHeader?: string | null,
): string | null {
  const baseHeader =
    explicitHeader !== undefined ? explicitHeader : resolveCanonicalSymbolName(ctx, type.getSymbol());
  if (!isAbstractClassSymbol(type.getSymbol())) {
    return baseHeader;
  }
  return baseHeader === null ? "abstract" : `abstract ${baseHeader}`;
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
  const renderedConstructs = renderSignatureList(ctx, constructSigs, "new ", depth, renderType, type);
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

  const header = formatObjectHeader(ctx, type, explicitHeader);
  return `${header === null ? "" : `${header} `}{ ${members.join(" ")} }`;
}
