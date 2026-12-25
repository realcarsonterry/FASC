import { walkSyntaxTree } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type {
  RefactoringError,
  RefactoringSourcePosition,
} from "../../contracts/public.js";
import type {
  PythonFileIndex,
  PythonParsedImport,
  PythonTopLevelDecl,
} from "./pythonModuleIndex.js";
import {
  collectRemainingSourceFreeRefs,
  scanPythonFunctionFreeRefs,
} from "./pythonMoveFreeRefs.js";
import { COMMON_PYTHON_BUILTINS } from "./pythonRenameSafetyGuards.js";

const FALLBACK_HINT = "(use verified_patch instead)";

const POSITION_SENSITIVE_DUNDERS: ReadonlySet<string> = new Set([
  "__file__",
  "__name__",
  "__package__",
  "__spec__",
  "__path__",
  "__loader__",
  "__doc__",
  "__cached__",
]);

const MUTATING_METHODS: ReadonlySet<string> = new Set([
  "append",
  "clear",
  "discard",
  "extend",
  "insert",
  "pop",
  "popitem",
  "remove",
  "reverse",
  "setdefault",
  "sort",
  "update",
  "add",
]);

const PURE_LITERAL_TYPES: ReadonlySet<string> = new Set([
  "integer",
  "float",
  "string",
  "true",
  "false",
  "none",
]);

export interface PythonMovedFunctionDeps {
  readonly requiredSourceImports: readonly PythonParsedImport[];
  readonly requiredSourceExports: readonly PythonTopLevelDecl[];
  readonly usedBuiltins: ReadonlySet<string>;
  readonly hasTypeAnnotations: boolean;
  readonly sourceStillReferencesSymbol: boolean;
  readonly removableSourceImportLocals: ReadonlySet<string>;
}

function isPureImmutableExpr(node: SyntaxNode | null): boolean {
  if (node === null) return false;
  if (PURE_LITERAL_TYPES.has(node.type)) return true;
  if (node.type === "unary_operator") {
    return isPureImmutableExpr(node.childForFieldName("argument"));
  }
  if (node.type === "tuple" || node.type === "parenthesized_expression") {
    return node.namedChildren.every(
      (c) => c === null || c.type === "comment" || isPureImmutableExpr(c),
    );
  }
  return false;
}

function unwrapSubscriptOrAttrRoot(node: SyntaxNode | null): SyntaxNode | null {
  let root = node;
  while (root !== null && (root.type === "subscript" || root.type === "attribute")) {
    root = root.childForFieldName(root.type === "subscript" ? "value" : "object");
  }
  return root;
}

function inspectCallForMutation(node: SyntaxNode, mutated: Set<string>): void {
  const fn = node.childForFieldName("function");
  if (fn?.type !== "attribute") return;
  const obj = fn.childForFieldName("object");
  const attr = fn.childForFieldName("attribute");
  if (obj?.type === "identifier" && attr !== null && MUTATING_METHODS.has(attr.text)) {
    mutated.add(obj.text);
  }
}

function inspectAssignForMutation(node: SyntaxNode, mutated: Set<string>): void {
  const left = node.childForFieldName("left");
  if (left?.type !== "subscript" && left?.type !== "attribute") return;
  const root = unwrapSubscriptOrAttrRoot(left);
  if (root?.type === "identifier") mutated.add(root.text);
}

function inspectNodeForMutation(node: SyntaxNode, mutated: Set<string>): boolean {
  if (node.type === "global_statement") {
    for (const child of node.namedChildren) {
      if (child?.type === "identifier") mutated.add(child.text);
    }
    return false;
  }
  if (node.type === "assignment" || node.type === "augmented_assignment") {
    inspectAssignForMutation(node, mutated);
    return true;
  }
  if (node.type === "call") {
    inspectCallForMutation(node, mutated);
  }
  return true;
}

