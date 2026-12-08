import { Node, ts } from "ts-morph";
import type { ExportDeclaration, SourceFile, Symbol as MorphSymbol } from "ts-morph";
import type {
  CaptureUnifiedPublicApiInput,
  LanguagePortError,
  UnifiedPublicApiExportEntry,
  UnifiedPublicApiReExportSource,
  UnifiedPublicApiSnapshot,
  UnifiedPublicExportCategory,
} from "../../contracts/public.js";
import type { LanguageId } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareWorkspacePaths, createWorkspacePath } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";

const DEFAULT_ENTRY_CANDIDATES = [
  "src/index.ts",
  "index.ts",
  "src/index.tsx",
  "index.tsx",
] as const;

const TYPE_FORMAT_FLAGS =
  ts.TypeFormatFlags.NoTruncation |
  ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope |
  ts.TypeFormatFlags.InTypeAlias;

interface ResolvedEntryFile {
  readonly workspacePath: WorkspacePath;
  readonly sourceFile: SourceFile;
}

function resolveEntryFiles(
  managedProject: ManagedTsProject,
  languageId: LanguageId,
  input: CaptureUnifiedPublicApiInput | undefined,
): Result<readonly ResolvedEntryFile[], LanguagePortError> {
  if (input?.entryFiles !== undefined) {
    if (input.entryFiles.length === 0) {
      return err({
        code: "FILE_NOT_IN_PROJECT",
        languageId,
        causeCode: "PUBLIC_API_ENTRY_NOT_FOUND",
        message: "At least one explicit Public API entry file must be specified.",
      });
    }
    const uniquePaths = [...new Set(input.entryFiles)].sort(compareWorkspacePaths);
    const resolved: ResolvedEntryFile[] = [];
    for (const entryPath of uniquePaths) {
      const sourceFile = managedProject.getSourceFile(entryPath);
      if (sourceFile === null) {
        return err({
          code: "FILE_NOT_IN_PROJECT",
          languageId,
          causeCode: "PUBLIC_API_ENTRY_NOT_FOUND",
          message: `Public API entry file '${entryPath}' was not found in the TypeScript project.`,
        });
      }
      resolved.push({ workspacePath: entryPath, sourceFile });
    }
    return ok(resolved);
  }

  const lastSlash = managedProject.tsconfigPath.lastIndexOf("/");
  const projectPrefix = lastSlash > 0 ? `${managedProject.tsconfigPath.slice(0, lastSlash)}/` : "";
  for (const candidate of DEFAULT_ENTRY_CANDIDATES) {
    const parsed = createWorkspacePath(`${projectPrefix}${candidate}`);
    if (!parsed.ok) {
      continue;
    }
    const sourceFile = managedProject.getSourceFile(parsed.value);
    if (sourceFile !== null) {
      return ok([{ workspacePath: parsed.value, sourceFile }]);
    }
  }

  return err({
    code: "FILE_NOT_IN_PROJECT",
    languageId,
    causeCode: "PUBLIC_API_ENTRY_NOT_FOUND",
    message:
      "Could not auto-discover a Public API entry file (checked src/index.ts, index.ts). Pass explicit entryFiles.",
  });
}

