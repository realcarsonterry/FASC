import type { Node, SourceFile } from "ts-morph";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import {
  compareSymbolIds,
  formatSymbolId,
  parseSymbolId,
} from "../../../shared/symbolId.js";
import type { SymbolId, SymbolKind } from "../../../shared/symbolId.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ManagedTsProject } from "./managedTsProject.js";
import { collectFileSymbolCandidates } from "./symbolCandidates.js";
import type { RawSymbolCandidate } from "./symbolCandidates.js";

export interface IndexedTsSymbolPosition {
  readonly line: number;
  readonly column: number;
}

export interface IndexedTsSymbol {
  readonly symbolId: SymbolId;
  readonly name: string;
  readonly kind: SymbolKind;
  readonly file: WorkspacePath;
  readonly isExported: boolean;
  readonly isDefaultExport: boolean;
  readonly position: IndexedTsSymbolPosition;
  readonly declarationNode: Node;
  readonly referenceTargetNode: Node;
}

export type SymbolLookupErrorCode = "INVALID_SYMBOL_ID" | "SYMBOL_NOT_FOUND";

export interface SymbolLookupError {
  readonly code: SymbolLookupErrorCode;
  readonly message: string;
}

function assignDisambiguators(
  group: readonly RawSymbolCandidate[],
): readonly (string | undefined)[] {
  if (group.length <= 1) {
    return group.map(() => undefined);
  }

  const first = group[0];
  if (first !== undefined && first.kind === "function") {
    const keyCounts = new Map<string, number>();
    return group.map((candidate) => {
      const baseKey = candidate.isFunctionImplementation
        ? "impl"
        : (candidate.overloadSignatureKey ?? "ov:00000000");
      const count = (keyCounts.get(baseKey) ?? 0) + 1;
      keyCounts.set(baseKey, count);
      return count === 1 ? baseKey : `${baseKey}#${count}`;
    });
  }

  return group.map((_candidate, index) => `#${index + 1}`);
}

function compareIndexedSymbols(left: IndexedTsSymbol, right: IndexedTsSymbol): number {
  const fileCmp = compareWorkspacePaths(left.file, right.file);
  if (fileCmp !== 0) {
    return fileCmp;
  }
  if (left.kind !== right.kind) {
    return left.kind < right.kind ? -1 : 1;
  }
  if (left.name !== right.name) {
    return left.name < right.name ? -1 : 1;
  }
  return compareSymbolIds(left.symbolId, right.symbolId);
}

function buildIndexedSymbol(
  workspacePath: WorkspacePath,
  sourceFile: SourceFile,
  candidate: RawSymbolCandidate,
  disambiguator: string | undefined,
): IndexedTsSymbol {
  const idParts =
    disambiguator !== undefined
      ? { file: workspacePath, kind: candidate.kind, name: candidate.name, disambiguator }
      : { file: workspacePath, kind: candidate.kind, name: candidate.name };
  const formatted = formatSymbolId(idParts);
  if (!formatted.ok) {
    throw new Error(`Failed to construct SymbolId: ${formatted.error.message}`);
  }

  const startPos = candidate.referenceTargetNode.getStart();
  const { line, column } = sourceFile.getLineAndColumnAtPos(startPos);
  return {
    symbolId: formatted.value,
    name: candidate.name,
    kind: candidate.kind,
    file: workspacePath,
    isExported: candidate.isExported,
    isDefaultExport: candidate.isDefaultExport,
    position: { line, column },
    declarationNode: candidate.declarationNode,
    referenceTargetNode: candidate.referenceTargetNode,
  };
}

export function extractFileSymbols(
  workspacePath: WorkspacePath,
  sourceFile: SourceFile,
): readonly IndexedTsSymbol[] {
  const candidates = collectFileSymbolCandidates(sourceFile);
  const grouped = new Map<string, RawSymbolCandidate[]>();

  for (const candidate of candidates) {
    const key = `${candidate.kind}\0${candidate.name}`;
    const existing = grouped.get(key);
    if (existing !== undefined) {
      existing.push(candidate);
    } else {
      grouped.set(key, [candidate]);
    }
  }

  const symbols: IndexedTsSymbol[] = [];
  for (const group of grouped.values()) {
    const disambiguators = assignDisambiguators(group);
    for (let index = 0; index < group.length; index += 1) {
      const candidate = group[index];
      if (candidate !== undefined) {
        symbols.push(
          buildIndexedSymbol(workspacePath, sourceFile, candidate, disambiguators[index]),
        );
      }
    }
  }

  symbols.sort(compareIndexedSymbols);
  return symbols;
}

export function extractProjectSymbols(
  managedProject: ManagedTsProject,
): readonly IndexedTsSymbol[] {
  const allSymbols: IndexedTsSymbol[] = [];
  for (const { workspacePath, sourceFile } of managedProject.getWorkspaceSourceFiles()) {
    allSymbols.push(...extractFileSymbols(workspacePath, sourceFile));
  }
  allSymbols.sort(compareIndexedSymbols);
  return allSymbols;
}

export function resolveSymbolDeclaration(
  managedProject: ManagedTsProject,
  rawSymbolId: string,
): Result<IndexedTsSymbol, SymbolLookupError> {
  const parsed = parseSymbolId(rawSymbolId);
  if (!parsed.ok) {
    return err({ code: "INVALID_SYMBOL_ID", message: parsed.error.message });
  }

  const sourceFile = managedProject.getSourceFile(parsed.value.file);
  if (sourceFile === null) {
    return err({
      code: "SYMBOL_NOT_FOUND",
      message: `No source file '${parsed.value.file}' exists in workspace project.`,
    });
  }

  const symbols = extractFileSymbols(parsed.value.file, sourceFile);
  const match = symbols.find((entry) => entry.symbolId === parsed.value.raw);
  if (match === undefined) {
    return err({
      code: "SYMBOL_NOT_FOUND",
      message: `Symbol '${parsed.value.raw}' was not found in '${parsed.value.file}'.`,
    });
  }

  return ok(match);
}
