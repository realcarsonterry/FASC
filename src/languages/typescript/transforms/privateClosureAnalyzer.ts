import { Node, SyntaxKind, VariableDeclarationKind } from "ts-morph";
import type {
  ClassDeclaration,
  SourceFile,
  Statement,
  TypeChecker,
  VariableStatement,
} from "ts-morph";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { MoveClosureOptions, RefactoringError } from "../../contracts/public.js";
import type { LocalTopLevelBinding } from "./localBindings.js";
import {
  checkRuntimeAndSideEffectGuards,
  getNodePosition,
  isInsideNode,
  isNonReferenceIdentifier,
} from "./runtimePurityGuards.js";

export interface ResolvedPrivateClosure {
  /** Private bindings strictly ordered by source position to preserve initialization order. */
  readonly bindings: readonly LocalTopLevelBinding[];
  readonly names: readonly string[];
}

function isPureStaticFieldInitializer(node: Node): boolean {
  if (
    Node.isStringLiteral(node) ||
    Node.isNumericLiteral(node) ||
    Node.isNoSubstitutionTemplateLiteral(node) ||
    node.getKind() === SyntaxKind.TrueKeyword ||
    node.getKind() === SyntaxKind.FalseKeyword ||
    node.getKind() === SyntaxKind.NullKeyword ||
    Node.isIdentifier(node)
  ) {
    return true;
  }
  if (Node.isPrefixUnaryExpression(node)) {
    return isPureStaticFieldInitializer(node.getOperand());
  }
  if (Node.isArrayLiteralExpression(node)) {
    return node.getElements().every((el) => isPureStaticFieldInitializer(el));
  }
  if (Node.isObjectLiteralExpression(node)) {
    return node.getProperties().every(
      (prop) => Node.isPropertyAssignment(prop) && prop.getInitializer() !== undefined && isPureStaticFieldInitializer(prop.getInitializer()!),
    );
  }
  if (Node.isAsExpression(node) || Node.isSatisfiesExpression(node) || Node.isParenthesizedExpression(node)) {
    return isPureStaticFieldInitializer(node.getExpression());
  }
  return false;
}

export function checkPlainClassDeclarationGuards(
  sourceFile: SourceFile,
  sourcePath: WorkspacePath,
  symbolId: string,
  cls: ClassDeclaration,
): RefactoringError | null {
  const pos = getNodePosition(sourceFile, cls);
  if (cls.isAbstract()) {
    return {
      code: "UNSUPPORTED_SYMBOL_KIND",
      message: `Abstract class '${cls.getName() ?? "<anonymous>"}' is not eligible for plain-class moveSymbol.`,
      evidence: { symbolId, file: sourcePath, position: pos },
    };
  }
  const decorator = cls.getDescendantsOfKind(SyntaxKind.Decorator)[0];
  if (decorator !== undefined) {
    return {
      code: "UNSUPPORTED_DECORATOR",
      message: `Decorated class '${cls.getName() ?? "<anonymous>"}' is blocked from moveSymbol.`,
      evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, decorator) },
    };
  }
  const staticBlock = cls.getStaticBlocks()[0];
  if (staticBlock !== undefined) {
    return {
      code: "TOP_LEVEL_SIDE_EFFECT_BLOCKED",
      message: `Class '${cls.getName() ?? "<anonymous>"}' contains a static initialization block whose execution order cannot be safely moved.`,
      evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, staticBlock) },
    };
  }
  for (const prop of cls.getStaticProperties()) {
    if (Node.isPropertyDeclaration(prop)) {
      const init = prop.getInitializer();
      if (init !== undefined && !isPureStaticFieldInitializer(init)) {
        return {
          code: "TOP_LEVEL_SIDE_EFFECT_BLOCKED",
          message: `Class '${cls.getName() ?? "<anonymous>"}' has an impure static field initializer '${prop.getName()}' that may execute side effects at module load.`,
          evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, init) },
        };
      }
    }
  }
  return null;
}

