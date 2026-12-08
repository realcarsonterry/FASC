import crypto from "node:crypto";
import {
  collectSyntaxErrors,
  toOneBasedPosition,
  walkSyntaxTree,
} from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  UnifiedResidualUnknown,
  UnifiedSourcePosition,
  UnifiedUnknownCategory,
  UnifiedUnknownSeverity,
} from "../../contracts/public.js";
import type { ParsedGoFile } from "../runtime/goProjectContext.js";
import type { ParsedGoImport } from "./goImportFactExtractor.js";

function makeGoUnknownId(
  file: WorkspacePath,
  rawCategory: string,
  line: number,
  column: number,
): string {
  const digest = crypto
    .createHash("sha256")
    .update(`${file}|${rawCategory}|${line}|${column}`)
    .digest("hex")
    .slice(0, 10);
  return `unk:go:${rawCategory}:${digest}`;
}

function buildUnknown(params: {
  readonly file: WorkspacePath;
  readonly category: UnifiedUnknownCategory;
  readonly rawCategory: string;
  readonly severity: UnifiedUnknownSeverity;
  readonly position: UnifiedSourcePosition;
  readonly reason: string;
  readonly impact: string;
  readonly suggestedAction: string;
}): UnifiedResidualUnknown {
  return {
    id: makeGoUnknownId(params.file, params.rawCategory, params.position.line, params.position.column),
    category: params.category,
    rawCategory: params.rawCategory,
    severity: params.severity,
    file: params.file,
    position: params.position,
    reason: params.reason,
    impact: params.impact,
    suggestedAction: params.suggestedAction,
  };
}

function scanImportUnknowns(
  file: ParsedGoFile,
  imports: readonly ParsedGoImport[],
  out: UnifiedResidualUnknown[],
): void {
  for (const imp of imports) {
    if (imp.importPath === "C") {
      out.push(
        buildUnknown({
          file: file.workspacePath,
          category: "unsupported_syntax",
          rawCategory: "go_cgo_import",
          severity: "blocking",
          position: imp.position,
          reason: `File imports 'C' (cgo), which invokes native C interop outside Tier 0 Go static analysis.`,
          impact: "C symbols, memory ownership, and build-time C bindings cannot be statically verified.",
          suggestedAction: "Isolate cgo bindings into a narrow boundary package and review manually.",
        }),
      );
      continue;
    }

    if (imp.importPath === "reflect") {
      out.push(
        buildUnknown({
          file: file.workspacePath,
          category: "metaprogramming",
          rawCategory: "go_reflect_usage",
          severity: "warning",
          position: imp.position,
          reason: `File imports 'reflect' for runtime type/field/method inspection.`,
          impact: "Renaming or restructuring structs/methods may break reflection lookups invisible to static references.",
          suggestedAction: "Review reflection call sites and lock observable behavior with *_test.go tests first.",
        }),
      );
      continue;
    }

    if (imp.importPath === "unsafe") {
      out.push(
        buildUnknown({
          file: file.workspacePath,
          category: "type_bypass",
          rawCategory: "go_unsafe_import",
          severity: "warning",
          position: imp.position,
          reason: `File imports 'unsafe' to bypass Go memory layout or type safety.`,
          impact: "Struct field reordering or pointer refactoring can trigger memory corruption not caught statically.",
          suggestedAction: "Isolate 'unsafe' usage and verify memory layout invariants with unit tests.",
        }),
      );
      continue;
    }

    if (imp.isDot) {
      out.push(
        buildUnknown({
          file: file.workspacePath,
          category: "metaprogramming",
          rawCategory: "go_dot_import",
          severity: "warning",
          position: imp.position,
          reason: `Dot import '. "${imp.importPath}"' injects unqualified package identifiers into file scope.`,
          impact: "L1 static reference analysis may miss or misattribute unqualified symbols.",
          suggestedAction: "Replace dot import with a standard qualified package import before refactoring.",
        }),
      );
    }
  }
}

function scanAstCallUnknowns(
  file: ParsedGoFile,
  hasReflectImport: boolean,
  out: UnifiedResidualUnknown[],
): void {
  if (!hasReflectImport) return;
  let reportedReflect = false;
  walkSyntaxTree(file.tree.rootNode, (node: SyntaxNode) => {
    if (reportedReflect || node.type !== "selector_expression") return;
    const field = node.childForFieldName("field")?.text;
    if (field === "MethodByName" || field === "FieldByName") {
      reportedReflect = true;
      out.push(
        buildUnknown({
          file: file.workspacePath,
          category: "metaprogramming",
          rawCategory: "go_reflect_by_name",
          severity: "blocking",
          position: toOneBasedPosition(node.startPosition),
          reason: `Dynamic name-based reflection 'reflect.${field}' binds to symbol names at runtime.`,
          impact: "Automated refactoring cannot statically prove symbol name dependencies.",
          suggestedAction: "Obtain explicit human review/approval before renaming or moving referenced types.",
        }),
      );
    }
  });
}

export function scanGoFileUnknowns(
  file: ParsedGoFile,
  imports: readonly ParsedGoImport[],
): readonly UnifiedResidualUnknown[] {
  const out: UnifiedResidualUnknown[] = [];
  scanImportUnknowns(file, imports, out);
  const hasReflectImport = imports.some((imp) => imp.importPath === "reflect");
  scanAstCallUnknowns(file, hasReflectImport, out);

  for (const syntaxErr of collectSyntaxErrors(file.tree.rootNode, 5)) {
    out.push(
      buildUnknown({
        file: file.workspacePath,
        category: "unsupported_syntax",
        rawCategory: "go_syntax_error",
        severity: "warning",
        position: syntaxErr.position,
        reason: `Go syntax ${syntaxErr.kind} (${syntaxErr.nodeType}) detected by Tree-sitter: ${syntaxErr.snippet}`,
        impact: "Static AST facts for this file may be incomplete until syntax errors are resolved.",
        suggestedAction: "Fix Go syntax errors before applying automated refactors.",
      }),
    );
  }
  return out;
}
