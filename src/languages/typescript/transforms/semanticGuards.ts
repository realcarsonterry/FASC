import { Node, SyntaxKind } from "ts-morph";
import type {
  Identifier,
  ImportDeclaration,
  SourceFile,
  Statement,
  TypeChecker,
} from "ts-morph";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { MoveClosureOptions, RefactoringError } from "../../contracts/public.js";
import { collectLocalTopLevelBindings } from "./localBindings.js";
import type { LocalTopLevelBinding } from "./localBindings.js";
import { resolveExclusivePrivateClosure } from "./privateClosureAnalyzer.js";
import {
  ASSIGNMENT_OPERATOR_KINDS,
  checkRuntimeAndSideEffectGuards,
  getNodePosition,
  isInsideNode,
  isNonReferenceIdentifier,
} from "./runtimePurityGuards.js";

const MUTATING_METHODS = new Set([
  "push",
  "pop",
  "shift",
  "unshift",
  "splice",
  "sort",
  "reverse",
  "fill",
  "copyWithin",
  "set",
  "add",
  "delete",
  "clear",
]);

const MUTATING_OBJECT_CALLEES = new Set([
  "Object.assign",
  "Object.defineProperty",
  "Reflect.set",
  "Reflect.deleteProperty",
]);

export interface MovedSymbolImportDependency {
  readonly importDeclaration: ImportDeclaration;
  readonly localName: string;
  readonly importedName: string | null;
  readonly kind: "named" | "default" | "namespace";
  readonly usedAsValue: boolean;
  readonly usedAsType: boolean;
}

export interface MovedSymbolLocalExportDependency {
  readonly name: string;
  readonly isTypeOnly: boolean;
}

export interface SemanticGuardAnalysis {
  readonly importDependencies: readonly MovedSymbolImportDependency[];
  readonly exportedLocalDependencies: readonly MovedSymbolLocalExportDependency[];
  readonly movedPrivateBindings: readonly LocalTopLevelBinding[];
}

function isIdentifierInTypePosition(node: Node): boolean {
  let current: Node | undefined = node.getParent();
  while (current !== undefined) {
    if (
      Node.isTypeReference(current) ||
      Node.isTypeAliasDeclaration(current) ||
      Node.isInterfaceDeclaration(current) ||
      Node.isTypeLiteral(current) ||
      Node.isTypeQuery(current)
    ) {
      return true;
    }
    if (
      Node.isBlock(current) ||
      Node.isCallExpression(current) ||
      Node.isNewExpression(current) ||
      Node.isBinaryExpression(current)
    ) {
      return false;
    }
    current = current.getParent();
  }
  return false;
}

function climbAccessChainRoot(id: Identifier): Node {
  let root: Node = id;
  while (true) {
    const parent = root.getParent();
    const isMemberAccess =
      parent !== undefined &&
      ((Node.isPropertyAccessExpression(parent) && parent.getExpression() === root) ||
        (Node.isElementAccessExpression(parent) && parent.getExpression() === root));
    if (!isMemberAccess) {
      return root;
    }
    root = parent;
  }
}

function isMutatingUsageOfBinding(id: Identifier): boolean {
  const root = climbAccessChainRoot(id);
  const parent = root.getParent();
  if (parent === undefined) {
    return false;
  }
  if (Node.isBinaryExpression(parent) && parent.getLeft() === root) {
    return ASSIGNMENT_OPERATOR_KINDS.has(parent.getOperatorToken().getKind());
  }
  if (Node.isPrefixUnaryExpression(parent) || Node.isPostfixUnaryExpression(parent)) {
    const op = parent.getOperatorToken();
    return op === SyntaxKind.PlusPlusToken || op === SyntaxKind.MinusMinusToken;
  }
  if (Node.isDeleteExpression(parent)) {
    return true;
  }
  if (Node.isCallExpression(parent)) {
    if (parent.getExpression() === root && Node.isPropertyAccessExpression(root)) {
      return MUTATING_METHODS.has(root.getName());
    }
    if (parent.getArguments()[0] === id) {
      return MUTATING_OBJECT_CALLEES.has(parent.getExpression().getText());
    }
  }
  return false;
}

function findNextPrivateBinding(
  current: LocalTopLevelBinding,
  localBindings: ReadonlyMap<string, LocalTopLevelBinding>,
  visited: ReadonlySet<string>,
  typeChecker: TypeChecker,
): LocalTopLevelBinding | undefined {
  for (const id of current.statement.getDescendantsOfKind(SyntaxKind.Identifier)) {
    if (isNonReferenceIdentifier(id)) {
      continue;
    }
    const sym = typeChecker.getSymbolAtLocation(id);
    const binding = sym !== undefined ? localBindings.get(sym.getName()) : undefined;
    if (
      binding !== undefined &&
      !binding.isExported &&
      !visited.has(binding.name) &&
      !isInsideNode(binding.statement, current.statement)
    ) {
      return binding;
    }
  }
  return undefined;
}

