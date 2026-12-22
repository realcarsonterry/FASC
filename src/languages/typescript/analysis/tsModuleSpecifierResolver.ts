import { Node, SyntaxKind, ts } from "ts-morph";
import type { CallExpression, Project, SourceFile } from "ts-morph";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";

export type ResolvedTsModuleTarget =
  | { readonly kind: "workspace"; readonly workspacePath: WorkspacePath }
  | { readonly kind: "external" }
  | { readonly kind: "unresolved" };

export interface TsModuleResolutionContext {
  readonly host: ts.ModuleResolutionHost;
  readonly cache: ts.ModuleResolutionCache;
}

function createProjectModuleResolutionHost(project: Project): ts.ModuleResolutionHost {
  const fsHost = project.getFileSystem();
  return {
    fileExists: (fileName: string): boolean => fsHost.fileExistsSync(fileName),
    readFile: (fileName: string): string | undefined => {
      try {
        return fsHost.readFileSync(fileName, "utf8");
      } catch {
        return undefined;
      }
    },
    directoryExists: (directoryName: string): boolean => fsHost.directoryExistsSync(directoryName),
    getCurrentDirectory: (): string => fsHost.getCurrentDirectory(),
    getDirectories: (directoryPath: string): string[] => {
      try {
        return fsHost
          .readDirSync(directoryPath)
          .filter((entry) => entry.isDirectory)
          .map((entry) => entry.name);
      } catch {
        return [];
      }
    },
    realpath: (filePath: string): string => {
      try {
        return fsHost.realpathSync(filePath);
      } catch {
        return filePath;
      }
    },
  };
}

export function createTsModuleResolutionContext(project: Project): TsModuleResolutionContext {
  const host = createProjectModuleResolutionHost(project);
  const cache = ts.createModuleResolutionCache(
    host.getCurrentDirectory?.() ?? "",
    (fileName) => (process.platform === "win32" ? fileName.toLowerCase() : fileName),
    project.getCompilerOptions(),
  );
  return { host, cache };
}

/**
 * Resolves a TS module specifier using TypeScript's own module resolution semantics
 * (never blind filename concatenation). Handles NodeNext `.js` -> `.ts`, tsconfig
 * `paths`/`baseUrl`, and global-script targets that lack top-level `import`/`export`
 * (where `ts-morph`'s symbol-based `getModuleSpecifierSourceFile()` returns undefined).
 */
export function resolveTsModuleSpecifierTarget(
  managedProject: ManagedTsProject,
  sourceFile: SourceFile,
  specifier: string,
  astTargetFile?: SourceFile,
  resolutionContext?: TsModuleResolutionContext,
): ResolvedTsModuleTarget {
  if (specifier.startsWith("node:")) {
    return { kind: "external" };
  }

  if (astTargetFile !== undefined) {
    const mapped = managedProject.resolveWorkspacePath(astTargetFile);
    if (mapped !== null) {
      return { kind: "workspace", workspacePath: mapped };
    }
    if (astTargetFile.isFromExternalLibrary()) {
      return { kind: "external" };
    }
  }

  const { host, cache } =
    resolutionContext ?? createTsModuleResolutionContext(sourceFile.getProject());
  const resolved = ts.resolveModuleName(
    specifier,
    sourceFile.getFilePath(),
    sourceFile.getProject().getCompilerOptions(),
    host,
    cache,
  );
  const resolvedModule = resolved.resolvedModule;
  if (resolvedModule === undefined) {
    return { kind: "unresolved" };
  }
  if (resolvedModule.isExternalLibraryImport === true) {
    return { kind: "external" };
  }

  const workspacePathResult = managedProject.boundary.toWorkspacePath(resolvedModule.resolvedFileName);
  if (workspacePathResult.ok && managedProject.getSourceFile(workspacePathResult.value) !== null) {
    return { kind: "workspace", workspacePath: workspacePathResult.value };
  }
  return { kind: "external" };
}

export function computeRelativeImportDepth(specifier: string): number | undefined {
  if (specifier === "." || specifier.startsWith("./")) {
    return 0;
  }
  if (specifier === ".." || specifier.startsWith("../")) {
    let depth = 0;
    for (const segment of specifier.split("/")) {
      if (segment === "..") {
        depth += 1;
      } else {
        break;
      }
    }
    return depth;
  }
  return undefined;
}

export function isSideEffectCallExpression(callExpr: CallExpression): boolean {
  const parent = callExpr.getParent();
  if (parent === undefined) {
    return false;
  }
  if (Node.isExpressionStatement(parent)) {
    return true;
  }
  if (Node.isAwaitExpression(parent)) {
    const grandParent = parent.getParent();
    return grandParent !== undefined && Node.isExpressionStatement(grandParent);
  }
  return false;
}

export function isUnshadowedGlobalRequire(callExpr: CallExpression): boolean {
  const expression = callExpr.getExpression();
  if (!Node.isIdentifier(expression) || expression.getText() !== "require") {
    return false;
  }
  const symbol = expression.getSymbol();
  if (symbol === undefined) {
    return true;
  }
  const containingFile = callExpr.getSourceFile();
  return !symbol
    .getDeclarations()
    .some((decl) => decl.getSourceFile() === containingFile && decl.getKind() !== SyntaxKind.SourceFile);
}

export function extractStaticStringLiteralArg(callExpr: CallExpression): string | null {
  const firstArg = callExpr.getArguments()[0];
  if (firstArg === undefined) {
    return null;
  }
  if (Node.isStringLiteral(firstArg) || Node.isNoSubstitutionTemplateLiteral(firstArg)) {
    return firstArg.getLiteralText();
  }
  return null;
}

export function isLikelyInternalTsSpecifier(
  managedProject: ManagedTsProject,
  specifier: string,
): boolean {
  if (specifier.startsWith(".") || specifier.startsWith("/")) {
    return true;
  }
  const paths = managedProject.getModuleResolutionConfig().paths;
  for (const pattern of Object.keys(paths)) {
    const starIndex = pattern.indexOf("*");
    if (starIndex < 0) {
      if (specifier === pattern) return true;
      continue;
    }
    const prefix = pattern.slice(0, starIndex);
    const suffix = pattern.slice(starIndex + 1);
    if (specifier.startsWith(prefix) && specifier.endsWith(suffix)) {
      return true;
    }
  }
  return false;
}
