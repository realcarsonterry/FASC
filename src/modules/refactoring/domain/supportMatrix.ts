import type { SymbolKind } from "../../../shared/symbolId.js";
import {
  SUPPORTED_MOVE_SYMBOL_KINDS,
} from "./refactoringTypes.js";
import type {
  RefactoringErrorCode,
  SupportedMoveSymbolKind,
  TransformPlanPayload,
} from "./refactoringTypes.js";

export interface RejectionRuleDescriptor {
  readonly code: RefactoringErrorCode;
  readonly category: "syntax" | "dependency" | "state" | "runtime" | "target" | "reference";
  readonly summary: string;
}

const SUPPORTED_KIND_SET: ReadonlySet<string> = new Set(SUPPORTED_MOVE_SYMBOL_KINDS);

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

export function isSupportedMoveSymbolKind(kind: SymbolKind): kind is SupportedMoveSymbolKind {
  return SUPPORTED_KIND_SET.has(kind);
}

export function isTypeOnlySymbolKind(kind: SupportedMoveSymbolKind): boolean {
  return kind === "interface" || kind === "type";
}

export function serializeTransformPlanPayload(payload: TransformPlanPayload): string {
  const sortedFingerprintEntries = Object.entries(payload.expectedFileFingerprints).sort(
    ([left], [right]) => (left < right ? -1 : left > right ? 1 : 0),
  );
  const canonicalPayload = {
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
    expectedFileFingerprints: sortedFingerprintEntries,
    importExtensionStyle: payload.importExtensionStyle,
    reExport: payload.reExport,
    importUpdates: payload.importUpdates,
    fileChanges: payload.fileChanges,
  };
  return JSON.stringify(canonicalPayload);
}