function checkPrivateBindingEligible(
  sourceFile: SourceFile,
  sourcePath: WorkspacePath,
  symbolId: string,
  binding: LocalTopLevelBinding,
  typeChecker: TypeChecker,
): RefactoringError | null {
  if (binding.isNamespace) {
    return {
      code: "UNSUPPORTED_NAMESPACE",
      message: `Private dependency '${binding.name}' is a namespace declaration and cannot be moved in closure.`,
      evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, binding.statement) },
    };
  }
  if (binding.isMutableVariable) {
    return {
      code: "MODULE_MUTABLE_STATE_BLOCKED",
      message: `Private dependency '${binding.name}' is mutable module-level state and cannot be moved in closure.`,
      evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, binding.statement) },
    };
  }
  if (Node.isVariableStatement(binding.statement)) {
    const varStmt = binding.statement as VariableStatement;
    const decls = varStmt.getDeclarationList().getDeclarations();
    if (decls.length !== 1 || varStmt.getDeclarationList().getDeclarationKind() !== VariableDeclarationKind.Const) {
      return {
        code: "UNSUPPORTED_MULTI_DECLARATOR",
        message: `Private variable '${binding.name}' must be a single const declaration to move in closure.`,
        evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, varStmt) },
      };
    }
  }
  if (Node.isClassDeclaration(binding.statement)) {
    const classErr = checkPlainClassDeclarationGuards(sourceFile, sourcePath, symbolId, binding.statement);
    if (classErr !== null) return classErr;
  }
  return checkRuntimeAndSideEffectGuards({
    sourceFile,
    sourcePath,
    symbolId,
    statement: binding.statement,
    typeChecker,
  });
}

function collectDirectReferencedLocalNames(
  statement: Statement,
  localBindings: ReadonlyMap<string, LocalTopLevelBinding>,
  typeChecker: TypeChecker,
): ReadonlySet<string> {
  const names = new Set<string>();
  for (const id of statement.getDescendantsOfKind(SyntaxKind.Identifier)) {
    if (isNonReferenceIdentifier(id)) continue;
    const sym = typeChecker.getSymbolAtLocation(id);
    const binding = sym !== undefined ? localBindings.get(sym.getName()) : undefined;
    if (binding !== undefined && !isInsideNode(binding.statement, statement)) {
      names.add(binding.name);
    }
  }
  return names;
}

function detectCircularValueInitialization(
  orderedBindings: readonly LocalTopLevelBinding[],
  localBindings: ReadonlyMap<string, LocalTopLevelBinding>,
  typeChecker: TypeChecker,
  sourceFile: SourceFile,
  sourcePath: WorkspacePath,
  symbolId: string,
): RefactoringError | null {
  const closureConstNames = new Set(
    orderedBindings.filter((b) => Node.isVariableStatement(b.statement)).map((b) => b.name),
  );
  if (closureConstNames.size === 0) return null;

  const depsByName = new Map<string, readonly string[]>();
  for (const b of orderedBindings) {
    if (!closureConstNames.has(b.name)) continue;
    const refs = [...collectDirectReferencedLocalNames(b.statement, localBindings, typeChecker)].filter((r) =>
      closureConstNames.has(r),
    );
    depsByName.set(b.name, refs);
  }

  // Forward reference or cycle among const initializers breaks strict initialization order
  const indexByName = new Map(orderedBindings.map((b, i) => [b.name, i]));
  for (const b of orderedBindings) {
    const bIdx = indexByName.get(b.name) ?? 0;
    for (const dep of depsByName.get(b.name) ?? []) {
      const depIdx = indexByName.get(dep) ?? 0;
      if (depIdx >= bIdx) {
        return {
          code: "CIRCULAR_INITIALIZATION_BLOCKED",
          message: `Private const initializer '${b.name}' references '${dep}' in a non-acyclic or forward initialization order.`,
          evidence: {
            symbolId,
            file: sourcePath,
            position: getNodePosition(sourceFile, b.statement),
            dependencyChain: [b.name, dep],
          },
        };
      }
    }
  }
  return null;
}

function findSharedExternalReferrer(
  closureNames: ReadonlySet<string>,
  primaryName: string,
  localBindings: ReadonlyMap<string, LocalTopLevelBinding>,
  sourceFile: SourceFile,
  typeChecker: TypeChecker,
): { readonly privateName: string; readonly externalOwner: string } | null {
  const movedStatements = new Set<Statement>();
  for (const [name, binding] of localBindings.entries()) {
    if (name === primaryName || closureNames.has(name)) {
      movedStatements.add(binding.statement);
    }
  }
  for (const stmt of sourceFile.getStatements()) {
    if (movedStatements.has(stmt) || Node.isImportDeclaration(stmt)) continue;
    for (const id of stmt.getDescendantsOfKind(SyntaxKind.Identifier)) {
      if (isNonReferenceIdentifier(id)) continue;
      const sym = typeChecker.getSymbolAtLocation(id);
      if (sym !== undefined && closureNames.has(sym.getName())) {
        const ownerBinding = [...localBindings.values()].find((b) => b.statement === stmt);
        return { privateName: sym.getName(), externalOwner: ownerBinding?.name ?? "<top-level>" };
      }
    }
  }
  return null;
}

