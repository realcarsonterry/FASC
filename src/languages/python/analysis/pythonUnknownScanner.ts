import {
  collectSyntaxErrors,
  toOneBasedPosition,
  walkSyntaxTree,
} from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { UnifiedResidualUnknown, UnifiedSourcePosition } from "../../contracts/public.js";
import type { ParsedPythonFile, PythonProjectContext } from "../runtime/pythonProjectContext.js";

const REFLECTION_BUILTINS: ReadonlySet<string> = new Set(["getattr", "setattr", "delattr"]);

interface ImportlibAliases {
  readonly moduleAliases: ReadonlySet<string>;
  readonly importModuleAliases: ReadonlySet<string>;
}

function recordImportAliases(node: SyntaxNode, moduleAliases: Set<string>): void {
  for (const nameNode of node.childrenForFieldName("name")) {
    if (nameNode?.type !== "aliased_import") continue;
    const orig = nameNode.childForFieldName("name")?.text;
    const alias = nameNode.childForFieldName("alias")?.text;
    if (orig === "importlib" && alias !== undefined) moduleAliases.add(alias);
  }
}

function recordFromImportAliases(node: SyntaxNode, importModuleAliases: Set<string>): void {
  if (node.childForFieldName("module_name")?.text !== "importlib") return;
  for (const nameNode of node.childrenForFieldName("name")) {
    if (nameNode?.type === "dotted_name" && nameNode.text === "import_module") {
      importModuleAliases.add("import_module");
    } else if (nameNode?.type === "aliased_import") {
      const orig = nameNode.childForFieldName("name")?.text;
      const alias = nameNode.childForFieldName("alias")?.text;
      if (orig === "import_module" && alias !== undefined) importModuleAliases.add(alias);
    }
  }
}

function collectImportlibAliases(root: SyntaxNode): ImportlibAliases {
  const moduleAliases = new Set<string>(["importlib"]);
  const importModuleAliases = new Set<string>();
  walkSyntaxTree(root, (node) => {
    if (node.type === "import_statement") {
      recordImportAliases(node, moduleAliases);
      return false;
    }
    if (node.type === "import_from_statement") {
      recordFromImportAliases(node, importModuleAliases);
      return false;
    }
    return true;
  });
  return { moduleAliases, importModuleAliases };
}

function makeUnknown(
  file: ParsedPythonFile,
  position: UnifiedSourcePosition,
  category: UnifiedResidualUnknown["category"],
  rawCategory: string,
  severity: UnifiedResidualUnknown["severity"],
  reason: string,
  impact: string,
  suggestedAction: string,
): UnifiedResidualUnknown {
  return {
    id: `unk:${rawCategory}:${file.workspacePath}:${position.line}:${position.column}`,
    category,
    rawCategory,
    severity,
    file: file.workspacePath,
    position,
    reason,
    impact,
    suggestedAction,
  };
}

function classifyIdentifierCall(
  file: ParsedPythonFile,
  name: string,
  position: UnifiedSourcePosition,
  aliases: ImportlibAliases,
): UnifiedResidualUnknown | null {
  if (name === "exec" || name === "eval") {
    return makeUnknown(
      file,
      position,
      "dynamic_execution",
      `py_${name}`,
      "blocking",
      `Dynamic code execution via ${name}(...) cannot be statically verified.`,
      "Runtime side effects and symbol usage inside dynamic strings are invisible to static analysis.",
      "Replace dynamic execution with explicit dispatch or obtain human review before refactoring.",
    );
  }
  if (name === "__import__" || aliases.importModuleAliases.has(name)) {
    const rawCategory = name === "__import__" ? "py_dunder_import" : "py_importlib_import_module";
    return makeUnknown(
      file,
      position,
      "dynamic_import",
      rawCategory,
      "blocking",
      `Dynamic module loading via ${name}(...) bypasses the static import graph.`,
      "Consumers or cycle edges loaded dynamically may be omitted from static dependency analysis.",
      "Audit dynamic module targets manually or convert to static imports before moving symbols.",
    );
  }
  if (REFLECTION_BUILTINS.has(name)) {
    return makeUnknown(
      file,
      position,
      "metaprogramming",
      "py_dynamic_attr",
      "warning",
      `Dynamic attribute reflection via ${name}(...) obscures static symbol references.`,
      "Renaming or moving referenced attributes may break runtime lookups.",
      "Inspect attribute names passed to reflection calls and cover them with characterization tests.",
    );
  }
  return null;
}

