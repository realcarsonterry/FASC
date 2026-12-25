import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import { ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  PlannedImportUpdate,
  RefactoringError,
} from "../../contracts/public.js";
import type { ParsedPythonFile } from "../runtime/pythonProjectContext.js";
import type {
  PythonFileIndex,
  PythonTopLevelDecl,
  PythonTransformProjectIndex,
} from "./pythonModuleIndex.js";
import { rewritePythonMoveConsumers } from "./pythonMoveConsumerRewriter.js";
import type { PythonMovedFunctionDeps } from "./pythonMoveDependencies.js";
import {
  applyLineRangeEdits,
  buildImportRemovalOrSplitEdit,
  buildStaticDunderAllEdit,
  extractMovedFunctionBlock,
  formatMigratedPythonImport,
  normalizePythonSourceToLf,
  restorePythonBomAndLineEndings,
} from "./pythonMoveFunctionBlock.js";
import type { ExtractedPythonFunctionBlock, LineRangeEdit } from "./pythonMoveFunctionBlock.js";
import {
  fileHasFutureAnnotations,
  isEquivalentPythonImport,
} from "./pythonMoveSafetyGuards.js";
import { computePythonImportSpecifier } from "./pythonMoveValidation.js";
import type { PythonRewrittenFile } from "./pythonRenameFileIo.js";

export interface PythonMoveRewriteResult {
  readonly rewrittenFiles: readonly PythonRewrittenFile[];
  readonly importUpdates: readonly PlannedImportUpdate[];
  readonly sourceToTargetSpecifier: string;
}

function skipLeadingDocstring(lines: readonly string[], startIdx: number): number {
  const first = (lines[startIdx] ?? "").trim();
  const quote = first.startsWith('"""') ? '"""' : first.startsWith("'''") ? "'''" : null;
  if (quote === null) return startIdx;
  if (first.length >= 6 && first.endsWith(quote)) return startIdx + 1;
  let idx = startIdx + 1;
  while (idx < lines.length && !(lines[idx] ?? "").includes(quote)) idx += 1;
  return Math.min(lines.length, idx + 1);
}

function advancePastMultilineImport(lines: readonly string[], startIdx: number): number {
  const first = (lines[startIdx] ?? "").trim();
  if (!first.includes("(") || first.includes(")")) return startIdx;
  let idx = startIdx;
  while (idx < lines.length && !(lines[idx] ?? "").includes(")")) idx += 1;
  return idx;
}

function findTextImportInsertionLine(lines: readonly string[]): number {
  let idx = 0;
  while (idx < lines.length) {
    const trimmed = (lines[idx] ?? "").trim();
    if (trimmed.length > 0 && !trimmed.startsWith("#")) break;
    idx += 1;
  }
  const afterDoc = skipLeadingDocstring(lines, idx);
  let lastImportIdx = -1;
  for (let j = afterDoc; j < lines.length; j += 1) {
    const trimmed = (lines[j] ?? "").trim();
    if (trimmed.startsWith("import ") || trimmed.startsWith("from ")) {
      j = advancePastMultilineImport(lines, j);
      lastImportIdx = j;
      continue;
    }
    if (trimmed.length > 0 && !trimmed.startsWith("#")) break;
  }
  return lastImportIdx >= 0 ? lastImportIdx + 1 : afterDoc;
}

function insertImportsIntoLfText(lfText: string, importLines: readonly string[]): string {
  if (importLines.length === 0) return lfText;
  const lines = lfText.split("\n");
  const insertAt = findTextImportInsertionLine(lines);
  const nextLine = (lines[insertAt] ?? "").trim();
  const needsSpacer =
    nextLine.length > 0 && !nextLine.startsWith("import ") && !nextLine.startsWith("from ");
  lines.splice(insertAt, 0, ...(needsSpacer ? [...importLines, ""] : importLines));
  return lines.join("\n");
}

