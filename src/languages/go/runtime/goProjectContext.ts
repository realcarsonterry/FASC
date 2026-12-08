import { resolveProjectRoot } from "../../../platform/fs/projectRootResolver.js";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { ManagedSyntaxTree, SyntaxNode, TreeSitterRuntime } from "../../../platform/treesitter/index.js";
import type { ProjectRootPath } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { LanguagePortError, ProjectUnitDescriptor } from "../../contracts/public.js";
import { scanGoProjectFiles } from "./goFileScanner.js";
import type { ScannedGoFile } from "./goFileScanner.js";
import { inspectGoProjectConfig, makeGoError } from "./goModParser.js";
import type { GoProjectConfigInfo } from "./goModParser.js";

export interface ParsedGoFile {
  readonly workspacePath: WorkspacePath;
  readonly absolutePath: string;
  readonly content: string;
  readonly isTestFile: boolean;
  readonly packageDir: ProjectRootPath;
  readonly packageName: string;
  readonly isExternalTestPackage: boolean;
  /** Graph package node key: packageDir for normal packages, `<packageDir>#test` for `package foo_test`. */
  readonly graphPackageId: string;
  readonly tree: ManagedSyntaxTree;
}

export interface GoProjectContext {
  readonly workspaceRootAbs: string;
  readonly projectRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly config: GoProjectConfigInfo;
  readonly files: readonly ParsedGoFile[];
  readonly fileByPath: ReadonlyMap<WorkspacePath, ParsedGoFile>;
  readonly filesByPackageDir: ReadonlyMap<ProjectRootPath, readonly ParsedGoFile[]>;
  readonly representativeFileByPackageDir: ReadonlyMap<ProjectRootPath, WorkspacePath>;
  readonly truncated: boolean;
  resolveInternalImportToPackageDir(importPath: string): ProjectRootPath | null;
  dispose(): void;
}

function extractDeclaredPackageName(rootNode: SyntaxNode): string {
  for (let i = 0; i < rootNode.namedChildCount; i += 1) {
    const child = rootNode.namedChild(i);
    if (child !== null && child.type === "package_clause") {
      for (let j = 0; j < child.namedChildCount; j += 1) {
        const inner = child.namedChild(j);
        if (inner !== null && inner.type === "package_identifier") {
          return inner.text;
        }
      }
    }
  }
  return "main";
}

function buildPackageDirIndex(files: readonly ParsedGoFile[]): {
  readonly filesByPackageDir: ReadonlyMap<ProjectRootPath, readonly ParsedGoFile[]>;
  readonly representativeFileByPackageDir: ReadonlyMap<ProjectRootPath, WorkspacePath>;
} {
  const byDir = new Map<ProjectRootPath, ParsedGoFile[]>();
  for (const file of files) {
    const list = byDir.get(file.packageDir);
    if (list !== undefined) list.push(file);
    else byDir.set(file.packageDir, [file]);
  }

  const repByDir = new Map<ProjectRootPath, WorkspacePath>();
  for (const [pkgDir, pkgFiles] of byDir) {
    pkgFiles.sort((left, right) => compareWorkspacePaths(left.workspacePath, right.workspacePath));
    const nonTest = pkgFiles.find((item) => !item.isTestFile);
    const chosen = nonTest ?? pkgFiles[0];
    if (chosen !== undefined) {
      repByDir.set(pkgDir, chosen.workspacePath);
    }
  }
  return { filesByPackageDir: byDir, representativeFileByPackageDir: repByDir };
}

function resolveImportToPkgDir(
  importPath: string,
  modulePath: string,
  projectRootPath: ProjectRootPath,
  knownPackageDirs: ReadonlyMap<ProjectRootPath, readonly ParsedGoFile[]>,
): ProjectRootPath | null {
  if (importPath === modulePath) {
    return knownPackageDirs.has(projectRootPath) ? projectRootPath : null;
  }
  const prefix = `${modulePath}/`;
  if (!importPath.startsWith(prefix)) {
    return null;
  }
  const subRel = importPath.slice(prefix.length);
  if (subRel.length === 0 || subRel.includes("..")) {
    return null;
  }
  const candidate = (
    projectRootPath === "." ? subRel : `${projectRootPath}/${subRel}`
  ) as ProjectRootPath;
  return knownPackageDirs.has(candidate) ? candidate : null;
}

