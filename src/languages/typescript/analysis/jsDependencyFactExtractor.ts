import { ts } from "ts-morph";
import type {
  ImportDetail,
  ImportForm,
  RawAnalyzedFileFact,
  RawFileDependencyFact,
  UnifiedResidualUnknown,
  UnifiedSourcePosition,
  UnifiedUnknownCategory,
  UnifiedUnknownSeverity,
} from "../../contracts/public.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ManagedJsProject, ManagedJsSourceFile } from "../runtime/managedJsProject.js";
import { collectJsScopeBindings, isJsIdentifierShadowed } from "./jsLexicalScope.js";
import { resolveJsModuleSpecifier } from "./jsModuleResolver.js";
import { computeRelativeImportDepth } from "./tsModuleSpecifierResolver.js";

const TEST_FILE_RE = /\.(test|spec)\.[cm]?js$/i;
const GLOBAL_RECEIVERS = new Set(["globalThis", "window", "self"]);

interface DraftJsUnknown {
  readonly category: UnifiedUnknownCategory;
  readonly rawCategory: string;
  readonly severity: UnifiedUnknownSeverity;
  readonly file: WorkspacePath;
  readonly position: UnifiedSourcePosition;
  readonly reason: string;
  readonly impact: string;
  readonly suggestedAction: string;
}

interface FileVisitContext {
  readonly project: ManagedJsProject;
  readonly file: ManagedJsSourceFile;
  readonly edges: RawFileDependencyFact[];
  readonly unknowns: DraftJsUnknown[];
}

function isJsTestPath(filePath: WorkspacePath): boolean {
  const segments = filePath.toLowerCase().split("/");
  const base = segments[segments.length - 1] ?? "";
  return TEST_FILE_RE.test(base) || (segments.includes("__tests__") && /\.[cm]?js$/i.test(base));
}

function countEffectiveLines(sourceText: string): number {
  let count = 0;
  let inBlock = false;
  for (const rawLine of sourceText.split(/\r?\n/)) {
    let out = "";
    let i = 0;
    while (i < rawLine.length) {
      const ch = rawLine[i];
      const next = rawLine[i + 1];
      if (inBlock) {
        if (ch === "*" && next === "/") {
          inBlock = false;
          i += 2;
        } else {
          i += 1;
        }
        continue;
      }
      if (ch === "/" && next === "/") break;
      if (ch === "/" && next === "*") {
        inBlock = true;
        i += 2;
        continue;
      }
      out += ch ?? "";
      i += 1;
    }
    if (out.trim().length > 0) count += 1;
  }
  return count;
}

function getPos(sf: ts.SourceFile, pos: number): UnifiedSourcePosition {
  const lc = sf.getLineAndCharacterOfPosition(pos);
  return { line: lc.line + 1, column: lc.character + 1 };
}

