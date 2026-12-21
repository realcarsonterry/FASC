import { ts } from "ts-morph";
import type { ExportDeclaration, SourceFile, Symbol as MorphSymbol } from "ts-morph";
import type {
  UnifiedPublicApiReExportSource,
  UnifiedPublicExportCategory,
} from "../../contracts/public.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";
import {
  canonicalizeTsDeclaredSymbol,
  canonicalizeTsModuleNamespace,
  canonicalizeTsType,
} from "./tsTypeCanonicalizer.js";
import type { CanonicalizeTsTypeOptions } from "./tsTypeCanonicalizer.js";
import { isModuleExportTypeOnly } from "./tsExportTypeOnly.js";

const TYPE_FORMAT_FLAGS =
  ts.TypeFormatFlags.NoTruncation |
  ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope |
  ts.TypeFormatFlags.InTypeAlias;

export interface DescribedExport {
  readonly category: UnifiedPublicExportCategory;
  /** Human-readable signature; never used for equality. */
  readonly signature: string;
  /** Canonical comparison representation, or `null` when indeterminate. */
  readonly comparisonSignature: string | null;
  readonly comparisonIndeterminateReason: string | null;
  readonly reExportSource: UnifiedPublicApiReExportSource | null;
}

function findExplicitReExportDeclaration(
  entryFile: SourceFile,
  exportName: string,
): { readonly declaration: ExportDeclaration; readonly originalName: string } | null {
  for (const exportDecl of entryFile.getExportDeclarations()) {
    if (!exportDecl.hasModuleSpecifier()) {
      continue;
    }
    for (const specifier of exportDecl.getNamedExports()) {
      const exportedName = specifier.getAliasNode()?.getText() ?? specifier.getName();
      if (exportedName === exportName) {
        return { declaration: exportDecl, originalName: specifier.getName() };
      }
    }
  }
  return null;
}

function resolveReExportSource(
  managedProject: ManagedTsProject,
  entryPath: WorkspacePath,
  entryFile: SourceFile,
  exportName: string,
  resolvedSymbol: MorphSymbol,
): UnifiedPublicApiReExportSource | null {
  const explicit = findExplicitReExportDeclaration(entryFile, exportName);
  if (explicit !== null) {
    const targetSf = explicit.declaration.getModuleSpecifierSourceFile();
    const targetPath = targetSf !== undefined ? managedProject.resolveWorkspacePath(targetSf) : null;
    if (targetPath !== null && targetPath !== entryPath) {
      return {
        fromFile: targetPath,
        externalSpecifier: null,
        originalName: explicit.originalName,
      };
    }
    const specifier = explicit.declaration.getModuleSpecifierValue() ?? null;
    return {
      fromFile: targetPath,
      externalSpecifier: targetPath === null ? specifier : null,
      originalName: explicit.originalName,
    };
  }

  const declarations = resolvedSymbol.getDeclarations();
  for (const decl of declarations) {
    const declPath = managedProject.resolveWorkspacePath(decl.getSourceFile());
    if (declPath !== null && declPath !== entryPath) {
      return {
        fromFile: declPath,
        externalSpecifier: null,
        originalName: resolvedSymbol.getName(),
      };
    }
  }
  return null;
}

function classifyExportCategory(
  checker: ts.TypeChecker,
  entryFile: SourceFile,
  exportName: string,
  exportSymbol: MorphSymbol,
  resolvedSymbol: MorphSymbol,
): UnifiedPublicExportCategory {
  const entryModuleSymbol = checker.getSymbolAtLocation(entryFile.compilerNode);
  if (isModuleExportTypeOnly(checker, entryModuleSymbol, exportName, exportSymbol.compilerSymbol)) {
    return "type";
  }
  const flags = resolvedSymbol.getFlags();
  const hasValue = (flags & ts.SymbolFlags.Value) !== 0;
  const hasType = (flags & ts.SymbolFlags.Type) !== 0;
  if (hasValue && hasType) {
    return "value-and-type";
  }
  if (hasType) {
    return "type";
  }
  return "value";
}

