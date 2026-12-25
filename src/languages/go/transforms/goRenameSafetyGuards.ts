import { collectComments, walkSyntaxTree } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { RefactoringError } from "../../contracts/public.js";
import type { GoProjectContext, ParsedGoFile } from "../runtime/goProjectContext.js";
import type {
  GoModuleIndex,
  GoPackageScopeIndex,
  GoTopLevelDecl,
} from "./goPackageIndex.js";

const STDLIB_INTERFACE_METHOD_NAMES = new Set<string>([
  "Error",
  "String",
  "GoString",
  "Read",
  "Write",
  "Close",
  "Seek",
  "Flush",
  "ServeHTTP",
  "MarshalJSON",
  "UnmarshalJSON",
  "MarshalText",
  "UnmarshalText",
  "MarshalBinary",
  "UnmarshalBinary",
  "Scan",
  "Value",
  "Len",
  "Less",
  "Swap",
  "Format",
  "Open",
  "Stat",
  "ReadFrom",
  "WriteTo",
  "Deadline",
  "Done",
  "Err",
  "RoundTrip",
  "Unwrap",
  "Is",
  "As",
]);

export function checkBuildAndSyntaxSafety(
  context: GoProjectContext,
  scopeFiles: readonly ParsedGoFile[],
  symbolId: string,
  sourcePath: WorkspacePath,
): RefactoringError | null {
  if (context.buildSelection.unresolvedConditions.length > 0) {
    return {
      code: "UNSAFE_REFERENCE_PATTERN",
      message: `BUILD_CONTEXT_UNRESOLVED: Go build participation cannot be statically confirmed for ${String(context.buildSelection.unresolvedPaths.length)} file(s); refusing native renameSymbol fail-closed (${context.buildSelection.unresolvedConditions.join("; ")}).`,
      evidence: { symbolId, file: sourcePath },
    };
  }
  if (context.truncated) {
    return {
      code: "UNSAFE_REFERENCE_PATTERN",
      message: "Go file scanner reached the maximum file bound; refusing native renameSymbol because all references cannot be statically proven.",
      evidence: { symbolId, file: sourcePath },
    };
  }
  for (const file of scopeFiles) {
    if (file.tree.rootNode.hasError) {
      return {
        code: "UNSAFE_REFERENCE_PATTERN",
        message: `Go file '${file.workspacePath}' contains syntax errors; refusing native renameSymbol until syntax is valid.`,
        evidence: { symbolId, file: file.workspacePath },
      };
    }
  }
  return null;
}

function hasUnsafeCompilerDirective(file: ParsedGoFile): string | null {
  for (const comment of collectComments(file.tree.rootNode)) {
    const trimmed = comment.text.trim();
    if (trimmed.startsWith("//go:linkname ") || trimmed.startsWith("//export ")) {
      return trimmed.split(/\s+/)[0] ?? trimmed;
    }
  }
  return null;
}

function hasReflectByNameCall(file: ParsedGoFile): boolean {
  let found = false;
  walkSyntaxTree(file.tree.rootNode, (node) => {
    if (found || node.type !== "selector_expression") return;
    const field = node.childForFieldName("field")?.text;
    if (field === "MethodByName" || field === "FieldByName") found = true;
  });
  return found;
}

function checkFileImportsAndDirectives(
  file: ParsedGoFile,
  moduleIndex: GoModuleIndex,
  target: GoTopLevelDecl,
): RefactoringError | null {
  const directive = hasUnsafeCompilerDirective(file);
  if (directive !== null) {
    return {
      code: "UNSAFE_DYNAMIC_USAGE",
      message: `File '${file.workspacePath}' contains compiler directive '${directive}', which binds symbol names outside static Go AST semantics.`,
      evidence: { symbolId: target.symbolId, file: file.workspacePath },
    };
  }
  for (const imp of moduleIndex.importsByFile.get(file.workspacePath) ?? []) {
    if (imp.importPath === "C") {
      return {
        code: "UNSAFE_DYNAMIC_USAGE",
        message: `File '${file.workspacePath}' uses cgo (import "C"); refusing native renameSymbol fail-closed.`,
        evidence: { symbolId: target.symbolId, file: file.workspacePath },
      };
    }
    if (imp.importPath === "reflect") {
      return {
        code: "UNSAFE_DYNAMIC_USAGE",
        message: `File '${file.workspacePath}' imports 'reflect'; refusing native renameSymbol fail-closed because runtime reflection may bind to '${target.shortName}'.`,
        evidence: { symbolId: target.symbolId, file: file.workspacePath },
      };
    }
    if (imp.isDot) {
      return {
        code: "UNSAFE_REFERENCE_PATTERN",
        message: `File '${file.workspacePath}' uses dot import '. "${imp.importPath}"'; refusing native renameSymbol fail-closed.`,
        evidence: { symbolId: target.symbolId, file: file.workspacePath },
      };
    }
  }
  return null;
}

export function checkDynamicAndDirectiveSafety(
  context: GoProjectContext,
  moduleIndex: GoModuleIndex,
  target: GoTopLevelDecl,
  scopeFiles: readonly ParsedGoFile[],
): RefactoringError | null {
  for (const file of scopeFiles) {
    const fileErr = checkFileImportsAndDirectives(file, moduleIndex, target);
    if (fileErr !== null) return fileErr;
  }
  if (!target.isExported) return null;

  for (const file of context.files) {
    const imports = moduleIndex.importsByFile.get(file.workspacePath) ?? [];
    if (imports.some((imp) => imp.importPath === "reflect") && hasReflectByNameCall(file)) {
      return {
        code: "UNSAFE_DYNAMIC_USAGE",
        message: `Module file '${file.workspacePath}' uses name-based reflection (MethodByName/FieldByName); refusing exported symbol rename fail-closed.`,
        evidence: { symbolId: target.symbolId, file: file.workspacePath },
      };
    }
  }
  return null;
}

