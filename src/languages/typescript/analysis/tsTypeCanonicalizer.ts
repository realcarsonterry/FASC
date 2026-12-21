import { ts } from "ts-morph";

/**
 * Deterministic, structure-based canonicalisation of TypeScript types for
 * public-API comparison (plan slice 29.2, defect D-02).
 *
 * The canonical form is derived from the `ts.Type` graph, never from splitting
 * or sorting a printed string:
 *  - union members are provably order-insensitive, so they are canonicalised
 *    individually and then ordered by their canonical value;
 *  - intersections, tuples, type-argument lists, call/construct signature lists
 *    (overloads) and parameter lists are order-SENSITIVE and keep declared order;
 *  - object properties are order-insensitive and are ordered by property name,
 *    while optionality (`?`) and `readonly` are preserved verbatim;
 *  - string/number/boolean literals keep their literal text.
 *
 * Every recursion consumes a node budget and a depth budget; exhausting either
 * yields an explicit indeterminate reason instead of a best-effort string.
 */

export interface CanonicalTypeResult {
  readonly value: string | null;
  readonly indeterminateReason: string | null;
}

export const TS_CANONICAL_TYPE_MAX_NODES = 8000;
export const TS_CANONICAL_TYPE_MAX_DEPTH = 40;

const LEAF_FORMAT_FLAGS =
  ts.TypeFormatFlags.NoTruncation |
  ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope |
  ts.TypeFormatFlags.InTypeAlias;

const ANONYMOUS_SYMBOL_NAMES = new Set(["__type", "__object", "__function", "default"]);

interface CanonicalContext {
  readonly checker: ts.TypeChecker;
  readonly active: Set<ts.Type>;
  nodes: number;
  indeterminateReason: string | null;
}

function indeterminate(ctx: CanonicalContext, reason: string): null {
  if (ctx.indeterminateReason === null) ctx.indeterminateReason = reason;
  return null;
}

function symbolNameOf(type: ts.Type): string | null {
  const name = type.getSymbol()?.getName();
  if (name === undefined || ANONYMOUS_SYMBOL_NAMES.has(name)) return null;
  return name;
}

function isReferenceType(type: ts.Type): boolean {
  return (
    (type.flags & ts.TypeFlags.Object) !== 0 &&
    ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0
  );
}