function collectMutatedTopLevelNames(fileIndex: PythonFileIndex): ReadonlySet<string> {
  const mutated = new Set<string>(fileIndex.duplicateOrConditionalNames);
  walkSyntaxTree(fileIndex.file.tree.rootNode, (node) => inspectNodeForMutation(node, mutated));
  return mutated;
}

function isMutableTopLevelBinding(
  name: string,
  decl: PythonTopLevelDecl | undefined,
  mutatedNames: ReadonlySet<string>,
): boolean {
  if (mutatedNames.has(name) || decl === undefined || decl.kind === "variable") return true;
  if (decl.kind === "constant") {
    const assign = decl.statementNode.firstNamedChild;
    const right = assign?.type === "assignment" ? assign.childForFieldName("right") : null;
    return !isPureImmutableExpr(right);
  }
  return false;
}

interface DepClassificationContext {
  readonly sourceFileIndex: PythonFileIndex;
  readonly target: PythonTopLevelDecl;
  readonly topImportsByLocal: ReadonlyMap<string, readonly PythonParsedImport[]>;
  readonly topDeclsByName: ReadonlyMap<string, PythonTopLevelDecl>;
  readonly mutatedNames: ReadonlySet<string>;
  readonly requiredSourceImports: PythonParsedImport[];
  readonly requiredSourceExports: PythonTopLevelDecl[];
  readonly usedBuiltins: Set<string>;
}

