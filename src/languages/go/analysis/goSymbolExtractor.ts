import { toOneBasedPosition, walkSyntaxTree } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import { compareSymbolIds, formatSymbolId } from "../../../shared/symbolId.js";
import type { SymbolKind } from "../../../shared/symbolId.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  RawSymbolReferenceLocation,
  RawSymbolSummary,
} from "../../contracts/public.js";
import type { GoProjectContext, ParsedGoFile } from "../runtime/goProjectContext.js";
import type { ParsedGoImport } from "./goImportFactExtractor.js";

export interface ExtractedGoSymbolRecord {
  readonly summary: RawSymbolSummary;
  readonly node: SyntaxNode;
  readonly shortName: string;
}

export function isGoExportedName(name: string): boolean {
  const first = name[0];
  return first !== undefined && first >= "A" && first <= "Z";
}

export function extractGoReceiverTypeName(methodNode: SyntaxNode): string | null {
  const receiver = methodNode.childForFieldName("receiver");
  if (receiver === null) return null;
  let owner: string | null = null;
  walkSyntaxTree(receiver, (child) => {
    if (owner === null && child.type === "type_identifier") {
      owner = child.text;
    }
  });
  return owner;
}

function pushRecord(
  out: ExtractedGoSymbolRecord[],
  seenCounts: Map<string, number>,
  params: {
    readonly file: WorkspacePath;
    readonly kind: SymbolKind;
    readonly name: string;
    readonly shortName: string;
    readonly ownerName?: string;
    readonly isExported: boolean;
    readonly node: SyntaxNode;
  },
): void {
  const baseKey = `${params.kind}|${params.name}`;
  const count = (seenCounts.get(baseKey) ?? 0) + 1;
  seenCounts.set(baseKey, count);
  const disambiguator = count > 1 ? `#${count}` : undefined;
  const idRes = formatSymbolId({
    file: params.file,
    kind: params.kind,
    name: params.name,
    ...(disambiguator !== undefined ? { disambiguator } : {}),
  });
  if (!idRes.ok) return;

  out.push({
    summary: {
      symbolId: idRes.value,
      name: params.name,
      ...(params.ownerName !== undefined ? { ownerName: params.ownerName } : {}),
      kind: params.kind,
      file: params.file,
      isExported: params.isExported,
      isDefaultExport: false,
      position: toOneBasedPosition(params.node.startPosition),
    },
    node: params.node,
    shortName: params.shortName,
  });
}

function collectTypeDeclSymbols(
  filePath: WorkspacePath,
  declNode: SyntaxNode,
  out: ExtractedGoSymbolRecord[],
  seenCounts: Map<string, number>,
): void {
  for (let i = 0; i < declNode.namedChildCount; i += 1) {
    const spec = declNode.namedChild(i);
    if (spec === null || (spec.type !== "type_spec" && spec.type !== "type_alias")) continue;
    const nameNode = spec.childForFieldName("name");
    if (nameNode === null || nameNode.text.length === 0) continue;
    const typeNode = spec.childForFieldName("type");
    const kind: SymbolKind =
      typeNode?.type === "struct_type"
        ? "struct"
        : typeNode?.type === "interface_type"
          ? "interface"
          : "type";
    pushRecord(out, seenCounts, {
      file: filePath,
      kind,
      name: nameNode.text,
      shortName: nameNode.text,
      isExported: isGoExportedName(nameNode.text),
      node: spec,
    });
  }
}

function collectValueDeclSymbols(
  filePath: WorkspacePath,
  declNode: SyntaxNode,
  kind: "constant" | "variable",
  out: ExtractedGoSymbolRecord[],
  seenCounts: Map<string, number>,
): void {
  const specType = kind === "constant" ? "const_spec" : "var_spec";
  for (let i = 0; i < declNode.namedChildCount; i += 1) {
    const spec = declNode.namedChild(i);
    if (spec === null || spec.type !== specType) continue;
    for (let j = 0; j < spec.namedChildCount; j += 1) {
      const child = spec.namedChild(j);
      if (child === null || child.type !== "identifier") continue;
      if (child.text === "_") continue;
      if (spec.childForFieldName("value") === child) continue;
      pushRecord(out, seenCounts, {
        file: filePath,
        kind,
        name: child.text,
        shortName: child.text,
        isExported: isGoExportedName(child.text),
        node: spec,
      });
    }
  }
}

