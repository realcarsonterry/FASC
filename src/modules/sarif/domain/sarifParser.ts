import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import {
  asNonEmptyString,
  asPositiveInt,
  asRecord,
  buildRuleLookup,
  extractCweIds,
  resolveSarifCategory,
  resolveSarifSeverity,
} from "./sarifRuleClassifier.js";
import type { JsonRecord, RuleLookup, RuleMetadata } from "./sarifRuleClassifier.js";
import { SARIF_SUPPORTED_VERSION } from "./sarifTypes.js";
import type {
  NormalizedSarifFinding,
  ParsedSarifDocument,
  SarifError,
  SarifSeverity,
  SarifUriResolver,
} from "./sarifTypes.js";

const SEVERITY_RANK: Readonly<Record<SarifSeverity, number>> = {
  error: 0,
  warning: 1,
  note: 2,
};

interface ParseCounters {
  suppressedCount: number;
  droppedOutsideWorkspaceCount: number;
  duplicateCount: number;
}

interface RunParseContext {
  readonly toolName: string;
  readonly toolVersion?: string;
  readonly rules: RuleLookup;
  readonly uriBases: Readonly<Record<string, string>>;
  readonly resolveUri: SarifUriResolver;
  readonly seenKeys: Set<string>;
  readonly counters: ParseCounters;
}

interface ExtractedLocation {
  readonly uri: string;
  readonly uriBaseId?: string;
  readonly line?: number;
  readonly column?: number;
}

function extractUriBaseIds(runRecord: JsonRecord): Readonly<Record<string, string>> {
  const rawBases = asRecord(runRecord["originalUriBaseIds"]);
  if (rawBases === null) return {};
  const map: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawBases)) {
    const uri = asNonEmptyString(asRecord(value)?.["uri"]);
    if (uri !== undefined) map[key] = uri;
  }
  return map;
}

function extractLocation(resultRec: JsonRecord): ExtractedLocation | null {
  const locations = Array.isArray(resultRec["locations"]) ? resultRec["locations"] : [];
  const firstPhys = asRecord(asRecord(locations[0])?.["physicalLocation"]);
  const artifact = asRecord(firstPhys?.["artifactLocation"]);
  const uri = asNonEmptyString(artifact?.["uri"]);
  if (uri === undefined) return null;

  const uriBaseId = asNonEmptyString(artifact?.["uriBaseId"]);
  const region = asRecord(firstPhys?.["region"]);
  const line = asPositiveInt(region?.["startLine"]);
  const column = asPositiveInt(region?.["startColumn"]);
  return {
    uri,
    ...(uriBaseId !== undefined ? { uriBaseId } : {}),
    ...(line !== undefined ? { line } : {}),
    ...(column !== undefined ? { column } : {}),
  };
}

function resolveResultRule(
  resultRec: JsonRecord,
  rules: RuleLookup,
): { readonly ruleId: string; readonly rule: RuleMetadata | undefined } {
  const ruleIndex = typeof resultRec["ruleIndex"] === "number" ? resultRec["ruleIndex"] : undefined;
  const indexedRule = ruleIndex !== undefined ? rules.byIndex[ruleIndex] : undefined;
  const ruleId = asNonEmptyString(resultRec["ruleId"]) ?? indexedRule?.id ?? "unknown-rule";
  return { ruleId, rule: rules.byId.get(ruleId) ?? indexedRule };
}

function resolveResultMessage(
  resultRec: JsonRecord,
  rule: RuleMetadata | undefined,
  ruleId: string,
): string {
  const msgRec = asRecord(resultRec["message"]);
  return (
    asNonEmptyString(msgRec?.["text"]) ??
    asNonEmptyString(msgRec?.["markdown"]) ??
    rule?.shortText ??
    ruleId
  );
}

export function compareSarifFindings(
  left: NormalizedSarifFinding,
  right: NormalizedSarifFinding,
): number {
  const sevCmp = SEVERITY_RANK[left.severity] - SEVERITY_RANK[right.severity];
  if (sevCmp !== 0) return sevCmp;
  const pathCmp = compareWorkspacePaths(left.file, right.file);
  if (pathCmp !== 0) return pathCmp;
  const lineCmp = (left.line ?? 0) - (right.line ?? 0);
  if (lineCmp !== 0) return lineCmp;
  const colCmp = (left.column ?? 0) - (right.column ?? 0);
  if (colCmp !== 0) return colCmp;
  const ruleCmp = left.ruleId.localeCompare(right.ruleId);
  if (ruleCmp !== 0) return ruleCmp;
  return left.toolName.localeCompare(right.toolName);
}

