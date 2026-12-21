import { ts } from "ts-morph";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import {
  TS_CANONICAL_TYPE_MAX_DEPTH,
  TS_CANONICAL_TYPE_MAX_NODES,
  consumeBudget,
  isModuleSymbol,
  markIndeterminate,
  renderObjectMembers,
  renderTypeParameterList,
  resolveCanonicalSymbolName,
  resolveSymbolWorkspacePath,
} from "./tsTypeMemberCanonicalizer.js";
import type { CanonicalContext } from "./tsTypeMemberCanonicalizer.js";
import {
  renderDeclaredSymbolType,
  renderModuleNamespace,
} from "./tsNamespaceCanonicalizer.js";

/**
 * Deterministic, structure-based canonicalisation of TypeScript types for
 * public-API comparison (plan slice 29.2, defect D-02, R2v-01..R2v-04).
 *
 * The canonical form is derived from the `ts.Type` graph, never from splitting
 * or sorting a printed string:
 *  - union members are provably order-insensitive and sorted by canonical value;
 *  - intersections, tuples, type-argument lists, overloads, and parameters keep order;
 *  - workspace classes, generic classes, and generic interfaces are expanded structurally
 *    with `<cycle:...>` guards, while external/lib references stay compact named references;
 *  - module symbols use workspace-relative POSIX paths (never raw host absolute paths);
 *  - exhausting the node or depth budget yields an explicit indeterminate reason.
 */

export { TS_CANONICAL_TYPE_MAX_DEPTH, TS_CANONICAL_TYPE_MAX_NODES };

export interface CanonicalTypeResult {
  readonly value: string | null;
  readonly indeterminateReason: string | null;
}

export interface CanonicalizeTsTypeOptions {
  readonly resolveSourceFilePath?: (sourceFile: ts.SourceFile) => WorkspacePath | null;
  readonly sanitizeText?: (text: string) => string;
}

const LEAF_FORMAT_FLAGS =
  ts.TypeFormatFlags.NoTruncation |
  ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope |
  ts.TypeFormatFlags.InTypeAlias;

const KNOWN_TUPLE_ELEMENT_FLAGS =
  ts.ElementFlags.Required |
  ts.ElementFlags.Optional |
  ts.ElementFlags.Rest |
  ts.ElementFlags.Variadic;

function isReferenceType(type: ts.Type): boolean {
  return (
    (type.flags & ts.TypeFlags.Object) !== 0 &&
    ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0
  );
}

function renderLeaf(ctx: CanonicalContext, type: ts.Type): string {
  const raw = ctx.checker.typeToString(type, undefined, LEAF_FORMAT_FLAGS);
  const sanitized = ctx.sanitizeText !== undefined ? ctx.sanitizeText(raw) : raw;
  return sanitized.replace(/\s+/g, " ").trim();
}

function renderTypeArguments(
  ctx: CanonicalContext,
  type: ts.Type,
  depth: number,
): readonly string[] | null {
  const args = ctx.checker.getTypeArguments(type as ts.TypeReference);
  const rendered: string[] = [];
  for (const arg of args) {
    const value = renderType(ctx, arg, depth + 1);
    if (value === null) return null;
    rendered.push(value);
  }
  return rendered;
}

function renderUnion(ctx: CanonicalContext, type: ts.UnionType, depth: number): string | null {
  const rendered: string[] = [];
  for (const member of type.types) {
    const value = renderType(ctx, member, depth + 1);
    if (value === null) return null;
    rendered.push(value);
  }
  const unique = [...new Set(rendered)].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return unique.join(" | ");
}

function renderIntersection(ctx: CanonicalContext, type: ts.IntersectionType, depth: number): string | null {
  const rendered: string[] = [];
  for (const member of type.types) {
    const value = renderType(ctx, member, depth + 1);
    if (value === null) return null;
    rendered.push(value);
  }
  return rendered.join(" & ");
}

function isReadonlyArrayReference(ctx: CanonicalContext, type: ts.Type): boolean {
  return (
    isReferenceType(type) &&
    resolveCanonicalSymbolName(ctx, type.getSymbol()) === "ReadonlyArray" &&
    (type.getSymbol()?.getDeclarations()?.some((decl) => decl.getSourceFile().isDeclarationFile) ??
      false)
  );
}

