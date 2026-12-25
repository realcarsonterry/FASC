import { Node, SyntaxKind } from "ts-morph";
import type { Statement, Symbol as MorphSymbol, TypeChecker, VariableDeclaration } from "ts-morph";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type {
  ExtractFunctionParameterSpec,
  ExtractFunctionReturnSpec,
  RefactoringError,
} from "../../contracts/public.js";
import { analyzeExtractControlFlow } from "./extractControlFlowGuards.js";
import type { ResolvedExtractRange } from "./extractRangeResolver.js";
import {
  checkNewFunctionNameConflicts,
  collectSelectionUsages,
  scanOutsideSelectionUsage,
} from "./extractScopeUsage.js";
import type { OutsideUsageInfo, SymbolUsageRecord } from "./extractScopeUsage.js";
import { inferParametersAndReturn } from "./extractTypeInference.js";
import type { LiveOutputEntry } from "./extractTypeInference.js";
import { getNodePosition } from "./runtimePurityGuards.js";

export interface AnalyzedExtractCandidate {
  readonly range: ResolvedExtractRange;
  readonly newFunctionName: string;
  readonly parameters: readonly ExtractFunctionParameterSpec[];
  readonly returnSpec: ExtractFunctionReturnSpec;
}

function makeUnsafeUsageError(
  range: ResolvedExtractRange,
  node: Node,
  message: string,
): RefactoringError {
  return {
    code: "UNSAFE_CONTROL_FLOW",
    message,
    evidence: {
      symbolId: range.indexedSymbol.symbolId,
      file: range.sourcePath,
      position: getNodePosition(range.sourceFile, node),
    },
  };
}

function isTopLevelSelectionVariableDecl(
  declNode: Node,
  selectedStatements: readonly Statement[],
): declNode is VariableDeclaration {
  if (!Node.isVariableDeclaration(declNode) || !Node.isIdentifier(declNode.getNameNode())) return false;
  const varStmt = declNode.getFirstAncestorByKind(SyntaxKind.VariableStatement);
  return (
    varStmt !== undefined &&
    selectedStatements.includes(varStmt) &&
    varStmt.getDeclarationList().getDeclarations().length === 1
  );
}

function inspectSelectionLocalOutput(
  range: ResolvedExtractRange,
  usage: SymbolUsageRecord,
  out: OutsideUsageInfo,
): Result<LiveOutputEntry | null, RefactoringError> {
  if (out.usedBefore) {
    return err(makeUnsafeUsageError(range, usage.declNode, `Selection declares hoisted variable '${usage.name}' referenced before the selection.`));
  }
  if (!out.readAfter && !out.writtenAfter) return ok(null);
  if (!isTopLevelSelectionVariableDecl(usage.declNode, range.selectedStatements)) {
    return err(makeUnsafeUsageError(range, usage.declNode, `Variable '${usage.name}' declared in selection is used afterwards but is not a single top-level declarator.`));
  }
  return ok({ usage, kind: out.writtenAfter ? "let" : "const" });
}

function inspectEnclosingLocalOutput(
  range: ResolvedExtractRange,
  usage: SymbolUsageRecord,
  out: OutsideUsageInfo | undefined,
  selEnd: number,
): Result<LiveOutputEntry | null, RefactoringError> {
  if (usage.writtenInNestedClosure) {
    return err(makeUnsafeUsageError(range, usage.declNode, `Selection mutates enclosing variable '${usage.name}' inside a nested closure, which is rejected fail-closed.`));
  }
  if (usage.declNode.getStart() > selEnd) {
    return err(makeUnsafeUsageError(range, usage.declNode, `Selection references enclosing variable '${usage.name}' declared after the extracted range.`));
  }
  if (out === undefined || !usage.writtenInSelection) return ok(null);
  if (out.capturedByOuterClosure) {
    return err(makeUnsafeUsageError(range, usage.declNode, `Enclosing variable '${usage.name}' written by selection is captured by an outer closure.`));
  }
  return out.readAfter || out.writtenAfter ? ok({ usage, kind: "existing" }) : ok(null);
}

