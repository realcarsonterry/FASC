import { toOneBasedPosition, walkSyntaxTree } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import type { ProjectRootPath } from "../../../shared/languageId.js";
import { compareSymbolIds, formatSymbolId } from "../../../shared/symbolId.js";
import type { SymbolId, SymbolKind } from "../../../shared/symbolId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { GoProjectContext, ParsedGoFile } from "../runtime/goProjectContext.js";
import { isGoExportedIdentifier } from "./goRenameValidation.js";
import {
  classifyGoUnderlyingType,
  extractGoImportsForFile,
  extractGoInterfaceMethodNames,
  extractGoResultTypes,
  extractGoStructInfo,
  resolveGoTypeNode,
} from "./goTypeResolver.js";
import type { GoParsedImportSpec, GoStaticType, GoStructInfo } from "./goTypeResolver.js";

export type { GoParsedImportSpec, GoStaticType, GoStructInfo };
export { UNKNOWN_GO_TYPE, resolveGoTypeNode } from "./goTypeResolver.js";

export interface GoTopLevelDecl {
  readonly symbolId: SymbolId;
  readonly kind: SymbolKind;
  readonly qualifiedName: string;
  readonly shortName: string;
  readonly ownerName?: string;
  readonly isExported: boolean;
  readonly isDuplicate: boolean;
  readonly file: WorkspacePath;
  readonly position: { readonly line: number; readonly column: number };
  readonly declNode: SyntaxNode;
  readonly nameNode: SyntaxNode;
}

export interface GoPackageScopeIndex {
  readonly packageKey: string;
  readonly packageDir: ProjectRootPath;
  readonly packageName: string;
  readonly files: readonly ParsedGoFile[];
  readonly topLevelDeclsByName: ReadonlyMap<string, readonly GoTopLevelDecl[]>;
  readonly methodsByOwner: ReadonlyMap<string, ReadonlyMap<string, readonly GoTopLevelDecl[]>>;
  readonly structsByName: ReadonlyMap<string, GoStructInfo>;
  readonly interfaceMethods: ReadonlyMap<string, readonly string[]>;
  readonly funcReturnTypes: ReadonlyMap<string, readonly GoStaticType[]>;
  readonly methodReturnTypes: ReadonlyMap<string, readonly GoStaticType[]>;
  readonly varTypes: ReadonlyMap<string, GoStaticType>;
  readonly typeUnderlyingKind: ReadonlyMap<string, "struct" | "interface" | "map" | "slice" | "other">;
}

export interface GoModuleIndex {
  readonly declsByFile: ReadonlyMap<WorkspacePath, readonly GoTopLevelDecl[]>;
  readonly importsByFile: ReadonlyMap<WorkspacePath, readonly GoParsedImportSpec[]>;
  readonly packageByKey: ReadonlyMap<string, GoPackageScopeIndex>;
  readonly packageNameByDir: ReadonlyMap<ProjectRootPath, string>;
}

export function getGoPackageKey(file: ParsedGoFile): string {
  return `${file.packageDir}::${file.packageName}`;
}

export function extractGoReceiverTypeName(methodNode: SyntaxNode): string | null {
  const receiver = methodNode.childForFieldName("receiver");
  if (receiver === null) return null;
  let owner: string | null = null;
  walkSyntaxTree(receiver, (child) => {
    if (owner === null && child.type === "type_identifier") owner = child.text;
  });
  return owner;
}

function pushDecl(
  out: GoTopLevelDecl[],
  seenCounts: Map<string, number>,
  params: {
    readonly file: WorkspacePath;
    readonly kind: SymbolKind;
    readonly qualifiedName: string;
    readonly shortName: string;
    readonly ownerName?: string;
    readonly declNode: SyntaxNode;
    readonly nameNode: SyntaxNode;
  },
): void {
  const baseKey = `${params.kind}|${params.qualifiedName}`;
  const count = (seenCounts.get(baseKey) ?? 0) + 1;
  seenCounts.set(baseKey, count);
  const disambiguator = count > 1 ? `#${String(count)}` : undefined;
  const idRes = formatSymbolId({
    file: params.file,
    kind: params.kind,
    name: params.qualifiedName,
    ...(disambiguator !== undefined ? { disambiguator } : {}),
  });
  if (!idRes.ok) return;

  out.push({
    symbolId: idRes.value,
    kind: params.kind,
    qualifiedName: params.qualifiedName,
    shortName: params.shortName,
    ...(params.ownerName !== undefined ? { ownerName: params.ownerName } : {}),
    isExported: isGoExportedIdentifier(params.shortName),
    isDuplicate: count > 1,
    file: params.file,
    position: toOneBasedPosition(params.declNode.startPosition),
    declNode: params.declNode,
    nameNode: params.nameNode,
  });
}

