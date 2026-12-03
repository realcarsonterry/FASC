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

function extractCorruptEvidenceError(error: unknown): EvidenceError | null {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "CORRUPT_EVIDENCE_FILE"
  ) {
    const message =
      error instanceof Error ? error.message : "Stored evidence file is corrupt or unreadable.";
    return { code: "CORRUPT_EVIDENCE_FILE", message };
  }
  return null;
}

export async function runGetEvidence(
  store: EvidenceStorePort,
  input: GetEvidenceInput,
): Promise<Result<RefactorEvidenceRecord, EvidenceError>> {
  const normalizedId = input.evidenceId.trim();
  if (normalizedId.length === 0) {
    return err({
      code: "INVALID_EVIDENCE_ID",
      message: "Evidence ID must be a non-empty string.",
    });
  }

  let record: RefactorEvidenceRecord | null;
  try {
    record = await store.getById(normalizedId);
  } catch (error: unknown) {
    const corrupt = extractCorruptEvidenceError(error);
    if (corrupt !== null) {
      return err(corrupt);
    }
    throw error;
  }

  if (record === null) {
    return err({
      code: "EVIDENCE_NOT_FOUND",
      message: `No evidence record found for ID '${normalizedId}'.`,
    });
  }

  return ok(record);
}

export async function runListEvidenceSummaries(
  store: EvidenceStorePort,
  input?: ListEvidenceSummaryInput,
): Promise<Result<EvidenceSummaryPage, EvidenceError>> {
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

  try {
    return ok(await store.listSummary({ offset, limit }));
  } catch (error: unknown) {
    const corrupt = extractCorruptEvidenceError(error);
    if (corrupt !== null) {
      return err(corrupt);
    }
    throw error;
  }
}