function getTupleTarget(type: ts.Type): ts.TupleType | null {
  if (isReferenceType(type)) {
    const target = (type as ts.TypeReference).target;
    if ((target.objectFlags & ts.ObjectFlags.Tuple) !== 0) {
      return target as ts.TupleType;
    }
  }
  if (((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Tuple) !== 0) {
    return type as ts.TupleType;
  }
  return null;
}

function formatTupleElement(
  ctx: CanonicalContext,
  arg: string,
  flag: ts.ElementFlags,
): string | null {
  if ((flag & ~KNOWN_TUPLE_ELEMENT_FLAGS) !== 0) {
    return markIndeterminate(
      ctx,
      `Unsupported tuple element flag (${String(flag)}) cannot be canonicalised safely.`,
    );
  }
  if (flag === ts.ElementFlags.Required) return arg;
  if (flag === ts.ElementFlags.Optional) return `(${arg})?`;
  if (flag === ts.ElementFlags.Rest) return `...(${arg})[]`;
  if (flag === ts.ElementFlags.Variadic) return `...${arg}`;
  return markIndeterminate(
    ctx,
    `Ambiguous combined tuple element flags (${String(flag)}) cannot be canonicalised safely.`,
  );
}

function renderTuple(ctx: CanonicalContext, type: ts.Type, depth: number): string | null {
  const target = getTupleTarget(type);
  if (target === null) {
    return markIndeterminate(ctx, "Tuple type metadata could not be determined statically.");
  }
  const args = renderTypeArguments(ctx, type, depth);
  if (args === null) return null;
  if (target.elementFlags.length !== args.length) {
    return markIndeterminate(
      ctx,
      `Tuple element flags count (${String(target.elementFlags.length)}) does not match type argument count (${String(args.length)}).`,
    );
  }
  const elements: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const flag = target.elementFlags[i];
    if (arg === undefined || flag === undefined) {
      return markIndeterminate(ctx, "Tuple element metadata is incomplete.");
    }
    const formatted = formatTupleElement(ctx, arg, flag);
    if (formatted === null) return null;
    elements.push(formatted);
  }
  const prefix = target.readonly ? "readonly " : "";
  return `${prefix}[${elements.join(", ")}]`;
}

function isWorkspaceClassOrInterface(ctx: CanonicalContext, type: ts.Type): boolean {
  const symbol = type.getSymbol();
  if (symbol === undefined) {
    return false;
  }
  const decls = symbol.getDeclarations();
  if (decls === undefined || decls.length === 0) {
    return false;
  }
  if (ctx.resolveSourceFilePath !== undefined) {
    return resolveSymbolWorkspacePath(ctx, symbol) !== null;
  }
  return decls.some((decl) => !decl.getSourceFile().isDeclarationFile);
}

function renderReferenceHeader(
  ctx: CanonicalContext,
  type: ts.TypeReference,
  name: string | null,
  depth: number,
): string | null | undefined {
  const prefix = name ?? "";
  if (type.target === type) {
    const typeParams = type.target.typeParameters ?? [];
    if (typeParams.length === 0) return name;
    const renderedParams = renderTypeParameterList(ctx, typeParams, depth, renderType);
    return renderedParams === null ? undefined : `${prefix}<${renderedParams.join(", ")}>`;
  }
  const args = renderTypeArguments(ctx, type, depth);
  if (args === null) return undefined;
  return args.length > 0 ? `${prefix}<${args.join(", ")}>` : name;
}

function renderReferenceType(ctx: CanonicalContext, type: ts.TypeReference, depth: number): string | null {
  const name = resolveCanonicalSymbolName(ctx, type.getSymbol());
  if (!isWorkspaceClassOrInterface(ctx, type)) {
    const args = renderTypeArguments(ctx, type, depth);
    if (args === null) return null;
    if (name !== null) {
      return args.length === 0 ? name : `${name}<${args.join(", ")}>`;
    }
    return renderObjectMembers(ctx, type, depth, renderType);
  }

  const target = type.target;
  if (ctx.activeTargets.has(target)) {
    const args = renderTypeArguments(ctx, type, depth);
    if (args === null) return null;
    const suffix = args.length > 0 ? `<${args.join(", ")}>` : "";
    return `<cycle:${name ?? "anonymous"}${suffix}>`;
  }

  ctx.activeTargets.add(target);
  try {
    const header = renderReferenceHeader(ctx, type, name, depth);
    if (header === undefined) return null;
    return renderObjectMembers(ctx, type, depth, renderType, header);
  } finally {
    ctx.activeTargets.delete(target);
  }
}