function collectSpecChildren(declNode: SyntaxNode, specTypes: readonly string[]): SyntaxNode[] {
  const specs: SyntaxNode[] = [];
  for (let i = 0; i < declNode.namedChildCount; i += 1) {
    const child = declNode.namedChild(i);
    if (child === null) continue;
    if (specTypes.includes(child.type)) {
      specs.push(child);
    } else if (child.type.endsWith("_spec_list")) {
      for (let j = 0; j < child.namedChildCount; j += 1) {
        const inner = child.namedChild(j);
        if (inner !== null && specTypes.includes(inner.type)) specs.push(inner);
      }
    }
  }
  return specs;
}

function collectValueDecls(
  file: WorkspacePath,
  declNode: SyntaxNode,
  kind: "constant" | "variable",
  out: GoTopLevelDecl[],
  seenCounts: Map<string, number>,
): void {
  const specType = kind === "constant" ? "const_spec" : "var_spec";
  for (const spec of collectSpecChildren(declNode, [specType])) {
    const valueNode = spec.childForFieldName("value");
    for (let j = 0; j < spec.namedChildCount; j += 1) {
      const child = spec.namedChild(j);
      if (child === null || child.type !== "identifier") continue;
      if (child === valueNode || child.text === "_") continue;
      pushDecl(out, seenCounts, {
        file,
        kind,
        qualifiedName: child.text,
        shortName: child.text,
        declNode: spec,
        nameNode: child,
      });
    }
  }
}

function collectTypeDecls(
  file: WorkspacePath,
  declNode: SyntaxNode,
  out: GoTopLevelDecl[],
  seenCounts: Map<string, number>,
): void {
  for (const spec of collectSpecChildren(declNode, ["type_spec", "type_alias"])) {
    const nameNode = spec.childForFieldName("name");
    if (nameNode === null || nameNode.text.length === 0) continue;
    const typeNode = spec.childForFieldName("type");
    const kind: SymbolKind =
      typeNode?.type === "struct_type"
        ? "struct"
        : typeNode?.type === "interface_type"
          ? "interface"
          : "type";
    pushDecl(out, seenCounts, {
      file,
      kind,
      qualifiedName: nameNode.text,
      shortName: nameNode.text,
      declNode: spec,
      nameNode,
    });
  }
}

function collectTopLevelNode(
  file: WorkspacePath,
  child: SyntaxNode,
  out: GoTopLevelDecl[],
  seenCounts: Map<string, number>,
): void {
  if (child.type === "function_declaration") {
    const nameNode = child.childForFieldName("name");
    if (nameNode !== null && nameNode.text.length > 0 && nameNode.text !== "_") {
      pushDecl(out, seenCounts, {
        file,
        kind: "function",
        qualifiedName: nameNode.text,
        shortName: nameNode.text,
        declNode: child,
        nameNode,
      });
    }
    return;
  }
  if (child.type === "method_declaration") {
    const nameNode = child.childForFieldName("name");
    if (nameNode === null || nameNode.text.length === 0) return;
    const owner = extractGoReceiverTypeName(child);
    pushDecl(out, seenCounts, {
      file,
      kind: "method",
      qualifiedName: owner !== null ? `${owner}.${nameNode.text}` : nameNode.text,
      shortName: nameNode.text,
      ...(owner !== null ? { ownerName: owner } : {}),
      declNode: child,
      nameNode,
    });
    return;
  }
  if (child.type === "type_declaration") collectTypeDecls(file, child, out, seenCounts);
  else if (child.type === "const_declaration") collectValueDecls(file, child, "constant", out, seenCounts);
  else if (child.type === "var_declaration") collectValueDecls(file, child, "variable", out, seenCounts);
}

export function extractGoTopLevelDecls(file: ParsedGoFile): readonly GoTopLevelDecl[] {
  const out: GoTopLevelDecl[] = [];
  const seenCounts = new Map<string, number>();
  const root = file.tree.rootNode;
  for (let i = 0; i < root.namedChildCount; i += 1) {
    const child = root.namedChild(i);
    if (child !== null) collectTopLevelNode(file.workspacePath, child, out, seenCounts);
  }
  return out.sort((left, right) => compareSymbolIds(left.symbolId, right.symbolId));
}

function buildPackageNameMap(context: GoProjectContext): ReadonlyMap<ProjectRootPath, string> {
  const map = new Map<ProjectRootPath, string>();
  for (const file of context.files) {
    if (!file.isExternalTestPackage && !map.has(file.packageDir)) {
      map.set(file.packageDir, file.packageName);
    }
  }
  return map;
}

interface MutablePackageBuilders {
  readonly topLevelDeclsByName: Map<string, GoTopLevelDecl[]>;
  readonly methodsByOwner: Map<string, Map<string, GoTopLevelDecl[]>>;
  readonly structsByName: Map<string, GoStructInfo>;
  readonly interfaceMethods: Map<string, readonly string[]>;
  readonly funcReturnTypes: Map<string, readonly GoStaticType[]>;
  readonly methodReturnTypes: Map<string, readonly GoStaticType[]>;
  readonly varTypes: Map<string, GoStaticType>;
  readonly typeUnderlyingKind: Map<string, "struct" | "interface" | "map" | "slice" | "other">;
}