function buildNormalizedFinding(
  resultRec: JsonRecord,
  ctx: RunParseContext,
  ruleId: string,
  rule: RuleMetadata | undefined,
  severity: SarifSeverity,
  loc: ExtractedLocation,
  file: NormalizedSarifFinding["file"],
  dedupeKey: string,
): NormalizedSarifFinding {
  const message = resolveResultMessage(resultRec, rule, ruleId);
  const cweIds = extractCweIds([...(rule?.cweIds ?? []), message]);
  const category = resolveSarifCategory(ruleId, resultRec, rule, cweIds);
  return {
    dedupeKey,
    toolName: ctx.toolName,
    ...(ctx.toolVersion !== undefined ? { toolVersion: ctx.toolVersion } : {}),
    ruleId,
    severity,
    category,
    file,
    ...(loc.line !== undefined ? { line: loc.line } : {}),
    ...(loc.column !== undefined ? { column: loc.column } : {}),
    message,
    ...(cweIds.length > 0 ? { cweIds } : {}),
  };
}

function parseSingleResult(
  rawResult: unknown,
  ctx: RunParseContext,
): NormalizedSarifFinding | null {
  const resultRec = asRecord(rawResult);
  if (resultRec === null) return null;
  if (Array.isArray(resultRec["suppressions"]) && resultRec["suppressions"].length > 0) {
    ctx.counters.suppressedCount += 1;
    return null;
  }

  const { ruleId, rule } = resolveResultRule(resultRec, ctx.rules);
  const severity = resolveSarifSeverity(resultRec, rule);
  const loc = extractLocation(resultRec);
  if (severity === null || loc === null) return null;

  const file = ctx.resolveUri(loc.uri, loc.uriBaseId, ctx.uriBases);
  if (file === null) {
    ctx.counters.droppedOutsideWorkspaceCount += 1;
    return null;
  }

  const dedupeKey = `${ctx.toolName.toLowerCase()}::${ruleId}::${file}::${loc.line ?? 0}::${loc.column ?? 0}`;
  if (ctx.seenKeys.has(dedupeKey)) {
    ctx.counters.duplicateCount += 1;
    return null;
  }
  ctx.seenKeys.add(dedupeKey);
  return buildNormalizedFinding(resultRec, ctx, ruleId, rule, severity, loc, file, dedupeKey);
}

export function parseSarifDocument(
  rawDocument: unknown,
  resolveUri: SarifUriResolver,
): Result<ParsedSarifDocument, SarifError> {
  const root = asRecord(rawDocument);
  if (root === null) {
    return err({ code: "SARIF_INVALID_STRUCTURE", message: "SARIF root must be a JSON object." });
  }
  const version = asNonEmptyString(root["version"]);
  if (version !== SARIF_SUPPORTED_VERSION) {
    return err({
      code: "SARIF_UNSUPPORTED_VERSION",
      message: `Unsupported SARIF version '${version ?? "missing"}'; only '${SARIF_SUPPORTED_VERSION}' is supported.`,
    });
  }
  if (!Array.isArray(root["runs"])) {
    return err({
      code: "SARIF_INVALID_STRUCTURE",
      message: "SARIF document must contain a 'runs' array.",
    });
  }

  const toolNames = new Set<string>();
  const seenKeys = new Set<string>();
  const findings: NormalizedSarifFinding[] = [];
  const counters: ParseCounters = {
    suppressedCount: 0,
    droppedOutsideWorkspaceCount: 0,
    duplicateCount: 0,
  };

  for (const rawRun of root["runs"]) {
    const runRec = asRecord(rawRun);
    if (runRec === null) continue;
    const toolRec = asRecord(runRec["tool"]);
    const driverRec = asRecord(toolRec?.["driver"]);
    const toolName = asNonEmptyString(driverRec?.["name"]) ?? "unknown-tool";
    const toolVersion = asNonEmptyString(driverRec?.["version"]);
    toolNames.add(toolName);

    const runCtx: RunParseContext = {
      toolName,
      ...(toolVersion !== undefined ? { toolVersion } : {}),
      rules: buildRuleLookup(toolRec),
      uriBases: extractUriBaseIds(runRec),
      resolveUri,
      seenKeys,
      counters,
    };
    const results = Array.isArray(runRec["results"]) ? runRec["results"] : [];
    for (const rawResult of results) {
      const parsed = parseSingleResult(rawResult, runCtx);
      if (parsed !== null) findings.push(parsed);
    }
  }

  findings.sort(compareSarifFindings);
  return ok({
    toolNames: [...toolNames].sort(),
    findings,
    suppressedCount: counters.suppressedCount,
    droppedOutsideWorkspaceCount: counters.droppedOutsideWorkspaceCount,
    duplicateCount: counters.duplicateCount,
  });
}