function hasBlankInterfaceCheckForOwner(file: ParsedGoFile, ownerName: string): boolean {
  let found = false;
  walkSyntaxTree(file.tree.rootNode, (node: SyntaxNode) => {
    if (found || node.type !== "var_spec") return;
    if (node.namedChild(0)?.text !== "_") return;
    const valueNode = node.childForFieldName("value");
    if (valueNode === null) return;
    walkSyntaxTree(valueNode, (inner) => {
      if ((inner.type === "type_identifier" || inner.type === "identifier") && inner.text === ownerName) {
        found = true;
      }
    });
  });
  return found;
}

function checkOwnerEmbeddingAndBlankAssertion(
  packagesToCheck: readonly GoPackageScopeIndex[],
  targetPkg: GoPackageScopeIndex,
  target: GoTopLevelDecl,
  ownerName: string,
  scopeFiles: readonly ParsedGoFile[],
): RefactoringError | null {
  const ownerStruct = targetPkg.structsByName.get(ownerName);
  if (ownerStruct !== undefined && ownerStruct.embeddedTypes.length > 0) {
    return {
      code: "UNSAFE_REFERENCE_PATTERN",
      message: `Receiver struct '${ownerName}' embeds type(s) [${ownerStruct.embeddedTypes.join(", ")}]; promoted method sets cannot be statically verified at Tier 0.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    };
  }
  for (const pkg of packagesToCheck) {
    for (const structInfo of pkg.structsByName.values()) {
      if (structInfo.embeddedTypes.includes(ownerName)) {
        return {
          code: "UNSAFE_REFERENCE_PATTERN",
          message: `Receiver type '${ownerName}' is embedded in struct '${structInfo.typeName}'; promoted calls to '${target.shortName}' cannot be safely rewritten at Tier 0.`,
          evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
        };
      }
    }
  }
  for (const file of scopeFiles) {
    if (hasBlankInterfaceCheckForOwner(file, ownerName)) {
      return {
        code: "UNSAFE_REFERENCE_PATTERN",
        message: `File '${file.workspacePath}' contains an interface satisfaction assertion involving '${ownerName}'; refusing method rename fail-closed.`,
        evidence: { symbolId: target.symbolId, file: file.workspacePath },
      };
    }
  }
  return null;
}

function checkMethodInterfaceAndEmbeddingSafety(
  moduleIndex: GoModuleIndex,
  targetPkg: GoPackageScopeIndex,
  target: GoTopLevelDecl,
  scopeFiles: readonly ParsedGoFile[],
): RefactoringError | null {
  const ownerName = target.ownerName;
  if (ownerName === undefined || ownerName.length === 0) {
    return {
      code: "UNSAFE_REFERENCE_PATTERN",
      message: `Could not statically determine receiver type for method '${target.qualifiedName}'.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    };
  }
  if (target.isExported && STDLIB_INTERFACE_METHOD_NAMES.has(target.shortName)) {
    return {
      code: "UNSAFE_REFERENCE_PATTERN",
      message: `Exported method '${target.qualifiedName}' matches standard library interface method '${target.shortName}' and may be satisfied implicitly.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    };
  }

  const packagesToCheck = target.isExported ? [...moduleIndex.packageByKey.values()] : [targetPkg];
  for (const pkg of packagesToCheck) {
    for (const [ifaceName, methods] of pkg.interfaceMethods) {
      if (methods.includes(target.shortName)) {
        return {
          code: "UNSAFE_REFERENCE_PATTERN",
          message: `Method '${target.qualifiedName}' matches interface '${ifaceName}.${target.shortName}' in package '${pkg.packageName}'; refusing rename because Go interface satisfaction is implicit.`,
          evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
        };
      }
    }
  }

  return checkOwnerEmbeddingAndBlankAssertion(packagesToCheck, targetPkg, target, ownerName, scopeFiles);
}

export function checkInterfaceAndEmbeddingSafety(
  moduleIndex: GoModuleIndex,
  targetPkg: GoPackageScopeIndex,
  target: GoTopLevelDecl,
  scopeFiles: readonly ParsedGoFile[],
): RefactoringError | null {
  if (target.kind === "method") {
    return checkMethodInterfaceAndEmbeddingSafety(moduleIndex, targetPkg, target, scopeFiles);
  }
  if (target.kind !== "struct" && target.kind !== "interface" && target.kind !== "type") {
    return null;
  }
  const packagesToCheck = target.isExported ? [...moduleIndex.packageByKey.values()] : [targetPkg];
  for (const pkg of packagesToCheck) {
    for (const structInfo of pkg.structsByName.values()) {
      if (structInfo.embeddedTypes.includes(target.shortName)) {
        return {
          code: "UNSAFE_REFERENCE_PATTERN",
          message: `Type '${target.shortName}' is anonymously embedded in struct '${structInfo.typeName}' (creating an implicit field name '${target.shortName}'); refusing rename fail-closed.`,
          evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
        };
      }
    }
  }
  return null;
}