function renderObjectLike(ctx: CanonicalContext, type: ts.Type, depth: number): string | null {
  const symbol = type.getSymbol();
  if (symbol !== undefined && isModuleSymbol(symbol)) {
    return renderModuleNamespace(ctx, symbol, depth, renderType);
  }
  if (isReferenceType(type)) {
    return renderReferenceType(ctx, type as ts.TypeReference, depth);
  }
  const objectFlags = (type as ts.ObjectType).objectFlags;
  if ((objectFlags & ts.ObjectFlags.Mapped) !== 0 && ctx.checker.getPropertiesOfType(type).length === 0) {
    return renderLeaf(ctx, type);
  }
  return renderObjectMembers(ctx, type, depth, renderType);
}

function renderStructural(ctx: CanonicalContext, type: ts.Type, depth: number): string | null {
  if (type.isUnion()) return renderUnion(ctx, type as ts.UnionType, depth);
  if (type.isIntersection()) return renderIntersection(ctx, type as ts.IntersectionType, depth);

  if (ctx.checker.isTupleType(type)) {
    return renderTuple(ctx, type, depth);
  }
  if (isReadonlyArrayReference(ctx, type)) {
    const args = renderTypeArguments(ctx, type, depth);
    return args === null || args[0] === undefined ? null : `readonly (${args[0]})[]`;
  }
  if (ctx.checker.isArrayType(type)) {
    const args = renderTypeArguments(ctx, type, depth);
    return args === null || args[0] === undefined ? null : `(${args[0]})[]`;
  }
  if ((type.flags & ts.TypeFlags.Object) !== 0) {
    return renderObjectLike(ctx, type, depth);
  }
  return renderLeaf(ctx, type);
}

function renderType(ctx: CanonicalContext, type: ts.Type, depth: number): string | null {
  if (!consumeBudget(ctx, depth)) {
    return null;
  }
  if (ctx.active.has(type)) {
    return `<cycle:${resolveCanonicalSymbolName(ctx, type.getSymbol()) ?? "anonymous"}>`;
  }
  ctx.active.add(type);
  try {
    return renderStructural(ctx, type, depth);
  } finally {
    ctx.active.delete(type);
  }
}

function createContext(
  checker: ts.TypeChecker,
  options?: CanonicalizeTsTypeOptions,
): CanonicalContext {
  return {
    checker,
    active: new Set<ts.Type>(),
    activeTargets: new Set<ts.Type>(),
    activeSymbols: new Set<ts.Symbol>(),
    resolveSourceFilePath: options?.resolveSourceFilePath,
    sanitizeText: options?.sanitizeText,
    nodes: 0,
    indeterminateReason: null,
  };
}

function toResult(ctx: CanonicalContext, value: string | null): CanonicalTypeResult {
  return value === null
    ? { value: null, indeterminateReason: ctx.indeterminateReason ?? "Canonical type traversal failed." }
    : { value, indeterminateReason: null };
}

export function canonicalizeTsType(
  checker: ts.TypeChecker,
  type: ts.Type,
  options?: CanonicalizeTsTypeOptions,
): CanonicalTypeResult {
  const ctx = createContext(checker, options);
  return toResult(ctx, renderType(ctx, type, 0));
}

export function canonicalizeTsDeclaredSymbol(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
  options?: CanonicalizeTsTypeOptions,
): CanonicalTypeResult {
  const ctx = createContext(checker, options);
  return toResult(ctx, renderDeclaredSymbolType(ctx, symbol, 0, renderType));
}

export function canonicalizeTsModuleNamespace(
  checker: ts.TypeChecker,
  moduleSymbol: ts.Symbol,
  options?: CanonicalizeTsTypeOptions,
  typeOnly = false,
): CanonicalTypeResult {
  const ctx = createContext(checker, options);
  return toResult(ctx, renderModuleNamespace(ctx, moduleSymbol, 0, renderType, typeOnly));
}
