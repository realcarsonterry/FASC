import { toOneBasedPosition, walkSyntaxTree } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { RefactoringError } from "../../contracts/public.js";
import type { ParsedPythonFile, PythonProjectContext } from "../runtime/pythonProjectContext.js";
import type {
  PythonFileIndex,
  PythonTopLevelDecl,
  PythonTransformProjectIndex,
} from "./pythonModuleIndex.js";

const DYNAMIC_CALL_BUILTINS: ReadonlySet<string> = new Set([
  "getattr",
  "setattr",
  "delattr",
  "hasattr",
  "globals",
  "locals",
  "vars",
  "eval",
  "exec",
  "compile",
  "__import__",
]);

const DYNAMIC_REFLECTION_ATTRS: ReadonlySet<string> = new Set([
  "__dict__",
  "__getattribute__",
  "__setattr__",
  "__delattr__",
  "__globals__",
  "__subclasses__",
]);

const DYNAMIC_MODULE_HOOKS: ReadonlySet<string> = new Set(["__getattr__", "__dir__"]);

export const COMMON_PYTHON_BUILTINS: ReadonlySet<string> = new Set([
  "ArithmeticError", "AssertionError", "AttributeError", "BaseException", "BlockingIOError",
  "BrokenPipeError", "BufferError", "BytesWarning", "ChildProcessError", "ConnectionAbortedError",
  "ConnectionError", "ConnectionRefusedError", "ConnectionResetError", "DeprecationWarning",
  "EOFError", "Ellipsis", "EnvironmentError", "Exception", "False", "FileExistsError",
  "FileNotFoundError", "FloatingPointError", "FutureWarning", "GeneratorExit", "IOError",
  "ImportError", "ImportWarning", "IndentationError", "IndexError", "InterruptedError",
  "IsADirectoryError", "KeyError", "KeyboardInterrupt", "LookupError", "MemoryError",
  "ModuleNotFoundError", "NameError", "None", "NotADirectoryError", "NotImplemented",
  "NotImplementedError", "OSError", "OverflowError", "PendingDeprecationWarning",
  "PermissionError", "ProcessLookupError", "RecursionError", "ReferenceError", "ResourceWarning",
  "RuntimeError", "RuntimeWarning", "StopAsyncIteration", "StopIteration", "SyntaxError",
  "SyntaxWarning", "SystemError", "SystemExit", "TabError", "TimeoutError", "True", "TypeError",
  "UnboundLocalError", "UnicodeDecodeError", "UnicodeEncodeError", "UnicodeError",
  "UnicodeTranslateError", "UnicodeWarning", "UserWarning", "ValueError", "Warning",
  "ZeroDivisionError",
  "abs", "aiter", "all", "anext", "any", "ascii", "bin", "bool", "breakpoint", "bytearray",
  "bytes", "callable", "chr", "classmethod", "complex", "dict", "dir", "divmod", "enumerate",
  "filter", "float", "format", "frozenset", "getattr", "globals", "hasattr", "hash", "help",
  "hex", "id", "input", "int", "isinstance", "issubclass", "iter", "len", "list", "locals",
  "map", "max", "memoryview", "min", "next", "object", "oct", "open", "ord", "pow", "print",
  "property", "range", "repr", "reversed", "round", "set", "setattr", "slice", "sorted",
  "staticmethod", "str", "sum", "super", "tuple", "type", "vars", "zip",
]);

export function checkPythonFilesSyntaxAndTruncation(
  context: PythonProjectContext,
  target: PythonTopLevelDecl,
  operationLabel = "renameSymbol",
): RefactoringError | null {
  if (context.truncated) {
    return {
      code: "UNSAFE_REFERENCE_PATTERN",
      message:
        `Python file scanner reached the maximum entry/file bound; refusing native ${operationLabel} because all consumers cannot be statically proven (use verified_patch instead).`,
      evidence: { symbolId: target.symbolId, file: target.file },
    };
  }
  for (const file of context.files) {
    if (file.tree.rootNode.hasError) {
      return {
        code: "UNSAFE_REFERENCE_PATTERN",
        message: `Python file '${file.workspacePath}' contains syntax errors; refusing native ${operationLabel} fail-closed (use verified_patch instead).`,
        evidence: { symbolId: target.symbolId, file: file.workspacePath },
      };
    }
  }
  return null;
}

