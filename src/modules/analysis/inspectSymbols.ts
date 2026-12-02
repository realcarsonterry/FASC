import type { ManagedTsProject } from "../../platform/ts-project/managedTsProject.js";
import {
  extractFileSymbols,
  extractProjectSymbols,
} from "../../platform/ts-project/symbolRegistry.js";
import type { IndexedTsSymbol } from "../../platform/ts-project/symbolRegistry.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import {
  DEFAULT_SYMBOL_LIST_LIMIT,
  MAX_SYMBOL_LIST_LIMIT,
} from "./domain/inspectionTypes.js";
import type {
  ListSymbolsInput,
  SymbolListReport,
  SymbolSummary,
} from "./domain/inspectionTypes.js";

export interface SymbolInspectionError {
  readonly code: "INVALID_PAGINATION";
  readonly message: string;
}

function validatePagination(
  offsetInput: number | undefined,
  limitInput: number | undefined,
): Result<{ readonly offset: number; readonly limit: number }, SymbolInspectionError> {
  const offset = offsetInput ?? 0;
  const limit = limitInput ?? DEFAULT_SYMBOL_LIST_LIMIT;

  if (!Number.isInteger(offset) || offset < 0) {
    return err({
      code: "INVALID_PAGINATION",
      message: "Pagination offset must be a non-negative integer.",
    });
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SYMBOL_LIST_LIMIT) {
    return err({
      code: "INVALID_PAGINATION",
      message: `Pagination limit must be an integer between 1 and ${MAX_SYMBOL_LIST_LIMIT}.`,
    });
  }
  return ok({ offset, limit });
}

export function toSymbolSummary(indexed: IndexedTsSymbol): SymbolSummary {
  return {
    symbolId: indexed.symbolId,
    name: indexed.name,
    kind: indexed.kind,
    file: indexed.file,
    isExported: indexed.isExported,
    isDefaultExport: indexed.isDefaultExport,
    position: indexed.position,
  };
}

export function listProjectSymbols(
  managedProject: ManagedTsProject,
  input: ListSymbolsInput = {},
): Result<SymbolListReport, SymbolInspectionError> {
  const pagination = validatePagination(input.offset, input.limit);
  if (!pagination.ok) {
    return pagination;
  }

  let symbols: readonly IndexedTsSymbol[];
  if (input.file !== undefined) {
    const sourceFile = managedProject.getSourceFile(input.file);
    symbols = sourceFile !== null ? extractFileSymbols(input.file, sourceFile) : [];
  } else {
    symbols = extractProjectSymbols(managedProject);
  }

  const filtered = symbols.filter((symbol) => {
    if (input.kind !== undefined && symbol.kind !== input.kind) {
      return false;
    }
    if (input.exportedOnly === true && !symbol.isExported) {
      return false;
    }
    return true;
  });

  const { offset, limit } = pagination.value;
  const page = filtered.slice(offset, offset + limit).map(toSymbolSummary);

  return ok({
    total: filtered.length,
    offset,
    limit,
    hasMore: offset + page.length < filtered.length,
    items: page,
  });
}
