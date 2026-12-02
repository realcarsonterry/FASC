import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { EvidenceStorePort } from "./ports.js";
import type {
  EvidenceError,
  EvidenceSummaryPage,
  ListEvidenceSummaryInput,
  RefactorEvidenceRecord,
} from "./types.js";
import { DEFAULT_EVIDENCE_LIST_LIMIT, MAX_EVIDENCE_LIST_LIMIT } from "./types.js";

export interface GetEvidenceInput {
  readonly evidenceId: string;
}

export function runGetEvidence(
  store: EvidenceStorePort,
  input: GetEvidenceInput,
): Result<RefactorEvidenceRecord, EvidenceError> {
  const normalizedId = input.evidenceId.trim();
  if (normalizedId.length === 0) {
    return err({
      code: "INVALID_EVIDENCE_ID",
      message: "Evidence ID must be a non-empty string.",
    });
  }

  const record = store.getById(normalizedId);
  if (record === null) {
    return err({
      code: "EVIDENCE_NOT_FOUND",
      message: `No evidence record found for ID '${normalizedId}'.`,
    });
  }

  return ok(record);
}

export function runListEvidenceSummaries(
  store: EvidenceStorePort,
  input?: ListEvidenceSummaryInput,
): Result<EvidenceSummaryPage, EvidenceError> {
  const offset = input?.offset ?? 0;
  const limit = input?.limit ?? DEFAULT_EVIDENCE_LIST_LIMIT;

  if (!Number.isInteger(offset) || offset < 0) {
    return err({
      code: "INVALID_PAGINATION",
      message: "Evidence summary pagination offset must be a non-negative integer.",
    });
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_EVIDENCE_LIST_LIMIT) {
    return err({
      code: "INVALID_PAGINATION",
      message: `Evidence summary pagination limit must be an integer between 1 and ${MAX_EVIDENCE_LIST_LIMIT}.`,
    });
  }

  return ok(store.listSummary({ offset, limit }));
}
