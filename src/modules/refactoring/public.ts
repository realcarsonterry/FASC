export {
  SUPPORTED_MOVE_SYMBOL_KINDS,
} from "./domain/refactoringTypes.js";
export type {
  AppliedFileSummary,
  ApplyTransformPlanInput,
  ImportExtensionStyle,
  PlannedFileAction,
  PlannedFileChange,
  PlannedFileRole,
  PlannedImportUpdate,
  PlannedImportUpdateKind,
  PlannedReExport,
  PlanMoveSymbolInput,
  RefactoringError,
  RefactoringErrorCode,
  RefactoringErrorEvidence,
  RefactoringFileWriteError,
  RefactoringFileWriter,
  RefactoringSourcePosition,
  RefactoringSyntaxErrorDetail,
  SupportedMoveSymbolKind,
  TransformPlan,
  TransformPlanPayload,
  TransformReceipt,
} from "./domain/refactoringTypes.js";
export {
  isSupportedMoveSymbolKind,
  isTypeOnlySymbolKind,
  V1_MOVE_SYMBOL_LIMITATIONS,
  V1_MOVE_SYMBOL_REJECTION_MATRIX,
} from "./domain/supportMatrix.js";
export type { RejectionRuleDescriptor } from "./domain/supportMatrix.js";
export {
  applyTransformPlan,
  planMoveSymbol,
} from "./planApplier.js";