function normalizeBlankLinesAfterRemoval(text: string): string {
  const collapsed = text.replace(/\n{4,}/g, "\n\n\n").replace(/^\n+/, "");
  if (collapsed.trim().length === 0) return "";
  return collapsed.endsWith("\n") ? collapsed : `${collapsed}\n`;
}

function collectSourceImportRemovalEdits(
  sourceFileIndex: PythonFileIndex,
  target: PythonTopLevelDecl,
  lfText: string,
  removableLocals: ReadonlySet<string>,
): Result<readonly LineRangeEdit[], RefactoringError> {
  const removableByStmt = new Map<number, { readonly stmt: SyntaxNode; readonly ids: Set<number> }>();
  for (const imp of sourceFileIndex.imports) {
    if (imp.isTopLevel && imp.localName !== null && imp.itemNode !== null && removableLocals.has(imp.localName)) {
      const entry = removableByStmt.get(imp.stmtNode.id) ?? { stmt: imp.stmtNode, ids: new Set<number>() };
      entry.ids.add(imp.itemNode.id);
      removableByStmt.set(imp.stmtNode.id, entry);
    }
  }
  const edits: LineRangeEdit[] = [];
  for (const { stmt, ids } of removableByStmt.values()) {
    const editRes = buildImportRemovalOrSplitEdit({
      file: sourceFileIndex.file.workspacePath,
      symbolId: target.symbolId,
      lfText,
      stmtNode: stmt,
      removeItemIds: ids,
    });
    if (!editRes.ok) return editRes;
    edits.push(editRes.value);
  }
  return ok(edits);
}

function rewriteSourceFile(params: {
  readonly sourceFileIndex: PythonFileIndex;
  readonly target: PythonTopLevelDecl;
  readonly extracted: ExtractedPythonFunctionBlock;
  readonly deps: PythonMovedFunctionDeps;
  readonly effectivePreserveReExport: boolean;
  readonly sourceToTargetSpec: string;
}): Result<PythonRewrittenFile, RefactoringError> {
  const { sourceFileIndex, target, extracted, deps, effectivePreserveReExport, sourceToTargetSpec } = params;
  const filePath = sourceFileIndex.file.workspacePath;
  const { lfText } = normalizePythonSourceToLf(sourceFileIndex.file.sourceText);

  const importEditsRes = collectSourceImportRemovalEdits(
    sourceFileIndex,
    target,
    lfText,
    deps.removableSourceImportLocals,
  );
  if (!importEditsRes.ok) return importEditsRes;
  const edits: LineRangeEdit[] = [
    { startLine: extracted.startLine, endLine: extracted.endLine, replacementLines: [] },
    ...importEditsRes.value,
  ];

  if (!effectivePreserveReExport) {
    const allEditRes = buildStaticDunderAllEdit({
      file: filePath,
      symbolId: target.symbolId,
      lfText,
      root: sourceFileIndex.file.tree.rootNode,
      mode: "remove",
      symbolName: target.shortName,
    });
    if (!allEditRes.ok) return allEditRes;
    if (allEditRes.value !== null) edits.push(allEditRes.value);
  }

  let nextLf = applyLineRangeEdits(lfText, edits);
  if (effectivePreserveReExport || deps.sourceStillReferencesSymbol) {
    nextLf = insertImportsIntoLfText(nextLf, [`from ${sourceToTargetSpec} import ${target.shortName}`]);
  }
  nextLf = normalizeBlankLinesAfterRemoval(nextLf);
  return ok({
    workspacePath: filePath,
    originalContent: sourceFileIndex.file.sourceText,
    updatedContent: restorePythonBomAndLineEndings(nextLf, sourceFileIndex.file.sourceText),
  });
}

