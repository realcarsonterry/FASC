import type { ManagedTsProject } from "../runtime/managedTsProject.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { formatSymbolId } from "../../../shared/symbolId.js";
import type {
  ExtractFunctionPlanPayload,
  ExtractFunctionReturnSpec,
  ExtractFunctionTransformPlan,
  RefactoringError,
} from "../../contracts/public.js";
import { resolveExtractRange } from "./extractRangeResolver.js";
import type { ResolvedExtractRange } from "./extractRangeResolver.js";
import { analyzeExtractSafety } from "./extractSafetyAnalyzer.js";
import type { AnalyzedExtractCandidate } from "./extractSafetyAnalyzer.js";
import type { RewrittenFileOutput } from "./importRewriter.js";
import { computeTransformPlanFingerprint } from "./movePlanner.js";
import { restoreFileBomAndEol } from "./styleAndCommentFidelity.js";

function reindentBlockBody(rawText: string, targetIndent: string): string {
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  let minIndent = Number.POSITIVE_INFINITY;
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    const match = /^[ \t]*/.exec(line);
    const len = match?.[0].length ?? 0;
    if (len < minIndent) minIndent = len;
  }
  const stripLen = Number.isFinite(minIndent) ? minIndent : 0;
  return lines
    .map((line) => (line.trim().length === 0 ? "" : `${targetIndent}${line.slice(stripLen)}`))
    .join("\n");
}

function renderCallStatement(
  candidate: AnalyzedExtractCandidate,
): string {
  const { range, newFunctionName, parameters, returnSpec } = candidate;
  const args = parameters.map((p) => p.name).join(", ");
  const semi = range.style.semicolons ? ";" : "";
  const indent = range.callSiteIndent;
  const callExpr = `${newFunctionName}(${args})`;
  if (returnSpec.kind === "void") {
    return `${indent}${callExpr}${semi}`;
  }
  if (returnSpec.kind === "single_return") {
    return `${indent}return ${callExpr}${semi}`;
  }
  if (returnSpec.declarationKind === "existing") {
    return `${indent}${returnSpec.variableName} = ${callExpr}${semi}`;
  }
  return `${indent}${returnSpec.declarationKind} ${returnSpec.variableName} = ${callExpr}${semi}`;
}

function renderHelperFunction(
  candidate: AnalyzedExtractCandidate,
): string {
  const { range, newFunctionName, parameters, returnSpec } = candidate;
  const indent = range.style.indent;
  const semi = range.style.semicolons ? ";" : "";
  const paramList = parameters.map((p) => `${p.name}: ${p.typeText}`).join(", ");
  const bodyLines = reindentBlockBody(range.extractedRawText, indent);
  const returnTail =
    returnSpec.kind === "single_assigned_var"
      ? `\n${indent}return ${returnSpec.variableName}${semi}`
      : "";
  return `function ${newFunctionName}(${paramList}): ${returnSpec.returnTypeText} {\n${bodyLines}${returnTail}\n}`;
}

function spliceExtractedFunctionIntoSource(
  range: ResolvedExtractRange,
  callStatement: string,
  helperFunction: string,
): string {
  const fullText = range.sourceFile.getFullText();
  const insertPos = range.topLevelStatement.getEnd();
  const beforeSlice = fullText.slice(0, range.replaceStart);
  const betweenSliceAndEnd = fullText.slice(range.replaceEnd, insertPos);
  const afterTopLevel = fullText.slice(insertPos);
  const updated = `${beforeSlice}${callStatement}${betweenSliceAndEnd}\n\n${helperFunction}${afterTopLevel}`;
  return restoreFileBomAndEol(updated, range.style);
}

