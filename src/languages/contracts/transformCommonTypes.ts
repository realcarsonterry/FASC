import type { WorkspacePath } from "../../shared/workspacePath.js";

export type PlannedFileAction = "create" | "modify";

export type PlannedFileRole = "source" | "target" | "consumer";

export interface PlannedFileChange {
  readonly file: WorkspacePath;
  readonly action: PlannedFileAction;
  readonly role: PlannedFileRole;
  readonly expectedBeforeFingerprint: string | null;
}

export interface AppliedFileSummary {
  readonly path: WorkspacePath;
  readonly action: PlannedFileAction;
  readonly role: PlannedFileRole;
  readonly beforeFingerprint: string | null;
  readonly afterFingerprint: string;
  readonly byteDelta: number;
}