function recordMethodDecl(
  decl: GoTopLevelDecl,
  file: ParsedGoFile,
  fileImports: readonly GoParsedImportSpec[],
  builders: MutablePackageBuilders,
): void {
  const owner = decl.ownerName ?? "";
  const ownerMap = builders.methodsByOwner.get(owner) ?? new Map<string, GoTopLevelDecl[]>();
  const list = ownerMap.get(decl.shortName) ?? [];
  list.push(decl);
  ownerMap.set(decl.shortName, list);
  builders.methodsByOwner.set(owner, ownerMap);
  builders.methodReturnTypes.set(
    `${owner}.${decl.shortName}`,
    extractGoResultTypes(decl.declNode.childForFieldName("result"), file, fileImports),
  );
}

function recordTypeDecl(
  decl: GoTopLevelDecl,
  file: ParsedGoFile,
  fileImports: readonly GoParsedImportSpec[],
  builders: MutablePackageBuilders,
): void {
  const typeNode = decl.declNode.childForFieldName("type");
  builders.typeUnderlyingKind.set(decl.shortName, classifyGoUnderlyingType(typeNode));
  if (typeNode?.type === "struct_type") {
    builders.structsByName.set(
      decl.shortName,
      extractGoStructInfo(decl.shortName, typeNode, file, fileImports),
    );
  } else if (typeNode?.type === "interface_type") {
    builders.interfaceMethods.set(decl.shortName, extractGoInterfaceMethodNames(typeNode));
  }
}

function recordDeclIntoPackage(
  decl: GoTopLevelDecl,
  file: ParsedGoFile,
  fileImports: readonly GoParsedImportSpec[],
  builders: MutablePackageBuilders,
): void {
  if (decl.kind === "method") {
    recordMethodDecl(decl, file, fileImports, builders);
    return;
  }

  const list = builders.topLevelDeclsByName.get(decl.shortName) ?? [];
  list.push(decl);
  builders.topLevelDeclsByName.set(decl.shortName, list);

  if (decl.kind === "function") {
    builders.funcReturnTypes.set(
      decl.shortName,
      extractGoResultTypes(decl.declNode.childForFieldName("result"), file, fileImports),
    );
  } else if (decl.kind === "struct" || decl.kind === "interface" || decl.kind === "type") {
    recordTypeDecl(decl, file, fileImports, builders);
  } else if (decl.kind === "variable") {
    const typeNode = decl.declNode.childForFieldName("type");
    if (typeNode !== null) {
      builders.varTypes.set(decl.shortName, resolveGoTypeNode(typeNode, file, fileImports));
    }
  }
}

function indexSinglePackage(
  packageKey: string,
  pkgFiles: readonly ParsedGoFile[],
  declsByFile: ReadonlyMap<WorkspacePath, readonly GoTopLevelDecl[]>,
  importsByFile: ReadonlyMap<WorkspacePath, readonly GoParsedImportSpec[]>,
): GoPackageScopeIndex {
  const first = pkgFiles[0]!;
  const builders: MutablePackageBuilders = {
    topLevelDeclsByName: new Map(),
    methodsByOwner: new Map(),
    structsByName: new Map(),
    interfaceMethods: new Map(),
    funcReturnTypes: new Map(),
    methodReturnTypes: new Map(),
    varTypes: new Map(),
    typeUnderlyingKind: new Map(),
  };

  for (const file of pkgFiles) {
    const decls = declsByFile.get(file.workspacePath) ?? [];
    const fileImports = importsByFile.get(file.workspacePath) ?? [];
    for (const decl of decls) {
      recordDeclIntoPackage(decl, file, fileImports, builders);
    }
  }

  return {
    packageKey,
    packageDir: first.packageDir,
    packageName: first.packageName,
    files: pkgFiles,
    ...builders,
  };
}

export function buildGoModuleIndex(context: GoProjectContext): GoModuleIndex {
  const packageNameByDir = buildPackageNameMap(context);
  const declsByFile = new Map<WorkspacePath, readonly GoTopLevelDecl[]>();
  const importsByFile = new Map<WorkspacePath, readonly GoParsedImportSpec[]>();
  const filesByPkgKey = new Map<string, ParsedGoFile[]>();

  for (const file of context.files) {
    declsByFile.set(file.workspacePath, extractGoTopLevelDecls(file));
    importsByFile.set(file.workspacePath, extractGoImportsForFile(file, context, packageNameByDir));
    const key = getGoPackageKey(file);
    const list = filesByPkgKey.get(key) ?? [];
    list.push(file);
    filesByPkgKey.set(key, list);
  }

  const packageByKey = new Map<string, GoPackageScopeIndex>();
  for (const [key, pkgFiles] of filesByPkgKey) {
    packageByKey.set(key, indexSinglePackage(key, pkgFiles, declsByFile, importsByFile));
  }

  return { declsByFile, importsByFile, packageByKey, packageNameByDir };
}
