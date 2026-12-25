import { walkSyntaxTree } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import type { ProjectRootPath } from "../../../shared/languageId.js";
import type { GoProjectContext, ParsedGoFile } from "../runtime/goProjectContext.js";
import { isGoPredeclaredIdentifier } from "./goRenameValidation.js";

export type GoStaticType =
  | { readonly kind: "named"; readonly pkgDir: ProjectRootPath; readonly typeName: string }
  | { readonly kind: "slice"; readonly elem: GoStaticType }
  | { readonly kind: "map"; readonly key: GoStaticType; readonly value: GoStaticType }
  | { readonly kind: "builtin"; readonly name: string }
  | { readonly kind: "other_concrete"; readonly label: string }
  | { readonly kind: "unknown" };

export const UNKNOWN_GO_TYPE: GoStaticType = { kind: "unknown" };

export interface GoParsedImportSpec {
  readonly importPath: string;
  readonly alias: string | null;
  readonly localName: string | null;
  readonly isDot: boolean;
  readonly isBlank: boolean;
  readonly resolvedPackageDir: ProjectRootPath | null;
  readonly node: SyntaxNode;
}

export interface GoStructInfo {
  readonly typeName: string;
  readonly pkgDir: ProjectRootPath;
  readonly fieldTypes: ReadonlyMap<string, GoStaticType>;
  readonly embeddedTypes: readonly string[];
}

function resolveQualifiedTypeNode(
  typeNode: SyntaxNode,
  fileImports: readonly GoParsedImportSpec[],
): GoStaticType {
  const pkgAlias = typeNode.childForFieldName("package")?.text;
  const typeName = typeNode.childForFieldName("name")?.text;
  if (pkgAlias === undefined || typeName === undefined) return UNKNOWN_GO_TYPE;
  const matched = fileImports.find((imp) => imp.localName === pkgAlias);
  if (matched !== undefined && matched.resolvedPackageDir !== null) {
    return { kind: "named", pkgDir: matched.resolvedPackageDir, typeName };
  }
  return { kind: "other_concrete", label: `${pkgAlias}.${typeName}` };
}

function resolveTypeIdentifierNode(typeNode: SyntaxNode, file: ParsedGoFile): GoStaticType {
  if (isGoPredeclaredIdentifier(typeNode.text)) {
    return { kind: "builtin", name: typeNode.text };
  }
  return { kind: "named", pkgDir: file.packageDir, typeName: typeNode.text };
}

export function resolveGoTypeNode(
  typeNode: SyntaxNode | null,
  file: ParsedGoFile,
  fileImports: readonly GoParsedImportSpec[],
): GoStaticType {
  if (typeNode === null) return UNKNOWN_GO_TYPE;
  switch (typeNode.type) {
    case "pointer_type":
    case "parenthesized_type":
      return resolveGoTypeNode(typeNode.namedChild(0), file, fileImports);
    case "generic_type":
      return resolveGoTypeNode(typeNode.childForFieldName("type"), file, fileImports);
    case "type_identifier":
      return resolveTypeIdentifierNode(typeNode, file);
    case "qualified_type":
      return resolveQualifiedTypeNode(typeNode, fileImports);
    case "slice_type":
    case "array_type":
      return {
        kind: "slice",
        elem: resolveGoTypeNode(typeNode.childForFieldName("element"), file, fileImports),
      };
    case "map_type":
      return {
        kind: "map",
        key: resolveGoTypeNode(typeNode.childForFieldName("key"), file, fileImports),
        value: resolveGoTypeNode(typeNode.childForFieldName("value"), file, fileImports),
      };
    case "interface_type":
      return UNKNOWN_GO_TYPE;
    default:
      return { kind: "other_concrete", label: typeNode.type };
  }
}

function countParameterNames(paramDecl: SyntaxNode): number {
  let count = 0;
  for (let i = 0; i < paramDecl.namedChildCount; i += 1) {
    if (paramDecl.namedChild(i)?.type === "identifier") {
      count += 1;
    }
  }
  return count;
}

export function extractGoResultTypes(
  resultNode: SyntaxNode | null,
  file: ParsedGoFile,
  fileImports: readonly GoParsedImportSpec[],
): readonly GoStaticType[] {
  if (resultNode === null) return [];
  if (resultNode.type !== "parameter_list") {
    return [resolveGoTypeNode(resultNode, file, fileImports)];
  }
  const types: GoStaticType[] = [];
  for (let i = 0; i < resultNode.namedChildCount; i += 1) {
    const param = resultNode.namedChild(i);
    if (param === null || param.type !== "parameter_declaration") continue;
    const resolved = resolveGoTypeNode(param.childForFieldName("type"), file, fileImports);
    const repeat = Math.max(1, countParameterNames(param));
    for (let k = 0; k < repeat; k += 1) {
      types.push(resolved);
    }
  }
  return types;
}

function extractEmbeddedTypeName(typeNode: SyntaxNode | null): string | null {
  if (typeNode === null) return null;
  if (typeNode.type === "pointer_type") {
    return extractEmbeddedTypeName(typeNode.namedChild(0));
  }
  if (typeNode.type === "generic_type") {
    return extractEmbeddedTypeName(typeNode.childForFieldName("type"));
  }
  if (typeNode.type === "type_identifier") return typeNode.text;
  if (typeNode.type === "qualified_type") return typeNode.childForFieldName("name")?.text ?? null;
  return null;
}