function formatStructuralType(
  checker: ts.TypeChecker,
  tsType: ts.Type,
  location: ts.Node,
): string {
  const printed = checker.typeToString(tsType, undefined, TYPE_FORMAT_FLAGS);
  const symbolName = tsType.getSymbol()?.getName();
  const isOpaqueNamedInterface =
    symbolName !== undefined &&
    printed === symbolName &&
    (tsType.flags & ts.TypeFlags.Object) !== 0;

  if (!isOpaqueNamedInterface) {
    return printed;
  }

  const props = checker
    .getPropertiesOfType(tsType)
    .slice()
    .sort((a, b) => (a.getName() < b.getName() ? -1 : a.getName() > b.getName() ? 1 : 0));

  const members = props.map((prop) => {
    const optionalMark = (prop.flags & ts.SymbolFlags.Optional) !== 0 ? "?" : "";
    const propType = checker.getTypeOfSymbolAtLocation(prop, location);
    const propSig = checker.typeToString(propType, undefined, TYPE_FORMAT_FLAGS);
    return `${prop.getName()}${optionalMark}: ${propSig};`;
  });

  return `{ ${members.join(" ")} }`;
}

function normalizeDisplay(managedProject: ManagedTsProject, raw: string): string {
  return managedProject.sanitizeText(raw).replace(/\s+/g, " ").trim();
}

interface TypePair {
  readonly display: string;
  readonly comparison: string | null;
  readonly indeterminateReason: string | null;
}

function createCanonicalOptions(managedProject: ManagedTsProject): CanonicalizeTsTypeOptions {
  return {
    resolveSourceFilePath(sourceFile: ts.SourceFile): WorkspacePath | null {
      const resolved = managedProject.boundary.toWorkspacePath(sourceFile.fileName);
      if (!resolved.ok) {
        return null;
      }
      return managedProject.getSourceFile(resolved.value) !== null ? resolved.value : null;
    },
    sanitizeText: (text: string) => managedProject.sanitizeText(text),
  };
}

function describeValueType(
  checker: ts.TypeChecker,
  tsType: ts.Type,
  options: CanonicalizeTsTypeOptions,
): TypePair {
  const canonical = canonicalizeTsType(checker, tsType, options);
  return {
    display: checker.typeToString(tsType, undefined, TYPE_FORMAT_FLAGS),
    comparison: canonical.value,
    indeterminateReason: canonical.indeterminateReason,
  };
}

function describeDeclaredType(
  checker: ts.TypeChecker,
  tsSymbol: ts.Symbol,
  location: ts.Node,
  options: CanonicalizeTsTypeOptions,
): TypePair {
  const tsType = checker.getDeclaredTypeOfSymbol(tsSymbol);
  const canonical = canonicalizeTsDeclaredSymbol(checker, tsSymbol, options);
  return {
    display: formatStructuralType(checker, tsType, location),
    comparison: canonical.value,
    indeterminateReason: canonical.indeterminateReason,
  };
}

function describeModuleNamespace(
  checker: ts.TypeChecker,
  tsSymbol: ts.Symbol,
  location: ts.Node,
  options: CanonicalizeTsTypeOptions,
  typeOnly: boolean,
): TypePair {
  const canonical = canonicalizeTsModuleNamespace(checker, tsSymbol, options, typeOnly);
  const display =
    !typeOnly && (tsSymbol.flags & ts.SymbolFlags.Value) !== 0
      ? checker.typeToString(checker.getTypeOfSymbolAtLocation(tsSymbol, location), undefined, TYPE_FORMAT_FLAGS)
      : `${typeOnly ? "type-namespace" : "namespace"} ${tsSymbol.getName()}`;
  return {
    display,
    comparison: canonical.value,
    indeterminateReason: canonical.indeterminateReason,
  };
}

function combinePairs(value: TypePair, declared: TypePair | null): TypePair {
  if (declared === null) return value;
  const display = value.display === declared.display ? value.display : `${value.display} & type(${declared.display})`;
  if (value.comparison === null || declared.comparison === null) {
    return {
      display,
      comparison: null,
      indeterminateReason: value.indeterminateReason ?? declared.indeterminateReason,
    };
  }
  return {
    display,
    comparison:
      value.comparison === declared.comparison
        ? value.comparison
        : `${value.comparison} & type(${declared.comparison})`,
    indeterminateReason: null,
  };
}