function collectImportlibAliases(fileIndex: PythonFileIndex): {
  readonly moduleAliases: ReadonlySet<string>;
  readonly importFnAliases: ReadonlySet<string>;
  readonly sysAliases: ReadonlySet<string>;
} {
  const moduleAliases = new Set<string>(["importlib"]);
  const importFnAliases = new Set<string>();
  const sysAliases = new Set<string>(["sys"]);

  for (const imp of fileIndex.imports) {
    if (imp.kind === "module_import" && imp.localName !== null) {
      if (imp.dottedModule === "importlib") moduleAliases.add(imp.localName);
      if (imp.dottedModule === "sys") sysAliases.add(imp.localName);
    } else if (imp.kind === "from_symbol" && imp.dottedModule === "importlib" && imp.localName !== null) {
      if (imp.origName === "import_module" || imp.origName === "reload") {
        importFnAliases.add(imp.localName);
      }
    }
  }
  return { moduleAliases, importFnAliases, sysAliases };
}

function inspectDynamicCallNode(
  file: ParsedPythonFile,
  callNode: SyntaxNode,
  aliases: ReturnType<typeof collectImportlibAliases>,
  target: PythonTopLevelDecl,
  operationLabel: string,
): RefactoringError | null {
  const fnNode = callNode.childForFieldName("function");
  if (fnNode === null) return null;
  const pos = toOneBasedPosition(callNode.startPosition);

  if (fnNode.type === "identifier") {
    if (DYNAMIC_CALL_BUILTINS.has(fnNode.text) || aliases.importFnAliases.has(fnNode.text)) {
      return {
        code: "UNSAFE_DYNAMIC_USAGE",
        message: `File '${file.workspacePath}' calls dynamic reflection/execution primitive '${fnNode.text}(...)'; refusing Python native ${operationLabel} fail-closed (use verified_patch instead).`,
        evidence: { symbolId: target.symbolId, file: file.workspacePath, position: pos },
      };
    }
  } else if (fnNode.type === "attribute") {
    const obj = fnNode.childForFieldName("object")?.text ?? "";
    const attr = fnNode.childForFieldName("attribute")?.text ?? "";
    if (aliases.moduleAliases.has(obj) && (attr === "import_module" || attr === "reload")) {
      return {
        code: "UNSAFE_DYNAMIC_USAGE",
        message: `File '${file.workspacePath}' calls '${obj}.${attr}(...)'; refusing Python native ${operationLabel} fail-closed (use verified_patch instead).`,
        evidence: { symbolId: target.symbolId, file: file.workspacePath, position: pos },
      };
    }
  }
  return null;
}

export function checkPythonFileDynamicAndReflection(
  fileIndex: PythonFileIndex,
  target: PythonTopLevelDecl,
  operationLabel = "renameSymbol",
): RefactoringError | null {
  const { file } = fileIndex;
  for (const imp of fileIndex.imports) {
    if (imp.dottedModule === "inspect" || imp.dottedModule?.startsWith("inspect.") === true) {
      return {
        code: "UNSAFE_DYNAMIC_USAGE",
        message: `File '${file.workspacePath}' imports 'inspect' reflection module; refusing Python native ${operationLabel} fail-closed (use verified_patch instead).`,
        evidence: { symbolId: target.symbolId, file: file.workspacePath, position: imp.position },
      };
    }
  }

  const aliases = collectImportlibAliases(fileIndex);
  let foundError: RefactoringError | null = null;
  walkSyntaxTree(file.tree.rootNode, (node) => {
    if (foundError !== null) return false;
    if (node.type === "call") {
      foundError = inspectDynamicCallNode(file, node, aliases, target, operationLabel);
      return foundError === null;
    }
    if (node.type === "attribute") {
      const obj = node.childForFieldName("object")?.text ?? "";
      const attr = node.childForFieldName("attribute")?.text ?? "";
      if (DYNAMIC_REFLECTION_ATTRS.has(attr) || (aliases.sysAliases.has(obj) && attr === "modules")) {
        foundError = {
          code: "UNSAFE_DYNAMIC_USAGE",
          message: `File '${file.workspacePath}' accesses dynamic reflection attribute '${obj}.${attr}'; refusing Python native ${operationLabel} fail-closed (use verified_patch instead).`,
          evidence: {
            symbolId: target.symbolId,
            file: file.workspacePath,
            position: toOneBasedPosition(node.startPosition),
          },
        };
        return false;
      }
    }
    return true;
  });
  return foundError;
}

