export {
  ABSOLUTE_MAX_PATCH_CHANGED_LINES,
  ABSOLUTE_MAX_PATCH_FILES,
  DEFAULT_PATCH_BLAST_RADIUS_POLICY,
} from "./domain/patchTypes.js";
export type {
  AppliedPatchFileRecord,
  ApplyVerifiedPatchInput,
  PatchBlastRadiusPolicy,
  PatchBlastRadiusSummary,
  PatchExecutionMode,
  PatchFileDeleter,
  PatchFileIoError,
  PatchFileOperation,
  PatchFileOperationInput,
  PatchFileWriter,
  PatchIntent,
  PatchSyntaxDiagnostic,
  PatchTextHunk,
  PatchingError,
  PatchingErrorCode,
  PlanVerifiedPatchInput,
  VerifiedPatchOperationSummary,
  VerifiedPatchPlan,
  VerifiedPatchReceipt,
} from "./domain/patchTypes.js";
export { applyVerifiedPatch } from "./patchApplier.js";
export { planVerifiedPatch } from "./patchPlanner.js";
export { createChangeMeter } from "./changeMeter.js";
export type { ChangeMeter } from "./changeMeter.js";
