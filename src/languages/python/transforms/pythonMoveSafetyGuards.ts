import { toOneBasedPosition, walkSyntaxTree } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { RefactoringError } from "../../contracts/public.js";
import type { PythonProjectContext } from "../runtime/pythonProjectContext.js";
import type {
  PythonFileIndex,
  PythonParsedImport,
  PythonTopLevelDecl,
  PythonTransformProjectIndex,
} from "./pythonModuleIndex.js";
import { checkPythonMoveCycleIntroduced } from "./pythonMoveCycleCheck.js";
import type { PythonMovedFunctionDeps } from "./pythonMoveDependencies.js";
import {
  checkPythonExposedModuleHooksAndDunderAll,
  checkPythonFileDynamicAndReflection,
  checkPythonFilesSyntaxAndTruncation,
  checkPythonWildcardAndImportTimingSafety,
} from "./pythonRenameSafetyGuards.js";

const FALLBACK_HINT = "(use verified_patch instead)";

const SAFE_TOP_LEVEL_TYPES: ReadonlySet<string> = new Set([
  "import_statement",
  "import_from_statement",
  "future_import_statement",
  "function_definition",
  "class_definition",
  "decorated_definition",
  "comment",
]);

function isSafeTopLevelIf(node: SyntaxNode): boolean {
  const cond = node.childForFieldName("condition")?.text.replace(/\s+/g, "") ?? "";
  return (
    cond === "TYPE_CHECKING" ||
    cond.endsWith(".TYPE_CHECKING") ||
    cond === '__name__=="__main__"' ||
    cond === "__name__=='__main__'"
  );
}

function checkTopLevelSideEffects(
  fileIndex: PythonFileIndex,
  target: PythonTopLevelDecl,
): RefactoringError | null {
  for (const child of fileIndex.file.tree.rootNode.namedChildren) {
    if (child === null || SAFE_TOP_LEVEL_TYPES.has(child.type)) continue;
    if (child.type === "if_statement" && isSafeTopLevelIf(child)) continue;
    if (child.type === "expression_statement") {
      const expr = child.firstNamedChild;
      if (expr?.type === "string" || expr?.type === "assignment") continue;
    }
    return {
      code: "TOP_LEVEL_SIDE_EFFECT_BLOCKED",
      message: `Module '${fileIndex.file.workspacePath}' contains top-level executable statement '${child.type}' that may depend on import order; refusing Python native moveSymbol fail-closed ${FALLBACK_HINT}.`,
      evidence: {
        symbolId: target.symbolId,
        file: fileIndex.file.workspacePath,
        position: toOneBasedPosition(child.startPosition),
      },
    };
  }
  return null;
}

export function isEquivalentPythonImport(left: PythonParsedImport, right: PythonParsedImport): boolean {
  return (
    left.kind === right.kind &&
    left.dottedModule === right.dottedModule &&
    left.origName === right.origName &&
    left.localName === right.localName &&
    left.isTypeChecking === right.isTypeChecking
  );
}

export function fileHasFutureAnnotations(fileIndex: PythonFileIndex): boolean {
  return fileIndex.imports.some((imp) => imp.isFutureImport && imp.origName === "annotations");
}

function checkTargetDirectConflicts(
  targetFileIndex: PythonFileIndex,
  targetFile: WorkspacePath,
  target: PythonTopLevelDecl,
  deps: PythonMovedFunctionDeps,
): RefactoringError | null {
  const inStaticAll =
    targetFileIndex.dunderAll.kind === "static" &&
    targetFileIndex.dunderAll.entries.some((entry) => entry.value === target.shortName);
  if (targetFileIndex.allTopLevelBindings.has(target.shortName) || inStaticAll) {
    return {
      code: "TARGET_SYMBOL_CONFLICT",
      message: `Target Python module '${targetFile}' already defines or exports '${target.shortName}' ${FALLBACK_HINT}.`,
      evidence: { symbolId: target.symbolId, file: targetFile },
    };
  }
  for (const builtinName of deps.usedBuiltins) {
    if (targetFileIndex.allTopLevelBindings.has(builtinName)) {
      return {
        code: "TARGET_SYMBOL_CONFLICT",
        message: `Target Python module '${targetFile}' shadows builtin '${builtinName}' used by '${target.shortName}' ${FALLBACK_HINT}.`,
        evidence: { symbolId: target.symbolId, file: targetFile },
      };
    }
  }
  return null;
}

