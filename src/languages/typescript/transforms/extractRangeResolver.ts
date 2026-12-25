import { Node } from "ts-morph";
import type {
  ArrowFunction,
  Block,
  ClassDeclaration,
  FunctionDeclaration,
  FunctionExpression,
  MethodDeclaration,
  SourceFile,
  Statement,
  VariableStatement,
} from "ts-morph";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";
import type { IndexedTsSymbol } from "../runtime/symbolRegistry.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { RefactoringError } from "../../contracts/public.js";
import { checkClassMethodExtractGuards } from "./extractClassGuards.js";
import { resolveSliceTextAndCommentOwnership } from "./extractCommentBoundary.js";
import { getNodePosition } from "./runtimePurityGuards.js";
import { detectLocalFileStyle } from "./styleAndCommentFidelity.js";
import type { LocalFileStyle } from "./styleAndCommentFidelity.js";
import { resolveTopLevelSourceSymbol } from "./supportChecker.js";

export type ExtractableFunctionNode =
  | FunctionDeclaration
  | ArrowFunction
  | FunctionExpression
  | MethodDeclaration;

export interface ResolvedExtractRange {
  readonly indexedSymbol: IndexedTsSymbol;
  readonly sourceFile: SourceFile;
  readonly sourcePath: WorkspacePath;
  readonly sourceFingerprint: string;
  readonly topLevelStatement: Statement;
  readonly containerName: string;
  readonly methodName?: string;
  readonly functionNode: ExtractableFunctionNode;
  readonly body: Block;
  readonly bodyStatements: readonly Statement[];
  readonly selectedStatements: readonly Statement[];
  readonly startIndex: number;
  readonly endIndex: number;
  readonly startLine: number;
  readonly endLine: number;
  readonly replaceStart: number;
  readonly replaceEnd: number;
  readonly extractedRawText: string;
  readonly callSiteIndent: string;
  readonly style: LocalFileStyle;
}

interface ResolvedBody {
  readonly fn: ExtractableFunctionNode;
  readonly body: Block;
  readonly methodName?: string;
}

function lineOf(sourceFile: SourceFile, pos: number): number {
  return sourceFile.getLineAndColumnAtPos(pos).line;
}

function getStatementLineSpan(sourceFile: SourceFile, stmt: Statement): {
  readonly startLine: number;
  readonly endLine: number;
} {
  const start = stmt.getStart();
  const endPos = Math.max(start, stmt.getEnd() - 1);
  return { startLine: lineOf(sourceFile, start), endLine: lineOf(sourceFile, endPos) };
}

function makeRangeError(
  code: RefactoringError["code"],
  message: string,
  symbolId: string,
  file?: WorkspacePath,
  position?: { readonly line: number; readonly column: number },
): Result<never, RefactoringError> {
  return err({
    code,
    message,
    evidence: {
      symbolId,
      ...(file !== undefined ? { file } : {}),
      ...(position !== undefined ? { position } : {}),
    },
  });
}

function resolveFunctionDeclarationBody(
  statement: FunctionDeclaration,
  indexed: IndexedTsSymbol,
  sourceFile: SourceFile,
): Result<ResolvedBody, RefactoringError> {
  const pos = getNodePosition(sourceFile, statement);
  if (statement.isOverload() || statement.getOverloads().length > 0) {
    return makeRangeError("UNSUPPORTED_FUNCTION_OVERLOAD", `Overloaded function '${indexed.name}' is unsupported in extractFunction.`, indexed.symbolId, indexed.file, pos);
  }
  if (statement.isGenerator()) {
    return makeRangeError("UNSAFE_CONTROL_FLOW", `Generator function '${indexed.name}' is rejected for extractFunction.`, indexed.symbolId, indexed.file, pos);
  }
  const body = statement.getBody();
  if (body === undefined || !Node.isBlock(body)) {
    return makeRangeError("UNSUPPORTED_SYMBOL_KIND", `Function '${indexed.name}' has no block body.`, indexed.symbolId, indexed.file, pos);
  }
  return ok({ fn: statement, body });
}

function resolveVariableFunctionBody(
  statement: VariableStatement,
  indexed: IndexedTsSymbol,
  sourceFile: SourceFile,
): Result<ResolvedBody, RefactoringError> {
  const pos = getNodePosition(sourceFile, statement);
  const decls = statement.getDeclarationList().getDeclarations();
  const init = decls.length === 1 ? decls[0]?.getInitializer() : undefined;
  if (init === undefined || (!Node.isArrowFunction(init) && !Node.isFunctionExpression(init))) {
    return makeRangeError("UNSUPPORTED_SYMBOL_KIND", `Variable '${indexed.name}' is not a single function/arrow initializer.`, indexed.symbolId, indexed.file, pos);
  }
  if (Node.isFunctionExpression(init) && init.isGenerator()) {
    return makeRangeError("UNSAFE_CONTROL_FLOW", `Generator function expression '${indexed.name}' is rejected for extractFunction.`, indexed.symbolId, indexed.file, pos);
  }
  const body = init.getBody();
  if (!Node.isBlock(body)) {
    return makeRangeError("INVALID_EXTRACT_RANGE", `Concise expression arrow '${indexed.name}' has no block body for statement extraction.`, indexed.symbolId, indexed.file, pos);
  }
  return ok({ fn: init, body });
}

