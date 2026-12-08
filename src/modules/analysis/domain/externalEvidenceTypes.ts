import type { DeadCodeFindingKind } from "../../../languages/contracts/public.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";

export type ExternalEvidenceSeverity = "error" | "warning" | "note";

export type ExternalEvidenceCategory =
  | "security"
  | "reliability"
  | "maintainability"
  | "unknown";

export interface ExternalEvidenceFinding {
  readonly id: string;
  readonly sourceTool: string;
  readonly ruleId: string;
  readonly severity: ExternalEvidenceSeverity;
  readonly category: ExternalEvidenceCategory;
  readonly file: WorkspacePath;
  readonly line?: number;
  readonly column?: number;
  readonly message: string;
  readonly cweIds?: readonly string[];
}

export interface ExternalFindingsSummary {
  readonly totalFindings: number;
  readonly affectedFiles: number;
  readonly bySeverity: Readonly<Record<ExternalEvidenceSeverity, number>>;
  readonly byCategory: Readonly<Record<ExternalEvidenceCategory, number>>;
  readonly byTool: Readonly<Record<string, number>>;
}

export interface DeadCodeAssessmentSummary {
  readonly totalFindings: number;
  readonly affectedFiles: number;
  readonly byKind: Readonly<Record<DeadCodeFindingKind, number>>;
  readonly byTool: Readonly<Record<string, number>>;
}
