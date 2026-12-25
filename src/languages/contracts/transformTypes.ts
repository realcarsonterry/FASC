import type { Result } from "../../shared/result.js";
import type { SymbolId } from "../../shared/symbolId.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { ApiScopeRequest } from "./apiScopeTypes.js";
import type {
  ExtractFunctionPlanPayload,
  ExtractFunctionTransformPlan,
  ExtractFunctionTransformReceipt,
} from "./extractTransformTypes.js";
import type {
  AppliedFileSummary,
  PlannedFileAction,
  PlannedFileChange,
  PlannedFileRole,
} from "./transformCommonTypes.js";

export type {
  AppliedFileSummary,
  PlannedFileAction,
  PlannedFileChange,
  PlannedFileRole,
};

export const SUPPORTED_MOVE_SYMBOL_KINDS = [
  "function",
  "interface",
  "type",
  "variable",
] as const;

export type SupportedMoveSymbolKind = (typeof SUPPORTED_MOVE_SYMBOL_KINDS)[number];
export type MovableSymbolKind = SupportedMoveSymbolKind | "class";

export const SUPPORTED_RENAME_SYMBOL_KINDS = [
  "function",
  "class",
  "interface",
  "type",
  "variable",
  "struct",
  "method",
  "constant",
] as const;

export type SupportedRenameSymbolKind = (typeof SUPPORTED_RENAME_SYMBOL_KINDS)[number];

export type PublicExportRenamePolicy = "block" | "defer_to_gate";

export type ImportExtensionStyle = "ts-extension" | "js-extension" | "extensionless";

export type RefactoringErrorCode =
  | "WORKSPACE_INVALID"
  | "TS_PROJECT_ERROR"
  | "INVALID_SYMBOL_ID"
  | "SYMBOL_NOT_FOUND"
  | "STALE_SOURCE_FINGERPRINT"
  | "STALE_PLAN_FINGERPRINT"
  | "INVALID_TARGET_PATH"
  | "TARGET_OUTSIDE_WORKSPACE"
  | "SAME_SOURCE_AND_TARGET"
  | "CASE_CONFLICT_PATH"
  | "TARGET_SYMBOL_CONFLICT"
  | "INVALID_NEW_NAME"
  | "SAME_SYMBOL_NAME"
  | "SYMBOL_NAME_CONFLICT"
  | "PUBLIC_API_RENAME_BLOCKED"
  | "CYCLE_INTRODUCED"
  | "UNSUPPORTED_SYMBOL_KIND"
  | "UNSUPPORTED_DEFAULT_EXPORT"
  | "UNSUPPORTED_MULTI_DECLARATOR"
  | "UNSUPPORTED_VARIABLE_KIND"
  | "UNSUPPORTED_FUNCTION_OVERLOAD"
  | "UNSUPPORTED_DECLARATION_MERGING"
  | "UNSUPPORTED_DECORATOR"
  | "UNSUPPORTED_NAMESPACE"
  | "UNSUPPORTED_AMBIENT_DECLARATION"
  | "PRIVATE_DEPENDENCY_BLOCKED"
  | "MODULE_MUTABLE_STATE_BLOCKED"
  | "POSITION_SENSITIVE_SEMANTICS_BLOCKED"
  | "TOP_LEVEL_SIDE_EFFECT_BLOCKED"
  | "UNSAFE_REFERENCE_PATTERN"
  | "FS_WRITE_FAILED"
  | "POST_WRITE_PARSE_FAILED"
  | "TOOLCHAIN_UNAVAILABLE"
  | "TRANSFORM_UNSUPPORTED"
  | "SYMLINK_ESCAPE"
  | "OUTSIDE_PROJECT_BOUNDARY"
  | "UNSAFE_DYNAMIC_USAGE"
  | "COMMENT_OWNERSHIP_UNCLEAR"
  | "SHARED_PRIVATE_DEPENDENCY"
  | "CLOSURE_LIMIT_EXCEEDED"
  | "CIRCULAR_INITIALIZATION_BLOCKED"
  | "UNSAFE_CONTROL_FLOW"
  | "INVALID_EXTRACT_RANGE"
  | "EXTRACT_TYPE_INFERENCE_FAILED";

