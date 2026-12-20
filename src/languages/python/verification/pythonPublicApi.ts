import { createHash } from "node:crypto";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import type { ProjectUnitId } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import { normalizeApiScopeSelection } from "../../contracts/public.js";
import type {
  ApiCoverage,
  CaptureUnifiedPublicApiInput,
  LanguagePortError,
  ResolvedApiScope,
  UnifiedPublicApiExportEntry,
  UnifiedPublicApiReExportSource,
  UnifiedPublicApiSnapshot,
  UnifiedPublicExportCategory,
} from "../../contracts/public.js";
import { PYTHON_LANGUAGE_ID } from "../runtime/pythonConfigParser.js";
import { rejectUnsupportedPythonScope, resolvePythonEntryFiles } from "./pythonApiScope.js";
import {
  buildPythonModuleIndex,
  resolvePythonModuleOrParent,
  resolveRelativePythonModule,
} from "../runtime/pythonModuleResolver.js";
import type { PythonModuleIndex } from "../runtime/pythonModuleResolver.js";
import type { ParsedPythonFile, PythonProjectContext } from "../runtime/pythonProjectContext.js";
import {
  PYTHON_PUBLIC_API_IDENTITY_VERSION,
  computePythonScopeFingerprint,
  makePythonEntry,
  resolvePythonEntryScopeId,
} from "./pythonPublicApiIdentity.js";
import {
  formatPythonClassSignature,
  formatPythonFunctionSignature,
  normalizePythonAstExpr,
  unwrapDecoratedNode,
} from "./pythonSignatureNormalizer.js";

export const PYTHON_PUBLIC_API_LIMITATION =
  "Python Public API snapshot is based on static Tree-sitter AST signatures (__all__ or top-level non-_ exports) and does not resolve runtime dynamic assignments or type-alias reduction.";

const UPPERCASE_CONSTANT_PATTERN = /^[A-Z][A-Z0-9_]*$/;
const MAX_REEXPORT_HOPS = 4;

interface LocalExportDef {
  readonly category: UnifiedPublicExportCategory;
  readonly signature: string;
}

interface ReExportBinding {
  readonly fromFile: WorkspacePath | null;
  readonly externalSpecifier: string | null;
  readonly originalName: string;
}

