import crypto from "node:crypto";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  CaptureUnifiedPublicApiInput,
  LanguagePortError,
  UnifiedPublicApiExportEntry,
  UnifiedPublicApiSnapshot,
  UnifiedPublicExportCategory,
} from "../../contracts/public.js";
import { GO_LANGUAGE_ID, makeGoError } from "../runtime/goModParser.js";
import type { GoProjectContext, ParsedGoFile } from "../runtime/goProjectContext.js";

export const GO_PUBLIC_API_LIMITATION =
  "Go Public API snapshot is extracted via Tier 0 Tree-sitter AST normalization of uppercase-exported declarations; cross-module type alias resolution and build-tag conditional files are not evaluated.";

function isExportedGoIdent(name: string): boolean {
  const first = name[0];
  return first !== undefined && first >= "A" && first <= "Z";
}

function normalizeAstTokens(node: SyntaxNode | null): string {
  if (node === null) return "";
  const tokens: string[] = [];
  const collect = (current: SyntaxNode): void => {
    if (current.type === "comment") return;
    if (current.childCount === 0) {
      const text = current.text.trim();
      if (text.length > 0) tokens.push(text);
      return;
    }
    for (let i = 0; i < current.childCount; i += 1) {
      const child = current.child(i);
      if (child !== null) collect(child);
    }
  };
  collect(node);
  return tokens
    .join(" ")
    .replaceAll(/\s+([,)\]}])/g, "$1")
    .replaceAll(/([(\[{])\s+/g, "$1")
    .replaceAll(/(\w)\s+\[/g, "$1[")
    .replaceAll(/\s*\.\s*/g, ".")
    .replaceAll(/\s*\*\s*/g, "*");
}

function normalizeParameterList(paramList: SyntaxNode | null): string {
  if (paramList === null) return "()";
  const parts: string[] = [];
  for (let i = 0; i < paramList.namedChildCount; i += 1) {
    const param = paramList.namedChild(i);
    if (param === null || param.type === "comment") continue;
    if (param.type === "parameter_declaration" || param.type === "variadic_parameter_declaration") {
      const typeNode = param.childForFieldName("type");
      const prefix = param.type === "variadic_parameter_declaration" ? "..." : "";
      const typeText = typeNode !== null ? `${prefix}${normalizeAstTokens(typeNode)}` : normalizeAstTokens(param);
      let nameCount = 0;
      for (let j = 0; j < param.namedChildCount; j += 1) {
        const child = param.namedChild(j);
        if (child !== null && child.type === "identifier" && child !== typeNode) {
          nameCount += 1;
        }
      }
      const repeat = Math.max(1, nameCount);
      for (let k = 0; k < repeat; k += 1) {
        parts.push(typeText);
      }
    } else {
      parts.push(normalizeAstTokens(param));
    }
  }
  return `(${parts.join(", ")})`;
}

function normalizeReceiver(receiverList: SyntaxNode | null): {
  readonly ownerName: string;
  readonly normalizedType: string;
} {
  if (receiverList === null) return { ownerName: "", normalizedType: "" };
  for (let i = 0; i < receiverList.namedChildCount; i += 1) {
    const param = receiverList.namedChild(i);
    if (param === null || param.type !== "parameter_declaration") continue;
    const typeNode = param.childForFieldName("type");
    if (typeNode === null) continue;
    const normalizedType = normalizeAstTokens(typeNode);
    const cleaned = normalizedType.replace(/^\*/, "").replace(/\[.*\]$/, "").trim();
    return { ownerName: cleaned, normalizedType };
  }
  return { ownerName: "", normalizedType: "" };
}

function extractStructFieldSignatures(field: SyntaxNode, out: string[]): void {
  const typeNode = field.childForFieldName("type");
  const tagNode = field.childForFieldName("tag");
  const names: string[] = [];
  for (let j = 0; j < field.namedChildCount; j += 1) {
    const child = field.namedChild(j);
    if (child !== null && child.type === "field_identifier") {
      names.push(child.text);
    }
  }
  const typeStr = normalizeAstTokens(typeNode);
  const tagStr = tagNode !== null ? ` ${tagNode.text}` : "";
  if (names.length === 0) {
    const bareType = typeStr.replace(/^\*/, "").split(".").pop() ?? typeStr;
    if (isExportedGoIdent(bareType)) out.push(`${typeStr}${tagStr}`);
    return;
  }
  for (const fieldName of names) {
    if (isExportedGoIdent(fieldName)) out.push(`${fieldName} ${typeStr}${tagStr}`);
  }
}

function normalizeStructSignature(structNode: SyntaxNode): string {
  const fields: string[] = [];
  const fieldList = structNode.namedChild(0);
  if (fieldList !== null && fieldList.type === "field_declaration_list") {
    for (let i = 0; i < fieldList.namedChildCount; i += 1) {
      const field = fieldList.namedChild(i);
      if (field !== null && field.type === "field_declaration") {
        extractStructFieldSignatures(field, fields);
      }
    }
  }
  return `struct { ${fields.join("; ")} }`;
}

function normalizeInterfaceSignature(ifaceNode: SyntaxNode): string {
  const members: string[] = [];
  for (let i = 0; i < ifaceNode.namedChildCount; i += 1) {
    const child = ifaceNode.namedChild(i);
    if (child === null || child.type === "comment") continue;
    if (child.type === "method_elem") {
      const name = child.childForFieldName("name")?.text ?? "";
      const params = normalizeParameterList(child.childForFieldName("parameters"));
      const result = normalizeAstTokens(child.childForFieldName("result"));
      members.push(result.length > 0 ? `${name}${params} ${result}` : `${name}${params}`);
    } else {
      members.push(normalizeAstTokens(child));
    }
  }
  members.sort();
  return `interface { ${members.join("; ")} }`;
}

function collectExportedTypeSpecs(
  filePath: WorkspacePath,
  declNode: SyntaxNode,
  out: UnifiedPublicApiExportEntry[],
): void {
  for (let i = 0; i < declNode.namedChildCount; i += 1) {
    const spec = declNode.namedChild(i);
    if (spec === null || (spec.type !== "type_spec" && spec.type !== "type_alias")) continue;
    const name = spec.childForFieldName("name")?.text;
    if (name === undefined || !isExportedGoIdent(name)) continue;
    const typeParams = normalizeAstTokens(spec.childForFieldName("type_parameters"));
    const typeNode = spec.childForFieldName("type");
    const body =
      typeNode?.type === "struct_type"
        ? normalizeStructSignature(typeNode)
        : typeNode?.type === "interface_type"
          ? normalizeInterfaceSignature(typeNode)
          : normalizeAstTokens(typeNode);
    const assign = spec.type === "type_alias" ? "= " : "";
    out.push({
      entryFile: filePath,
      name,
      category: "type",
      signature: `type ${name}${typeParams} ${assign}${body}`.trim(),
      reExportSource: null,
    });
  }
}

function collectExportedValueSpecs(
  filePath: WorkspacePath,
  declNode: SyntaxNode,
  kind: "const" | "var",
  out: UnifiedPublicApiExportEntry[],
): void {
  const specType = kind === "const" ? "const_spec" : "var_spec";
  const category: UnifiedPublicExportCategory = kind === "const" ? "constant" : "value";
  for (let i = 0; i < declNode.namedChildCount; i += 1) {
    const spec = declNode.namedChild(i);
    if (spec === null || spec.type !== specType) continue;
    const typeText = normalizeAstTokens(spec.childForFieldName("type"));
    const valueNode = spec.childForFieldName("value");
    for (let j = 0; j < spec.namedChildCount; j += 1) {
      const child = spec.namedChild(j);
      if (child === null || child.type !== "identifier" || child === valueNode) continue;
      if (!isExportedGoIdent(child.text)) continue;
      out.push({
        entryFile: filePath,
        name: child.text,
        category,
        signature: typeText.length > 0 ? `${kind} ${child.text} ${typeText}` : `${kind} ${child.text}`,
        reExportSource: null,
      });
    }
  }
}

function extractCallableExport(
  filePath: WorkspacePath,
  child: SyntaxNode,
): UnifiedPublicApiExportEntry | null {
  if (child.type === "function_declaration") {
    const name = child.childForFieldName("name")?.text;
    if (name === undefined || !isExportedGoIdent(name)) return null;
    const tParams = normalizeAstTokens(child.childForFieldName("type_parameters"));
    const params = normalizeParameterList(child.childForFieldName("parameters"));
    const result = normalizeAstTokens(child.childForFieldName("result"));
    return {
      entryFile: filePath,
      name,
      category: "callable",
      signature: result.length > 0 ? `func ${name}${tParams}${params} ${result}` : `func ${name}${tParams}${params}`,
      reExportSource: null,
    };
  }
  if (child.type === "method_declaration") {
    const methodName = child.childForFieldName("name")?.text;
    if (methodName === undefined || !isExportedGoIdent(methodName)) return null;
    const { ownerName, normalizedType } = normalizeReceiver(child.childForFieldName("receiver"));
    if (ownerName.length > 0 && !isExportedGoIdent(ownerName)) return null;
    const params = normalizeParameterList(child.childForFieldName("parameters"));
    const result = normalizeAstTokens(child.childForFieldName("result"));
    const name = ownerName.length > 0 ? `${ownerName}.${methodName}` : methodName;
    return {
      entryFile: filePath,
      name,
      category: "callable",
      signature:
        result.length > 0
          ? `func (${normalizedType}) ${methodName}${params} ${result}`
          : `func (${normalizedType}) ${methodName}${params}`,
      reExportSource: null,
    };
  }
  return null;
}

function extractFileExports(file: ParsedGoFile): readonly UnifiedPublicApiExportEntry[] {
  const out: UnifiedPublicApiExportEntry[] = [];
  const root = file.tree.rootNode;

  for (let i = 0; i < root.namedChildCount; i += 1) {
    const child = root.namedChild(i);
    if (child === null) continue;

    const callable = extractCallableExport(file.workspacePath, child);
    if (callable !== null) {
      out.push(callable);
    } else if (child.type === "type_declaration") {
      collectExportedTypeSpecs(file.workspacePath, child, out);
    } else if (child.type === "const_declaration") {
      collectExportedValueSpecs(file.workspacePath, child, "const", out);
    } else if (child.type === "var_declaration") {
      collectExportedValueSpecs(file.workspacePath, child, "var", out);
    }
  }

  return out;
}

export function captureGoPublicApiSnapshot(
  context: GoProjectContext,
  input?: CaptureUnifiedPublicApiInput,
): Result<UnifiedPublicApiSnapshot, LanguagePortError> {
  const targetFiles: ParsedGoFile[] = [];
  if (input?.entryFiles !== undefined && input.entryFiles.length > 0) {
    for (const entry of input.entryFiles) {
      const found = context.fileByPath.get(entry);
      if (found === undefined) {
        return err(
          makeGoError(
            "FILE_NOT_IN_PROJECT",
            `Public API entry file '${entry}' was not found in Go project '${context.projectUnit.projectId}'.`,
            "PUBLIC_API_ENTRY_NOT_FOUND",
          ),
        );
      }
      targetFiles.push(found);
    }
  } else {
    for (const file of context.files) {
      if (!file.isTestFile) targetFiles.push(file);
    }
  }

  targetFiles.sort((l, r) => compareWorkspacePaths(l.workspacePath, r.workspacePath));
  const exports: UnifiedPublicApiExportEntry[] = [];
  for (const file of targetFiles) {
    exports.push(...extractFileExports(file));
  }
  exports.sort(
    (left, right) =>
      compareWorkspacePaths(left.entryFile, right.entryFile) ||
      left.name.localeCompare(right.name) ||
      left.category.localeCompare(right.category),
  );

  const options = {
    modulePath: context.config.modulePath,
    goVersion: context.config.goVersion,
  };
  const hash = crypto
    .createHash("sha256")
    .update(JSON.stringify(options), "utf8")
    .digest("hex")
    .slice(0, 16);

  return ok({
    schemaVersion: "1.0",
    languageId: GO_LANGUAGE_ID,
    entryFiles: targetFiles.map((f) => f.workspacePath),
    analyzer: { name: "tree-sitter-go", version: context.config.goVersion ?? "tier0-wasm" },
    configFingerprint: { hash, options },
    exportCount: exports.length,
    exports,
  });
}