function tracePrivateChain(
  startName: string,
  firstPrivate: LocalTopLevelBinding,
  localBindings: ReadonlyMap<string, LocalTopLevelBinding>,
  typeChecker: TypeChecker,
): readonly string[] {
  const chain = [startName, firstPrivate.name];
  const visited = new Set<string>([startName, firstPrivate.name]);
  let current: LocalTopLevelBinding | undefined = firstPrivate;

  while (current !== undefined) {
    const nextPrivate = findNextPrivateBinding(current, localBindings, visited, typeChecker);
    if (nextPrivate === undefined) {
      break;
    }
    visited.add(nextPrivate.name);
    chain.push(nextPrivate.name);
    current = nextPrivate;
  }
  return chain;
}

function recordImportDependency(
  importDecl: ImportDeclaration,
  decl: Node,
  localName: string,
  isTypeUsage: boolean,
  importDeps: Map<string, MovedSymbolImportDependency>,
): void {
  const kind: "named" | "default" | "namespace" = Node.isNamespaceImport(decl)
    ? "namespace"
    : Node.isImportClause(decl)
      ? "default"
      : "named";
  const importedName = Node.isImportSpecifier(decl) ? decl.getName() : null;
  const key = `${importDecl.getModuleSpecifierValue()}|${kind}|${localName}`;
  const existing = importDeps.get(key);

  importDeps.set(key, {
    importDeclaration: importDecl,
    localName,
    importedName,
    kind,
    usedAsValue: (existing?.usedAsValue ?? false) || !isTypeUsage,
    usedAsType: (existing?.usedAsType ?? false) || isTypeUsage,
  });
}

interface IdentifierCheckContext {
  readonly sourceFile: SourceFile;
  readonly sourcePath: WorkspacePath;
  readonly symbolId: string;
  readonly symbolName: string;
  readonly statement: Statement;
  readonly typeChecker: TypeChecker;
  readonly localBindings: ReadonlyMap<string, LocalTopLevelBinding>;
  readonly importDeps: Map<string, MovedSymbolImportDependency>;
  readonly exportedLocalDeps: Map<string, MovedSymbolLocalExportDependency>;
}

function evaluateLocalBindingReference(
  ctx: IdentifierCheckContext,
  binding: LocalTopLevelBinding,
  id: Identifier,
  isTypeUsage: boolean,
): { readonly error?: RefactoringError; readonly privateHit?: { binding: LocalTopLevelBinding; id: Identifier } } {
  if (binding.isNamespace) {
    return {
      error: {
        code: "UNSUPPORTED_NAMESPACE",
        message: `Symbol '${ctx.symbolName}' references local namespace '${binding.name}', which is blocked in v1.`,
        evidence: { symbolId: ctx.symbolId, file: ctx.sourcePath, position: getNodePosition(ctx.sourceFile, id) },
      },
    };
  }
  if (binding.isMutableVariable || (binding.isConstVariable && isMutatingUsageOfBinding(id))) {
    return {
      error: {
        code: "MODULE_MUTABLE_STATE_BLOCKED",
        message: `Symbol '${ctx.symbolName}' reads or mutates module-level state '${binding.name}'.`,
        evidence: {
          symbolId: ctx.symbolId,
          file: ctx.sourcePath,
          position: getNodePosition(ctx.sourceFile, id),
          dependencyChain: [ctx.symbolName, binding.name],
        },
      },
    };
  }
  if (!binding.isExported) {
    return { privateHit: { binding, id } };
  }
  const existingLocal = ctx.exportedLocalDeps.get(binding.name);
  ctx.exportedLocalDeps.set(binding.name, {
    name: binding.name,
    isTypeOnly: (existingLocal?.isTypeOnly ?? true) && (binding.isTypeOnly || isTypeUsage),
  });
  return {};
}

