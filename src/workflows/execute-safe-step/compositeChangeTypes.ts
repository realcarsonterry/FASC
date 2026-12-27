import type {
  MoveClosureOptions,
  PublicExportRenamePolicy,
  TransformReceipt,
} from "../../languages/contracts/public.js";
import type {
  PatchBlastRadiusPolicy,
  PatchExecutionMode,
  PatchFileOperationInput,
  PatchIntent,
  VerifiedPatchReceipt,
} from "../../modules/patching/public.js";
import type { StructuralGoalRequest } from "../../modules/verification/public.js";
import type { ProjectUnitId } from "../../shared/languageId.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";

export type CompositeIntent =
  | "extract_function"
  | "split_module"
  | "decouple_class"
  | "refactor";

export type CompositeSubStepTransform =
  | {
      readonly kind: "verifiedPatch";
      readonly mode: PatchExecutionMode;
      readonly intent: PatchIntent;
      readonly operations: readonly PatchFileOperationInput[];
      readonly policy?: Partial<PatchBlastRadiusPolicy>;
    }
  | {
      readonly kind: "moveSymbol";
      readonly symbolId: string;
      readonly targetFile: string;
      readonly preserveReExport?: boolean;
      readonly closure?: MoveClosureOptions;
      readonly allowPlainClass?: boolean;
    }
  | {
      readonly kind: "renameSymbol";
      readonly symbolId: string;
      readonly newName: string;
      readonly publicExportPolicy?: PublicExportRenamePolicy;
    }
  | {
      readonly kind: "extractFunction";
      readonly symbolId: string;
      readonly methodName?: string;
      readonly newFunctionName: string;
      readonly startLine: number;
      readonly endLine: number;
    };

export interface CompositeChangeStepInput {
  readonly stepId: string;
  readonly dependsOn?: readonly string[];
  readonly transform: CompositeSubStepTransform;
}

export interface CompositeChangesetRequest {
  readonly kind: "compositeChangeset";
  readonly intent: CompositeIntent;
  readonly steps: readonly CompositeChangeStepInput[];
  readonly structuralGoal?: StructuralGoalRequest;
  readonly maxTotalChangedLines?: number;
  readonly maxTotalFiles?: number;
}

export interface CompositeStepPlanEntry {
  readonly stepId: string;
  readonly dependsOn: readonly string[];
  readonly kind: CompositeSubStepTransform["kind"];
  readonly readFiles: readonly WorkspacePath[];
  readonly writeFiles: readonly WorkspacePath[];
  readonly deletedFiles: readonly WorkspacePath[];
  readonly estimatedChangedLines: number;
  readonly mergedFromStepIds?: readonly string[];
  readonly summary: string;
}

export interface CompositeChangesetPlan {
  readonly maxTotalFiles: number;
  readonly maxTotalChangedLines: number;
  readonly schemaVersion: "1.0";
  readonly operation: "compositeChangeset";
  readonly projectId: ProjectUnitId;
  readonly tsconfigPath?: WorkspacePath;
  readonly intent: CompositeIntent;
  readonly orderedStepIds: readonly string[];
  readonly steps: readonly CompositeStepPlanEntry[];
  readonly affectedFiles: readonly WorkspacePath[];
  readonly deletedFiles: readonly WorkspacePath[];
  readonly expectedFileFingerprints: Readonly<Record<WorkspacePath, string | null>>;
  readonly totalEstimatedChangedLines: number;
  readonly mergedSameFileCount: number;
  readonly structuralGoal?: StructuralGoalRequest;
  readonly planFingerprint: string;
  readonly limitations: readonly string[];
}

export interface CompositeStepExecutionRecord {
  readonly stepId: string;
  readonly kind: CompositeSubStepTransform["kind"];
  readonly rawReceipt: TransformReceipt | VerifiedPatchReceipt;
  readonly syntaxVerified: boolean;
}

export interface CompositeAppliedFileRecord {
  readonly path: WorkspacePath;
  readonly action: "create" | "modify" | "delete";
  readonly beforeFingerprint: string | null;
  readonly afterFingerprint: string | null;
}

export interface CompositeChangesetReceipt {
  readonly schemaVersion: "1.0";
  readonly operation: "compositeChangeset";
  readonly planFingerprint: string;
  readonly intent: CompositeIntent;
  readonly totalChangedLines: number;
  readonly stepReceipts: readonly CompositeStepExecutionRecord[];
  readonly appliedFiles: readonly CompositeAppliedFileRecord[];
  readonly untouchedFilesCount: number;
  readonly syntaxVerified: boolean;
}
