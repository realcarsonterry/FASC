import crypto from "node:crypto";
import { toOneBasedPosition, walkSyntaxTree } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import type { ProjectRootPath } from "../../../shared/languageId.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  RawFileDependencyFact,
  RawPackageDependencyFact,
  UnifiedResidualUnknown,
  UnifiedSourcePosition,
} from "../../contracts/public.js";
import type { GoProjectContext, ParsedGoFile } from "../runtime/goProjectContext.js";

export interface ParsedGoImport {
  readonly importPath: string;
  readonly alias: string | null;
  readonly isDot: boolean;
  readonly isBlank: boolean;
  readonly position: UnifiedSourcePosition;
  readonly resolvedPackageDir: ProjectRootPath | null;
}

export interface GoImportExtractionResult {
  /**
   * Go imports target packages rather than individual files; Tier 0 static import
   * extraction never fabricates file-to-file edges via `representativeFileByPackageDir`.
   */
  readonly dependencies: readonly RawFileDependencyFact[];
  readonly packageDependencies: readonly RawPackageDependencyFact[];
  readonly unresolvedUnknowns: readonly UnifiedResidualUnknown[];
  readonly importsByFile: ReadonlyMap<WorkspacePath, readonly ParsedGoImport[]>;
}

function unquoteGoStringLiteral(raw: string): string {
  if (
    raw.length >= 2 &&
    ((raw.startsWith("\"") && raw.endsWith("\"")) || (raw.startsWith("`") && raw.endsWith("`")))
  ) {
    return raw.slice(1, -1);
  }
  return raw;
}

function makeUnresolvedUnknownId(file: WorkspacePath, importPath: string, line: number): string {
  const hash = crypto
    .createHash("sha256")
    .update(`${file}|unresolved_import|${importPath}|${line}`)
    .digest("hex")
    .slice(0, 10);
  return `unk:go:unresolved:${hash}`;
}

export function extractFileGoImports(
  file: ParsedGoFile,
  context: GoProjectContext,
): readonly ParsedGoImport[] {
  const imports: ParsedGoImport[] = [];
  walkSyntaxTree(file.tree.rootNode, (node: SyntaxNode) => {
    if (node.type !== "import_spec") return;
    const pathNode = node.childForFieldName("path");
    if (pathNode === null) return;
    const importPath = unquoteGoStringLiteral(pathNode.text).trim();
    if (importPath.length === 0) return;

    const nameNode = node.childForFieldName("name");
    const isDot = nameNode !== null && nameNode.type === "dot";
    const isBlank =
      nameNode !== null && (nameNode.type === "blank_identifier" || nameNode.text === "_");
    const alias =
      nameNode !== null && !isDot && !isBlank && nameNode.text.length > 0 ? nameNode.text : null;

    imports.push({
      importPath,
      alias,
      isDot,
      isBlank,
      position: toOneBasedPosition(node.startPosition),
      resolvedPackageDir: context.resolveInternalImportToPackageDir(importPath),
    });
  });
  return imports;
}

function isInternalModuleImport(importPath: string, modulePath: string): boolean {
  return importPath === modulePath || importPath.startsWith(`${modulePath}/`);
}

function comparePackageFacts(
  left: RawPackageDependencyFact,
  right: RawPackageDependencyFact,
): number {
  const byFile = compareWorkspacePaths(left.sourceFile, right.sourceFile);
  if (byFile !== 0) return byFile;
  if (left.fromPackage !== right.fromPackage) {
    return left.fromPackage < right.fromPackage ? -1 : 1;
  }
  if (left.toPackage !== right.toPackage) {
    return left.toPackage < right.toPackage ? -1 : 1;
  }
  const leftLine = left.detail?.position.line ?? 0;
  const rightLine = right.detail?.position.line ?? 0;
  return leftLine - rightLine;
}

export function extractGoImportFacts(context: GoProjectContext): GoImportExtractionResult {
  const importsByFile = new Map<WorkspacePath, readonly ParsedGoImport[]>();
  const unresolvedUnknowns: UnifiedResidualUnknown[] = [];
  const packageDependencies: RawPackageDependencyFact[] = [];

  for (const file of context.files) {
    const fileImports = extractFileGoImports(file, context);
    importsByFile.set(file.workspacePath, fileImports);

    for (const imp of fileImports) {
      if (imp.resolvedPackageDir !== null) {
        if (file.graphPackageId === imp.resolvedPackageDir) {
          continue;
        }
        packageDependencies.push({
          fromPackage: file.graphPackageId,
          toPackage: imp.resolvedPackageDir,
          sourceFile: file.workspacePath,
          detail: {
            form: "static",
            sideEffectOnly: imp.isBlank,
            position: imp.position,
          },
        });
        continue;
      }

      if (isInternalModuleImport(imp.importPath, context.config.modulePath)) {
        unresolvedUnknowns.push({
          id: makeUnresolvedUnknownId(file.workspacePath, imp.importPath, imp.position.line),
          category: "unresolved_import",
          rawCategory: "go_unresolved_internal_package",
          severity: "warning",
          file: file.workspacePath,
          position: imp.position,
          reason: `Internal Go package import '${imp.importPath}' could not be resolved to any scanned package directory in module '${context.config.modulePath}'.`,
          impact: "Package-level dependency graph and impact analysis may be incomplete for this import.",
          suggestedAction:
            "Verify the package directory exists and is not excluded by vendor/testdata or active Go build constraints.",
        });
      }
    }
  }

  packageDependencies.sort(comparePackageFacts);
  return {
    dependencies: [],
    packageDependencies,
    unresolvedUnknowns,
    importsByFile,
  };
}