function resolveClassMethodBody(params: {
  readonly classDecl: ClassDeclaration;
  readonly indexed: IndexedTsSymbol;
  readonly sourceFile: SourceFile;
  readonly methodName?: string;
  readonly startLine: number;
  readonly endLine: number;
}): Result<ResolvedBody, RefactoringError> {
  const { classDecl, indexed, sourceFile, methodName, startLine, endLine } = params;
  const methods = classDecl.getMethods().filter((m) => m.getBody() !== undefined);
  const matched =
    methodName !== undefined
      ? methods.filter((m) => m.getName() === methodName)
      : methods.filter((m) => {
          const body = m.getBody();
          return (
            body !== undefined &&
            lineOf(sourceFile, body.getStart()) <= startLine &&
            lineOf(sourceFile, body.getEnd()) >= endLine
          );
        });
  if (matched.length !== 1 || matched[0] === undefined) {
    const msg =
      methodName !== undefined
        ? `Method '${methodName}' with a block body was not uniquely found on class '${indexed.name}'.`
        : `Lines ${String(startLine)}-${String(endLine)} do not map to a unique method body in class '${indexed.name}'.`;
    return makeRangeError("INVALID_EXTRACT_RANGE", msg, indexed.symbolId, indexed.file, getNodePosition(sourceFile, classDecl));
  }
  const fn = matched[0];
  const methodGuardErr = checkClassMethodExtractGuards({
    sourceFile,
    sourcePath: indexed.file,
    symbolId: indexed.symbolId,
    className: indexed.name,
    classDecl,
    method: fn,
  });
  if (methodGuardErr !== null) return err(methodGuardErr);
  const body = fn.getBody();
  if (body === undefined || !Node.isBlock(body)) {
    return makeRangeError("INVALID_EXTRACT_RANGE", `Method '${fn.getName()}' has no block body.`, indexed.symbolId, indexed.file, getNodePosition(sourceFile, fn));
  }
  return ok({ fn, body, methodName: fn.getName() });
}

function resolveFunctionBodyFromStatement(params: {
  readonly statement: Statement;
  readonly indexed: IndexedTsSymbol;
  readonly sourceFile: SourceFile;
  readonly methodName?: string;
  readonly startLine: number;
  readonly endLine: number;
}): Result<ResolvedBody, RefactoringError> {
  const { statement, indexed, sourceFile, methodName, startLine, endLine } = params;
  const pos = getNodePosition(sourceFile, statement);
  if (sourceFile.isDeclarationFile() || (Node.isAmbientable(statement) && statement.hasDeclareKeyword())) {
    return err({
      code: "UNSUPPORTED_AMBIENT_DECLARATION",
      message: `Ambient/declaration symbol '${indexed.name}' cannot be extracted.`,
      evidence: { symbolId: indexed.symbolId, file: indexed.file, position: pos },
    });
  }
  if (Node.isFunctionDeclaration(statement)) {
    return resolveFunctionDeclarationBody(statement, indexed, sourceFile);
  }
  if (Node.isVariableStatement(statement)) {
    return resolveVariableFunctionBody(statement, indexed, sourceFile);
  }
  if (Node.isClassDeclaration(statement)) {
    return resolveClassMethodBody({
      classDecl: statement,
      indexed,
      sourceFile,
      ...(methodName !== undefined ? { methodName } : {}),
      startLine,
      endLine,
    });
  }
  return err({
    code: "UNSUPPORTED_SYMBOL_KIND",
    message: `Symbol '${indexed.name}' (${indexed.kind}) is not a function or class container for extractFunction.`,
    evidence: { symbolId: indexed.symbolId, file: indexed.file, position: pos },
  });
}

function selectContiguousStatements(params: {
  readonly sourceFile: SourceFile;
  readonly sourcePath: WorkspacePath;
  readonly symbolId: string;
  readonly body: Block;
  readonly startLine: number;
  readonly endLine: number;
}): Result<
  {
    readonly bodyStatements: readonly Statement[];
    readonly selected: readonly Statement[];
    readonly startIndex: number;
    readonly endIndex: number;
  },
  RefactoringError
