import type { SymbolKind } from "../../../shared/symbolId.js";
import { SUPPORTED_MOVE_SYMBOL_KINDS } from "../../contracts/public.js";
import type {
  ExtractFunctionPlanPayload,
  MovableSymbolKind,
  MoveSymbolPlanPayload,
  RefactoringErrorCode,
  RenameSymbolPlanPayload,
  SupportedMoveSymbolKind,
  SupportedRenameSymbolKind,
  TransformPlanPayload,
} from "../../contracts/public.js";

export interface RejectionRuleDescriptor {
  readonly code: RefactoringErrorCode;
  readonly category: "syntax" | "dependency" | "state" | "runtime" | "target" | "reference" | "naming" | "api";
  readonly summary: string;
}

const TS_SUPPORTED_RENAME_SYMBOL_KINDS = [
  "function",
  "class",
  "interface",
  "type",
  "variable",
] as const;

const SUPPORTED_MOVE_KIND_SET: ReadonlySet<string> = new Set(SUPPORTED_MOVE_SYMBOL_KINDS);
const SUPPORTED_RENAME_KIND_SET: ReadonlySet<string> = new Set(TS_SUPPORTED_RENAME_SYMBOL_KINDS);

export const V1_MOVE_SYMBOL_REJECTION_MATRIX: readonly RejectionRuleDescriptor[] = [
  {
    code: "UNSUPPORTED_SYMBOL_KIND",
    category: "syntax",
    summary: "Class declarations are rejected in v1 moveSymbol.",
  },
  {
    code: "UNSUPPORTED_DEFAULT_EXPORT",
    category: "syntax",
    summary: "Default exports (export default / export { x as default }) are rejected in v1.",
  },
  {
    code: "UNSUPPORTED_MULTI_DECLARATOR",
    category: "syntax",
    summary: "Multi-declarator variable statements and destructuring bindings are rejected in v1.",
  },
  {
    code: "UNSUPPORTED_VARIABLE_KIND",
    category: "syntax",
    summary: "Top-level let/var declarations are mutable and rejected; only single const declarations are supported.",
  },
  {
    code: "UNSUPPORTED_FUNCTION_OVERLOAD",
    category: "syntax",
    summary: "Overloaded function declarations are rejected in v1.",
  },
  {
    code: "UNSUPPORTED_DECLARATION_MERGING",
    category: "syntax",
    summary: "Same-name merged declarations in a source file are rejected in v1.",
  },
  {
    code: "UNSUPPORTED_DECORATOR",
    category: "syntax",
    summary: "Declarations containing decorators are rejected in v1.",
  },
  {
    code: "UNSUPPORTED_NAMESPACE",
    category: "syntax",
    summary: "Namespace/module declarations and references to local namespaces are rejected in v1.",
  },
  {
    code: "UNSUPPORTED_AMBIENT_DECLARATION",
    category: "syntax",
    summary: "Ambient declare statements and .d.ts files are rejected in v1.",
  },
  {
    code: "PRIVATE_DEPENDENCY_BLOCKED",
    category: "dependency",
    summary: "Symbols depending directly or transitively on unexported local helpers are blocked without auto-exporting.",
  },
  {
    code: "MODULE_MUTABLE_STATE_BLOCKED",
    category: "state",
    summary: "Symbols reading/writing module-level let/var or mutating module-level const collections/objects are blocked.",
  },
  {
    code: "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
    category: "runtime",
    summary: "import.meta, __dirname, __filename, dynamic import(), require(), eval, new Function, and top-level await are blocked.",
  },
  {
    code: "TOP_LEVEL_SIDE_EFFECT_BLOCKED",
    category: "runtime",
    summary: "Top-level side-effect statements in source or impure variable initializers are blocked.",
  },
  {
    code: "TARGET_OUTSIDE_WORKSPACE",
    category: "target",
    summary: "Target path must stay inside the canonical workspace boundary without symlink escape.",
  },
  {
    code: "CASE_CONFLICT_PATH",
    category: "target",
    summary: "Target path must not collide case-insensitively with an existing workspace file.",
  },
  {
    code: "TARGET_SYMBOL_CONFLICT",
    category: "target",
    summary: "Target file must not already declare or import a top-level symbol with the same name.",
  },
  {
    code: "CYCLE_INTRODUCED",
    category: "target",
    summary: "Moving a symbol must not introduce a new static module dependency cycle.",
  },
  {
    code: "UNSAFE_REFERENCE_PATTERN",
    category: "reference",
    summary: "Consumers using whole-object namespace usage, export *, or CommonJS import=require are blocked when preserveReExport is false.",
  },
];