export interface RefactoringSourcePosition {
  readonly line: number;
  readonly column: number;
}

export interface RefactoringSyntaxErrorDetail {
  readonly file: WorkspacePath;
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

export interface RefactoringErrorEvidence {
  readonly symbolId?: string;
  readonly file?: WorkspacePath;
  readonly position?: RefactoringSourcePosition;
  readonly dependencyChain?: readonly string[];
  readonly conflictingPath?: WorkspacePath;
  readonly syntaxErrors?: readonly RefactoringSyntaxErrorDetail[];
  readonly writtenFilesBeforeFailure?: readonly WorkspacePath[];
  readonly localRollbackWarnings?: readonly string[];
}

export interface RefactoringError {
  readonly code: RefactoringErrorCode;
  readonly message: string;
  readonly evidence?: RefactoringErrorEvidence;
}

export interface MoveClosureOptions {
  readonly includePrivateDependencies: boolean;
  readonly maxSymbols: number;
}

export interface PlanMoveSymbolInput {
  readonly workspaceRoot: string;
  readonly tsconfigPath?: WorkspacePath;
  readonly projectConfigPath?: WorkspacePath;
  readonly symbolId: string;
  readonly targetPath: string;
  readonly preserveReExport?: boolean;
  readonly expectedSourceFingerprint?: string;
  readonly closure?: MoveClosureOptions;
  readonly allowPlainClass?: boolean;
}

export interface PlanRenameSymbolInput {
  readonly workspaceRoot: string;
  readonly tsconfigPath?: WorkspacePath;
  readonly projectConfigPath?: WorkspacePath;
  readonly symbolId: string;
  readonly newName: string;
  readonly expectedSourceFingerprint?: string;
  readonly publicExportPolicy?: PublicExportRenamePolicy;
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
  /** Protection-scope request; mutually exclusive with `publicApiEntryFiles`. */
  readonly publicApiScope?: ApiScopeRequest;
}

export type PlannedImportUpdateKind =
  | "value-import"
  | "type-import"
  | "aliased-import"
  | "namespace-import"
  | "re-export";

export interface PlannedImportUpdate {
  readonly file: WorkspacePath;
  readonly kind: PlannedImportUpdateKind;
  readonly existingSpecifier: string;
  readonly targetSpecifier: string;
  readonly importedName: string;
  readonly localName: string;
  readonly isTypeOnly: boolean;
  readonly line: number;
}

export interface PlannedReExport {
  readonly file: WorkspacePath;
  readonly targetSpecifier: string;
  readonly symbolName: string;
  readonly isTypeOnly: boolean;
}

export type RenameEditKind =
  | "declaration"
  | "reference"
  | "import-specifier"
  | "export-specifier"
  | "shorthand-property"
  | "binding-element"
  | "namespace-member";

export interface PlannedRenameEdit {
  readonly file: WorkspacePath;
  readonly start: number;
  readonly end: number;
  readonly line: number;
  readonly column: number;
  readonly oldText: string;
  readonly replacementText: string;
  readonly kind: RenameEditKind;
}

export interface MoveSymbolPlanPayload {
  readonly schemaVersion: "1.0";
  readonly operation: "moveSymbol";
  readonly tsconfigPath: WorkspacePath;
  readonly projectConfigPath?: WorkspacePath;
  readonly symbolId: SymbolId;
  readonly symbolName: string;
  readonly symbolKind: MovableSymbolKind;
  readonly isTypeOnlySymbol: boolean;
  readonly wasExported: boolean;
  readonly preserveReExport: boolean;
  readonly sourceStillReferencesSymbol: boolean;
  readonly sourceFile: WorkspacePath;
  readonly targetFile: WorkspacePath;
  readonly targetExisted: boolean;
  readonly sourceFingerprint: string;
  readonly expectedFileFingerprints: Readonly<Record<string, string | null>>;
  readonly importExtensionStyle: ImportExtensionStyle;
  readonly reExport: PlannedReExport | null;
  readonly importUpdates: readonly PlannedImportUpdate[];
  readonly fileChanges: readonly PlannedFileChange[];
  readonly movedPrivateSymbols?: readonly string[];
  readonly closure?: MoveClosureOptions;
  readonly allowPlainClass?: boolean;
}

export interface MoveSymbolTransformPlan extends MoveSymbolPlanPayload {
  readonly planFingerprint: string;
}

export interface RenameSymbolPlanPayload {
  readonly schemaVersion: "1.0";
  readonly operation: "renameSymbol";
  readonly tsconfigPath: WorkspacePath;
  readonly projectConfigPath?: WorkspacePath;
  readonly symbolId: SymbolId;
  readonly newSymbolId: SymbolId;
  readonly symbolName: string;
  readonly newName: string;
  readonly symbolKind: SupportedRenameSymbolKind;
  readonly wasExported: boolean;
  readonly affectsPublicApi: boolean;
  readonly publicApiEntryFilesAffected: readonly WorkspacePath[];
  readonly sourceFile: WorkspacePath;
  readonly sourceFingerprint: string;
  readonly expectedFileFingerprints: Readonly<Record<string, string | null>>;
  readonly edits: readonly PlannedRenameEdit[];
  readonly fileChanges: readonly PlannedFileChange[];
}

export interface RenameSymbolTransformPlan extends RenameSymbolPlanPayload {
  readonly planFingerprint: string;
}

export type TransformPlanPayload =
  | MoveSymbolPlanPayload
  | RenameSymbolPlanPayload
  | ExtractFunctionPlanPayload;

export type TransformPlan =
  | MoveSymbolTransformPlan
  | RenameSymbolTransformPlan
  | ExtractFunctionTransformPlan;

export interface RefactoringFileWriteError {
  readonly code: string;
  readonly message: string;
}

export interface RefactoringFileWriter {
  writeFile(
    workspacePath: WorkspacePath,
    content: string,
  ): Result<void, RefactoringFileWriteError>;
}

export interface ApplyTransformPlanInput {
  readonly workspaceRoot: string;
  readonly plan: TransformPlan;
  readonly fileWriter?: RefactoringFileWriter;
  readonly readonlyDependencyLookupRoots?: readonly string[];
}

export interface MoveSymbolTransformReceipt {
  readonly schemaVersion: "1.0";
  readonly operation: "moveSymbol";
  readonly planFingerprint: string;
  readonly symbolId: SymbolId;
  readonly sourceFile: WorkspacePath;
  readonly targetFile: WorkspacePath;
  readonly preserveReExport: boolean;
  readonly appliedFiles: readonly AppliedFileSummary[];
  readonly untouchedFilesCount: number;
  readonly syntaxVerified: true;
}

export interface RenameSymbolTransformReceipt {
  readonly schemaVersion: "1.0";
  readonly operation: "renameSymbol";
  readonly planFingerprint: string;
  readonly symbolId: SymbolId;
  readonly newSymbolId: SymbolId;
  readonly oldName: string;
  readonly newName: string;
  readonly sourceFile: WorkspacePath;
  readonly editCount: number;
  readonly affectsPublicApi: boolean;
  readonly appliedFiles: readonly AppliedFileSummary[];
  readonly untouchedFilesCount: number;
  readonly syntaxVerified: true;
}

export type TransformReceipt =
  | MoveSymbolTransformReceipt
  | RenameSymbolTransformReceipt
  | ExtractFunctionTransformReceipt;
