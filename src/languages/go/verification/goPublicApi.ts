import crypto from "node:crypto";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { ProjectUnitId } from "../../../shared/languageId.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import { normalizeApiScopeSelection } from "../../contracts/public.js";
import type {
  ApiCoverage,
  CaptureUnifiedPublicApiInput,
  LanguagePortError,
  ResolvedApiScope,
  UnifiedPublicApiExportEntry,
  UnifiedPublicApiSnapshot,
  UnifiedPublicExportCategory,
} from "../../contracts/public.js";
import { GO_LANGUAGE_ID, makeGoError } from "../runtime/goModParser.js";
import { rejectUnsupportedGoScope, resolveGoTargetFiles } from "./goApiScope.js";
import type { GoProjectContext, ParsedGoFile } from "../runtime/goProjectContext.js";
import {
  GO_PUBLIC_API_IDENTITY_VERSION,
  computeGoScopeFingerprint,
  makeGoEntry,
} from "./goPublicApiIdentity.js";
import {
  isExportedGoIdent,
  normalizeAstTokens,
  normalizeParameterList,
  normalizeReceiver,
} from "./goSignatureNormalizer.js";

export const GO_PUBLIC_API_LIMITATION =
  "Go Public API snapshot is extracted via Tier 0 Tree-sitter AST normalization of uppercase-exported declarations keyed by package import path; build-constraint selection is evaluated statically from explicit GOOS/GOARCH/tags/platform file names, and files whose participation cannot be statically confirmed block the snapshot. Cross-module type alias resolution is not evaluated.";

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
  projectId: ProjectUnitId,
  packageIdentity: WorkspacePath,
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
    out.push(
      makeGoEntry(
        projectId,
        packageIdentity,
        name,
        name,
        "type",
        `type ${name}${typeParams} ${assign}${body}`.trim(),
      ),
    );
  }
}

function collectExportedValueSpecs(
  projectId: ProjectUnitId,
  packageIdentity: WorkspacePath,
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
      out.push(
        makeGoEntry(
          projectId,
          packageIdentity,
          child.text,
          child.text,
          category,
          typeText.length > 0 ? `${kind} ${child.text} ${typeText}` : `${kind} ${child.text}`,
        ),
      );
    }
  }
}

function extractCallableExport(
  projectId: ProjectUnitId,
  packageIdentity: WorkspacePath,
  child: SyntaxNode,
): UnifiedPublicApiExportEntry | null {
  if (child.type === "function_declaration") {
    const name = child.childForFieldName("name")?.text;
    if (name === undefined || !isExportedGoIdent(name)) return null;
    const tParams = normalizeAstTokens(child.childForFieldName("type_parameters"));
    const params = normalizeParameterList(child.childForFieldName("parameters"));
    const result = normalizeAstTokens(child.childForFieldName("result"));
    return makeGoEntry(
      projectId,
      packageIdentity,
      name,
      name,
      "callable",
      result.length > 0 ? `func ${name}${tParams}${params} ${result}` : `func ${name}${tParams}${params}`,
    );
  }
  if (child.type === "method_declaration") {
    const methodName = child.childForFieldName("name")?.text;
    if (methodName === undefined || !isExportedGoIdent(methodName)) return null;
    const { ownerName, normalizedType } = normalizeReceiver(child.childForFieldName("receiver"));
    if (ownerName.length > 0 && !isExportedGoIdent(ownerName)) return null;
    const params = normalizeParameterList(child.childForFieldName("parameters"));
    const result = normalizeAstTokens(child.childForFieldName("result"));
    const name = ownerName.length > 0 ? `${ownerName}.${methodName}` : methodName;
    const qualifiedName = ownerName.length > 0 ? `(${normalizedType}).${methodName}` : methodName;
    return makeGoEntry(
      projectId,
      packageIdentity,
      name,
      qualifiedName,
      "callable",
      result.length > 0
        ? `func (${normalizedType}) ${methodName}${params} ${result}`
        : `func (${normalizedType}) ${methodName}${params}`,
    );
  }
  return null;
}