function extractStringLiteral(node: ts.Expression | undefined): string | null {
  if (node === undefined) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

function isSideEffectCall(callExpr: ts.CallExpression): boolean {
  const parent = callExpr.parent;
  if (ts.isExpressionStatement(parent)) return true;
  return ts.isAwaitExpression(parent) && ts.isExpressionStatement(parent.parent);
}

function buildDetail(
  form: ImportForm,
  sideEffectOnly: boolean,
  specifier: string,
  position: UnifiedSourcePosition,
): ImportDetail {
  const relativeDepth = computeRelativeImportDepth(specifier);
  return {
    form,
    sideEffectOnly,
    ...(relativeDepth !== undefined ? { relativeDepth } : {}),
    position,
  };
}

function recordResolvedSpecifier(
  ctx: FileVisitContext,
  specifier: string,
  form: ImportForm,
  sideEffectOnly: boolean,
  node: ts.Node,
): void {
  const resolved = resolveJsModuleSpecifier(ctx.project, ctx.file, specifier, form);
  const position = getPos(ctx.file.sourceFile, node.getStart(ctx.file.sourceFile));
  if (resolved.kind === "workspace") {
    ctx.edges.push({
      from: ctx.file.workspacePath,
      to: resolved.workspacePath,
      kind: "runtime",
      detail: buildDetail(form, sideEffectOnly, specifier, position),
    });
    return;
  }
  if (resolved.kind === "unresolved") {
    ctx.unknowns.push({
      category: "unresolved_import",
      rawCategory: `js_unresolved_${form}`,
      severity: "warning",
      file: ctx.file.workspacePath,
      position,
      reason: `JavaScript ${form} specifier '${specifier}' could not be resolved in ${ctx.file.moduleMode} mode.`,
      impact: "Static dependency graph edges for this specifier may be incomplete.",
      suggestedAction:
        "Verify module mode (package.json type / .mjs / .cjs), file extensions, and target path.",
    });
  }
}

function isGlobalIdentifierOrMember(expr: ts.Expression, expected: string): boolean {
  if (ts.isIdentifier(expr)) return expr.text === expected;
  if (ts.isPropertyAccessExpression(expr) && expr.name.text === expected) {
    return ts.isIdentifier(expr.expression) && GLOBAL_RECEIVERS.has(expr.expression.text);
  }
  return false;
}

function inspectLoaderCall(
  ctx: FileVisitContext,
  node: ts.CallExpression,
  scopes: readonly ReadonlySet<string>[],
  pos: UnifiedSourcePosition,
): boolean {
  const expr = node.expression;
  if (expr.kind === ts.SyntaxKind.ImportKeyword) {
    const literal = extractStringLiteral(node.arguments[0]);
    if (literal !== null) {
      recordResolvedSpecifier(ctx, literal, "dynamic", isSideEffectCall(node), node);
    } else {
      ctx.unknowns.push({
        category: "dynamic_import",
        rawCategory: "dynamic_import",
        severity: "blocking",
        file: ctx.file.workspacePath,
        position: pos,
        reason: "Dynamic import() uses a non-literal specifier expression.",
        impact: "Static JS dependency graph cannot determine runtime-loaded module targets.",
        suggestedAction: "Replace dynamic specifier with static imports or review callers manually.",
      });
    }
    return true;
  }

  if (ts.isIdentifier(expr) && expr.text === "require" && !isJsIdentifierShadowed(scopes, "require")) {
    const literal = extractStringLiteral(node.arguments[0]);
    if (literal !== null) {
      recordResolvedSpecifier(ctx, literal, "require", isSideEffectCall(node), node);
    } else {
      ctx.unknowns.push({
        category: "dynamic_import",
        rawCategory: "dynamic_require",
        severity: "blocking",
        file: ctx.file.workspacePath,
        position: pos,
        reason: "Dynamic require() uses a non-literal specifier expression.",
        impact: "Static JS dependency graph cannot resolve dynamic CommonJS targets.",
        suggestedAction: "Replace dynamic require() with a static literal specifier or review manually.",
      });
    }
    return true;
  }
  return false;
}

function inspectDynamicCallUnknowns(
  ctx: FileVisitContext,
  expr: ts.Expression,
  pos: UnifiedSourcePosition,
): void {
  if (isGlobalIdentifierOrMember(expr, "eval")) {
    ctx.unknowns.push({
      category: "dynamic_execution",
      rawCategory: "eval_call",
      severity: "blocking",
      file: ctx.file.workspacePath,
      position: pos,
      reason: "Direct eval() executes dynamically constructed JavaScript code.",
      impact: "Static dependency graph cannot track runtime side effects or dynamic loads.",
      suggestedAction: "Remove eval() or manually audit this boundary.",
    });
    return;
  }
  if (isGlobalIdentifierOrMember(expr, "Function")) {
    ctx.unknowns.push({
      category: "dynamic_execution",
      rawCategory: "new_function",
      severity: "blocking",
      file: ctx.file.workspacePath,
      position: pos,
      reason: "Function() constructs executable code dynamically at runtime.",
      impact: "Static dependency graph cannot track runtime dependencies inside generated code.",
      suggestedAction: "Replace dynamic Function() with static functions.",
    });
    return;
  }
  if (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "Reflect"
  ) {
    ctx.unknowns.push({
      category: "metaprogramming",
      rawCategory: "js_reflect_call",
      severity: "warning",
      file: ctx.file.workspacePath,
      position: pos,
      reason: `Reflective call 'Reflect.${expr.name.text}(...)' accesses properties dynamically.`,
      impact: "Static analysis cannot capture all runtime property lookups.",
      suggestedAction: "Review reflective access manually.",
    });
  }
}

function inspectNewExpression(ctx: FileVisitContext, node: ts.NewExpression): void {
  const pos = getPos(ctx.file.sourceFile, node.getStart(ctx.file.sourceFile));
  if (isGlobalIdentifierOrMember(node.expression, "Function")) {
    ctx.unknowns.push({
      category: "dynamic_execution",
      rawCategory: "new_function",
      severity: "blocking",
      file: ctx.file.workspacePath,
      position: pos,
      reason: "new Function() constructs executable code dynamically at runtime.",
      impact: "Static dependency graph cannot track dependencies inside generated code.",
      suggestedAction: "Replace new Function() with static code.",
    });
  } else if (isGlobalIdentifierOrMember(node.expression, "Proxy")) {
    ctx.unknowns.push({
      category: "metaprogramming",
      rawCategory: "js_proxy_new",
      severity: "warning",
      file: ctx.file.workspacePath,
      position: pos,
      reason: "new Proxy() intercepts runtime property access dynamically.",
      impact: "Static dependency graph cannot observe dynamic Proxy traps.",
      suggestedAction: "Audit Proxy usage manually.",
    });
  }
}

function visitJsNode(
  ctx: FileVisitContext,
  node: ts.Node,
  scopes: readonly ReadonlySet<string>[],
): void {
  const localBindings = collectJsScopeBindings(node);
  const nextScopes = localBindings !== null ? [...scopes, localBindings] : scopes;

  if (ts.isImportDeclaration(node)) {
    const spec = extractStringLiteral(node.moduleSpecifier);
    if (spec !== null) {
      recordResolvedSpecifier(ctx, spec, "static", node.importClause === undefined, node);
    }
  } else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined) {
    const spec = extractStringLiteral(node.moduleSpecifier);
    if (spec !== null) recordResolvedSpecifier(ctx, spec, "re-export", false, node);
  } else if (ts.isCallExpression(node)) {
    const pos = getPos(ctx.file.sourceFile, node.getStart(ctx.file.sourceFile));
    if (!inspectLoaderCall(ctx, node, nextScopes, pos)) {
      inspectDynamicCallUnknowns(ctx, node.expression, pos);
    }
  } else if (ts.isNewExpression(node)) {
    inspectNewExpression(ctx, node);
  }

  ts.forEachChild(node, (child) => visitJsNode(ctx, child, nextScopes));
}