function collectTargetImportsToAdd(params: {
  readonly sourceFileIndex: PythonFileIndex;
  readonly targetFileIndex: PythonFileIndex | undefined;
  readonly targetFile: WorkspacePath;
  readonly targetDottedModule: string;
  readonly sourceDottedModule: string;
  readonly deps: PythonMovedFunctionDeps;
}): { readonly regularLines: readonly string[]; readonly typeCheckingLines: readonly string[] } {
  const { sourceFileIndex, targetFileIndex, targetFile, targetDottedModule, sourceDottedModule, deps } = params;
  const regularLines: string[] = [];
  const typeCheckingLines: string[] = [];
  const seen = new Set<string>();

  for (const imp of deps.requiredSourceImports) {
    const alreadyExists =
      targetFileIndex?.imports.some(
        (existing) => existing.isTopLevel && isEquivalentPythonImport(existing, imp),
      ) ?? false;
    if (alreadyExists) continue;
    const formatted = formatMigratedPythonImport({ imp, targetFile, targetDottedModule });
    if (seen.has(formatted)) continue;
    seen.add(formatted);
    (imp.isTypeChecking ? typeCheckingLines : regularLines).push(formatted);
  }

  const targetToSourceSpec = computePythonImportSpecifier({
    fromFile: targetFile,
    fromDottedModule: targetDottedModule,
    targetDottedModule: sourceDottedModule,
    preferRelative: true,
  });
  for (const exp of deps.requiredSourceExports) {
    const alreadyExists =
      targetFileIndex?.imports.some(
        (existing) =>
          existing.isTopLevel &&
          existing.kind === "from_symbol" &&
          existing.targetFile === sourceFileIndex.file.workspacePath &&
          existing.origName === exp.shortName &&
          existing.localName === exp.shortName,
      ) ?? false;
    if (alreadyExists) continue;
    const formatted = `from ${targetToSourceSpec} import ${exp.shortName}`;
    if (!seen.has(formatted)) {
      seen.add(formatted);
      regularLines.push(formatted);
    }
  }
  return { regularLines, typeCheckingLines };
}

function buildNewTargetFile(params: {
  readonly sourceFileIndex: PythonFileIndex;
  readonly targetFile: WorkspacePath;
  readonly extracted: ExtractedPythonFunctionBlock;
  readonly regularLines: readonly string[];
  readonly typeCheckingLines: readonly string[];
}): PythonRewrittenFile {
  const { sourceFileIndex, targetFile, extracted, regularLines, typeCheckingLines } = params;
  const sections: string[] = [];
  if (fileHasFutureAnnotations(sourceFileIndex)) {
    sections.push("from __future__ import annotations");
  }
  const imports = [...regularLines];
  if (typeCheckingLines.length > 0 && !imports.some((l) => l.includes("TYPE_CHECKING"))) {
    imports.push("from typing import TYPE_CHECKING");
  }
  if (imports.length > 0) sections.push(imports.join("\n"));
  if (typeCheckingLines.length > 0) {
    sections.push(`if TYPE_CHECKING:\n${typeCheckingLines.map((l) => `    ${l}`).join("\n")}`);
  }

  const header = sections.join("\n\n");
  const bodyLf =
    header.length > 0 ? `${header}\n\n\n${extracted.blockText}\n` : `${extracted.blockText}\n`;
  const usesCrlf = sourceFileIndex.file.sourceText.includes("\r\n");
  return {
    workspacePath: targetFile,
    originalContent: null,
    updatedContent: usesCrlf ? bodyLf.replace(/\n/g, "\r\n") : bodyLf,
  };
}