function extractStaticDunderAll(root: SyntaxNode): readonly string[] | null {
  for (const child of root.namedChildren) {
    if (child?.type !== "expression_statement") continue;
    const assign = child.firstNamedChild;
    if (assign?.type !== "assignment") continue;
    if (assign.childForFieldName("left")?.text !== "__all__") continue;
    const right = assign.childForFieldName("right");
    if (right === null || (right.type !== "list" && right.type !== "tuple")) return null;

    const names: string[] = [];
    for (const item of right.namedChildren) {
      if (item?.type === "string") {
        const stripped = item.text.replace(/^[rRuUbBfF]*(['"]{1,3})|(['"]{1,3})$/g, "");
        if (stripped.length > 0) names.push(stripped);
      }
    }
    return [...new Set(names)].sort();
  }
  return null;
}

function extractAssignmentDef(stmtNode: SyntaxNode): { readonly name: string; readonly def: LocalExportDef } | null {
  const assign = stmtNode.firstNamedChild;
  if (assign?.type !== "assignment") return null;
  const left = assign.childForFieldName("left");
  if (left?.type !== "identifier" || left.text === "__all__") return null;
  const category: UnifiedPublicExportCategory = UPPERCASE_CONSTANT_PATTERN.test(left.text)
    ? "constant"
    : "value";
  const typeAnn = normalizePythonAstExpr(assign.childForFieldName("type"));
  const sigPrefix = category === "constant" ? "const" : "var";
  return {
    name: left.text,
    def: { category, signature: typeAnn.length > 0 ? `${sigPrefix}:${typeAnn}` : sigPrefix },
  };
}

function collectLocalDefinitions(file: ParsedPythonFile): ReadonlyMap<string, LocalExportDef> {
  const defs = new Map<string, LocalExportDef>();
  for (const rawChild of file.tree.rootNode.namedChildren) {
    if (rawChild === null) continue;
    const node = unwrapDecoratedNode(rawChild);
    if (node.type === "function_definition") {
      const name = node.childForFieldName("name")?.text;
      if (name !== undefined) {
        defs.set(name, { category: "callable", signature: formatPythonFunctionSignature(node) });
      }
    } else if (node.type === "class_definition") {
      const name = node.childForFieldName("name")?.text;
      if (name !== undefined) {
        defs.set(name, { category: "value-and-type", signature: formatPythonClassSignature(node) });
      }
    } else if (node.type === "expression_statement") {
      const assigned = extractAssignmentDef(node);
      if (assigned !== null) defs.set(assigned.name, assigned.def);
    }
  }
  return defs;
}

function parseImportFromTarget(
  file: ParsedPythonFile,
  stmt: SyntaxNode,
  moduleIndex: PythonModuleIndex,
): { readonly targetFile: WorkspacePath | null; readonly externalSpecifier: string | null } {
  const moduleNameNode = stmt.childForFieldName("module_name");
  if (moduleNameNode === null) {
    return { targetFile: null, externalSpecifier: null };
  }
  if (moduleNameNode.type === "relative_import") {
    const prefixNode = moduleNameNode.namedChildren.find((c) => c?.type === "import_prefix");
    const tailNode = moduleNameNode.namedChildren.find((c) => c?.type === "dotted_name");
    const dots = prefixNode?.text.length ?? 1;
    const tail = tailNode?.text ?? "";
    const resolvedDotted = resolveRelativePythonModule(file.workspacePath, moduleIndex, dots, tail);
    const targetFile =
      resolvedDotted !== null ? resolvePythonModuleOrParent(resolvedDotted, moduleIndex) : null;
    return { targetFile, externalSpecifier: targetFile === null ? moduleNameNode.text : null };
  }
  const dotted = moduleNameNode.text;
  const targetFile = resolvePythonModuleOrParent(dotted, moduleIndex);
  return { targetFile, externalSpecifier: targetFile === null ? dotted : null };
}

function collectFromImportBindings(
  file: ParsedPythonFile,
  moduleIndex: PythonModuleIndex,
): ReadonlyMap<string, ReExportBinding> {
  const bindings = new Map<string, ReExportBinding>();
  for (const stmt of file.tree.rootNode.namedChildren) {
    if (stmt?.type !== "import_from_statement") continue;
    const { targetFile, externalSpecifier } = parseImportFromTarget(file, stmt, moduleIndex);
    for (const nameNode of stmt.childrenForFieldName("name")) {
      if (nameNode === null) continue;
      if (nameNode.type === "aliased_import") {
        const orig = nameNode.childForFieldName("name")?.text;
        const alias = nameNode.childForFieldName("alias")?.text;
        if (orig !== undefined && alias !== undefined) {
          bindings.set(alias, { fromFile: targetFile, externalSpecifier, originalName: orig });
        }
      } else if (nameNode.type === "dotted_name" || nameNode.type === "identifier") {
        const name = nameNode.text;
        bindings.set(name, { fromFile: targetFile, externalSpecifier, originalName: name });
      }
    }
  }
  return bindings;
}

function resolveReExportedDefinition(
  context: PythonProjectContext,
  moduleIndex: PythonModuleIndex,
  binding: ReExportBinding,
  hopCount: number,
): LocalExportDef | null {
  if (hopCount > MAX_REEXPORT_HOPS || binding.fromFile === null) return null;
  const targetFile = context.filesByPath.get(binding.fromFile);
  if (targetFile === undefined) return null;

  const direct = collectLocalDefinitions(targetFile).get(binding.originalName);
  if (direct !== undefined) return direct;

  const nested = collectFromImportBindings(targetFile, moduleIndex).get(binding.originalName);
  return nested !== undefined
    ? resolveReExportedDefinition(context, moduleIndex, nested, hopCount + 1)
    : null;
}

function resolveReExportEntry(
  context: PythonProjectContext,
  moduleIndex: PythonModuleIndex,
  projectId: ProjectUnitId,
  scopeId: string,
  entryFile: WorkspacePath,
  name: string,
  binding: ReExportBinding,
): UnifiedPublicApiExportEntry | null {
  const reExportSource: UnifiedPublicApiReExportSource = {
    fromFile: binding.fromFile,
    externalSpecifier: binding.externalSpecifier,
    originalName: binding.originalName,
  };
  if (binding.fromFile !== null) {
    const targetDef = resolveReExportedDefinition(context, moduleIndex, binding, 1);
    if (targetDef === null) return null;
    return makePythonEntry(
      projectId,
      scopeId,
      entryFile,
      name,
      targetDef.category,
      targetDef.signature,
      reExportSource,
    );
  }
  return makePythonEntry(
    projectId,
    scopeId,
    entryFile,
    name,
    "value",
    "external-reexport",
    reExportSource,
  );
}

function captureEntryExports(
  context: PythonProjectContext,
  moduleIndex: PythonModuleIndex,
  projectId: ProjectUnitId,
  scopeId: string,
  entry: ParsedPythonFile,
): readonly UnifiedPublicApiExportEntry[] {
  const dunderAll = extractStaticDunderAll(entry.tree.rootNode);
  const localDefs = collectLocalDefinitions(entry);
  const bindings = collectFromImportBindings(entry, moduleIndex);
  const exportNames =
    dunderAll !== null
      ? dunderAll
      : [...localDefs.keys()].filter((name) => !name.startsWith("_")).sort();

  const entries: UnifiedPublicApiExportEntry[] = [];
  for (const name of exportNames) {
    const local = localDefs.get(name);
    if (local !== undefined) {
      entries.push(
        makePythonEntry(
          projectId,
          scopeId,
          entry.workspacePath,
          name,
          local.category,
          local.signature,
          null,
        ),
      );
      continue;
    }
    const binding = bindings.get(name);
    if (binding !== undefined) {
      const resolved = resolveReExportEntry(
        context,
        moduleIndex,
        projectId,
        scopeId,
        entry.workspacePath,
        name,
        binding,
      );
      if (resolved !== null) entries.push(resolved);
    }
  }
  return entries;
}

export function capturePythonPublicApiSnapshot(
  context: PythonProjectContext,
  input?: CaptureUnifiedPublicApiInput,
): Result<UnifiedPublicApiSnapshot, LanguagePortError> {
  const selection = normalizeApiScopeSelection(input, PYTHON_LANGUAGE_ID);
  if (!selection.ok) return selection;
  const scopeRejection = rejectUnsupportedPythonScope(selection.value);
  if (scopeRejection !== null) return err(scopeRejection);

  const entriesResult = resolvePythonEntryFiles(context, selection.value);
  if (!entriesResult.ok) return entriesResult;

  const moduleIndex = buildPythonModuleIndex(context);
  const projectId = context.projectUnit.projectId;
  const exports: UnifiedPublicApiExportEntry[] = [];
  const scopeIds: string[] = [];
  for (const entry of entriesResult.value) {
    const scopeId = resolvePythonEntryScopeId(entry, moduleIndex);
    scopeIds.push(scopeId);
    exports.push(...captureEntryExports(context, moduleIndex, projectId, scopeId, entry));
  }

  const configOptions = {
    layout: context.config.layout,
    sourceRoots: [...context.config.sourceRoots],
    manifestPath: context.config.manifestPath,
  };
  const hash = createHash("sha256").update(JSON.stringify(configOptions)).digest("hex").slice(0, 16);
  const scopeFingerprint = computePythonScopeFingerprint(scopeIds);

  const entryFiles = entriesResult.value.map((entry) => entry.workspacePath);
  const scope: ResolvedApiScope =
    selection.value.kind === "frozen"
      ? selection.value.scope
      : {
          projectId,
          mode: selection.value.request.mode,
          logicalEntries: [...new Set(scopeIds)].sort(),
          entryFiles,
          buildConditionFingerprint: "python-static",
        };
  const coverage: ApiCoverage = { protectedCount: exports.length, limitations: [] };

  return ok({
    schemaVersion: "3.0",
    identityVersion: PYTHON_PUBLIC_API_IDENTITY_VERSION,
    scopeFingerprint,
    languageId: PYTHON_LANGUAGE_ID,
    entryFiles,
    scope,
    coverage,
    analyzer: { name: "python-tree-sitter", version: "1.0.0" },
    configFingerprint: { hash, options: configOptions },
    exportCount: exports.length,
    exports,
  });
}