export const V1_MOVE_SYMBOL_LIMITATIONS: readonly string[] = [
  "Only top-level named function, interface, type alias, and single-declarator const variable declarations are eligible in v1.",
  "Static AST purity checks are conservative and fail-closed; uncertain dynamic or runtime-sensitive patterns are rejected rather than guessed.",
  "moveSymbol never auto-exports private helpers and never runs target repository scripts or Git operations directly.",
];

export const V1_RENAME_SYMBOL_REJECTION_MATRIX: readonly RejectionRuleDescriptor[] = [
  {
    code: "INVALID_NEW_NAME",
    category: "naming",
    summary: "New symbol name must be a valid non-reserved TypeScript identifier.",
  },
  {
    code: "SAME_SYMBOL_NAME",
    category: "naming",
    summary: "Renaming a symbol to its existing name is rejected as a no-op.",
  },
  {
    code: "SYMBOL_NAME_CONFLICT",
    category: "naming",
    summary: "New name must not collide with declarations/imports in declaring or consumer scopes, nor be captured by or shadow enclosing bindings.",
  },
  {
    code: "PUBLIC_API_RENAME_BLOCKED",
    category: "api",
    summary: "Renaming a symbol exported without alias from a Public API entry file is blocked by default unless explicitly deferred to PublicApiGate.",
  },
  {
    code: "UNSUPPORTED_DEFAULT_EXPORT",
    category: "syntax",
    summary: "Default exports (export default / export { x as default }) are rejected in v1 renameSymbol.",
  },
  {
    code: "UNSUPPORTED_MULTI_DECLARATOR",
    category: "syntax",
    summary: "Multi-declarator variable statements and destructuring bindings are rejected in v1 renameSymbol.",
  },
  {
    code: "UNSUPPORTED_FUNCTION_OVERLOAD",
    category: "syntax",
    summary: "Overloaded function declarations are rejected in v1 renameSymbol.",
  },
  {
    code: "UNSUPPORTED_DECLARATION_MERGING",
    category: "syntax",
    summary: "Same-name merged declarations in a source file are rejected in v1 renameSymbol.",
  },
  {
    code: "UNSUPPORTED_NAMESPACE",
    category: "syntax",
    summary: "Namespace/module declarations merged with target symbol are rejected in v1 renameSymbol.",
  },
  {
    code: "UNSUPPORTED_AMBIENT_DECLARATION",
    category: "syntax",
    summary: "Ambient declare statements and .d.ts files are rejected in v1 renameSymbol.",
  },
  {
    code: "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
    category: "runtime",
    summary: "Target declarations containing eval(), Function(), new Function(), or dynamic import(expr) are blocked fail-closed.",
  },
  {
    code: "UNSAFE_REFERENCE_PATTERN",
    category: "reference",
    summary: "Dynamic/reflective namespace access (ns[expr], Reflect.*), whole-object namespace escape, CommonJS import=require, or out-of-workspace rename locations are blocked.",
  },
];

export const V1_RENAME_SYMBOL_LIMITATIONS: readonly string[] = [
  "Only top-level named function, class, interface, type alias, and single-declarator variable declarations are eligible in v1 renameSymbol.",
  "Semantic rename relies on TypeScript Language Service references and never rewrites plain string literals, comments, or shadowed local identifiers.",
  "Files with associated dynamic/reflective access or blocking unknowns are rejected fail-closed rather than guessed.",
];

export function isSupportedMoveSymbolKind(kind: SymbolKind): kind is SupportedMoveSymbolKind {
  return SUPPORTED_MOVE_KIND_SET.has(kind);
}

