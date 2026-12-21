import { ts } from "ts-morph";
import {
  consumeBudget,
  isModuleSymbol,
  markIndeterminate,
  resolveCanonicalSymbolName,
} from "./tsTypeMemberCanonicalizer.js";
import type { CanonicalContext, RenderTypeFn } from "./tsTypeMemberCanonicalizer.js";

/**
 * Canonicalisation of declared type-alias symbols (with declaration-level type parameters)
 * and `ValueModule` / `NamespaceModule` exports covering BOTH value and type spaces
 * (R2v-01, R2v-02, R2v-03).
 */

function renderTypeParameterDeclarations(
  ctx: CanonicalContext,
  decls: readonly ts.TypeParameterDeclaration[],
  depth: number,
  renderType: RenderTypeFn,
): readonly string[] | null {
  const rendered: string[] = [];
  for (const decl of decls) {
    const constraintValue =
      decl.constraint !== undefined
        ? renderType(ctx, ctx.checker.getTypeFromTypeNode(decl.constraint), depth + 1)
        : null;
    if (decl.constraint !== undefined && constraintValue === null) return null;

    const defaultValue =
      decl.default !== undefined
        ? renderType(ctx, ctx.checker.getTypeFromTypeNode(decl.default), depth + 1)
        : null;
    if (decl.default !== undefined && defaultValue === null) return null;

    const extPart = constraintValue === null ? "" : ` extends ${constraintValue}`;
    const defPart = defaultValue === null ? "" : ` = ${defaultValue}`;
    rendered.push(`${decl.name.text}${extPart}${defPart}`);
  }
  return rendered;
}

export function renderDeclaredSymbolType(
  ctx: CanonicalContext,
  symbol: ts.Symbol,
  depth: number,
  renderType: RenderTypeFn,
): string | null {
  const declaredType = ctx.checker.getDeclaredTypeOfSymbol(symbol);
  const body = renderType(ctx, declaredType, depth);
  if (body === null) return null;

  const firstDecl = symbol.getDeclarations()?.[0];
  if (
    firstDecl !== undefined &&
    ts.isTypeAliasDeclaration(firstDecl) &&
    firstDecl.typeParameters !== undefined &&
    firstDecl.typeParameters.length > 0
  ) {
    const params = renderTypeParameterDeclarations(ctx, firstDecl.typeParameters, depth, renderType);
    if (params === null) return null;
    return `<${params.join(", ")}> = ${body}`;
  }
  return body;
}

const MAX_ALIAS_HOPS = 32;

function isTypeOnlyAliasDeclaration(decl: ts.Declaration): boolean {
  if (ts.isExportSpecifier(decl)) {
    if (decl.isTypeOnly) return true;
    const exportDecl = decl.parent.parent;
    return ts.isExportDeclaration(exportDecl) && exportDecl.isTypeOnly;
  }
  if (ts.isNamespaceExport(decl)) {
    return ts.isExportDeclaration(decl.parent) && decl.parent.isTypeOnly;
  }
  if (ts.isImportSpecifier(decl)) {
    if (decl.isTypeOnly) return true;
    const importClause = decl.parent.parent;
    return ts.isImportClause(importClause) && importClause.isTypeOnly;
  }
  if (ts.isNamespaceImport(decl)) {
    return ts.isImportClause(decl.parent) && decl.parent.isTypeOnly;
  }
  if (ts.isImportClause(decl)) {
    return decl.isTypeOnly;
  }
  return false;
}

function isExportAliasTypeOnly(checker: ts.TypeChecker, exportSymbol: ts.Symbol): boolean {
  let current: ts.Symbol | undefined = exportSymbol;
  const seen = new Set<ts.Symbol>();
  for (let hop = 0; hop < MAX_ALIAS_HOPS && current !== undefined && !seen.has(current); hop += 1) {
    seen.add(current);
    if ((current.flags & ts.SymbolFlags.Alias) === 0) {
      return false;
    }
    const decls = current.getDeclarations() ?? [];
    if (decls.length > 0 && decls.every((decl) => isTypeOnlyAliasDeclaration(decl))) {
      return true;
    }
    current = checker.getImmediateAliasedSymbol(current);
  }
  return false;
}

function formatNamespaceMemberEntry(
  ctx: CanonicalContext,
  exportName: string,
  valSig: string | null,
  typeSig: string | null,
): string | null {
  if (valSig !== null && typeSig !== null) {
    return `value-and-type ${exportName}: ${valSig} & type(${typeSig});`;
  }
  if (typeSig !== null) {
    return `type ${exportName}: ${typeSig};`;
  }
  if (valSig !== null) {
    return `value ${exportName}: ${valSig};`;
  }
  return markIndeterminate(
    ctx,
    `Namespace export '${exportName}' has neither value nor type representation.`,
  );
}