export function resolveTargetSymbol(exportSymbol: MorphSymbol): MorphSymbol {
  if (!exportSymbol.isAlias()) {
    return exportSymbol;
  }
  return exportSymbol.getAliasedSymbol() ?? exportSymbol;
}

const MODULE_NAMESPACE_FLAGS = ts.SymbolFlags.ValueModule | ts.SymbolFlags.NamespaceModule;

function isUnresolvedAliasTarget(tsSymbol: ts.Symbol): boolean {
  if ((tsSymbol.flags & ts.SymbolFlags.Alias) !== 0) {
    return true;
  }
  const isUnknownTransient =
    tsSymbol.flags === (ts.SymbolFlags.Property | ts.SymbolFlags.Transient) &&
    tsSymbol.getName() === "unknown" &&
    tsSymbol.valueDeclaration === undefined &&
    (tsSymbol.getDeclarations()?.length ?? 0) === 0;
  return isUnknownTransient;
}

function describeTypeCategoryExport(
  checker: ts.TypeChecker,
  exportName: string,
  tsSymbol: ts.Symbol,
  location: ts.Node,
  options: CanonicalizeTsTypeOptions,
): TypePair {
  if (isUnresolvedAliasTarget(tsSymbol)) {
    return {
      display: `indeterminate ${exportName}`,
      comparison: null,
      indeterminateReason: `Type-only export '${exportName}' is unresolved and cannot be canonicalised safely.`,
    };
  }
  if ((tsSymbol.flags & ts.SymbolFlags.Type) !== 0) {
    return describeDeclaredType(checker, tsSymbol, location, options);
  }
  if ((tsSymbol.flags & ts.SymbolFlags.Value) !== 0) {
    const valuePair = describeValueType(
      checker,
      checker.getTypeOfSymbolAtLocation(tsSymbol, location),
      options,
    );
    return {
      display: `type-only-value ${valuePair.display}`,
      comparison: valuePair.comparison === null ? null : `type-only-value ${valuePair.comparison}`,
      indeterminateReason: valuePair.indeterminateReason,
    };
  }
  return {
    display: `indeterminate ${exportName}`,
    comparison: null,
    indeterminateReason: `Type-only export '${exportName}' has neither value nor type representation and cannot be canonicalised safely.`,
  };
}

export function describePublicExport(
  managedProject: ManagedTsProject,
  entryPath: WorkspacePath,
  entryFile: SourceFile,
  exportName: string,
  exportSymbol: MorphSymbol,
  resolvedSymbol: MorphSymbol,
): DescribedExport {
  const checker = managedProject.getTypeChecker().compilerObject;
  const tsSymbol = resolvedSymbol.compilerSymbol;
  const firstDecl = resolvedSymbol.getDeclarations()[0]?.compilerNode ?? entryFile.compilerNode;
  const category = classifyExportCategory(checker, entryFile, exportName, exportSymbol, resolvedSymbol);
  const canonicalOptions = createCanonicalOptions(managedProject);

  let pair: TypePair;
  if ((tsSymbol.flags & MODULE_NAMESPACE_FLAGS) !== 0) {
    pair = describeModuleNamespace(checker, tsSymbol, firstDecl, canonicalOptions, category === "type");
  } else if (category === "type") {
    pair = describeTypeCategoryExport(checker, exportName, tsSymbol, firstDecl, canonicalOptions);
  } else if (category === "value-and-type") {
    pair = combinePairs(
      describeValueType(checker, checker.getTypeOfSymbolAtLocation(tsSymbol, firstDecl), canonicalOptions),
      describeDeclaredType(checker, tsSymbol, firstDecl, canonicalOptions),
    );
  } else {
    pair = describeValueType(checker, checker.getTypeOfSymbolAtLocation(tsSymbol, firstDecl), canonicalOptions);
  }

  return {
    category,
    signature: normalizeDisplay(managedProject, pair.display),
    comparisonSignature: pair.comparison,
    comparisonIndeterminateReason: pair.indeterminateReason,
    reExportSource: resolveReExportSource(
      managedProject,
      entryPath,
      entryFile,
      exportName,
      resolvedSymbol,
    ),
  };
}