export function isSupportedRenameSymbolKind(kind: SymbolKind): kind is SupportedRenameSymbolKind {
  return SUPPORTED_RENAME_KIND_SET.has(kind);
}

export function isTypeOnlySymbolKind(kind: MovableSymbolKind): boolean {
  return kind === "interface" || kind === "type";
}

function sortFingerprintEntries(
  fingerprints: Readonly<Record<string, string | null>>,
): readonly [string, string | null][] {
  return Object.entries(fingerprints).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
}

function serializeMovePlanPayload(payload: MoveSymbolPlanPayload): string {
  return JSON.stringify({
    schemaVersion: payload.schemaVersion,
    operation: payload.operation,
    tsconfigPath: payload.tsconfigPath,
    symbolId: payload.symbolId,
    symbolName: payload.symbolName,
    symbolKind: payload.symbolKind,
    isTypeOnlySymbol: payload.isTypeOnlySymbol,
    wasExported: payload.wasExported,
    preserveReExport: payload.preserveReExport,
    sourceStillReferencesSymbol: payload.sourceStillReferencesSymbol,
    sourceFile: payload.sourceFile,
    targetFile: payload.targetFile,
    targetExisted: payload.targetExisted,
    sourceFingerprint: payload.sourceFingerprint,
    expectedFileFingerprints: sortFingerprintEntries(payload.expectedFileFingerprints),
    importExtensionStyle: payload.importExtensionStyle,
    reExport: payload.reExport,
    importUpdates: payload.importUpdates,
    fileChanges: payload.fileChanges,
    ...(payload.movedPrivateSymbols !== undefined
      ? { movedPrivateSymbols: payload.movedPrivateSymbols }
      : {}),
    ...(payload.closure !== undefined ? { closure: payload.closure } : {}),
    ...(payload.allowPlainClass !== undefined ? { allowPlainClass: payload.allowPlainClass } : {}),
  });
}

function serializeRenamePlanPayload(payload: RenameSymbolPlanPayload): string {
  return JSON.stringify({
    schemaVersion: payload.schemaVersion,
    operation: payload.operation,
    tsconfigPath: payload.tsconfigPath,
    symbolId: payload.symbolId,
    newSymbolId: payload.newSymbolId,
    symbolName: payload.symbolName,
    newName: payload.newName,
    symbolKind: payload.symbolKind,
    wasExported: payload.wasExported,
    affectsPublicApi: payload.affectsPublicApi,
    publicApiEntryFilesAffected: payload.publicApiEntryFilesAffected,
    sourceFile: payload.sourceFile,
    sourceFingerprint: payload.sourceFingerprint,
    expectedFileFingerprints: sortFingerprintEntries(payload.expectedFileFingerprints),
    edits: payload.edits,
    fileChanges: payload.fileChanges,
  });
}

function serializeExtractPlanPayload(payload: ExtractFunctionPlanPayload): string {
  return JSON.stringify({
    schemaVersion: payload.schemaVersion,
    operation: payload.operation,
    tsconfigPath: payload.tsconfigPath,
    symbolId: payload.symbolId,
    containerName: payload.containerName,
    ...(payload.methodName !== undefined ? { methodName: payload.methodName } : {}),
    newFunctionName: payload.newFunctionName,
    extractedSymbolId: payload.extractedSymbolId,
    sourceFile: payload.sourceFile,
    sourceFingerprint: payload.sourceFingerprint,
    startLine: payload.startLine,
    endLine: payload.endLine,
    statementCount: payload.statementCount,
    parameters: payload.parameters,
    returnSpec: payload.returnSpec,
    expectedFileFingerprints: sortFingerprintEntries(payload.expectedFileFingerprints),
    fileChanges: payload.fileChanges,
  });
}

export function serializeTransformPlanPayload(payload: TransformPlanPayload): string {
  if (payload.operation === "moveSymbol") {
    return serializeMovePlanPayload(payload);
  }
  if (payload.operation === "extractFunction") {
    return serializeExtractPlanPayload(payload);
  }
  return serializeRenamePlanPayload(payload);
}