function recordParseDiagnostics(ctx: FileVisitContext): void {
  const internalSf = ctx.file.sourceFile as ts.SourceFile & {
    readonly parseDiagnostics?: readonly ts.DiagnosticWithLocation[];
  };
  for (const diag of internalSf.parseDiagnostics ?? []) {
    ctx.unknowns.push({
      category: "unsupported_syntax",
      rawCategory: "js_parse_error",
      severity: "blocking",
      file: ctx.file.workspacePath,
      position: getPos(ctx.file.sourceFile, diag.start ?? 0),
      reason: `JavaScript syntax parse error: ${ts.flattenDiagnosticMessageText(diag.messageText, " ")}`,
      impact: "Dependency edges extracted from a file with syntax errors may be incomplete.",
      suggestedAction: "Fix syntax errors in the JavaScript source file before relying on the graph.",
    });
  }
}

function finalizeJsUnknowns(drafts: readonly DraftJsUnknown[]): readonly UnifiedResidualUnknown[] {
  const sorted = [...drafts].sort((l, r) => {
    const f = compareWorkspacePaths(l.file, r.file);
    if (f !== 0) return f;
    if (l.position.line !== r.position.line) return l.position.line - r.position.line;
    if (l.position.column !== r.position.column) return l.position.column - r.position.column;
    return l.rawCategory < r.rawCategory ? -1 : l.rawCategory > r.rawCategory ? 1 : 0;
  });
  const counts = new Map<string, number>();
  return sorted.map((item) => {
    const base = `${item.rawCategory}:${item.file}:${item.position.line}:${item.position.column}`;
    const n = (counts.get(base) ?? 0) + 1;
    counts.set(base, n);
    return { id: n === 1 ? base : `${base}#${n}`, ...item };
  });
}

export interface RawJsDependencyExtractionResult {
  readonly files: readonly RawAnalyzedFileFact[];
  readonly dependencies: readonly RawFileDependencyFact[];
  readonly unknowns: readonly UnifiedResidualUnknown[];
}

export function extractJsDependencyFacts(
  project: ManagedJsProject,
): RawJsDependencyExtractionResult {
  const files: RawAnalyzedFileFact[] = [];
  const dependencies: RawFileDependencyFact[] = [];
  const draftUnknowns: DraftJsUnknown[] = [];

  for (const file of project.files) {
    files.push({
      path: file.workspacePath,
      effectiveLines: countEffectiveLines(file.sourceText),
      isTestFile: isJsTestPath(file.workspacePath),
    });
    const ctx: FileVisitContext = { project, file, edges: dependencies, unknowns: draftUnknowns };
    recordParseDiagnostics(ctx);
    visitJsNode(ctx, file.sourceFile, []);
  }

  return { files, dependencies, unknowns: finalizeJsUnknowns(draftUnknowns) };
}