function checkTargetImportConflicts(
  targetFileIndex: PythonFileIndex,
  targetFile: WorkspacePath,
  target: PythonTopLevelDecl,
  deps: PythonMovedFunctionDeps,
): RefactoringError | null {
  for (const imp of deps.requiredSourceImports) {
    if (imp.localName === null || !targetFileIndex.allTopLevelBindings.has(imp.localName)) continue;
    const matched = targetFileIndex.imports.some(
      (existing) => existing.isTopLevel && isEquivalentPythonImport(existing, imp),
    );
    if (!matched) {
      return {
        code: "TARGET_SYMBOL_CONFLICT",
        message: `Target Python module '${targetFile}' already binds '${imp.localName}' to a different symbol than required by '${target.shortName}' ${FALLBACK_HINT}.`,
        evidence: { symbolId: target.symbolId, file: targetFile },
      };
    }
  }
  for (const exp of deps.requiredSourceExports) {
    if (!targetFileIndex.allTopLevelBindings.has(exp.shortName)) continue;
    const alreadyImports = targetFileIndex.imports.some(
      (existing) =>
        existing.isTopLevel &&
        existing.kind === "from_symbol" &&
        existing.targetFile === target.file &&
        existing.origName === exp.shortName &&
        existing.localName === exp.shortName,
    );
    if (!alreadyImports) {
      return {
        code: "TARGET_SYMBOL_CONFLICT",
        message: `Target Python module '${targetFile}' already binds '${exp.shortName}' needed from '${target.file}' ${FALLBACK_HINT}.`,
        evidence: { symbolId: target.symbolId, file: targetFile },
      };
    }
  }
  return null;
}

function checkTargetFileConflicts(params: {
  readonly sourceFileIndex: PythonFileIndex;
  readonly targetFileIndex: PythonFileIndex | undefined;
  readonly targetFile: WorkspacePath;
  readonly target: PythonTopLevelDecl;
  readonly deps: PythonMovedFunctionDeps;
}): RefactoringError | null {
  const { sourceFileIndex, targetFileIndex, targetFile, target, deps } = params;
  if (targetFileIndex === undefined) return null;

  const conflict =
    checkTargetDirectConflicts(targetFileIndex, targetFile, target, deps) ??
    checkTargetImportConflicts(targetFileIndex, targetFile, target, deps);
  if (conflict !== null) return conflict;

  if (
    deps.hasTypeAnnotations &&
    fileHasFutureAnnotations(sourceFileIndex) &&
    !fileHasFutureAnnotations(targetFileIndex)
  ) {
    return {
      code: "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
      message: `Source module '${target.file}' uses 'from __future__ import annotations' while existing target '${targetFile}' does not; moving annotated function '${target.shortName}' would change annotation evaluation semantics ${FALLBACK_HINT}.`,
      evidence: { symbolId: target.symbolId, file: targetFile },
    };
  }
  return null;
}

function extractDottedChain(node: SyntaxNode): readonly string[] | null {
  if (node.type === "identifier") return [node.text];
  if (node.type === "attribute") {
    const obj = node.childForFieldName("object");
    const attr = node.childForFieldName("attribute");
    if (obj === null || attr === null) return null;
    const prefix = extractDottedChain(obj);
    return prefix !== null ? [...prefix, attr.text] : null;
  }
  return null;
}

function matchesAnyModulePath(
  chain: readonly string[],
  modulePaths: readonly (readonly string[])[],
): boolean {
  return modulePaths.some(
    (p) => p.length === chain.length && p.every((seg, i) => seg === chain[i]),
  );
}

function inspectConsumerNodeForModuleAccess(params: {
  readonly node: SyntaxNode;
  readonly filePath: WorkspacePath;
  readonly target: PythonTopLevelDecl;
  readonly sourceModPaths: readonly (readonly string[])[];
  readonly effectivePreserveReExport: boolean;
}): RefactoringError | null {
  const { node, filePath, target, sourceModPaths, effectivePreserveReExport } = params;
  if (node.type === "attribute") {
    const obj = node.childForFieldName("object");
    const attr = node.childForFieldName("attribute");
    const objChain = obj !== null ? extractDottedChain(obj) : null;
    if (
      objChain !== null &&
      matchesAnyModulePath(objChain, sourceModPaths) &&
      attr?.text === target.shortName &&
      !effectivePreserveReExport
    ) {
      return {
        code: "UNSAFE_REFERENCE_PATTERN",
        message: `Consumer '${filePath}' accesses '${objChain.join(".")}.${target.shortName}' via module import while preserveReExport is false; enable preserveReExport or use verified_patch instead.`,
        evidence: { symbolId: target.symbolId, file: filePath, position: toOneBasedPosition(node.startPosition) },
      };
    }
    return null;
  }
  if (node.type === "identifier" && node.parent?.type !== "attribute") {
    if (matchesAnyModulePath([node.text], sourceModPaths)) {
      return {
        code: "UNSAFE_REFERENCE_PATTERN",
        message: `Imported module alias '${node.text}' for '${target.file}' escapes as a value in '${filePath}'; refusing Python native moveSymbol fail-closed ${FALLBACK_HINT}.`,
        evidence: { symbolId: target.symbolId, file: filePath, position: toOneBasedPosition(node.startPosition) },
      };
    }
  }
  return null;
}

