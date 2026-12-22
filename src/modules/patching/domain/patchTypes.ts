import type { SyntaxAndPatchSupportPort } from "../../../languages/contracts/public.js";
import type { ProjectRootPath, ProjectUnitId } from "../../../shared/languageId.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";

export type PatchExecutionMode = "refactor" | "lock_behavior";

export type PatchIntent =
  | "extract_function"
  | "split_module"
  | "decouple_class"
  | "decouple_state"
  | "break_cycle"
  | "add_characterization_tests"
  | "general_refactor";

export interface PatchTextHunk {
  readonly oldText: string;
  readonly newText: string;
}

export type PatchFileOperation =
  | {
      readonly kind: "create";
      readonly path: WorkspacePath;
      readonly content: string;
    }
  | {
      readonly kind: "replace_full";
      readonly path: WorkspacePath;
      readonly expectedBeforeFingerprint: string;
      readonly content: string;
    }
  | {
      readonly kind: "edit_hunks";
      readonly path: WorkspacePath;
      readonly expectedBeforeFingerprint: string;
      readonly hunks: readonly PatchTextHunk[];
    }
  | {
      readonly kind: "delete";
      readonly path: WorkspacePath;
      readonly expectedBeforeFingerprint: string;
    };

export type PatchFileOperationInput =
  | {
      readonly kind: "create";
      readonly path: string;
      readonly content: string;
    }
  | {
      readonly kind: "replace_full";
      readonly path: string;
      readonly expectedBeforeFingerprint: string;
      readonly content: string;
    }
  | {
      readonly kind: "edit_hunks";
      readonly path: string;
      readonly expectedBeforeFingerprint: string;
      readonly hunks: readonly PatchTextHunk[];
    }
  | {
      readonly kind: "delete";
      readonly path: string;
      readonly expectedBeforeFingerprint: string;
    };

export interface PatchBlastRadiusPolicy {
  readonly maxFiles: number;
  readonly maxTotalChangedLines: number;
  readonly allowDeleteFiles: boolean;
  readonly allowTestFileEdits: boolean;
}

export const ABSOLUTE_MAX_PATCH_FILES = 30;
export const ABSOLUTE_MAX_PATCH_CHANGED_LINES = 2_000;

export const DEFAULT_PATCH_BLAST_RADIUS_POLICY: PatchBlastRadiusPolicy = {
  maxFiles: 12,
  maxTotalChangedLines: 600,
  allowDeleteFiles: false,
  allowTestFileEdits: false,
};

export interface PatchBlastRadiusSummary {
  readonly fileCount: number;
  readonly totalChangedLines: number;
  readonly addedLines: number;
  readonly removedLines: number;
  readonly createCount: number;
  readonly modifyCount: number;
  readonly deleteCount: number;
}

export interface VerifiedPatchOperationSummary {
  readonly kind: PatchFileOperation["kind"];
  readonly path: WorkspacePath;
  readonly changedLines: number;
  readonly addedLines: number;
  readonly removedLines: number;
  readonly expectedBeforeFingerprint: string | null;
  readonly hunkCount?: number;
}

export interface VerifiedPatchPlan {
  readonly schemaVersion: "1.0";
  readonly operation: "verifiedPatch";
  readonly projectId?: ProjectUnitId;
  readonly projectRootPath?: ProjectRootPath;
  readonly tsconfigPath?: WorkspacePath;
  readonly mode: PatchExecutionMode;
  readonly intent: PatchIntent;
  readonly effectivePolicy: PatchBlastRadiusPolicy;
  readonly planFingerprint: string;
  readonly touchedFiles: readonly WorkspacePath[];
  readonly expectedFileFingerprints: Readonly<Record<WorkspacePath, string | null>>;
  readonly blastRadiusSummary: PatchBlastRadiusSummary;
  readonly operations: readonly VerifiedPatchOperationSummary[];
  readonly limitations: readonly string[];
}

export interface AppliedPatchFileRecord {
  readonly path: WorkspacePath;
  readonly action: "create" | "modify" | "delete";
  readonly changedLines: number;
  readonly addedLines: number;
  readonly removedLines: number;
  readonly beforeFingerprint: string | null;
  readonly afterFingerprint: string | null;
}

export interface VerifiedPatchReceipt {
  readonly schemaVersion: "1.0";
  readonly operation: "verifiedPatch";
  readonly mode: PatchExecutionMode;
  readonly intent: PatchIntent;
  readonly planFingerprint: string;
  readonly appliedFiles: readonly AppliedPatchFileRecord[];
  readonly totalChangedLines: number;
  readonly syntaxVerified: boolean;
  readonly untouchedFilesCount: number;
}

export interface PatchSyntaxDiagnostic {
  readonly file: WorkspacePath;
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

export type PatchingErrorCode =
  | "EMPTY_PATCH"
  | "DUPLICATE_PATCH_PATH"
  | "PATCH_PATH_OUTSIDE_WORKSPACE"
  | "CASE_CONFLICT_PATH"
  | "BLAST_RADIUS_EXCEEDED"
  | "DIFF_BUDGET_EXCEEDED"
  | "LOCK_BEHAVIOR_NON_TEST_FILE_FORBIDDEN"
  | "TEST_FILE_EDIT_FORBIDDEN"
  | "FILE_DELETE_FORBIDDEN"
  | "CREATE_TARGET_ALREADY_EXISTS"
  | "TARGET_FILE_NOT_FOUND"
  | "STALE_FILE_FINGERPRINT"
  | "EMPTY_HUNK_ANCHOR"
  | "HUNK_NOT_FOUND"
  | "HUNK_AMBIGUOUS_MATCH"
  | "HUNK_OVERLAP"
  | "STALE_PLAN_FINGERPRINT"
  | "POST_WRITE_PARSE_FAILED"
  | "FS_WRITE_FAILED";

export interface PatchingError {
  readonly code: PatchingErrorCode;
  readonly message: string;
  readonly file?: WorkspacePath;
  readonly conflictingPath?: WorkspacePath;
  readonly writtenFilesBeforeFailure?: readonly WorkspacePath[];
  readonly localRollbackWarnings?: readonly string[];
  readonly syntaxDiagnostics?: readonly PatchSyntaxDiagnostic[];
}

export interface PatchFileIoError {
  readonly code: string;
  readonly message: string;
}

export interface PatchFileWriter {
  writeFile(filePath: WorkspacePath, content: string): Result<void, PatchFileIoError>;
}

export interface PatchFileDeleter {
  deleteFile(filePath: WorkspacePath): Promise<Result<void, PatchFileIoError>>;
}

export interface PlanVerifiedPatchInput {
  readonly workspaceRoot: string;
  readonly projectId?: ProjectUnitId;
  readonly projectRootPath?: ProjectRootPath;
  readonly tsconfigPath?: WorkspacePath;
  readonly mode: PatchExecutionMode;
  readonly intent: PatchIntent;
  readonly operations: readonly PatchFileOperationInput[];
  readonly policy?: Partial<PatchBlastRadiusPolicy>;
  readonly syntaxSupport: SyntaxAndPatchSupportPort;
}

export interface ApplyVerifiedPatchInput {
  readonly workspaceRoot: string;
  readonly plan: VerifiedPatchPlan;
  readonly operations: readonly PatchFileOperationInput[];
  readonly syntaxSupport: SyntaxAndPatchSupportPort;
  readonly approvedDeleteFingerprints?: Readonly<Record<WorkspacePath, string>>;
  readonly requiredDeleteApprovalPaths?: readonly WorkspacePath[];
  readonly fileWriter?: PatchFileWriter;
  readonly fileDeleter?: PatchFileDeleter;
}