function disposeTrees(trees: readonly ManagedSyntaxTree[]): void {
  for (const tree of trees) {
    try {
      tree.dispose();
    } catch {
      continue;
    }
  }
}

async function parseScannedFiles(
  runtime: TreeSitterRuntime,
  scanned: readonly ScannedGoFile[],
): Promise<Result<readonly ParsedGoFile[], LanguagePortError>> {
  const parsed: ParsedGoFile[] = [];
  const allocatedTrees: ManagedSyntaxTree[] = [];

  for (const file of scanned) {
    const treeRes = await runtime.parseSource("go", file.content);
    if (!treeRes.ok) {
      disposeTrees(allocatedTrees);
      return err(
        makeGoError(
          "SESSION_OPEN_FAILED",
          `Failed to parse Go source '${file.workspacePath}': ${treeRes.error.message}`,
          treeRes.error.code,
        ),
      );
    }
    allocatedTrees.push(treeRes.value);
    const packageName = extractDeclaredPackageName(treeRes.value.rootNode);
    const isExternalTestPackage = file.isTestFile && packageName.endsWith("_test");
    const graphPackageId = isExternalTestPackage ? `${file.packageDir}#test` : file.packageDir;
    parsed.push({
      workspacePath: file.workspacePath,
      absolutePath: file.absolutePath,
      content: file.content,
      isTestFile: file.isTestFile,
      packageDir: file.packageDir,
      packageName,
      isExternalTestPackage,
      graphPackageId,
      tree: treeRes.value,
    });
  }

  return ok(parsed);
}

export async function openGoProjectContext(
  runtime: TreeSitterRuntime,
  workspaceRootAbs: string,
  projectUnit: ProjectUnitDescriptor,
): Promise<Result<GoProjectContext, LanguagePortError>> {
  const boundaryRes = createWorkspaceBoundary(workspaceRootAbs);
  if (!boundaryRes.ok) {
    return err(
      makeGoError("SESSION_OPEN_FAILED", boundaryRes.error.message, boundaryRes.error.code),
    );
  }
  const projectRootRes = resolveProjectRoot(boundaryRes.value.canonicalRoot, projectUnit.rootPath);
  if (!projectRootRes.ok) {
    return err(
      makeGoError("SESSION_OPEN_FAILED", projectRootRes.error.message, projectRootRes.error.code),
    );
  }
  const configRes = inspectGoProjectConfig(boundaryRes.value, projectUnit.rootPath);
  if (!configRes.ok) return configRes;

  const scannedRes = scanGoProjectFiles(boundaryRes.value, projectRootRes.value);
  if (!scannedRes.ok) return scannedRes;

  const parsedRes = await parseScannedFiles(runtime, scannedRes.value.files);
  if (!parsedRes.ok) return parsedRes;

  const files = parsedRes.value;
  const fileByPath = new Map<WorkspacePath, ParsedGoFile>(
    files.map((item) => [item.workspacePath, item]),
  );
  const { filesByPackageDir, representativeFileByPackageDir } = buildPackageDirIndex(files);
  let disposed = false;

  return ok({
    workspaceRootAbs: boundaryRes.value.canonicalRoot,
    projectRootAbs: projectRootRes.value,
    projectUnit,
    config: configRes.value,
    files,
    fileByPath,
    filesByPackageDir,
    representativeFileByPackageDir,
    truncated: scannedRes.value.truncated,
    resolveInternalImportToPackageDir: (importPath: string) =>
      resolveImportToPkgDir(
        importPath,
        configRes.value.modulePath,
        projectUnit.rootPath,
        filesByPackageDir,
      ),
    dispose(): void {
      if (disposed) return;
      disposed = true;
      disposeTrees(files.map((item) => item.tree));
    },
  });
}