function collectTopLevelDeclSymbol(
  filePath: WorkspacePath,
  child: SyntaxNode,
  out: ExtractedGoSymbolRecord[],
  seenCounts: Map<string, number>,
): void {
  if (child.type === "function_declaration") {
    const name = child.childForFieldName("name")?.text;
    if (name !== undefined && name.length > 0 && name !== "_") {
      pushRecord(out, seenCounts, {
        file: filePath,
        kind: "function",
        name,
        shortName: name,
        isExported: isGoExportedName(name),
        node: child,
      });
    }
    return;
  }

  if (child.type === "method_declaration") {
    const methodName = child.childForFieldName("name")?.text;
    if (methodName === undefined || methodName.length === 0) return;
    const owner = extractGoReceiverTypeName(child);
    const qualified = owner !== null ? `${owner}.${methodName}` : methodName;
    pushRecord(out, seenCounts, {
      file: filePath,
      kind: "method",
      name: qualified,
      shortName: methodName,
      ...(owner !== null ? { ownerName: owner } : {}),
      isExported: isGoExportedName(methodName),
      node: child,
    });
    return;
  }

  if (child.type === "type_declaration") {
    collectTypeDeclSymbols(filePath, child, out, seenCounts);
  } else if (child.type === "const_declaration") {
    collectValueDeclSymbols(filePath, child, "constant", out, seenCounts);
  } else if (child.type === "var_declaration") {
    collectValueDeclSymbols(filePath, child, "variable", out, seenCounts);
  }
}

export function extractGoFileSymbols(file: ParsedGoFile): readonly ExtractedGoSymbolRecord[] {
  const out: ExtractedGoSymbolRecord[] = [];
  const seenCounts = new Map<string, number>();
  const root = file.tree.rootNode;

  for (let i = 0; i < root.namedChildCount; i += 1) {
    const child = root.namedChild(i);
    if (child !== null) {
      collectTopLevelDeclSymbol(file.workspacePath, child, out, seenCounts);
    }
  }

  return out.sort((left, right) => compareSymbolIds(left.summary.symbolId, right.summary.symbolId));
}

function getLinePreview(content: string, zeroBasedRow: number): string {
  const lines = content.split(/\r?\n/);
  return (lines[zeroBasedRow] ?? "").trim().slice(0, 140);
}

function resolveImportAliasesForPackage(
  imports: readonly ParsedGoImport[],
  targetPkgDir: string,
  targetPkgName: string,
): { readonly aliases: ReadonlySet<string>; readonly hasDotImport: boolean } {
  const aliases = new Set<string>();
  let hasDotImport = false;
  for (const imp of imports) {
    if (imp.resolvedPackageDir !== targetPkgDir) continue;
    if (imp.isDot) {
      hasDotImport = true;
    } else if (!imp.isBlank) {
      aliases.add(imp.alias ?? targetPkgName);
    }
  }
  return { aliases, hasDotImport };
}

interface ReferenceMatchContext {
  readonly file: ParsedGoFile;
  readonly targetSymbol: RawSymbolSummary;
  readonly shortName: string;
  readonly isSamePackage: boolean;
  readonly aliases: ReadonlySet<string>;
  readonly hasDotImport: boolean;
}

interface MatchedRefNode {
  readonly node: SyntaxNode;
  readonly kind: RawSymbolReferenceLocation["kind"];
  readonly isDef: boolean;
}