function collectBoundedPrivateBindings(params: {
  readonly sourceFile: SourceFile;
  readonly sourcePath: WorkspacePath;
  readonly symbolId: string;
  readonly primaryName: string;
  readonly primaryStatement: Statement;
  readonly initialPrivateHits: readonly LocalTopLevelBinding[];
  readonly localBindings: ReadonlyMap<string, LocalTopLevelBinding>;
  readonly typeChecker: TypeChecker;
  readonly maxSymbols: number;
}): Result<ReadonlyMap<string, LocalTopLevelBinding>, RefactoringError> {
  const {
    sourceFile,
    sourcePath,
    symbolId,
    primaryName,
    primaryStatement,
    initialPrivateHits,
    localBindings,
    typeChecker,
    maxSymbols,
  } = params;
  const collected = new Map<string, LocalTopLevelBinding>();
  const queue: LocalTopLevelBinding[] = [...initialPrivateHits];

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined || collected.has(current.name)) continue;

    const eligErr = checkPrivateBindingEligible(sourceFile, sourcePath, symbolId, current, typeChecker);
    if (eligErr !== null) return err(eligErr);

    collected.set(current.name, current);
    if (1 + collected.size > maxSymbols) {
      return err({
        code: "CLOSURE_LIMIT_EXCEEDED",
        message: `Moving '${primaryName}' with private closure requires >${String(maxSymbols)} symbols.`,
        evidence: {
          symbolId,
          file: sourcePath,
          position: getNodePosition(sourceFile, primaryStatement),
          dependencyChain: [primaryName, ...collected.keys()],
        },
      });
    }

    for (const refName of collectDirectReferencedLocalNames(current.statement, localBindings, typeChecker)) {
      if (refName === primaryName || collected.has(refName)) continue;
      const dep = localBindings.get(refName);
      if (dep !== undefined && !dep.isExported) queue.push(dep);
    }
  }
  return ok(collected);
}

export function resolveExclusivePrivateClosure(params: {
  readonly sourceFile: SourceFile;
  readonly sourcePath: WorkspacePath;
  readonly symbolId: string;
  readonly primaryName: string;
  readonly primaryStatement: Statement;
  readonly initialPrivateHits: readonly LocalTopLevelBinding[];
  readonly localBindings: ReadonlyMap<string, LocalTopLevelBinding>;
  readonly typeChecker: TypeChecker;
  readonly closureOptions: MoveClosureOptions;
}): Result<ResolvedPrivateClosure, RefactoringError> {
  const { sourceFile, sourcePath, symbolId, primaryName, primaryStatement, localBindings, typeChecker } = params;
  if (!Number.isInteger(params.closureOptions.maxSymbols) || params.closureOptions.maxSymbols < 1) {
    return err({
      code: "CLOSURE_LIMIT_EXCEEDED",
      message: `Move closure maxSymbols (${String(params.closureOptions.maxSymbols)}) must be an integer >= 1.`,
      evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, primaryStatement) },
    });
  }

  const collectedRes = collectBoundedPrivateBindings({
    ...params,
    maxSymbols: params.closureOptions.maxSymbols,
  });
  if (!collectedRes.ok) return collectedRes;
  const collected = collectedRes.value;

  const shared = findSharedExternalReferrer(
    new Set(collected.keys()),
    primaryName,
    localBindings,
    sourceFile,
    typeChecker,
  );
  if (shared !== null) {
    return err({
      code: "SHARED_PRIVATE_DEPENDENCY",
      message: `Private helper '${shared.privateName}' is shared with '${shared.externalOwner}' in '${sourcePath}' and cannot be moved exclusively with '${primaryName}'.`,
      evidence: {
        symbolId,
        file: sourcePath,
        position: getNodePosition(sourceFile, primaryStatement),
        dependencyChain: [primaryName, shared.privateName, shared.externalOwner],
      },
    });
  }

  const ordered = [...collected.values()].sort(
    (l, r) => l.statement.getStart() - r.statement.getStart(),
  );
  const initErr = detectCircularValueInitialization(
    ordered,
    localBindings,
    typeChecker,
    sourceFile,
    sourcePath,
    symbolId,
  );
  if (initErr !== null) return err(initErr);

  return ok({ bindings: ordered, names: ordered.map((b) => b.name) });
}