export function buildExtractFunctionPlan(input: {
  readonly managedProject: ManagedTsProject;
  readonly symbolId: string;
  readonly methodName?: string;
  readonly newFunctionName: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly expectedSourceFingerprint?: string;
}): Result<ExtractFunctionTransformPlan, RefactoringError> {
  const rangeRes = resolveExtractRange({
    managedProject: input.managedProject,
    symbolId: input.symbolId,
    ...(input.methodName !== undefined ? { methodName: input.methodName } : {}),
    startLine: input.startLine,
    endLine: input.endLine,
    ...(input.expectedSourceFingerprint !== undefined
      ? { expectedSourceFingerprint: input.expectedSourceFingerprint }
      : {}),
  });
  if (!rangeRes.ok) return rangeRes;

  const analyzedRes = analyzeExtractSafety({
    range: rangeRes.value,
    newFunctionName: input.newFunctionName,
    typeChecker: input.managedProject.getTypeChecker(),
  });
  if (!analyzedRes.ok) return analyzedRes;

  const { range, parameters, returnSpec } = analyzedRes.value;
  const extractedIdRes = formatSymbolId({
    file: range.sourcePath,
    kind: "function",
    name: input.newFunctionName,
  });
  if (!extractedIdRes.ok) {
    return err({
      code: "INVALID_NEW_NAME",
      message: extractedIdRes.error.message,
      evidence: { symbolId: range.indexedSymbol.symbolId, file: range.sourcePath },
    });
  }

  const payload: ExtractFunctionPlanPayload = {
    schemaVersion: "1.0",
    operation: "extractFunction",
    tsconfigPath: input.managedProject.tsconfigPath,
    symbolId: range.indexedSymbol.symbolId,
    containerName: range.containerName,
    ...(range.methodName !== undefined ? { methodName: range.methodName } : {}),
    newFunctionName: input.newFunctionName,
    extractedSymbolId: extractedIdRes.value,
    sourceFile: range.sourcePath,
    sourceFingerprint: range.sourceFingerprint,
    startLine: range.startLine,
    endLine: range.endLine,
    statementCount: range.selectedStatements.length,
    parameters,
    returnSpec,
    expectedFileFingerprints: { [range.sourcePath]: range.sourceFingerprint },
    fileChanges: [
      {
        file: range.sourcePath,
        action: "modify",
        role: "source",
        expectedBeforeFingerprint: range.sourceFingerprint,
      },
    ],
  };

  return ok({
    ...payload,
    planFingerprint: computeTransformPlanFingerprint(payload),
  });
}

function sameReturnSpec(a: ExtractFunctionReturnSpec, b: ExtractFunctionReturnSpec): boolean {
  if (a.kind !== b.kind || a.returnTypeText !== b.returnTypeText) return false;
  if (a.kind === "single_assigned_var" && b.kind === "single_assigned_var") {
    return a.variableName === b.variableName && a.declarationKind === b.declarationKind;
  }
  return true;
}

export function computeExtractFunctionRewriteInMemory(input: {
  readonly managedProject: ManagedTsProject;
  readonly plan: ExtractFunctionTransformPlan;
}): Result<readonly RewrittenFileOutput[], RefactoringError> {
  const { managedProject, plan } = input;
  const rangeRes = resolveExtractRange({
    managedProject,
    symbolId: plan.symbolId,
    ...(plan.methodName !== undefined ? { methodName: plan.methodName } : {}),
    startLine: plan.startLine,
    endLine: plan.endLine,
    expectedSourceFingerprint: plan.sourceFingerprint,
  });
  if (!rangeRes.ok) return rangeRes;

  const analyzedRes = analyzeExtractSafety({
    range: rangeRes.value,
    newFunctionName: plan.newFunctionName,
    typeChecker: managedProject.getTypeChecker(),
  });
  if (!analyzedRes.ok) return analyzedRes;

  const candidate = analyzedRes.value;
  if (!sameReturnSpec(candidate.returnSpec, plan.returnSpec)) {
    return err({
      code: "STALE_PLAN_FINGERPRINT",
      message: "Re-analyzed extractFunction return specification no longer matches plan.",
      evidence: { symbolId: plan.symbolId, file: plan.sourceFile },
    });
  }

  const callStmt = renderCallStatement(candidate);
  const helperFn = renderHelperFunction(candidate);
  const updatedContent = spliceExtractedFunctionIntoSource(candidate.range, callStmt, helperFn);
  return ok([{ workspacePath: plan.sourceFile, content: updatedContent }]);
}
