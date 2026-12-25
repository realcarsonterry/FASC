import type { SymbolId } from "../../shared/symbolId.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { AppliedFileSummary, PlannedFileChange } from "./transformCommonTypes.js";

export interface PlanExtractFunctionInput {
  readonly workspaceRoot: string;
  readonly tsconfigPath?: WorkspacePath;
  readonly projectConfigPath?: WorkspacePath;
  readonly symbolId: string;
  readonly methodName?: string;
  readonly newFunctionName: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly expectedSourceFingerprint?: string;
}

export interface ExtractFunctionParameterSpec {
  readonly name: string;
  readonly typeText: string;
}

export type ExtractFunctionReturnSpec =
  | { readonly kind: "void"; readonly returnTypeText: "void" }
  | { readonly kind: "single_return"; readonly returnTypeText: string }
  | {
      readonly kind: "single_assigned_var";
      readonly variableName: string;
      readonly declarationKind: "existing" | "const" | "let";
      readonly returnTypeText: string;
    };

export interface ExtractFunctionPlanPayload {
  readonly schemaVersion: "1.0";
  readonly operation: "extractFunction";
  readonly tsconfigPath: WorkspacePath;
  readonly projectConfigPath?: WorkspacePath;
  readonly symbolId: SymbolId;
  readonly containerName: string;
  readonly methodName?: string;
  readonly newFunctionName: string;
  readonly extractedSymbolId: SymbolId;
  readonly sourceFile: WorkspacePath;
  readonly sourceFingerprint: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly statementCount: number;
  readonly parameters: readonly ExtractFunctionParameterSpec[];
  readonly returnSpec: ExtractFunctionReturnSpec;
  readonly expectedFileFingerprints: Readonly<Record<string, string | null>>;
  readonly fileChanges: readonly PlannedFileChange[];
}

export interface ExtractFunctionTransformPlan extends ExtractFunctionPlanPayload {
  readonly planFingerprint: string;
}

export interface ExtractFunctionTransformReceipt {
  readonly schemaVersion: "1.0";
  readonly operation: "extractFunction";
  readonly planFingerprint: string;
  readonly symbolId: SymbolId;
  readonly extractedSymbolId: SymbolId;
  readonly newFunctionName: string;
  readonly sourceFile: WorkspacePath;
  readonly startLine: number;
  readonly endLine: number;
  readonly parameterCount: number;
  readonly returnKind: ExtractFunctionReturnSpec["kind"];
  readonly appliedFiles: readonly AppliedFileSummary[];
  readonly untouchedFilesCount: number;
  readonly syntaxVerified: true;
}