function classifySingleFreeIdentifier(
  ctx: DepClassificationContext,
  ident: string,
  pos: RefactoringSourcePosition,
): RefactoringError | null {
  const { sourceFileIndex, target } = ctx;
  if (ident === target.shortName) return null;
  if (POSITION_SENSITIVE_DUNDERS.has(ident)) {
    return {
      code: "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
      message: `Function '${target.shortName}' references position-sensitive module attribute '${ident}'; refusing Python native moveSymbol fail-closed ${FALLBACK_HINT}.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: pos },
    };
  }

  const impMatches = ctx.topImportsByLocal.get(ident);
  if (impMatches !== undefined && impMatches.length > 0) {
    if (impMatches.length > 1 || sourceFileIndex.duplicateOrConditionalNames.has(ident)) {
      return {
        code: "UNSAFE_REFERENCE_PATTERN",
        message: `Imported dependency '${ident}' in '${target.file}' is bound multiple times or conditionally; refusing Python native moveSymbol fail-closed ${FALLBACK_HINT}.`,
        evidence: { symbolId: target.symbolId, file: target.file, position: pos },
      };
    }
    ctx.requiredSourceImports.push(impMatches[0]!);
    return null;
  }

  if (sourceFileIndex.allTopLevelBindings.has(ident)) {
    const decl = ctx.topDeclsByName.get(ident);
    if (isMutableTopLevelBinding(ident, decl, ctx.mutatedNames)) {
      return {
        code: "MODULE_MUTABLE_STATE_BLOCKED",
        message: `Function '${target.shortName}' depends on module-level mutable state '${ident}' in '${target.file}'; refusing Python native moveSymbol fail-closed ${FALLBACK_HINT}.`,
        evidence: { symbolId: target.symbolId, file: target.file, position: pos, dependencyChain: [target.shortName, ident] },
      };
    }
    if (decl === undefined || !decl.isExported) {
      return {
        code: "PRIVATE_DEPENDENCY_BLOCKED",
        message: `Function '${target.shortName}' depends on private unexported symbol '${ident}' in '${target.file}'; refusing Python native moveSymbol fail-closed ${FALLBACK_HINT}.`,
        evidence: { symbolId: target.symbolId, file: target.file, position: pos, dependencyChain: [target.shortName, ident] },
      };
    }
    ctx.requiredSourceExports.push(decl);
    return null;
  }

  if (COMMON_PYTHON_BUILTINS.has(ident)) {
    ctx.usedBuiltins.add(ident);
    return null;
  }

  return {
    code: "UNSAFE_REFERENCE_PATTERN",
    message: `Function '${target.shortName}' references unresolved free identifier '${ident}' in '${target.file}'; refusing Python native moveSymbol fail-closed ${FALLBACK_HINT}.`,
    evidence: { symbolId: target.symbolId, file: target.file, position: pos },
  };
}

function indexSourceTopLevelBindings(sourceFileIndex: PythonFileIndex): {
  readonly topImportsByLocal: ReadonlyMap<string, readonly PythonParsedImport[]>;
  readonly topDeclsByName: ReadonlyMap<string, PythonTopLevelDecl>;
} {
  const topImportsByLocal = new Map<string, PythonParsedImport[]>();
  for (const imp of sourceFileIndex.imports) {
    if (imp.isTopLevel && !imp.isFutureImport && imp.localName !== null) {
      const list = topImportsByLocal.get(imp.localName) ?? [];
      list.push(imp);
      topImportsByLocal.set(imp.localName, list);
    }
  }
  const topDeclsByName = new Map<string, PythonTopLevelDecl>();
  for (const decl of sourceFileIndex.decls) {
    if (decl.topLevel) topDeclsByName.set(decl.shortName, decl);
  }
  return { topImportsByLocal, topDeclsByName };
}

export function analyzePythonMovedFunctionDependencies(
  sourceFileIndex: PythonFileIndex,
  target: PythonTopLevelDecl,
): Result<PythonMovedFunctionDeps, RefactoringError> {
  const scan = scanPythonFunctionFreeRefs(target.statementNode);
  if (scan.globalRefs.size > 0) {
    const [globalName, pos] = [...scan.globalRefs.entries()][0]!;
    return err({
      code: "MODULE_MUTABLE_STATE_BLOCKED",
      message: `Function '${target.shortName}' declares 'global ${globalName}'; refusing Python native moveSymbol fail-closed ${FALLBACK_HINT}.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: pos, dependencyChain: [target.shortName, globalName] },
    });
  }
  if (scan.stringAnnotationPos !== null) {
    return err({
      code: "UNSAFE_REFERENCE_PATTERN",
      message: `Function '${target.shortName}' contains a stringified forward type annotation that cannot be statically bound; refusing Python native moveSymbol fail-closed ${FALLBACK_HINT}.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: scan.stringAnnotationPos },
    });
  }

  const { topImportsByLocal, topDeclsByName } = indexSourceTopLevelBindings(sourceFileIndex);
  const ctx: DepClassificationContext = {
    sourceFileIndex,
    target,
    topImportsByLocal,
    topDeclsByName,
    mutatedNames: collectMutatedTopLevelNames(sourceFileIndex),
    requiredSourceImports: [],
    requiredSourceExports: [],
    usedBuiltins: new Set<string>(),
  };

  for (const [ident, pos] of scan.freeRefs) {
    const depErr = classifySingleFreeIdentifier(ctx, ident, pos);
    if (depErr !== null) return err(depErr);
  }

  const remainingRefs = collectRemainingSourceFreeRefs(sourceFileIndex, target);
  const staticAllNames =
    sourceFileIndex.dunderAll.kind === "static"
      ? new Set(sourceFileIndex.dunderAll.entries.map((entry) => entry.value))
      : new Set<string>();
  const removableSourceImportLocals = new Set<string>();
  for (const imp of ctx.requiredSourceImports) {
    if (imp.localName !== null && !remainingRefs.has(imp.localName) && !staticAllNames.has(imp.localName)) {
      removableSourceImportLocals.add(imp.localName);
    }
  }

  return ok({
    requiredSourceImports: ctx.requiredSourceImports,
    requiredSourceExports: ctx.requiredSourceExports,
    usedBuiltins: ctx.usedBuiltins,
    hasTypeAnnotations: scan.hasTypeAnnotations,
    sourceStillReferencesSymbol: remainingRefs.has(target.shortName),
    removableSourceImportLocals,
  });
}
