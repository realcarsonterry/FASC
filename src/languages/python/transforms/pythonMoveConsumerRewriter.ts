import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import { ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  PlannedImportUpdate,
  PlannedImportUpdateKind,
  RefactoringError,
} from "../../contracts/public.js";
import type {
  PythonFileIndex,
  PythonParsedImport,
  PythonTopLevelDecl,
  PythonTransformProjectIndex,
} from "./pythonModuleIndex.js";
import {
  applyLineRangeEdits,
  buildImportRemovalOrSplitEdit,
  getNodeEndLine,
  normalizePythonSourceToLf,
  restorePythonBomAndLineEndings,
} from "./pythonMoveFunctionBlock.js";
import type { LineRangeEdit } from "./pythonMoveFunctionBlock.js";
import { computePythonImportSpecifier } from "./pythonMoveValidation.js";
import type { PythonRewrittenFile } from "./pythonRenameFileIo.js";

function classifyImportUpdateKind(
  fileIndex: PythonFileIndex,
  imp: PythonParsedImport,
): PlannedImportUpdateKind {
  if (imp.isTypeChecking) return "type-import";
  if (imp.isAliased) return "aliased-import";
  const isInit = fileIndex.file.workspacePath.endsWith("/__init__.py");
  if (isInit) {
    const exported =
      fileIndex.dunderAll.kind === "static"
        ? fileIndex.dunderAll.entries.some((e) => e.value === imp.localName)
        : imp.localName !== null && !imp.localName.startsWith("_");
    if (exported) return "re-export";
  }
  return "value-import";
}

function buildSingleConsumerStmtEdit(params: {
  readonly filePath: WorkspacePath;
  readonly lfText: string;
  readonly lines: readonly string[];
  readonly stmt: SyntaxNode;
  readonly stmtImports: readonly PythonParsedImport[];
  readonly target: PythonTopLevelDecl;
  readonly targetSpec: string;
}): Result<LineRangeEdit, RefactoringError> {
  const { filePath, lfText, lines, stmt, stmtImports, target, targetSpec } = params;
  const allItems = stmt.childrenForFieldName("name").filter((n): n is SyntaxNode => n !== null);
  const removeIds = new Set(stmtImports.map((i) => i.itemNode!.id));
  const modNode = stmt.childForFieldName("module_name");

  if (removeIds.size === allItems.length && modNode !== null) {
    const startLine = stmt.startPosition.row;
    const endLine = getNodeEndLine(stmt);
    const stmtLines = lines.slice(startLine, endLine + 1);
    const modRowOffset = modNode.startPosition.row - startLine;
    const rowText = stmtLines[modRowOffset] ?? "";
    stmtLines[modRowOffset] =
      rowText.slice(0, modNode.startPosition.column) +
      targetSpec +
      rowText.slice(modNode.endPosition.column);
    return ok({ startLine, endLine, replacementLines: stmtLines });
  }

  const indent = (lines[stmt.startPosition.row] ?? "").match(/^(\s*)/)?.[1] ?? "";
  const addedLines = stmtImports.map((imp) => {
    const itemText =
      imp.isAliased && imp.localName !== null
        ? `${target.shortName} as ${imp.localName}`
        : target.shortName;
    return `${indent}from ${targetSpec} import ${itemText}`;
  });
  return buildImportRemovalOrSplitEdit({
    file: filePath,
    symbolId: target.symbolId,
    lfText,
    stmtNode: stmt,
    removeItemIds: removeIds,
    appendLinesAfter: addedLines,
  });
}

function groupImportsByStatement(
  imports: readonly PythonParsedImport[],
): ReadonlyMap<number, { readonly stmt: SyntaxNode; readonly imports: PythonParsedImport[] }> {
  const byStmt = new Map<number, { readonly stmt: SyntaxNode; readonly imports: PythonParsedImport[] }>();
  for (const imp of imports) {
    const entry = byStmt.get(imp.stmtNode.id) ?? { stmt: imp.stmtNode, imports: [] };
    entry.imports.push(imp);
    byStmt.set(imp.stmtNode.id, entry);
  }
  return byStmt;
}

