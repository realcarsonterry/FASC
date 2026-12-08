import type { EvolutionHistoryInput } from "../../modules/analysis/public.js";

export interface ReadGitEvolutionOptions {
  readonly sinceDays?: number;
  readonly maxCommits?: number;
  readonly maxFilesPerCommit?: number;
  readonly signal?: AbortSignal;
}

export interface GitEvolutionPort {
  readCommitHistory(
    workspaceRootAbs: string,
    options?: ReadGitEvolutionOptions,
  ): Promise<EvolutionHistoryInput>;
}