function classifySingleIdentifier(
  ctx: IdentifierCheckContext,
  id: Identifier,
): { readonly error?: RefactoringError; readonly privateHit?: { binding: LocalTopLevelBinding; id: Identifier } } {
  const symbol = ctx.typeChecker.getSymbolAtLocation(id);
  if (symbol === undefined) {
    return {};
  }
  const declarations = symbol.getDeclarations();
  if (declarations.length === 0 || declarations.some((d) => isInsideNode(d, ctx.statement))) {
    return {};
  }
  const isTypeUsage = isIdentifierInTypePosition(id);
  for (const decl of declarations) {
    if (decl.getSourceFile() !== ctx.sourceFile) {
      continue;
    }
    const importDecl = decl.getFirstAncestorByKind(SyntaxKind.ImportDeclaration);
    if (importDecl !== undefined) {
      recordImportDependency(importDecl, decl, id.getText(), isTypeUsage, ctx.importDeps);
      return {};
    }
    const binding = ctx.localBindings.get(symbol.getName());
    if (binding !== undefined && binding.statement !== ctx.statement) {
      return evaluateLocalBindingReference(ctx, binding, id, isTypeUsage);
    }
  }
  return {};
}

function scanStatementDependencies(
  ctx: IdentifierCheckContext,
  statement: Statement,
  allowedPrivateNames: ReadonlySet<string>,
): { readonly error?: RefactoringError; readonly privateHits: readonly { binding: LocalTopLevelBinding; id: Identifier }[] } {
  const privateHits: { binding: LocalTopLevelBinding; id: Identifier }[] = [];
  const statementCtx: IdentifierCheckContext = { ...ctx, statement };
  for (const id of statement.getDescendantsOfKind(SyntaxKind.Identifier)) {
    if (isNonReferenceIdentifier(id)) continue;
    const outcome = classifySingleIdentifier(statementCtx, id);
    if (outcome.error !== undefined) return { error: outcome.error, privateHits };
    if (outcome.privateHit !== undefined && !allowedPrivateNames.has(outcome.privateHit.binding.name)) {
      privateHits.push(outcome.privateHit);
    }
  }
  return { privateHits };
}

export function runSemanticGuards(input: {
  readonly sourceFile: SourceFile;
  readonly sourcePath: WorkspacePath;
  readonly symbolId: string;
  readonly symbolName: string;
  readonly statement: Statement;
  readonly typeChecker: TypeChecker;
  readonly closure?: MoveClosureOptions;
}): Result<SemanticGuardAnalysis, RefactoringError> {
  const runtimeErr = checkRuntimeAndSideEffectGuards(input);
  if (runtimeErr !== null) return err(runtimeErr);

  const localBindings = collectLocalTopLevelBindings(input.sourceFile);
  const importDeps = new Map<string, MovedSymbolImportDependency>();
  const exportedLocalDeps = new Map<string, MovedSymbolLocalExportDependency>();
  const ctx: IdentifierCheckContext = {
    ...input,
    localBindings,
    importDeps,
    exportedLocalDeps,
  };

  const primaryScan = scanStatementDependencies(ctx, input.statement, new Set());
  if (primaryScan.error !== undefined) return err(primaryScan.error);

  let movedPrivateBindings: readonly LocalTopLevelBinding[] = [];
  const firstPrivateHit = primaryScan.privateHits[0];
  if (firstPrivateHit !== undefined) {
    if (input.closure?.includePrivateDependencies !== true) {
      const chain = tracePrivateChain(input.symbolName, firstPrivateHit.binding, localBindings, input.typeChecker);
      return err({
        code: "PRIVATE_DEPENDENCY_BLOCKED",
        message: `Symbol '${input.symbolName}' depends on unexported private symbol '${firstPrivateHit.binding.name}'. Auto-exporting private helpers is forbidden in v1.`,
        evidence: {
          symbolId: input.symbolId,
          file: input.sourcePath,
          position: getNodePosition(input.sourceFile, firstPrivateHit.id),
          dependencyChain: chain,
        },
      });
    }
    const closureRes = resolveExclusivePrivateClosure({
      sourceFile: input.sourceFile,
      sourcePath: input.sourcePath,
      symbolId: input.symbolId,
      primaryName: input.symbolName,
      primaryStatement: input.statement,
      initialPrivateHits: primaryScan.privateHits.map((h) => h.binding),
      localBindings,
      typeChecker: input.typeChecker,
      closureOptions: input.closure,
    });
    if (!closureRes.ok) return closureRes;
    movedPrivateBindings = closureRes.value.bindings;
    const allowedSet = new Set([input.symbolName, ...closureRes.value.names]);
    for (const priv of movedPrivateBindings) {
      const subScan = scanStatementDependencies(ctx, priv.statement, allowedSet);
      if (subScan.error !== undefined) return err(subScan.error);
    }
  }
  return ok({
    importDependencies: [...importDeps.values()],
    exportedLocalDependencies: [...exportedLocalDeps.values()],
    movedPrivateBindings,
  });
}