export function checkPythonExposedModuleHooksAndDunderAll(
  projectIndex: PythonTransformProjectIndex,
  exposedFiles: ReadonlySet<WorkspacePath>,
  target: PythonTopLevelDecl,
  operationLabel = "renameSymbol",
): RefactoringError | null {
  for (const filePath of exposedFiles) {
    const fileIndex = projectIndex.fileIndexByPath.get(filePath);
    if (fileIndex === undefined) continue;
    if (fileIndex.dunderAll.kind === "dynamic") {
      return {
        code: "UNSAFE_DYNAMIC_USAGE",
        message: `File '${filePath}' defines a dynamic __all__ (${fileIndex.dunderAll.reason}); refusing Python native ${operationLabel} fail-closed (use verified_patch instead).`,
        evidence: { symbolId: target.symbolId, file: filePath, position: fileIndex.dunderAll.position },
      };
    }
    for (const decl of fileIndex.decls) {
      if (decl.topLevel && DYNAMIC_MODULE_HOOKS.has(decl.shortName)) {
        return {
          code: "UNSAFE_DYNAMIC_USAGE",
          message: `Exposed module '${filePath}' defines dynamic module hook '${decl.shortName}'; refusing Python native ${operationLabel} fail-closed (use verified_patch instead).`,
          evidence: { symbolId: target.symbolId, file: filePath, position: decl.position },
        };
      }
    }
  }
  return null;
}

export function checkPythonWildcardAndImportTimingSafety(
  projectIndex: PythonTransformProjectIndex,
  exposedFiles: ReadonlySet<WorkspacePath>,
  scopeFiles: ReadonlySet<WorkspacePath>,
  target: PythonTopLevelDecl,
  operationLabel = "renameSymbol",
): RefactoringError | null {
  for (const fileIndex of projectIndex.fileIndexByPath.values()) {
    const inScope = scopeFiles.has(fileIndex.file.workspacePath);
    for (const imp of fileIndex.imports) {
      if (imp.kind === "wildcard") {
        const targetsExposed = imp.targetFile !== null && exposedFiles.has(imp.targetFile);
        if (inScope || targetsExposed || imp.isUnresolvedInternal) {
          return {
            code: "UNSAFE_REFERENCE_PATTERN",
            message: `Wildcard import 'from ${imp.rawSpecifier} import *' in '${fileIndex.file.workspacePath}' obscures static symbol bindings; refusing Python native ${operationLabel} fail-closed (use verified_patch instead).`,
            evidence: { symbolId: target.symbolId, file: fileIndex.file.workspacePath, position: imp.position },
          };
        }
      }
      if (imp.isUnresolvedInternal && (inScope || target.isExported)) {
        return {
          code: "UNSAFE_REFERENCE_PATTERN",
          message: `Unresolved internal import '${imp.rawSpecifier}' in '${fileIndex.file.workspacePath}' prevents proving all consumers statically; refusing Python native ${operationLabel} fail-closed (use verified_patch instead).`,
          evidence: { symbolId: target.symbolId, file: fileIndex.file.workspacePath, position: imp.position },
        };
      }
      if (!imp.isTopLevel && imp.targetFile !== null && exposedFiles.has(imp.targetFile)) {
        return {
          code: "UNSAFE_REFERENCE_PATTERN",
          message: `Non-top-level import from '${imp.rawSpecifier}' in '${fileIndex.file.workspacePath}' has dynamic import timing; refusing Python native ${operationLabel} fail-closed (use verified_patch instead).`,
          evidence: { symbolId: target.symbolId, file: fileIndex.file.workspacePath, position: imp.position },
        };
      }
    }
  }
  return null;
}

