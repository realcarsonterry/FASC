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

export function toEvidenceSummaryItem(record: RefactorEvidenceRecord): EvidenceSummaryItem {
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

export function isValidEvidenceRecord(raw: unknown): raw is RefactorEvidenceRecord {
  if (typeof raw !== "object" || raw === null) {
    return false;
  }
  const obj = raw as Record<string, unknown>;
  const target = obj["target"];
  return (
    obj["schemaVersion"] === "1.0" &&
    typeof obj["evidenceId"] === "string" &&
    obj["evidenceId"].length > 0 &&
    typeof obj["createdAt"] === "string" &&
    typeof obj["operation"] === "string" &&
    typeof obj["dryRun"] === "boolean" &&
    typeof obj["outcome"] === "string" &&
    typeof target === "object" &&
    target !== null &&
    Array.isArray(obj["approvalsEvaluated"]) &&
    Array.isArray(obj["cleanupDiagnostics"]) &&
    Array.isArray(obj["limitations"])
  );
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
    async save(record: RefactorEvidenceRecord): Promise<void> {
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

    async getById(evidenceId: string): Promise<RefactorEvidenceRecord | null> {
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

    async listSummary(input?: ListEvidenceSummaryInput): Promise<EvidenceSummaryPage> {
      const { offset, limit } = normalizePageBounds(input);
      const newestFirst = [...entries.values()].reverse();
      const pageItems = newestFirst.slice(offset, offset + limit).map(toEvidenceSummaryItem);
      return {
        total: entries.size,
        offset,
        limit,
        items: pageItems,
      };
    },
  };
}