function matchQualifiedReference(
  node: SyntaxNode,
  ctx: ReferenceMatchContext,
): MatchedRefNode | null {
  if (node.type === "selector_expression") {
    const operand = node.childForFieldName("operand")?.text;
    const field = node.childForFieldName("field");
    if (field === null || field.text !== ctx.shortName) return null;
    const matches =
      ctx.targetSymbol.kind === "method" ||
      (operand !== undefined && ctx.aliases.has(operand));
    return matches ? { node: field, kind: "value", isDef: false } : null;
  }
  if (node.type === "qualified_type") {
    const pkg = node.childForFieldName("package")?.text;
    const nameNode = node.childForFieldName("name");
    if (nameNode !== null && nameNode.text === ctx.shortName && pkg !== undefined && ctx.aliases.has(pkg)) {
      return { node: nameNode, kind: "type", isDef: false };
    }
  }
  return null;
}

function matchNodeReference(node: SyntaxNode, ctx: ReferenceMatchContext): MatchedRefNode | null {
  const qualified = matchQualifiedReference(node, ctx);
  if (qualified !== null) return qualified;
  if ((!ctx.isSamePackage && !ctx.hasDotImport) || node.text !== ctx.shortName) {
    return null;
  }
  if (node.type !== "identifier" && node.type !== "type_identifier") {
    return null;
  }
  const pos = toOneBasedPosition(node.startPosition);
  const isDef =
    ctx.file.workspacePath === ctx.targetSymbol.file &&
    pos.line === ctx.targetSymbol.position.line;
  return { node, kind: node.type === "type_identifier" ? "type" : "value", isDef };
}

function scanReferencesInFile(params: {
  readonly file: ParsedGoFile;
  readonly targetSymbol: RawSymbolSummary;
  readonly shortName: string;
  readonly isSamePackage: boolean;
  readonly aliases: ReadonlySet<string>;
  readonly hasDotImport: boolean;
  readonly includeDeclaration: boolean;
  readonly out: RawSymbolReferenceLocation[];
}): void {
  const seenPos = new Set<string>();
  walkSyntaxTree(params.file.tree.rootNode, (node) => {
    const matched = matchNodeReference(node, params);
    if (matched === null || (matched.isDef && !params.includeDeclaration)) return;
    const pos = toOneBasedPosition(matched.node.startPosition);
    const key = `${pos.line}:${pos.column}`;
    if (seenPos.has(key)) return;
    seenPos.add(key);
    params.out.push({
      file: params.file.workspacePath,
      position: pos,
      kind: matched.kind,
      isDefinition: matched.isDef,
      preview: getLinePreview(params.file.content, matched.node.startPosition.row),
    });
  });
}

export function findGoSymbolReferences(
  context: GoProjectContext,
  importsByFile: ReadonlyMap<WorkspacePath, readonly ParsedGoImport[]>,
  targetFile: ParsedGoFile,
  targetRecord: ExtractedGoSymbolRecord,
  includeDeclaration: boolean,
): readonly RawSymbolReferenceLocation[] {
  const out: RawSymbolReferenceLocation[] = [];
  for (const candidate of context.files) {
    const isSamePackage =
      candidate.packageDir === targetFile.packageDir && !candidate.isExternalTestPackage;
    const fileImports = importsByFile.get(candidate.workspacePath) ?? [];
    const { aliases, hasDotImport } = resolveImportAliasesForPackage(
      fileImports,
      targetFile.packageDir,
      targetFile.packageName,
    );
    if (!isSamePackage && aliases.size === 0 && !hasDotImport) {
      continue;
    }
    scanReferencesInFile({
      file: candidate,
      targetSymbol: targetRecord.summary,
      shortName: targetRecord.shortName,
      isSamePackage,
      aliases,
      hasDotImport,
      includeDeclaration,
      out,
    });
  }

  return out.sort(
    (left, right) =>
      compareWorkspacePaths(left.file, right.file) ||
      left.position.line - right.position.line ||
      left.position.column - right.position.column,
  );
}
