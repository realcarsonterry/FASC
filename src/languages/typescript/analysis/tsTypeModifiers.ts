import { ts } from "ts-morph";

/**
 * Semantic class, member, and construct-signature modifier extraction for TypeScript
 * public API canonicalisation (R2v-04, R2v2-01, R2v3-01).
 *
 * Keeps modifier inspection focused in a single leaf module under
 * `src/languages/typescript/analysis/` so `tsTypeMemberCanonicalizer.ts` stays well
 * within the 350-effective-line limit.
 */

const TYPE_NODE_FLAGS =
  ts.NodeBuilderFlags.NoTruncation |
  ts.NodeBuilderFlags.IgnoreErrors |
  ts.NodeBuilderFlags.InTypeAlias;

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
export function collectPropertyReadonlyMap(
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

export function isReadonlyProperty(
  prop: ts.Symbol,
  readonlyByName: ReadonlyMap<string, boolean>,
): boolean {
  const fromType = readonlyByName.get(prop.getName());
  if (fromType !== undefined) {
    return fromType;
  }
  return isDeclarationReadonly(prop);
}

/**
 * Returns `"private "` or `"protected "` when a class member carries non-public
 * accessibility, and `""` for both explicit `public` and implicit default visibility
 * so `public x` and `x` canonicalise identically.
 */
export function getMemberVisibilityPrefix(prop: ts.Symbol): "" | "private " | "protected " {
  let hasProtected = false;
  for (const decl of prop.getDeclarations() ?? []) {
    const flags = ts.getCombinedModifierFlags(decl);
    if ((flags & ts.ModifierFlags.Private) !== 0) {
      return "private ";
    }
    if ((flags & ts.ModifierFlags.Protected) !== 0) {
      hasProtected = true;
    }
  }
  return hasProtected ? "protected " : "";
}

export function isAbstractMember(prop: ts.Symbol): boolean {
  for (const decl of prop.getDeclarations() ?? []) {
    if ((ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Abstract) !== 0) {
      return true;
    }
  }
  return false;
}

export function isAbstractClassSymbol(symbol: ts.Symbol | undefined): boolean {
  if (symbol === undefined) {
    return false;
  }
  for (const decl of symbol.getDeclarations() ?? []) {
    if (ts.isClassLike(decl) && (ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Abstract) !== 0) {
      return true;
    }
  }
  return false;
}

/**
 * Determines whether a construct signature is `abstract`:
 * - For class constructor types (`typeof C`), checks the owning class symbol itself
 *   (not the inherited `constructor` declaration's parent, which would misclassify
 *   concrete subclasses of abstract bases or abstract subclasses of concrete bases).
 * - For standalone constructor types (`abstract new (...) => R`), checks the
 *   declaration's `ModifierFlags.Abstract`.
 */
export function isAbstractConstructSignature(sig: ts.Signature, ownerType: ts.Type): boolean {
  if (isAbstractClassSymbol(ownerType.getSymbol())) {
    return true;
  }
  const decl = sig.getDeclaration();
  if (decl !== undefined && !ts.isConstructorDeclaration(decl)) {
    return (ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Abstract) !== 0;
  }
  return false;
}

/**
 * Returns `"private "` or `"protected "` when a class construct signature comes from a
 * non-public `constructor` declaration, and `""` for both explicit `public constructor`
 * and implicit/synthesised constructors so they canonicalise identically.
 */
export function getConstructSignatureVisibilityPrefix(
  sig: ts.Signature,
): "" | "private " | "protected " {
  const decl = sig.getDeclaration();
  if (decl === undefined || !ts.isConstructorDeclaration(decl)) {
    return "";
  }
  const flags = ts.getCombinedModifierFlags(decl);
  if ((flags & ts.ModifierFlags.Private) !== 0) {
    return "private ";
  }
  if ((flags & ts.ModifierFlags.Protected) !== 0) {
    return "protected ";
  }
  return "";
}
