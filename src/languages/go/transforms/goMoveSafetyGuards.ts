import { collectComments, walkSyntaxTree } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { RefactoringError } from "../../contracts/public.js";
import type { GoProjectContext, ParsedGoFile } from "../runtime/goProjectContext.js";
import type {
  GoModuleIndex,
  GoPackageScopeIndex,
  GoParsedImportSpec,
  GoTopLevelDecl,
} from "./goPackageIndex.js";

const UNSAFE_DYNAMIC_DIRECTIVES = ["//go:linkname ", "//export ", "//go:embed "] as const;
const POSITION_SENSITIVE_RUNTIME_CALLS = new Set(["Caller", "Callers", "FuncForPC"]);

export function validateGoMovableFunction(
  sourceFile: ParsedGoFile,
  target: GoTopLevelDecl,
): Result<void, RefactoringError> {
  if (target.isDuplicate) {
    return err({
      code: "UNSUPPORTED_DECLARATION_MERGING",
      message: `Duplicate Go declaration '${target.qualifiedName}' in '${target.file}' is not supported for native moveSymbol.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    });
  }
  if (target.kind === "function" && target.shortName === "init") {
    return err({
      code: "TOP_LEVEL_SIDE_EFFECT_BLOCKED",
      message: "Go 'init' functions have file-order-dependent package initialization semantics and cannot be moved.",
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    });
  }
  if (target.kind === "function" && target.shortName === "main" && sourceFile.packageName === "main") {
    return err({
      code: "UNSUPPORTED_SYMBOL_KIND",
      message: "Go entrypoint 'main' in 'package main' cannot be moved.",
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    });
  }
  if (
    target.kind !== "function" ||
    target.declNode.type !== "function_declaration" ||
    target.declNode.parent?.type !== "source_file"
  ) {
    return err({
      code: "UNSUPPORTED_SYMBOL_KIND",
      message: `Go native moveSymbol only supports standalone top-level functions; '${target.qualifiedName}' (${target.kind}) is unsupported.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    });
  }
  if (target.declNode.childForFieldName("body") === null) {
    return err({
      code: "UNSAFE_DYNAMIC_USAGE",
      message: `Bodyless Go function declaration '${target.shortName}' (assembly or linkname stub) cannot be moved safely.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    });
  }
  return ok(undefined);
}

function checkFileDirectivesAndImports(
  file: ParsedGoFile,
  moduleIndex: GoModuleIndex,
  target: GoTopLevelDecl,
): RefactoringError | null {
  for (const comment of collectComments(file.tree.rootNode)) {
    const trimmed = comment.text.trim();
    if (trimmed.startsWith("//line ") || trimmed.startsWith("/*line ")) {
      return {
        code: "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
        message: `File '${file.workspacePath}' contains a //line directive; refusing Go moveSymbol fail-closed.`,
        evidence: { symbolId: target.symbolId, file: file.workspacePath },
      };
    }
    for (const prefix of UNSAFE_DYNAMIC_DIRECTIVES) {
      if (trimmed.startsWith(prefix)) {
        return {
          code: "UNSAFE_DYNAMIC_USAGE",
          message: `File '${file.workspacePath}' contains compiler directive '${prefix.trim()}'; refusing Go moveSymbol fail-closed.`,
          evidence: { symbolId: target.symbolId, file: file.workspacePath },
        };
      }
    }
  }

  for (const imp of moduleIndex.importsByFile.get(file.workspacePath) ?? []) {
    if (imp.importPath === "C") {
      return {
        code: "UNSAFE_DYNAMIC_USAGE",
        message: `File '${file.workspacePath}' uses cgo (import "C"); refusing Go moveSymbol fail-closed.`,
        evidence: { symbolId: target.symbolId, file: file.workspacePath },
      };
    }
    if (imp.importPath === "reflect") {
      return {
        code: "UNSAFE_DYNAMIC_USAGE",
        message: `File '${file.workspacePath}' imports 'reflect'; refusing Go moveSymbol fail-closed.`,
        evidence: { symbolId: target.symbolId, file: file.workspacePath },
      };
    }
    if (imp.isDot) {
      return {
        code: "UNSAFE_REFERENCE_PATTERN",
        message: `File '${file.workspacePath}' uses dot import '. "${imp.importPath}"'; refusing Go moveSymbol fail-closed.`,
        evidence: { symbolId: target.symbolId, file: file.workspacePath },
      };
    }
    if (imp.isBlank) {
      return {
        code: "TOP_LEVEL_SIDE_EFFECT_BLOCKED",
        message: `File '${file.workspacePath}' contains side-effect blank import '_ "${imp.importPath}"'; refusing Go moveSymbol to preserve initialization order.`,
        evidence: { symbolId: target.symbolId, file: file.workspacePath },
      };
    }
  }
  return null;
}