function rewriteSingleConsumerFile(params: {
  readonly fileIndex: PythonFileIndex;
  readonly projectIndex: PythonTransformProjectIndex;
  readonly target: PythonTopLevelDecl;
  readonly targetDottedModule: string;
}): Result<
  { readonly rewritten: PythonRewrittenFile; readonly updates: readonly PlannedImportUpdate[] } | null,
  RefactoringError
> {
  const { fileIndex, projectIndex, target, targetDottedModule } = params;
  const matching = fileIndex.imports.filter(
    (imp) =>
      imp.isTopLevel &&
      imp.kind === "from_symbol" &&
      imp.targetFile === target.file &&
      imp.origName === target.shortName &&
      imp.itemNode !== null,
  );
  if (matching.length === 0) return ok(null);

  const filePath = fileIndex.file.workspacePath;
  const consumerDotted = projectIndex.moduleIndex.fileToModule.get(filePath) ?? null;
  const { lfText } = normalizePythonSourceToLf(fileIndex.file.sourceText);
  const lines = lfText.split("\n");
  const edits: LineRangeEdit[] = [];
  const updates: PlannedImportUpdate[] = [];

  for (const { stmt, imports: stmtImports } of groupImportsByStatement(matching).values()) {
    const targetSpec = computePythonImportSpecifier({
      fromFile: filePath,
      fromDottedModule: consumerDotted,
      targetDottedModule,
      preferRelative: stmtImports[0]!.rawSpecifier.startsWith("."),
    });
    for (const imp of stmtImports) {
      updates.push({
        file: filePath,
        kind: classifyImportUpdateKind(fileIndex, imp),
        existingSpecifier: imp.rawSpecifier,
        targetSpecifier: targetSpec,
        importedName: imp.origName ?? target.shortName,
        localName: imp.localName ?? target.shortName,
        isTypeOnly: imp.isTypeChecking,
        line: imp.position.line,
      });
    }
    const editRes = buildSingleConsumerStmtEdit({ filePath, lfText, lines, stmt, stmtImports, target, targetSpec });
    if (!editRes.ok) return editRes;
    edits.push(editRes.value);
  }

  const nextLf = applyLineRangeEdits(lfText, edits);
  return ok({
    rewritten: {
      workspacePath: filePath,
      originalContent: fileIndex.file.sourceText,
      updatedContent: restorePythonBomAndLineEndings(nextLf, fileIndex.file.sourceText),
    },
    updates,
  });
}

export function rewritePythonMoveConsumers(params: {
  readonly projectIndex: PythonTransformProjectIndex;
  readonly sourceFile: WorkspacePath;
  readonly targetFile: WorkspacePath;
  readonly target: PythonTopLevelDecl;
  readonly targetDottedModule: string;
}): Result<
  {
    readonly rewrittenConsumers: readonly PythonRewrittenFile[];
    readonly importUpdates: readonly PlannedImportUpdate[];
  },
  RefactoringError
> {
  const { projectIndex, sourceFile, targetFile, target, targetDottedModule } = params;
  const rewrittenConsumers: PythonRewrittenFile[] = [];
  const importUpdates: PlannedImportUpdate[] = [];
  const consumerPaths = [...projectIndex.fileIndexByPath.keys()]
    .filter((p) => p !== sourceFile && p !== targetFile)
    .sort(compareWorkspacePaths);

  for (const consumerPath of consumerPaths) {
    const consumerIndex = projectIndex.fileIndexByPath.get(consumerPath);
    if (consumerIndex === undefined) continue;
    const consumerRes = rewriteSingleConsumerFile({
      fileIndex: consumerIndex,
      projectIndex,
      target,
      targetDottedModule,
    });
    if (!consumerRes.ok) return consumerRes;
    if (consumerRes.value !== null) {
      rewrittenConsumers.push(consumerRes.value.rewritten);
      importUpdates.push(...consumerRes.value.updates);
    }
  }
  return ok({ rewrittenConsumers, importUpdates });
}