function fileUsesUnboundIdentifier(file: ParsedPythonFile, ident: string): boolean {
  let found = false;
  walkSyntaxTree(file.tree.rootNode, (node) => {
    if (found) return false;
    if (node.type === "string" || node.type === "comment") return false;
    if (node.type === "identifier" && node.text === ident) {
      const parent = node.parent;
      if (parent?.type === "attribute" && parent.childForFieldName("attribute")?.id === node.id) {
        return false;
      }
      if (parent?.type === "keyword_argument" && parent.childForFieldName("name")?.id === node.id) {
        return false;
      }
      found = true;
      return false;
    }
    return true;
  });
  return found;
}

function checkTopLevelConflicts(params: {
  readonly projectIndex: PythonTransformProjectIndex;
  readonly exposedFiles: ReadonlySet<WorkspacePath>;
  readonly target: PythonTopLevelDecl;
  readonly newName: string;
}): RefactoringError | null {
  const { projectIndex, exposedFiles, target, newName } = params;
  const isBuiltinName = COMMON_PYTHON_BUILTINS.has(newName);

  for (const filePath of exposedFiles) {
    const fileIndex = projectIndex.fileIndexByPath.get(filePath);
    if (fileIndex === undefined) continue;
    if (fileIndex.allTopLevelBindings.has(newName)) {
      return {
        code: "SYMBOL_NAME_CONFLICT",
        message: `Module '${filePath}' already binds top-level name '${newName}'.`,
        evidence: { symbolId: target.symbolId, file: filePath },
      };
    }
    if (
      fileIndex.dunderAll.kind === "static" &&
      fileIndex.dunderAll.entries.some((entry) => entry.value === newName)
    ) {
      return {
        code: "SYMBOL_NAME_CONFLICT",
        message: `Module '${filePath}' already lists '${newName}' in __all__.`,
        evidence: { symbolId: target.symbolId, file: filePath },
      };
    }
    if (fileIndex.duplicateOrConditionalNames.has(target.shortName)) {
      return {
        code: "UNSUPPORTED_DECLARATION_MERGING",
        message: `Symbol '${target.shortName}' is bound multiple times or conditionally in '${filePath}'; refusing native renameSymbol fail-closed.`,
        evidence: { symbolId: target.symbolId, file: filePath },
      };
    }
    if (isBuiltinName && fileUsesUnboundIdentifier(fileIndex.file, newName)) {
      return {
        code: "SYMBOL_NAME_CONFLICT",
        message: `Renaming '${target.shortName}' to '${newName}' would shadow Python builtin '${newName}' referenced in '${filePath}'.`,
        evidence: { symbolId: target.symbolId, file: filePath },
      };
    }
  }
  return null;
}

export function runPythonRenameSafetyGuards(params: {
  readonly context: PythonProjectContext;
  readonly projectIndex: PythonTransformProjectIndex;
  readonly exposedFiles: ReadonlySet<WorkspacePath>;
  readonly scopeFiles: ReadonlySet<WorkspacePath>;
  readonly target: PythonTopLevelDecl;
  readonly newName: string;
}): RefactoringError | null {
  const { context, projectIndex, exposedFiles, scopeFiles, target, newName } = params;

  const baseErr =
    checkPythonFilesSyntaxAndTruncation(context, target, "renameSymbol") ??
    checkPythonExposedModuleHooksAndDunderAll(projectIndex, exposedFiles, target, "renameSymbol") ??
    checkPythonWildcardAndImportTimingSafety(projectIndex, exposedFiles, scopeFiles, target, "renameSymbol") ??
    checkTopLevelConflicts({ projectIndex, exposedFiles, target, newName });
  if (baseErr !== null) return baseErr;

  const filesToScanDynamic = target.isExported
    ? [...projectIndex.fileIndexByPath.values()]
    : [...scopeFiles]
        .map((p) => projectIndex.fileIndexByPath.get(p))
        .filter((f): f is PythonFileIndex => f !== undefined);

  for (const fileIndex of filesToScanDynamic) {
    const dynErr = checkPythonFileDynamicAndReflection(fileIndex, target, "renameSymbol");
    if (dynErr !== null) return dynErr;
  }
  return null;
}