function inspectSingleUsageForOutput(params: {
  readonly range: ResolvedExtractRange;
  readonly usage: SymbolUsageRecord;
  readonly out: OutsideUsageInfo | undefined;
  readonly selEnd: number;
}): Result<LiveOutputEntry | null, RefactoringError> {
  const { range, usage, out, selEnd } = params;
  if (usage.scope === "outer_or_module") {
    return usage.writtenInSelection
      ? err(makeUnsafeUsageError(range, usage.declNode, `Selection mutates outer/module variable '${usage.name}', which is rejected fail-closed.`))
      : ok(null);
  }
  if (usage.scope === "selection_local") {
    return out === undefined ? ok(null) : inspectSelectionLocalOutput(range, usage, out);
  }
  return inspectEnclosingLocalOutput(range, usage, out, selEnd);
}

function validateClosureAndCollectOutputs(params: {
  readonly range: ResolvedExtractRange;
  readonly usages: readonly SymbolUsageRecord[];
  readonly outsideMap: ReadonlyMap<MorphSymbol, OutsideUsageInfo>;
  readonly returnCount: number;
}): Result<readonly LiveOutputEntry[], RefactoringError> {
  const { range, usages, outsideMap, returnCount } = params;
  const selEnd = range.selectedStatements[range.selectedStatements.length - 1]!.getEnd();
  const liveOutputs: LiveOutputEntry[] = [];

  for (const usage of usages) {
    const inspected = inspectSingleUsageForOutput({
      range,
      usage,
      out: outsideMap.get(usage.symbol),
      selEnd,
    });
    if (!inspected.ok) return inspected;
    if (inspected.value !== null) liveOutputs.push(inspected.value);
  }

  if (returnCount > 0 && liveOutputs.length > 0) {
    return err(makeUnsafeUsageError(range, range.selectedStatements[0]!, "Selection combines return statements with live variable outputs."));
  }
  if (liveOutputs.length > 1) {
    const names = liveOutputs.map((o) => o.usage.name).join(", ");
    return err(
      makeUnsafeUsageError(
        range,
        range.selectedStatements[0]!,
        `Selection produces ${String(liveOutputs.length)} live outputs (${names}); restricted extractFunction allows at most 1 output.`,
      ),
    );
  }
  return ok(liveOutputs);
}

export function analyzeExtractSafety(params: {
  readonly range: ResolvedExtractRange;
  readonly newFunctionName: string;
  readonly typeChecker: TypeChecker;
}): Result<AnalyzedExtractCandidate, RefactoringError> {
  const { range, newFunctionName, typeChecker } = params;
  const conflictErr = checkNewFunctionNameConflicts(range, newFunctionName);
  if (conflictErr !== null) return err(conflictErr);

  const cfRes = analyzeExtractControlFlow({
    sourceFile: range.sourceFile,
    sourcePath: range.sourcePath,
    symbolId: range.indexedSymbol.symbolId,
    selectedStatements: range.selectedStatements,
    isAtTailOfBody: range.endIndex === range.bodyStatements.length - 1,
  });
  if (!cfRes.ok) return cfRes;

  const usages = collectSelectionUsages(range, typeChecker);
  const trackedSyms = new Set(usages.filter((u) => u.scope !== "outer_or_module").map((u) => u.symbol));
  const outsideMap = scanOutsideSelectionUsage(range, typeChecker, trackedSyms);

  const outputsRes = validateClosureAndCollectOutputs({
    range,
    usages,
    outsideMap,
    returnCount: cfRes.value.returnStatements.length,
  });
  if (!outputsRes.ok) return outputsRes;

  const typedRes = inferParametersAndReturn({
    range,
    usages,
    liveOutputs: outputsRes.value,
    returnStatements: cfRes.value.returnStatements,
    typeChecker,
  });
  if (!typedRes.ok) return typedRes;

  return ok({
    range,
    newFunctionName,
    parameters: typedRes.value.parameters,
    returnSpec: typedRes.value.returnSpec,
  });
}