function isExportedAsTypeOnly(entryFile: SourceFile, exportName: string): boolean {
  for (const exportDecl of entryFile.getExportDeclarations()) {
    for (const specifier of exportDecl.getNamedExports()) {
      const exportedName = specifier.getAliasNode()?.getText() ?? specifier.getName();
      if (exportedName === exportName) {
        return exportDecl.isTypeOnly() || specifier.isTypeOnly();
      }
    }
  }
  return false;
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
  entryFile: SourceFile,
  exportName: string,
  resolvedSymbol: MorphSymbol,
): UnifiedPublicExportCategory {
  if (isExportedAsTypeOnly(entryFile, exportName)) {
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

function formatExportSignature(
  managedProject: ManagedTsProject,
  entryFile: SourceFile,
  category: UnifiedPublicExportCategory,
  resolvedSymbol: MorphSymbol,
): string {
  const checker = managedProject.getTypeChecker().compilerObject;
  const tsSymbol = resolvedSymbol.compilerSymbol;
  const firstDecl = resolvedSymbol.getDeclarations()[0]?.compilerNode ?? entryFile.compilerNode;

  let rawSignature: string;
  if (category === "type") {
    const declaredType = checker.getDeclaredTypeOfSymbol(tsSymbol);
    rawSignature = formatStructuralType(checker, declaredType, firstDecl);
  } else if (category === "value-and-type") {
    const valueType = checker.getTypeOfSymbolAtLocation(tsSymbol, firstDecl);
    const declaredType = checker.getDeclaredTypeOfSymbol(tsSymbol);
    const valueSig = checker.typeToString(valueType, undefined, TYPE_FORMAT_FLAGS);
    const typeSig = formatStructuralType(checker, declaredType, firstDecl);
    rawSignature = valueSig === typeSig ? valueSig : `${valueSig} & type(${typeSig})`;
  } else {
    const valueType = checker.getTypeOfSymbolAtLocation(tsSymbol, firstDecl);
    rawSignature = checker.typeToString(valueType, undefined, TYPE_FORMAT_FLAGS);
  }

  return managedProject.sanitizeText(rawSignature).replace(/\s+/g, " ").trim();
}

function resolveTargetSymbol(exportSymbol: MorphSymbol): MorphSymbol {
  if (!exportSymbol.isAlias()) {
    return exportSymbol;
  }
  return exportSymbol.getAliasedSymbol() ?? exportSymbol;
}

function captureEntryExports(
  managedProject: ManagedTsProject,
  entry: ResolvedEntryFile,
): readonly UnifiedPublicApiExportEntry[] {
  const exportSymbols = entry.sourceFile
    .getExportSymbols()
    .slice()
    .sort((left, right) => {
      const lName = left.getName();
      const rName = right.getName();
      return lName < rName ? -1 : lName > rName ? 1 : 0;
    });

  return exportSymbols.map((exportSymbol) => {
    const name = exportSymbol.getName();
    const resolvedSymbol = resolveTargetSymbol(exportSymbol);
    const category = classifyExportCategory(entry.sourceFile, name, resolvedSymbol);
    const signature = formatExportSignature(
      managedProject,
      entry.sourceFile,
      category,
      resolvedSymbol,
    );
    const reExportSource = resolveReExportSource(
      managedProject,
      entry.workspacePath,
      entry.sourceFile,
      name,
      resolvedSymbol,
    );

    return {
      entryFile: entry.workspacePath,
      name,
      category,
      signature,
      reExportSource,
    };
  });
}

function isNonInternalDeclaration(decl: Node): boolean {
  return !decl.getSourceFile().isFromExternalLibrary();
}

export function captureTsPublicApiSnapshot(
  managedProject: ManagedTsProject,
  languageId: LanguageId,
  input?: CaptureUnifiedPublicApiInput,
): Result<UnifiedPublicApiSnapshot, LanguagePortError> {
  const entriesResult = resolveEntryFiles(managedProject, languageId, input);
  if (!entriesResult.ok) {
    return entriesResult;
  }

  const exports: UnifiedPublicApiExportEntry[] = [];
  for (const entry of entriesResult.value) {
    if (isNonInternalDeclaration(entry.sourceFile)) {
      exports.push(...captureEntryExports(managedProject, entry));
    }
  }

  const compilerFp = managedProject.getCompilerOptionsFingerprint();
  return ok({
    schemaVersion: "1.0",
    languageId,
    entryFiles: entriesResult.value.map((entry) => entry.workspacePath),
    analyzer: {
      name: "typescript",
      version: managedProject.getTypeScriptVersion(),
    },
    configFingerprint: {
      hash: compilerFp.hash,
      options: { ...compilerFp.options },
    },
    exportCount: exports.length,
    exports,
  });
}