function classifyCallUnknown(
  file: ParsedPythonFile,
  callNode: SyntaxNode,
  aliases: ImportlibAliases,
): UnifiedResidualUnknown | null {
  const fnNode = callNode.childForFieldName("function");
  if (fnNode === null) return null;
  const position = toOneBasedPosition(callNode.startPosition);

  if (fnNode.type === "identifier") {
    return classifyIdentifierCall(file, fnNode.text, position, aliases);
  }
  if (fnNode.type === "attribute") {
    const obj = fnNode.childForFieldName("object")?.text ?? "";
    const attr = fnNode.childForFieldName("attribute")?.text ?? "";
    if (aliases.moduleAliases.has(obj) && attr === "import_module") {
      return makeUnknown(
        file,
        position,
        "dynamic_import",
        "py_importlib_import_module",
        "blocking",
        `Dynamic module loading via ${obj}.import_module(...) bypasses the static import graph.`,
        "Dynamically loaded modules may create hidden runtime dependencies or cycles.",
        "Review dynamic module paths explicitly before refactoring this module.",
      );
    }
  }
  return null;
}

function scanFileAstUnknowns(file: ParsedPythonFile, out: UnifiedResidualUnknown[]): void {
  const aliases = collectImportlibAliases(file.tree.rootNode);

  for (const syntaxErr of collectSyntaxErrors(file.tree.rootNode)) {
    out.push(
      makeUnknown(
        file,
        syntaxErr.position,
        "unsupported_syntax",
        "py_syntax_error",
        "blocking",
        `Tree-sitter reported a Python syntax ${syntaxErr.kind} node near '${syntaxErr.snippet || syntaxErr.nodeType}'.`,
        "Static AST facts in this file may be incomplete due to syntax errors.",
        "Fix syntax errors before relying on refactor plans or automated edits.",
      ),
    );
  }

  walkSyntaxTree(file.tree.rootNode, (node) => {
    if (node.type === "wildcard_import") {
      out.push(
        makeUnknown(
          file,
          toOneBasedPosition(node.startPosition),
          "metaprogramming",
          "py_wildcard_import",
          "warning",
          "Wildcard import ('from ... import *') injects unknown symbols into module scope.",
          "Exact imported symbol bindings and unused-symbol safety cannot be statically guaranteed.",
          "Replace wildcard imports with explicit named imports before extracting or moving symbols.",
        ),
      );
      return false;
    }
    if (node.type === "call") {
      const found = classifyCallUnknown(file, node, aliases);
      if (found !== null) out.push(found);
    }
    return true;
  });
}

export function scanPythonProjectUnknowns(
  context: PythonProjectContext,
  unresolvedImportUnknowns: readonly UnifiedResidualUnknown[],
): readonly UnifiedResidualUnknown[] {
  const all: UnifiedResidualUnknown[] = [...unresolvedImportUnknowns];
  for (const file of context.files) {
    scanFileAstUnknowns(file, all);
  }
  return all.sort((left, right) => {
    const byFile = compareWorkspacePaths(left.file, right.file);
    if (byFile !== 0) return byFile;
    if (left.position.line !== right.position.line) return left.position.line - right.position.line;
    if (left.position.column !== right.position.column) {
      return left.position.column - right.position.column;
    }
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
}