function renderLeaf(ctx: CanonicalContext, type: ts.Type): string {
  return ctx.checker.typeToString(type, undefined, LEAF_FORMAT_FLAGS).replace(/\s+/g, " ").trim();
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

function isReadonlyProperty(prop: ts.Symbol): boolean {
  for (const decl of prop.getDeclarations() ?? []) {
    if (
      ts.isPropertySignature(decl) ||
      ts.isPropertyDeclaration(decl) ||
      ts.isPropertyAssignment(decl)
    ) {
      if ((ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Readonly) !== 0) return true;
    }
  }
  return false;
}

function renderProperty(ctx: CanonicalContext, prop: ts.Symbol, depth: number): string | null {
  const declarations = prop.getDeclarations();
  const location = declarations?.[0];
  const propType =
    location !== undefined
      ? ctx.checker.getTypeOfSymbolAtLocation(prop, location)
      : ctx.checker.getDeclaredTypeOfSymbol(prop);
  const value = renderType(ctx, propType, depth + 1);
  if (value === null) return null;
  const optional = (prop.flags & ts.SymbolFlags.Optional) !== 0 ? "?" : "";
  const readonly = isReadonlyProperty(prop) ? "readonly " : "";
  return `${readonly}${prop.getName()}${optional}: ${value};`;
}

function renderTypeParameters(
  ctx: CanonicalContext,
  sig: ts.Signature,
  depth: number,
): readonly string[] | null {
  const typeParams = sig.getTypeParameters() ?? [];
  const rendered: string[] = [];
  for (const tp of typeParams) {
    const constraint = ctx.checker.getBaseConstraintOfType(tp);
    const hasConstraint = constraint !== undefined && constraint !== tp;
    const constraintValue = hasConstraint ? renderType(ctx, constraint, depth + 1) : null;
    if (hasConstraint && constraintValue === null) return null;
    const name = tp.getSymbol()?.getName() ?? "?";
    rendered.push(constraintValue === null ? name : `${name} extends ${constraintValue}`);
  }
  return rendered;
}

function renderParameter(
  ctx: CanonicalContext,
  param: ts.Symbol,
  declaration: ts.SignatureDeclaration | undefined,
  depth: number,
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

function renderSignature(ctx: CanonicalContext, sig: ts.Signature, depth: number): string | null {
  const typeParams = renderTypeParameters(ctx, sig, depth);
  if (typeParams === null) return null;
  const declaration = sig.getDeclaration();

  const params: string[] = [];
  for (const param of sig.getParameters()) {
    const value = renderParameter(ctx, param, declaration, depth);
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
): string | null {
  const rendered: string[] = [];
  for (const sig of signatures) {
    const value = renderSignature(ctx, sig, depth + 1);
    if (value === null) return null;
    rendered.push(value);
  }
  return rendered.length === 0 ? null : `${label}{ ${rendered.join("; ")} }`;
}

function renderObject(ctx: CanonicalContext, type: ts.Type, depth: number): string | null {
  const props = ctx.checker
    .getPropertiesOfType(type)
    .slice()
    .sort((left, right) => (left.getName() < right.getName() ? -1 : left.getName() > right.getName() ? 1 : 0));
  const members: string[] = [];
  for (const prop of props) {
    const value = renderProperty(ctx, prop, depth);
    if (value === null) return null;
    members.push(value);
  }

  const callSignatures = renderSignatureList(ctx, type.getCallSignatures(), "call ", depth);
  if (type.getCallSignatures().length > 0 && callSignatures === null) return null;
  if (callSignatures !== null) members.push(callSignatures);

  const constructSignatures = renderSignatureList(ctx, type.getConstructSignatures(), "new ", depth);
  if (type.getConstructSignatures().length > 0 && constructSignatures === null) return null;
  if (constructSignatures !== null) members.push(constructSignatures);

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

  const name = symbolNameOf(type);
  return `${name === null ? "" : `${name} `}{ ${members.join(" ")} }`;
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

const KNOWN_TUPLE_ELEMENT_FLAGS =
  ts.ElementFlags.Required |
  ts.ElementFlags.Optional |
  ts.ElementFlags.Rest |
  ts.ElementFlags.Variadic;

function isReadonlyArrayReference(type: ts.Type): boolean {
  return (
    isReferenceType(type) &&
    symbolNameOf(type) === "ReadonlyArray" &&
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
    return indeterminate(
      ctx,
      `Unsupported tuple element flag (${String(flag)}) cannot be canonicalised safely.`,
    );
  }
  if (flag === ts.ElementFlags.Required) return arg;
  if (flag === ts.ElementFlags.Optional) return `(${arg})?`;
  if (flag === ts.ElementFlags.Rest) return `...(${arg})[]`;
  if (flag === ts.ElementFlags.Variadic) return `...${arg}`;
  return indeterminate(
    ctx,
    `Ambiguous combined tuple element flags (${String(flag)}) cannot be canonicalised safely.`,
  );
}

function renderTuple(ctx: CanonicalContext, type: ts.Type, depth: number): string | null {
  const target = getTupleTarget(type);
  if (target === null) {
    return indeterminate(ctx, "Tuple type metadata could not be determined statically.");
  }
  const args = renderTypeArguments(ctx, type, depth);
  if (args === null) return null;
  if (target.elementFlags.length !== args.length) {
    return indeterminate(
      ctx,
      `Tuple element flags count (${String(target.elementFlags.length)}) does not match type argument count (${String(args.length)}).`,
    );
  }
  const elements: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const flag = target.elementFlags[i];
    if (arg === undefined || flag === undefined) {
      return indeterminate(ctx, "Tuple element metadata is incomplete.");
    }
    const formatted = formatTupleElement(ctx, arg, flag);
    if (formatted === null) return null;
    elements.push(formatted);
  }
  const prefix = target.readonly ? "readonly " : "";
  return `${prefix}[${elements.join(", ")}]`;
}

function renderStructural(ctx: CanonicalContext, type: ts.Type, depth: number): string | null {
  if (type.isUnion()) return renderUnion(ctx, type as ts.UnionType, depth);
  if (type.isIntersection()) return renderIntersection(ctx, type as ts.IntersectionType, depth);

  if (ctx.checker.isTupleType(type)) {
    return renderTuple(ctx, type, depth);
  }
  if (isReadonlyArrayReference(type)) {
    const args = renderTypeArguments(ctx, type, depth);
    return args === null || args[0] === undefined ? null : `readonly (${args[0]})[]`;
  }
  if (ctx.checker.isArrayType(type)) {
    const args = renderTypeArguments(ctx, type, depth);
    return args === null || args[0] === undefined ? null : `(${args[0]})[]`;
  }
  if (isReferenceType(type)) {
    const args = renderTypeArguments(ctx, type, depth);
    if (args === null) return null;
    const name = symbolNameOf(type);
    if (name !== null) {
      return args.length === 0 ? name : `${name}<${args.join(", ")}>`;
    }
  }
  if ((type.flags & ts.TypeFlags.Object) !== 0) {
    return renderObject(ctx, type, depth);
  }
  return renderLeaf(ctx, type);
}

function renderType(ctx: CanonicalContext, type: ts.Type, depth: number): string | null {
  ctx.nodes += 1;
  if (ctx.nodes > TS_CANONICAL_TYPE_MAX_NODES) {
    return indeterminate(
      ctx,
      `Canonical type traversal exceeded the ${String(TS_CANONICAL_TYPE_MAX_NODES)}-node budget.`,
    );
  }
  if (depth > TS_CANONICAL_TYPE_MAX_DEPTH) {
    return indeterminate(
      ctx,
      `Canonical type traversal exceeded the ${String(TS_CANONICAL_TYPE_MAX_DEPTH)}-level depth budget.`,
    );
  }
  if (ctx.active.has(type)) {
    return `<cycle:${symbolNameOf(type) ?? "anonymous"}>`;
  }
  ctx.active.add(type);
  try {
    return renderStructural(ctx, type, depth);
  } finally {
    ctx.active.delete(type);
  }
}

export function canonicalizeTsType(checker: ts.TypeChecker, type: ts.Type): CanonicalTypeResult {
  const ctx: CanonicalContext = {
    checker,
    active: new Set<ts.Type>(),
    nodes: 0,
    indeterminateReason: null,
  };
  const value = renderType(ctx, type, 0);
  return value === null
    ? { value: null, indeterminateReason: ctx.indeterminateReason ?? "Canonical type traversal failed." }
    : { value, indeterminateReason: null };
}