function rewriteExistingTargetFile(params: {
  readonly targetFileIndex: PythonFileIndex;
  readonly target: PythonTopLevelDecl;
  readonly extracted: ExtractedPythonFunctionBlock;
  readonly regularLines: readonly string[];
  readonly typeCheckingLines: readonly string[];
}): Result<PythonRewrittenFile, RefactoringError> {
  const { targetFileIndex, target, extracted, regularLines, typeCheckingLines } = params;
  const filePath = targetFileIndex.file.workspacePath;
  const { lfText } = normalizePythonSourceToLf(targetFileIndex.file.sourceText);

  let nextLf = lfText;
  if (target.isExported) {
    const allEditRes = buildStaticDunderAllEdit({
      file: filePath,
      symbolId: target.symbolId,
      lfText: nextLf,
      root: targetFileIndex.file.tree.rootNode,
      mode: "add",
      symbolName: target.shortName,
    });
    if (!allEditRes.ok) return allEditRes;
    if (allEditRes.value !== null) nextLf = applyLineRangeEdits(nextLf, [allEditRes.value]);
  }

  const toInsert = [...regularLines];
  if (typeCheckingLines.length > 0 && !targetFileIndex.imports.some((i) => i.localName === "TYPE_CHECKING")) {
    toInsert.push("from typing import TYPE_CHECKING");
  }
  if (toInsert.length > 0) nextLf = insertImportsIntoLfText(nextLf, toInsert);
  if (typeCheckingLines.length > 0) {
    nextLf = `${nextLf.trimEnd()}\n\nif TYPE_CHECKING:\n${typeCheckingLines.map((l) => `    ${l}`).join("\n")}\n`;
  }

  const trimmed = nextLf.trimEnd();
  const appended =
    trimmed.length > 0 ? `${trimmed}\n\n\n${extracted.blockText}\n` : `${extracted.blockText}\n`;
  return ok({
    workspacePath: filePath,
    originalContent: targetFileIndex.file.sourceText,
    updatedContent: restorePythonBomAndLineEndings(appended, targetFileIndex.file.sourceText),
  });
}

export function computePythonMoveRewrites(params: {
  readonly projectIndex: PythonTransformProjectIndex;
  readonly sourceFile: ParsedPythonFile;
  readonly sourceFileIndex: PythonFileIndex;
  readonly sourceDottedModule: string;
  readonly targetFile: WorkspacePath;
  readonly targetDottedModule: string;
  readonly target: PythonTopLevelDecl;
  readonly deps: PythonMovedFunctionDeps;
  readonly effectivePreserveReExport: boolean;
}): Result<PythonMoveRewriteResult, RefactoringError> {
  const {
    projectIndex,
    sourceFile,
    sourceFileIndex,
    sourceDottedModule,
    targetFile,
    targetDottedModule,
    target,
    deps,
    effectivePreserveReExport,
  } = params;

  const extractedRes = extractMovedFunctionBlock(sourceFile, target);
  if (!extractedRes.ok) return extractedRes;
  const sourceToTargetSpec = computePythonImportSpecifier({
    fromFile: sourceFile.workspacePath,
    fromDottedModule: sourceDottedModule,
    targetDottedModule,
    preferRelative: true,
  });

  const sourceRes = rewriteSourceFile({
    sourceFileIndex,
    target,
    extracted: extractedRes.value,
    deps,
    effectivePreserveReExport,
    sourceToTargetSpec,
  });
  if (!sourceRes.ok) return sourceRes;

  const targetFileIndex = projectIndex.fileIndexByPath.get(targetFile);
  const { regularLines, typeCheckingLines } = collectTargetImportsToAdd({
    sourceFileIndex,
    targetFileIndex,
    targetFile,
    targetDottedModule,
    sourceDottedModule,
    deps,
  });
  const targetRes =
    targetFileIndex === undefined
      ? ok(buildNewTargetFile({ sourceFileIndex, targetFile, extracted: extractedRes.value, regularLines, typeCheckingLines }))
      : rewriteExistingTargetFile({ targetFileIndex, target, extracted: extractedRes.value, regularLines, typeCheckingLines });
  if (!targetRes.ok) return targetRes;

  const consumersRes = rewritePythonMoveConsumers({
    projectIndex,
    sourceFile: sourceFile.workspacePath,
    targetFile,
    target,
    targetDottedModule,
  });
  if (!consumersRes.ok) return consumersRes;

  return ok({
    rewrittenFiles: [sourceRes.value, targetRes.value, ...consumersRes.value.rewrittenConsumers],
    importUpdates: consumersRes.value.importUpdates,
    sourceToTargetSpecifier: sourceToTargetSpec,
  });
}