function collectFieldDeclaration(
  field: SyntaxNode,
  file: ParsedGoFile,
  fileImports: readonly GoParsedImportSpec[],
  fieldTypes: Map<string, GoStaticType>,
  embeddedTypes: string[],
): void {
  const resolvedType = resolveGoTypeNode(field.childForFieldName("type"), file, fileImports);
  const fieldNames: string[] = [];
  for (let j = 0; j < field.namedChildCount; j += 1) {
    const ch = field.namedChild(j);
    if (ch !== null && ch.type === "field_identifier") {
      fieldNames.push(ch.text);
    }
  }
  if (fieldNames.length === 0) {
    const embeddedName = extractEmbeddedTypeName(field.childForFieldName("type"));
    if (embeddedName !== null) {
      embeddedTypes.push(embeddedName);
      fieldTypes.set(embeddedName, resolvedType);
    }
    return;
  }
  for (const fn of fieldNames) {
    fieldTypes.set(fn, resolvedType);
  }
}

export function extractGoStructInfo(
  typeName: string,
  structNode: SyntaxNode,
  file: ParsedGoFile,
  fileImports: readonly GoParsedImportSpec[],
): GoStructInfo {
  const fieldTypes = new Map<string, GoStaticType>();
  const embeddedTypes: string[] = [];
  const fieldList = structNode.namedChild(0);
  if (fieldList !== null && fieldList.type === "field_declaration_list") {
    for (let i = 0; i < fieldList.namedChildCount; i += 1) {
      const field = fieldList.namedChild(i);
      if (field !== null && field.type === "field_declaration") {
        collectFieldDeclaration(field, file, fileImports, fieldTypes, embeddedTypes);
      }
    }
  }
  return { typeName, pkgDir: file.packageDir, fieldTypes, embeddedTypes };
}

export function extractGoInterfaceMethodNames(ifaceNode: SyntaxNode): readonly string[] {
  const names: string[] = [];
  for (let i = 0; i < ifaceNode.namedChildCount; i += 1) {
    const child = ifaceNode.namedChild(i);
    if (child !== null && child.type === "method_elem") {
      const name = child.childForFieldName("name")?.text;
      if (name !== undefined && name.length > 0) names.push(name);
    }
  }
  return names;
}

export function classifyGoUnderlyingType(
  typeNode: SyntaxNode | null,
): "struct" | "interface" | "map" | "slice" | "other" {
  if (typeNode === null) return "other";
  if (typeNode.type === "struct_type") return "struct";
  if (typeNode.type === "interface_type") return "interface";
  if (typeNode.type === "map_type") return "map";
  if (typeNode.type === "slice_type" || typeNode.type === "array_type") return "slice";
  return "other";
}

function unquoteGoString(raw: string): string {
  if (
    raw.length >= 2 &&
    ((raw.startsWith("\"") && raw.endsWith("\"")) || (raw.startsWith("`") && raw.endsWith("`")))
  ) {
    return raw.slice(1, -1);
  }
  return raw;
}

function deriveDefaultImportLocalName(
  importPath: string,
  resolvedPkgDir: ProjectRootPath | null,
  packageNameByDir: ReadonlyMap<ProjectRootPath, string>,
): string | null {
  if (resolvedPkgDir !== null) {
    const declared = packageNameByDir.get(resolvedPkgDir);
    if (declared !== undefined && declared.length > 0) return declared;
  }
  const parts = importPath.split("/").filter((part) => part.length > 0);
  const last = parts[parts.length - 1] ?? "";
  if (last.length === 0) return null;
  if (/^v\d+$/.test(last) && parts.length >= 2) return parts[parts.length - 2] ?? last;
  return last;
}

export function extractGoImportsForFile(
  file: ParsedGoFile,
  context: GoProjectContext,
  packageNameByDir: ReadonlyMap<ProjectRootPath, string>,
): readonly GoParsedImportSpec[] {
  const imports: GoParsedImportSpec[] = [];
  walkSyntaxTree(file.tree.rootNode, (node) => {
    if (node.type !== "import_spec") return;
    const pathNode = node.childForFieldName("path");
    if (pathNode === null) return;
    const importPath = unquoteGoString(pathNode.text).trim();
    if (importPath.length === 0) return;
    const nameNode = node.childForFieldName("name");
    const isDot = nameNode !== null && nameNode.type === "dot";
    const isBlank = nameNode !== null && (nameNode.type === "blank_identifier" || nameNode.text === "_");
    const alias = nameNode !== null && !isDot && !isBlank && nameNode.text.length > 0 ? nameNode.text : null;
    const resolvedPackageDir = context.resolveInternalImportToPackageDir(importPath);
    const localName = isDot || isBlank
      ? null
      : (alias ?? deriveDefaultImportLocalName(importPath, resolvedPackageDir, packageNameByDir));
    imports.push({ importPath, alias, localName, isDot, isBlank, resolvedPackageDir, node });
  });
  return imports;
}