> {
  const { sourceFile, sourcePath, symbolId, body, startLine, endLine } = params;
  const bodyStatements = body.getStatements();
  const bodyStartLine = lineOf(sourceFile, body.getStart());
  const bodyEndLine = lineOf(sourceFile, Math.max(body.getStart(), body.getEnd() - 1));
  if (startLine < bodyStartLine || endLine > bodyEndLine) {
    return err({
      code: "INVALID_EXTRACT_RANGE",
      message: `Requested range ${String(startLine)}-${String(endLine)} extends outside target function body (${String(bodyStartLine)}-${String(bodyEndLine)}).`,
      evidence: { symbolId, file: sourcePath, position: { line: startLine, column: 1 } },
    });
  }

  const indices: number[] = [];
  for (let i = 0; i < bodyStatements.length; i += 1) {
    const stmt = bodyStatements[i];
    if (stmt === undefined) continue;
    const span = getStatementLineSpan(sourceFile, stmt);
    if (span.endLine >= startLine && span.startLine <= endLine) indices.push(i);
  }
  if (indices.length === 0) {
    return err({
      code: "INVALID_EXTRACT_RANGE",
      message: `No top-level statements overlap lines ${String(startLine)}-${String(endLine)}.`,
      evidence: { symbolId, file: sourcePath, position: { line: startLine, column: 1 } },
    });
  }

  const startIndex = indices[0]!;
  const endIndex = indices[indices.length - 1]!;
  const firstSpan = getStatementLineSpan(sourceFile, bodyStatements[startIndex]!);
  const lastSpan = getStatementLineSpan(sourceFile, bodyStatements[endIndex]!);
  if (startLine > firstSpan.startLine || endLine < lastSpan.endLine) {
    return err({
      code: "INVALID_EXTRACT_RANGE",
      message: `Lines ${String(startLine)}-${String(endLine)} partially split a statement or target nested statements; select complete contiguous top-level statements (${String(firstSpan.startLine)}-${String(lastSpan.endLine)}).`,
      evidence: { symbolId, file: sourcePath, position: { line: startLine, column: 1 } },
    });
  }
  return ok({
    bodyStatements,
    selected: bodyStatements.slice(startIndex, endIndex + 1),
    startIndex,
    endIndex,
  });
}

function validateLineRangeNumbers(
  symbolId: string,
  startLine: number,
  endLine: number,
): RefactoringError | null {
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine) {
    return {
      code: "INVALID_EXTRACT_RANGE",
      message: `Invalid line range [${String(startLine)}, ${String(endLine)}]: startLine and endLine must be positive integers with startLine <= endLine.`,
      evidence: { symbolId },
    };
  }
  return null;
}

export function resolveExtractRange(input: {
  readonly managedProject: ManagedTsProject;
  readonly symbolId: string;
  readonly methodName?: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly expectedSourceFingerprint?: string;
}): Result<ResolvedExtractRange, RefactoringError> {
  const rangeErr = validateLineRangeNumbers(input.symbolId, input.startLine, input.endLine);
  if (rangeErr !== null) return err(rangeErr);

  const sourceInfo = resolveTopLevelSourceSymbol({
    managedProject: input.managedProject,
    symbolId: input.symbolId,
    ...(input.expectedSourceFingerprint !== undefined
      ? { expectedSourceFingerprint: input.expectedSourceFingerprint }
      : {}),
  });
  if (!sourceInfo.ok) return sourceInfo;
  const { indexed, sourceFile, sourceFingerprint, statement } = sourceInfo.value;

  const fnRes = resolveFunctionBodyFromStatement({
    statement,
    indexed,
    sourceFile,
    ...(input.methodName !== undefined ? { methodName: input.methodName } : {}),
    startLine: input.startLine,
    endLine: input.endLine,
  });
  if (!fnRes.ok) return fnRes;

  const sliceRes = selectContiguousStatements({
    sourceFile,
    sourcePath: indexed.file,
    symbolId: indexed.symbolId,
    body: fnRes.value.body,
    startLine: input.startLine,
    endLine: input.endLine,
  });
  if (!sliceRes.ok) return sliceRes;

  const textRes = resolveSliceTextAndCommentOwnership({
    sourceFile,
    sourcePath: indexed.file,
    symbolId: indexed.symbolId,
    bodyStatements: sliceRes.value.bodyStatements,
    startIndex: sliceRes.value.startIndex,
    endIndex: sliceRes.value.endIndex,
  });
  if (!textRes.ok) return textRes;

  return ok({
    indexedSymbol: indexed,
    sourceFile,
    sourcePath: indexed.file,
    sourceFingerprint,
    topLevelStatement: statement,
    containerName: indexed.name,
    ...(fnRes.value.methodName !== undefined ? { methodName: fnRes.value.methodName } : {}),
    functionNode: fnRes.value.fn,
    body: fnRes.value.body,
    bodyStatements: sliceRes.value.bodyStatements,
    selectedStatements: sliceRes.value.selected,
    startIndex: sliceRes.value.startIndex,
    endIndex: sliceRes.value.endIndex,
    startLine: input.startLine,
    endLine: input.endLine,
    ...textRes.value,
    style: detectLocalFileStyle(sourceFile.getFullText()),
  });
}
