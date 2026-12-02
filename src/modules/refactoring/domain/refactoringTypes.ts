import type { Result } from "../../../shared/result.js";
import type { SymbolId } from "../../../shared/symbolId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";

export const SUPPORTED_MOVE_SYMBOL_KINDS = [
  "function",
  "interface",
  "type",
  "variable",
] as const;

export type SupportedMoveSymbolKind = (typeof SUPPORTED_MOVE_SYMBOL_KINDS)[number];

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
  | "POST_WRITE_PARSE_FAILED";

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
}

export interface RefactoringError {
  readonly code: RefactoringErrorCode;
  readonly message: string;
  readonly evidence?: RefactoringErrorEvidence;
}

export interface PlanMoveSymbolInput {
  readonly workspaceRoot: string;
  readonly tsconfigPath?: WorkspacePath;
  readonly symbolId: string;
  readonly targetPath: string;
  readonly preserveReExport?: boolean;
  readonly expectedSourceFingerprint?: string;
}

export type PlannedFileAction = "create" | "modify";

export type PlannedFileRole = "source" | "target" | "consumer";

export interface PlannedFileChange {
  readonly file: WorkspacePath;
  readonly action: PlannedFileAction;
  readonly role: PlannedFileRole;
  readonly expectedBeforeFingerprint: string | null;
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

export interface TransformPlanPayload {
  readonly schemaVersion: "1.0";
  readonly operation: "moveSymbol";
  readonly tsconfigPath: WorkspacePath;
  readonly symbolId: SymbolId;
  readonly symbolName: string;
  readonly symbolKind: SupportedMoveSymbolKind;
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
}

export interface TransformPlan extends TransformPlanPayload {
  readonly planFingerprint: string;
}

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
}

export interface AppliedFileSummary {
  readonly path: WorkspacePath;
  readonly action: PlannedFileAction;
  readonly role: PlannedFileRole;
  readonly beforeFingerprint: string | null;
  readonly afterFingerprint: string;
  readonly byteDelta: number;
}

export interface TransformReceipt {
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