function checkConsumerModuleAccesses(params: {
  readonly projectIndex: PythonTransformProjectIndex;
  readonly target: PythonTopLevelDecl;
  readonly effectivePreserveReExport: boolean;
}): RefactoringError | null {
  const { projectIndex, target, effectivePreserveReExport } = params;
  for (const fileIndex of projectIndex.fileIndexByPath.values()) {
    const filePath = fileIndex.file.workspacePath;
    if (filePath === target.file) continue;

    const sourceModPaths = fileIndex.imports
      .filter(
        (imp) =>
          imp.isTopLevel &&
          imp.targetFile === target.file &&
          (imp.kind === "module_import" || imp.kind === "from_submodule") &&
          imp.dottedAccessPath.length > 0,
      )
      .map((imp) => imp.dottedAccessPath);
    if (sourceModPaths.length === 0) continue;

    let foundErr: RefactoringError | null = null;
    walkSyntaxTree(fileIndex.file.tree.rootNode, (node) => {
      if (foundErr !== null) return false;
      if (node.type === "import_statement" || node.type === "import_from_statement") return false;
      foundErr = inspectConsumerNodeForModuleAccess({
        node,
        filePath,
        target,
        sourceModPaths,
        effectivePreserveReExport,
      });
      return foundErr === null;
    });
    if (foundErr !== null) return foundErr;
  }
  return null;
}

function collectMoveScopeFiles(
  projectIndex: PythonTransformProjectIndex,
  sourceFile: WorkspacePath,
  targetFile: WorkspacePath,
  updatedConsumerFiles: ReadonlySet<WorkspacePath>,
): { readonly exposedFiles: ReadonlySet<WorkspacePath>; readonly scopeFiles: ReadonlySet<WorkspacePath> } {
  const exposedFiles = new Set<WorkspacePath>([sourceFile]);
  if (projectIndex.fileIndexByPath.has(targetFile)) exposedFiles.add(targetFile);
  for (const consumer of updatedConsumerFiles) exposedFiles.add(consumer);

  const scopeFiles = new Set<WorkspacePath>(exposedFiles);
  for (const fileIndex of projectIndex.fileIndexByPath.values()) {
    if (fileIndex.imports.some((imp) => imp.targetFile === sourceFile || imp.targetFile === targetFile)) {
      scopeFiles.add(fileIndex.file.workspacePath);
    }
  }
  return { exposedFiles, scopeFiles };
}

function scanMoveDynamicUsage(
  projectIndex: PythonTransformProjectIndex,
  scopeFiles: ReadonlySet<WorkspacePath>,
  target: PythonTopLevelDecl,
): RefactoringError | null {
  const targets = target.isExported
    ? [...projectIndex.fileIndexByPath.values()]
    : [...scopeFiles]
        .map((p) => projectIndex.fileIndexByPath.get(p))
        .filter((f): f is PythonFileIndex => f !== undefined);
  for (const fileIndex of targets) {
    const dynErr = checkPythonFileDynamicAndReflection(fileIndex, target, "moveSymbol");
    if (dynErr !== null) return dynErr;
  }
  return null;
}

export function runPythonMoveSafetyGuards(params: {
  readonly context: PythonProjectContext;
  readonly projectIndex: PythonTransformProjectIndex;
  readonly sourceFileIndex: PythonFileIndex;
  readonly targetFile: WorkspacePath;
  readonly target: PythonTopLevelDecl;
  readonly deps: PythonMovedFunctionDeps;
  readonly effectivePreserveReExport: boolean;
  readonly updatedConsumerFiles: ReadonlySet<WorkspacePath>;
}): RefactoringError | null {
  const {
    context,
    projectIndex,
    sourceFileIndex,
    targetFile,
    target,
    deps,
    effectivePreserveReExport,
    updatedConsumerFiles,
  } = params;
  const targetFileIndex = projectIndex.fileIndexByPath.get(targetFile);
  const { exposedFiles, scopeFiles } = collectMoveScopeFiles(
    projectIndex,
    target.file,
    targetFile,
    updatedConsumerFiles,
  );

  return (
    checkPythonFilesSyntaxAndTruncation(context, target, "moveSymbol") ??
    checkPythonExposedModuleHooksAndDunderAll(projectIndex, exposedFiles, target, "moveSymbol") ??
    checkPythonWildcardAndImportTimingSafety(projectIndex, exposedFiles, scopeFiles, target, "moveSymbol") ??
    scanMoveDynamicUsage(projectIndex, scopeFiles, target) ??
    checkTargetFileConflicts({ sourceFileIndex, targetFileIndex, targetFile, target, deps }) ??
    checkTopLevelSideEffects(sourceFileIndex, target) ??
    (targetFileIndex !== undefined ? checkTopLevelSideEffects(targetFileIndex, target) : null) ??
    checkConsumerModuleAccesses({ projectIndex, target, effectivePreserveReExport }) ??
    checkPythonMoveCycleIntroduced({
      projectIndex,
      target,
      targetFile,
      deps,
      effectivePreserveReExport,
      updatedConsumerFiles,
    })
  );
}