function hasVarInitOrderRisk(varDeclNode: SyntaxNode, targetName: string): string | null {
  let reason: string | null = null;
  walkSyntaxTree(varDeclNode, (node) => {
    if (reason !== null || node.type !== "var_spec") return;
    const valueNode = node.childForFieldName("value");
    if (valueNode === null) return;
    walkSyntaxTree(valueNode, (inner) => {
      if (reason !== null) return;
      if (inner.type === "call_expression") {
        reason = "contains a function call in a package-level var initializer";
      } else if (inner.type === "func_literal") {
        reason = "contains a function literal in a package-level var initializer";
      } else if (inner.type === "identifier" && inner.text === targetName) {
        reason = `references '${targetName}' in a package-level var initializer`;
      }
    });
  });
  return reason;
}

function checkPackageInitOrderRisks(
  targetPkg: GoPackageScopeIndex,
  target: GoTopLevelDecl,
): RefactoringError | null {
  for (const file of targetPkg.files) {
    const root = file.tree.rootNode;
    for (let i = 0; i < root.namedChildCount; i += 1) {
      const child = root.namedChild(i);
      if (child === null) continue;
      if (child.type === "function_declaration" && child.childForFieldName("name")?.text === "init") {
        return {
          code: "TOP_LEVEL_SIDE_EFFECT_BLOCKED",
          message: `Package '${targetPkg.packageName}' defines init() in '${file.workspacePath}'; refusing Go moveSymbol because moving imports or declarations may alter initialization order.`,
          evidence: { symbolId: target.symbolId, file: file.workspacePath },
        };
      }
      if (child.type === "var_declaration") {
        const risk = hasVarInitOrderRisk(child, target.shortName);
        if (risk !== null) {
          return {
            code: "TOP_LEVEL_SIDE_EFFECT_BLOCKED",
            message: `Package '${targetPkg.packageName}' (${file.workspacePath}) ${risk}; refusing Go moveSymbol to preserve package initialization order.`,
            evidence: { symbolId: target.symbolId, file: file.workspacePath },
          };
        }
      }
    }
  }
  return null;
}

function checkPositionSensitiveCallsInFunction(
  sourceFile: ParsedGoFile,
  sourceImports: readonly GoParsedImportSpec[],
  target: GoTopLevelDecl,
): RefactoringError | null {
  const runtimeAliases = new Set(
    sourceImports
      .filter((imp) => imp.importPath === "runtime" && imp.localName !== null)
      .map((imp) => imp.localName as string),
  );
  if (runtimeAliases.size === 0) return null;

  let hitCall: string | null = null;
  walkSyntaxTree(target.declNode, (node) => {
    if (hitCall !== null || node.type !== "selector_expression") return;
    const operand = node.childForFieldName("operand");
    const field = node.childForFieldName("field")?.text;
    if (
      operand !== null &&
      operand.type === "identifier" &&
      runtimeAliases.has(operand.text) &&
      field !== undefined &&
      POSITION_SENSITIVE_RUNTIME_CALLS.has(field)
    ) {
      hitCall = `${operand.text}.${field}`;
    }
  });

  if (hitCall !== null) {
    return {
      code: "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
      message: `Function '${target.shortName}' calls '${hitCall}', which depends on source file path or line numbers.`,
      evidence: { symbolId: target.symbolId, file: sourceFile.workspacePath, position: target.position },
    };
  }
  return null;
}

export function checkGoMovePackageSafety(params: {
  readonly context: GoProjectContext;
  readonly moduleIndex: GoModuleIndex;
  readonly targetPkg: GoPackageScopeIndex;
  readonly sourceFile: ParsedGoFile;
  readonly targetFile: ParsedGoFile | undefined;
  readonly target: GoTopLevelDecl;
}): RefactoringError | null {
  const { context, moduleIndex, targetPkg, sourceFile, targetFile, target } = params;
  if (context.truncated) {
    return {
      code: "UNSAFE_REFERENCE_PATTERN",
      message: "Go file scanner reached the maximum file bound; refusing native moveSymbol fail-closed.",
      evidence: { symbolId: target.symbolId, file: sourceFile.workspacePath },
    };
  }

  const touchedFiles = targetFile !== undefined ? [sourceFile, targetFile] : [sourceFile];
  for (const file of touchedFiles) {
    if (file.tree.rootNode.hasError) {
      return {
        code: "UNSAFE_REFERENCE_PATTERN",
        message: `Go file '${file.workspacePath}' contains syntax errors; refusing native moveSymbol until syntax is valid.`,
        evidence: { symbolId: target.symbolId, file: file.workspacePath },
      };
    }
  }

  if (targetFile !== undefined && targetFile.packageName !== sourceFile.packageName) {
    return {
      code: "INVALID_TARGET_PATH",
      message: `Cross-package Go moveSymbol is not supported: source '${sourceFile.workspacePath}' declares 'package ${sourceFile.packageName}' while target '${targetFile.workspacePath}' declares 'package ${targetFile.packageName}'.`,
      evidence: { symbolId: target.symbolId, file: targetFile.workspacePath },
    };
  }

  const initErr = checkPackageInitOrderRisks(targetPkg, target);
  if (initErr !== null) return initErr;

  for (const file of touchedFiles) {
    const fileErr = checkFileDirectivesAndImports(file, moduleIndex, target);
    if (fileErr !== null) return fileErr;
  }

  const sourceImports = moduleIndex.importsByFile.get(sourceFile.workspacePath) ?? [];
  return checkPositionSensitiveCallsInFunction(sourceFile, sourceImports, target);
}

