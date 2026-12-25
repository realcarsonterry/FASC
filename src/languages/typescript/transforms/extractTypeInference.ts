import { Node, ts } from "ts-morph";
import type { ReturnStatement, TypeChecker } from "ts-morph";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type {
  ExtractFunctionParameterSpec,
  ExtractFunctionReturnSpec,
  RefactoringError,
} from "../../contracts/public.js";
import type { ResolvedExtractRange } from "./extractRangeResolver.js";
import type { SymbolUsageRecord } from "./extractScopeUsage.js";
import { getNodePosition } from "./runtimePurityGuards.js";

export interface LiveOutputEntry {
  readonly usage: SymbolUsageRecord;
  readonly kind: "existing" | "const" | "let";
}

function collectEnclosingTypeParams(range: ResolvedExtractRange): ReadonlySet<string> {
  const names = new Set<string>(range.functionNode.getTypeParameters().map((tp) => tp.getName()));
  if (Node.isClassDeclaration(range.topLevelStatement)) {
    for (const tp of range.topLevelStatement.getTypeParameters()) names.add(tp.getName());
  }
  return names;
}

function formatCheckedType(params: {
  readonly tsType: ts.Type;
  readonly typeChecker: TypeChecker;
  readonly range: ResolvedExtractRange;
  readonly enclosingTypeParams: ReadonlySet<string>;
  readonly label: string;
  readonly node: Node;
}): Result<string, RefactoringError> {
  const { tsType, typeChecker, range, enclosingTypeParams, label, node } = params;
  if ((tsType.flags & ts.TypeFlags.Any) !== 0 || (tsType.flags & ts.TypeFlags.Never) !== 0) {
    return err({
      code: "EXTRACT_TYPE_INFERENCE_FAILED",
      message: `Cannot safely infer non-any type for '${label}' in extractFunction.`,
      evidence: {
        symbolId: range.indexedSymbol.symbolId,
        file: range.sourcePath,
        position: getNodePosition(range.sourceFile, node),
      },
    });
  }
  const text = typeChecker.compilerObject.typeToString(
    tsType,
    range.functionNode.compilerNode,
    ts.TypeFormatFlags.NoTruncation,
  );
  if (/\bany\b/.test(text) || text.includes("import(") || text.includes("typeof ")) {
    return err({
      code: "EXTRACT_TYPE_INFERENCE_FAILED",
      message: `Inferred type '${text}' for '${label}' is not safely expressible at module scope.`,
      evidence: {
        symbolId: range.indexedSymbol.symbolId,
        file: range.sourcePath,
        position: getNodePosition(range.sourceFile, node),
      },
    });
  }
  for (const tp of enclosingTypeParams) {
    if (new RegExp(`\\b${tp}\\b`).test(text)) {
      return err({
        code: "EXTRACT_TYPE_INFERENCE_FAILED",
        message: `Inferred type '${text}' for '${label}' depends on enclosing generic type parameter '${tp}'.`,
        evidence: {
          symbolId: range.indexedSymbol.symbolId,
          file: range.sourcePath,
          position: getNodePosition(range.sourceFile, node),
        },
      });
    }
  }
  return ok(text);
}

function inferReturnSpec(params: {
  readonly range: ResolvedExtractRange;
  readonly liveOutputs: readonly LiveOutputEntry[];
  readonly returnStatements: readonly ReturnStatement[];
  readonly typeChecker: TypeChecker;
  readonly enclosingTypeParams: ReadonlySet<string>;
}): Result<ExtractFunctionReturnSpec, RefactoringError> {
  const { range, liveOutputs, returnStatements, typeChecker, enclosingTypeParams } = params;
  if (returnStatements.length > 0) {
    const parts: string[] = [];
    for (const ret of returnStatements) {
      const expr = ret.getExpression();
      if (expr === undefined) continue;
      const inferred = formatCheckedType({
        tsType: typeChecker.getTypeAtLocation(expr).compilerType,
        typeChecker,
        range,
        enclosingTypeParams,
        label: "return value",
        node: expr,
      });
      if (!inferred.ok) return inferred;
      if (!parts.includes(inferred.value)) parts.push(inferred.value);
    }
    return ok({ kind: "single_return", returnTypeText: parts.join(" | ") });
  }

  if (liveOutputs.length === 1) {
    const sole = liveOutputs[0]!;
    const inferred = formatCheckedType({
      tsType: typeChecker.getTypeAtLocation(sole.usage.declNode).compilerType,
      typeChecker,
      range,
      enclosingTypeParams,
      label: sole.usage.name,
      node: sole.usage.declNode,
    });
    if (!inferred.ok) return inferred;
    return ok({
      kind: "single_assigned_var",
      variableName: sole.usage.name,
      declarationKind: sole.kind,
      returnTypeText: inferred.value,
    });
  }
  return ok({ kind: "void", returnTypeText: "void" });
}

export function inferParametersAndReturn(params: {
  readonly range: ResolvedExtractRange;
  readonly usages: readonly SymbolUsageRecord[];
  readonly liveOutputs: readonly LiveOutputEntry[];
  readonly returnStatements: readonly ReturnStatement[];
  readonly typeChecker: TypeChecker;
}): Result<
  { readonly parameters: readonly ExtractFunctionParameterSpec[]; readonly returnSpec: ExtractFunctionReturnSpec },
  RefactoringError
> {
  const { range, usages, liveOutputs, returnStatements, typeChecker } = params;
  const enclosingTypeParams = collectEnclosingTypeParams(range);
  const parameters: ExtractFunctionParameterSpec[] = [];

  for (const u of usages) {
    if (u.scope !== "enclosing_local") continue;
    const isLiveExisting = liveOutputs.some((o) => o.usage.symbol === u.symbol && o.kind === "existing");
    if (!u.readInSelection && !isLiveExisting) continue;
    const typeNode = u.firstReadInSelection ?? u.declNode;
    const inferred = formatCheckedType({
      tsType: typeChecker.getTypeAtLocation(typeNode).compilerType,
      typeChecker,
      range,
      enclosingTypeParams,
      label: u.name,
      node: typeNode,
    });
    if (!inferred.ok) return inferred;
    parameters.push({ name: u.name, typeText: inferred.value });
  }

  const returnRes = inferReturnSpec({
    range,
    liveOutputs,
    returnStatements,
    typeChecker,
    enclosingTypeParams,
  });
  if (!returnRes.ok) return returnRes;
  return ok({ parameters, returnSpec: returnRes.value });
}
