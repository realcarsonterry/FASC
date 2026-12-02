import { sanitizeEvidenceRecord } from "./evidenceSanitizer.js";
import type { EvidenceStorePort, InMemoryEvidenceStoreOptions } from "./ports.js";
import type {
  EvidenceEvictionPolicy,
  EvidenceSummaryItem,
  EvidenceSummaryPage,
  ListEvidenceSummaryInput,
  RefactorEvidenceRecord,
} from "./types.js";
import {
  DEFAULT_EVIDENCE_LIST_LIMIT,
  DEFAULT_EVIDENCE_MAX_ENTRIES,
  MAX_EVIDENCE_LIST_LIMIT,
} from "./types.js";

function toSummaryItem(record: RefactorEvidenceRecord): EvidenceSummaryItem {
  return {
    schemaVersion: record.schemaVersion,
    evidenceId: record.evidenceId,
    createdAt: record.createdAt,
    workspaceId: record.workspaceId,
    operation: record.operation,
    dryRun: record.dryRun,
    outcome: record.outcome,
    symbolId: record.target.symbolId,
    sourceFile: record.target.sourceFile,
    targetFile: record.target.targetFile,
    planFingerprint: record.planFingerprint,
    baseSha: record.baseSha,
    mergedCommitSha: record.mergedCommitSha,
    transactionState: record.transactionState,
    gateDecision: record.gateReport?.decision ?? null,
    errorCode: record.error?.code ?? null,
    cleanupDiagnosticCount: record.cleanupDiagnostics.length,
  };
}

function normalizePageBounds(input?: ListEvidenceSummaryInput): {
  readonly offset: number;
  readonly limit: number;
} {
  const rawOffset = input?.offset ?? 0;
  const rawLimit = input?.limit ?? DEFAULT_EVIDENCE_LIST_LIMIT;
  const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
  const clampedLimit =
    Number.isInteger(rawLimit) && rawLimit >= 1
      ? Math.min(rawLimit, MAX_EVIDENCE_LIST_LIMIT)
      : DEFAULT_EVIDENCE_LIST_LIMIT;
  return { offset, limit: clampedLimit };
}

export function createInMemoryEvidenceStore(
  options?: InMemoryEvidenceStoreOptions,
): EvidenceStorePort {
  const maxEntries = options?.maxEntries ?? DEFAULT_EVIDENCE_MAX_ENTRIES;
  const evictionPolicy: EvidenceEvictionPolicy = options?.evictionPolicy ?? "fifo";

  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new RangeError("InMemoryEvidenceStore maxEntries must be a positive integer.");
  }

  const entries = new Map<string, RefactorEvidenceRecord>();

  return {
    save(record: RefactorEvidenceRecord): void {
      const sanitized = sanitizeEvidenceRecord(record);
      if (entries.has(sanitized.evidenceId)) {
        entries.delete(sanitized.evidenceId);
      } else if (entries.size >= maxEntries) {
        const oldestKey = entries.keys().next().value;
        if (oldestKey !== undefined) {
          entries.delete(oldestKey);
        }
      }
      entries.set(sanitized.evidenceId, sanitized);
    },

    getById(evidenceId: string): RefactorEvidenceRecord | null {
      const found = entries.get(evidenceId);
      if (found === undefined) {
        return null;
      }
      if (evictionPolicy === "lru") {
        entries.delete(evidenceId);
        entries.set(evidenceId, found);
      }
      return found;
    },

    listSummary(input?: ListEvidenceSummaryInput): EvidenceSummaryPage {
      const { offset, limit } = normalizePageBounds(input);
      const newestFirst = [...entries.values()].reverse();
      const pageItems = newestFirst.slice(offset, offset + limit).map(toSummaryItem);
      return {
        total: entries.size,
        offset,
        limit,
        items: pageItems,
      };
    },
  };
}
