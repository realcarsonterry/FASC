import type {
  EvidenceEvictionPolicy,
  EvidenceSummaryPage,
  ListEvidenceSummaryInput,
  RefactorEvidenceRecord,
} from "./types.js";

export interface EvidenceStorePort {
  save(record: RefactorEvidenceRecord): void;
  getById(evidenceId: string): RefactorEvidenceRecord | null;
  listSummary(input?: ListEvidenceSummaryInput): EvidenceSummaryPage;
}

export interface InMemoryEvidenceStoreOptions {
  readonly maxEntries?: number;
  readonly evictionPolicy?: EvidenceEvictionPolicy;
}