function renderTypeOnlyValueFallback(
  ctx: CanonicalContext,
  exportName: string,
  resolved: ts.Symbol,
  location: ts.Node,
  depth: number,
  renderType: RenderTypeFn,
  namespaceTypeOnly: boolean,
): string | null {
  if (namespaceTypeOnly) {
    return "";
  }
  if ((resolved.flags & ts.SymbolFlags.Value) !== 0) {
    const valSig = renderType(ctx, ctx.checker.getTypeOfSymbolAtLocation(resolved, location), depth + 1);
    return valSig === null ? null : `type-only-value ${exportName}: ${valSig};`;
  }
  return formatNamespaceMemberEntry(ctx, exportName, null, null);
}

function renderResolvedNamespaceSymbol(
  ctx: CanonicalContext,
  exportName: string,
  resolved: ts.Symbol,
  location: ts.Node,
  depth: number,
  renderType: RenderTypeFn,
  memberTypeOnly: boolean,
  namespaceTypeOnly: boolean,
): string | null {
  const hasValue = !memberTypeOnly && (resolved.flags & ts.SymbolFlags.Value) !== 0;
  const hasType = (resolved.flags & ts.SymbolFlags.Type) !== 0;
  if (memberTypeOnly && !hasType) {
    return renderTypeOnlyValueFallback(
      ctx,
      exportName,
      resolved,
      location,
      depth,
      renderType,
      namespaceTypeOnly,
    );
  }

  const valSig = hasValue
    ? renderType(ctx, ctx.checker.getTypeOfSymbolAtLocation(resolved, location), depth + 1)
    : null;
  if (hasValue && valSig === null) return null;

  const typeSig = hasType ? renderDeclaredSymbolType(ctx, resolved, depth + 1, renderType) : null;
  if (hasType && typeSig === null) return null;

  return formatNamespaceMemberEntry(ctx, exportName, valSig, typeSig);
}

function renderNamespaceMember(
  ctx: CanonicalContext,
  exportSymbol: ts.Symbol,
  fallbackLocation: ts.Node,
  depth: number,
  renderType: RenderTypeFn,
  namespaceTypeOnly: boolean,
): string | null {
  const exportName = exportSymbol.getName();
  const resolved =
    (exportSymbol.flags & ts.SymbolFlags.Alias) !== 0
      ? ctx.checker.getAliasedSymbol(exportSymbol)
      : exportSymbol;
  if ((resolved.flags & ts.SymbolFlags.Alias) !== 0) {
    return markIndeterminate(
      ctx,
      `Namespace export '${exportName}' is an unresolved alias and cannot be canonicalised safely.`,
    );
  }
  const memberTypeOnly = namespaceTypeOnly || isExportAliasTypeOnly(ctx.checker, exportSymbol);
  if (isModuleSymbol(resolved)) {
    const nested = renderModuleNamespace(ctx, resolved, depth + 1, renderType, memberTypeOnly);
    if (nested === null) return null;
    const prefix = memberTypeOnly ? "type-namespace" : "namespace";
    return `${prefix} ${exportName}: ${nested};`;
  }

  const location = resolved.getDeclarations()?.[0] ?? fallbackLocation;
  return renderResolvedNamespaceSymbol(
    ctx,
    exportName,
    resolved,
    location,
    depth,
    renderType,
    memberTypeOnly,
    namespaceTypeOnly,
  );
}

/**
 * Canonicalises a `ValueModule` / `NamespaceModule` export by traversing BOTH its value
 * exports and its type-only exports (`interface`, `type`, generic aliases) deterministically.
 * When `typeOnly` is true (`export type * as ns`), emits `type-namespace` and exposes only
 * type-space representations so runtime-value stripping is always detected.
 */
export function renderModuleNamespace(
  ctx: CanonicalContext,
  moduleSymbol: ts.Symbol,
  depth: number,
  renderType: RenderTypeFn,
  typeOnly = false,
): string | null {
  if (!consumeBudget(ctx, depth)) {
    return null;
  }
  const label = resolveCanonicalSymbolName(ctx, moduleSymbol) ?? "module(<anonymous>)";
  if (ctx.activeSymbols.has(moduleSymbol)) {
    return `<cycle:${typeOnly ? "type-" : ""}${label}>`;
  }
  const fallbackLocation = moduleSymbol.getDeclarations()?.[0];
  if (fallbackLocation === undefined) {
    return markIndeterminate(ctx, `Module symbol '${label}' has no declaration to inspect.`);
  }
  ctx.activeSymbols.add(moduleSymbol);
  try {
    const exports = ctx.checker
      .getExportsOfModule(moduleSymbol)
      .slice()
      .sort((left, right) => (left.getName() < right.getName() ? -1 : left.getName() > right.getName() ? 1 : 0));
    const members: string[] = [];
    for (const exp of exports) {
      const rendered = renderNamespaceMember(ctx, exp, fallbackLocation, depth, renderType, typeOnly);
      if (rendered === null) return null;
      if (rendered.length > 0) {
        members.push(rendered);
      }
    }
    const keyword = typeOnly ? "type-namespace" : "namespace";
    return `${keyword} ${label} { ${members.join(" ")} }`;
  } finally {
    ctx.activeSymbols.delete(moduleSymbol);
  }
}