function filterAndValidateTargetImports(params: {
  readonly targetPkg: GoPackageScopeIndex;
  readonly target: GoTopLevelDecl;
  readonly targetFile: ParsedGoFile;
  readonly targetImports: readonly GoParsedImportSpec[];
  readonly neededImports: readonly GoParsedImportSpec[];
}): Result<readonly GoParsedImportSpec[], RefactoringError> {
  const { targetPkg, target, targetFile, targetImports, neededImports } = params;
  const importsToAdd: GoParsedImportSpec[] = [];
  for (const needed of neededImports) {
    const byLocal = targetImports.find((imp) => imp.localName !== null && imp.localName === needed.localName);
    if (byLocal !== undefined) {
      if (byLocal.importPath !== needed.importPath) {
        return err({
          code: "TARGET_SYMBOL_CONFLICT",
          message: `Import alias conflict in '${targetFile.workspacePath}': '${needed.localName ?? ""}' already refers to '${byLocal.importPath}', cannot import '${needed.importPath}'.`,
          evidence: { symbolId: target.symbolId, file: targetFile.workspacePath },
        });
      }
      continue;
    }
    const byPath = targetImports.find((imp) => imp.importPath === needed.importPath);
    if (byPath !== undefined) {
      return err({
        code: "TARGET_SYMBOL_CONFLICT",
        message: `Target Go file '${targetFile.workspacePath}' already imports '${needed.importPath}' under different local name '${byPath.localName ?? ""}' (needed '${needed.localName ?? ""}').`,
        evidence: { symbolId: target.symbolId, file: targetFile.workspacePath },
      });
    }
    if (needed.localName !== null && targetPkg.topLevelDeclsByName.has(needed.localName)) {
      return err({
        code: "TARGET_SYMBOL_CONFLICT",
        message: `Adding import '${needed.importPath}' as '${needed.localName}' into '${targetFile.workspacePath}' would shadow package-level symbol '${needed.localName}'.`,
        evidence: { symbolId: target.symbolId, file: targetFile.workspacePath },
      });
    }
    importsToAdd.push(needed);
  }
  return ok(importsToAdd);
}

export function checkGoMoveTargetConflicts(params: {
  readonly targetPkg: GoPackageScopeIndex;
  readonly moduleIndex: GoModuleIndex;
  readonly target: GoTopLevelDecl;
  readonly targetFile: ParsedGoFile | undefined;
  readonly neededImports: readonly GoParsedImportSpec[];
  readonly freePackageIdentifiers: ReadonlySet<string>;
}): Result<readonly GoParsedImportSpec[], RefactoringError> {
  const { targetPkg, moduleIndex, target, targetFile, neededImports, freePackageIdentifiers } = params;
  if (targetFile === undefined) return ok(neededImports);

  const targetDecls = moduleIndex.declsByFile.get(targetFile.workspacePath) ?? [];
  const conflictingDecl = targetDecls.find((decl) => decl.shortName === target.shortName);
  if (conflictingDecl !== undefined) {
    return err({
      code: "TARGET_SYMBOL_CONFLICT",
      message: `Target Go file '${targetFile.workspacePath}' already declares top-level symbol '${target.shortName}'.`,
      evidence: { symbolId: target.symbolId, file: targetFile.workspacePath, position: conflictingDecl.position },
    });
  }

  const targetImports = moduleIndex.importsByFile.get(targetFile.workspacePath) ?? [];
  for (const imp of targetImports) {
    if (imp.localName === target.shortName) {
      return err({
        code: "TARGET_SYMBOL_CONFLICT",
        message: `Target Go file '${targetFile.workspacePath}' imports '${imp.importPath}' under name '${imp.localName}', conflicting with moved function '${target.shortName}'.`,
        evidence: { symbolId: target.symbolId, file: targetFile.workspacePath },
      });
    }
    if (imp.localName !== null && freePackageIdentifiers.has(imp.localName)) {
      return err({
        code: "TARGET_SYMBOL_CONFLICT",
        message: `Target Go file '${targetFile.workspacePath}' imports '${imp.importPath}' as '${imp.localName}', which would shadow package identifier '${imp.localName}' referenced by '${target.shortName}'.`,
        evidence: { symbolId: target.symbolId, file: targetFile.workspacePath },
      });
    }
  }

  return filterAndValidateTargetImports({ targetPkg, target, targetFile, targetImports, neededImports });
}