function extractFileExports(
  projectId: ProjectUnitId,
  file: ParsedGoFile,
  packageIdentity: WorkspacePath,
): readonly UnifiedPublicApiExportEntry[] {
  const out: UnifiedPublicApiExportEntry[] = [];
  const root = file.tree.rootNode;

  for (let i = 0; i < root.namedChildCount; i += 1) {
    const child = root.namedChild(i);
    if (child === null) continue;

    const callable = extractCallableExport(projectId, packageIdentity, child);
    if (callable !== null) {
      out.push(callable);
    } else if (child.type === "type_declaration") {
      collectExportedTypeSpecs(projectId, packageIdentity, child, out);
    } else if (child.type === "const_declaration") {
      collectExportedValueSpecs(projectId, packageIdentity, child, "const", out);
    } else if (child.type === "var_declaration") {
      collectExportedValueSpecs(projectId, packageIdentity, child, "var", out);
    }
  }

  return out;
}

function collectPackageExports(
  context: GoProjectContext,
  targetFiles: readonly ParsedGoFile[],
  projectId: ProjectUnitId,
): Result<readonly UnifiedPublicApiExportEntry[], LanguagePortError> {
  const exports: UnifiedPublicApiExportEntry[] = [];
  for (const file of targetFiles) {
    const packageIdentity = context.packageIdentityByDir.get(file.packageDir);
    if (packageIdentity === undefined) {
      return err(
        makeGoError(
          "ANALYSIS_FAILED",
          `Go package identity for directory '${file.packageDir}' is unavailable.`,
        ),
      );
    }
    exports.push(...extractFileExports(projectId, file, packageIdentity));
  }
  exports.sort(
    (left, right) =>
      compareWorkspacePaths(left.entryFile, right.entryFile) ||
      left.name.localeCompare(right.name) ||
      left.category.localeCompare(right.category),
  );
  return ok(exports);
}

export function captureGoPublicApiSnapshot(
  context: GoProjectContext,
  input?: CaptureUnifiedPublicApiInput,
): Result<UnifiedPublicApiSnapshot, LanguagePortError> {
  if (context.buildSelection.unresolvedConditions.length > 0) {
    return err(
      makeGoError(
        "ANALYSIS_FAILED",
        `Go build participation cannot be statically confirmed for ${context.buildSelection.unresolvedPaths.length} file(s) in '${context.projectUnit.projectId}'; Public API evidence is unavailable so write operations stay blocked.`,
        "BUILD_CONTEXT_UNRESOLVED",
      ),
    );
  }

  const selection = normalizeApiScopeSelection(input, GO_LANGUAGE_ID);
  if (!selection.ok) return selection;
  const scopeRejection = rejectUnsupportedGoScope(selection.value);
  if (scopeRejection !== null) return err(scopeRejection);

  const targetFilesRes = resolveGoTargetFiles(context, selection.value);
  if (!targetFilesRes.ok) return targetFilesRes;
  const targetFiles = [...targetFilesRes.value];
  targetFiles.sort((l, r) => compareWorkspacePaths(l.workspacePath, r.workspacePath));

  const exportsRes = collectPackageExports(context, targetFiles, context.projectUnit.projectId);
  if (!exportsRes.ok) return exportsRes;
  const exports = exportsRes.value;

  const options = {
    modulePath: context.config.modulePath,
    goVersion: context.config.goVersion,
    buildSelection: context.buildSelection.fingerprint,
  };
  const hash = crypto
    .createHash("sha256")
    .update(JSON.stringify(options), "utf8")
    .digest("hex")
    .slice(0, 16);
  const scopeFingerprint = computeGoScopeFingerprint(
    context.config.modulePath,
    context.buildSelection.fingerprint,
  );

  const entryFiles = targetFiles.map((f) => f.workspacePath);
  const scope: ResolvedApiScope =
    selection.value.kind === "frozen"
      ? selection.value.scope
      : {
          projectId: context.projectUnit.projectId,
          mode: selection.value.request.mode,
          logicalEntries: [...new Set(exports.map((entry) => entry.identity.scopeId))].sort(),
          entryFiles,
          buildConditionFingerprint: context.buildSelection.fingerprint,
        };
  const coverage: ApiCoverage = { protectedCount: exports.length, limitations: [] };

  return ok({
    schemaVersion: "3.0",
    identityVersion: GO_PUBLIC_API_IDENTITY_VERSION,
    scopeFingerprint,
    languageId: GO_LANGUAGE_ID,
    entryFiles,
    scope,
    coverage,
    analyzer: { name: "tree-sitter-go", version: context.config.goVersion ?? "tier0-wasm" },
    configFingerprint: { hash, options },
    exportCount: exports.length,
    exports,
  });
}
