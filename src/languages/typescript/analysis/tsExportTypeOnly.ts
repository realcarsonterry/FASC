import { ts } from "ts-morph";

const MAX_ALIAS_HOPS = 32;
const MAX_GRAPH_VISITS = 512;

interface ReachabilityState {
  readonly visited: Map<ts.Symbol, Set<string>>;
  visits: number;
}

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

export function isExportAliasTypeOnly(checker: ts.TypeChecker, exportSymbol: ts.Symbol): boolean {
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

function markVisited(state: ReachabilityState, moduleSymbol: ts.Symbol, exportName: string): boolean {
  if (state.visits >= MAX_GRAPH_VISITS) {
    return false;
  }
  let names = state.visited.get(moduleSymbol);
  if (names === undefined) {
    names = new Set<string>();
    state.visited.set(moduleSymbol, names);
  }
  if (names.has(exportName)) {
    return false;
  }
  names.add(exportName);
  state.visits += 1;
  return true;
}

function resolveModuleSpecifierSymbol(
  checker: ts.TypeChecker,
  moduleSpecifier: ts.Expression,
): ts.Symbol | undefined {
  const target = checker.getSymbolAtLocation(moduleSpecifier);
  if (target === undefined) {
    return undefined;
  }
  return (target.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(target) : target;
}

function getModuleStatements(moduleSymbol: ts.Symbol): readonly ts.Statement[] {
  const statements: ts.Statement[] = [];
  for (const decl of moduleSymbol.getDeclarations() ?? []) {
    if (ts.isSourceFile(decl)) {
      statements.push(...decl.statements);
    } else if (
      ts.isModuleDeclaration(decl) &&
      decl.body !== undefined &&
      ts.isModuleBlock(decl.body)
    ) {
      statements.push(...decl.body.statements);
    }
  }
  return statements;
}

function isNonTypeOnlyImportDecl(
  checker: ts.TypeChecker,
  decl: ts.Declaration,
  state: ReachabilityState,
): boolean {
  if (isTypeOnlyAliasDeclaration(decl)) {
    return false;
  }
  if (ts.isImportSpecifier(decl)) {
    const importDecl = decl.parent.parent.parent;
    const targetMod = ts.isImportDeclaration(importDecl)
      ? resolveModuleSpecifierSymbol(checker, importDecl.moduleSpecifier)
      : undefined;
    if (targetMod === undefined) {
      return true;
    }
    const importedName = (decl.propertyName ?? decl.name).text;
    return hasNonTypeOnlyExportPath(checker, targetMod, importedName, state);
  }
  if (ts.isImportClause(decl)) {
    const targetMod = resolveModuleSpecifierSymbol(checker, decl.parent.moduleSpecifier);
    return targetMod === undefined || hasNonTypeOnlyExportPath(checker, targetMod, "default", state);
  }
  return true;
}

function hasNonTypeOnlyLocalAliasPath(
  checker: ts.TypeChecker,
  aliasSymbol: ts.Symbol,
  state: ReachabilityState,
): boolean {
  const immediate = checker.getImmediateAliasedSymbol(aliasSymbol);
  if (immediate === undefined || (immediate.flags & ts.SymbolFlags.Alias) === 0) {
    return true;
  }
  if (isExportAliasTypeOnly(checker, immediate)) {
    return false;
  }
  const decls = immediate.getDeclarations() ?? [];
  if (decls.length === 0) {
    return true;
  }
  return decls.some((decl) => isNonTypeOnlyImportDecl(checker, decl, state));
}

function isNonTypeOnlyExportDecl(
  checker: ts.TypeChecker,
  directExport: ts.Symbol,
  decl: ts.Declaration,
  state: ReachabilityState,
): boolean {
  if (isTypeOnlyAliasDeclaration(decl)) {
    return false;
  }
  if (!ts.isExportSpecifier(decl)) {
    return true;
  }
  const exportDecl = decl.parent.parent;
  if (ts.isExportDeclaration(exportDecl) && exportDecl.moduleSpecifier !== undefined) {
    const targetMod = resolveModuleSpecifierSymbol(checker, exportDecl.moduleSpecifier);
    if (targetMod === undefined) {
      return true;
    }
    const originalName = (decl.propertyName ?? decl.name).text;
    return hasNonTypeOnlyExportPath(checker, targetMod, originalName, state);
  }
  return hasNonTypeOnlyLocalAliasPath(checker, directExport, state);
}

function hasNonTypeOnlyDirectExport(
  checker: ts.TypeChecker,
  directExport: ts.Symbol,
  state: ReachabilityState,
): boolean {
  if (isExportAliasTypeOnly(checker, directExport)) {
    return false;
  }
  if ((directExport.flags & ts.SymbolFlags.Alias) === 0) {
    return true;
  }
  const decls = directExport.getDeclarations() ?? [];
  if (decls.length === 0) {
    return true;
  }
  return decls.some((decl) => isNonTypeOnlyExportDecl(checker, directExport, decl, state));
}

function hasNonTypeOnlyExportPath(
  checker: ts.TypeChecker,
  moduleSymbol: ts.Symbol,
  exportName: string,
  state: ReachabilityState,
): boolean {
  if (!markVisited(state, moduleSymbol, exportName)) {
    return false;
  }
  const directExport = moduleSymbol.exports?.get(ts.escapeLeadingUnderscores(exportName));
  if (directExport !== undefined) {
    return hasNonTypeOnlyDirectExport(checker, directExport, state);
  }
  if (exportName === "default") {
    return false;
  }
  for (const stmt of getModuleStatements(moduleSymbol)) {
    if (
      !ts.isExportDeclaration(stmt) ||
      stmt.exportClause !== undefined ||
      stmt.moduleSpecifier === undefined ||
      stmt.isTypeOnly
    ) {
      continue;
    }
    const targetMod = resolveModuleSpecifierSymbol(checker, stmt.moduleSpecifier);
    if (targetMod !== undefined && hasNonTypeOnlyExportPath(checker, targetMod, exportName, state)) {
      return true;
    }
  }
  return false;
}

/**
 * Single source of truth for whether an export from `moduleSymbol` is type-only,
 * covering both explicit alias chains (`export type { ... }`, `import type; export`,
 * `export type * as ns`) and flattened star re-exports (`export type * from "..."`)
 * across multi-hop barrels and cyclic star-export graphs.
 */
export function isModuleExportTypeOnly(
  checker: ts.TypeChecker,
  moduleSymbol: ts.Symbol | undefined,
  exportName: string,
  exportSymbol: ts.Symbol,
): boolean {
  if (isExportAliasTypeOnly(checker, exportSymbol)) {
    return true;
  }
  if (moduleSymbol === undefined) {
    return false;
  }
  const state: ReachabilityState = {
    visited: new Map<ts.Symbol, Set<string>>(),
    visits: 0,
  };
  return !hasNonTypeOnlyExportPath(checker, moduleSymbol, exportName, state);
}
