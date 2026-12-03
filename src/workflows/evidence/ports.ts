import type {
  EvidenceEvictionPolicy,
  EvidenceSummaryPage,
  ListEvidenceSummaryInput,
  RefactorEvidenceRecord,
} from "./types.js";

export interface EvidenceStorePort {
  save(record: RefactorEvidenceRecord): Promise<void>;
  getById(evidenceId: string): Promise<RefactorEvidenceRecord | null>;
  listSummary(input?: ListEvidenceSummaryInput): Promise<EvidenceSummaryPage>;
}

export interface InMemoryEvidenceStoreOptions {
  readonly maxEntries?: number;
  readonly evictionPolicy?: EvidenceEvictionPolicy;
}
