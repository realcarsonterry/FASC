export {
  collectComments,
  collectEffectiveCodeLineSet,
  collectSyntaxErrors,
  countEffectiveLines,
  countLinesInRange,
  isInsideNodeType,
  toOneBasedPosition,
  walkSyntaxTree,
} from "./astUtils.js";
export type {
  EffectiveLineOptions,
  SourcePosition,
  SyntaxErrorNodeInfo,
  SyntaxNode,
  SyntaxPoint,
} from "./astUtils.js";
export { createTreeSitterRuntime } from "./wasmRuntime.js";
export type {
  GrammarWasmSource,
  ManagedSyntaxTree,
  ResolvedGrammarWasm,
  TreeSitterError,
  TreeSitterErrorCode,
  TreeSitterGrammarKey,
  TreeSitterRuntime,
  TreeSitterRuntimeOptions,
} from "./wasmRuntime.js";
