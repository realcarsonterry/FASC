import type { SarifCategory, SarifSeverity } from "./sarifTypes.js";

export type JsonRecord = Readonly<Record<string, unknown>>;

export interface RuleMetadata {
  readonly id: string;
  readonly defaultLevel?: string;
  readonly shortText?: string;
  readonly tags: readonly string[];
  readonly cweIds: readonly string[];
  readonly securitySeverity?: number;
  readonly rawCategory?: string;
}

export interface RuleLookup {
  readonly byId: ReadonlyMap<string, RuleMetadata>;
  readonly byIndex: readonly RuleMetadata[];
}

const SECURITY_PATTERN =
  /security|vuln|cwe-|owasp|injection|sqli|xss|ssrf|csrf|secret|crypto|auth|traversal|rce|deserial/i;
const RELIABILITY_PATTERN =
  /reliability|bug|correctness|concurrency|race|null|memory|leak|crash|exception|panic/i;
const MAINTAINABILITY_PATTERN =
  /maintainability|smell|style|complexity|readability|lint|refactor|convention|duplicat|unused/i;

export function asRecord(value: unknown): JsonRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

export function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function asPositiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1
    ? value
    : undefined;
}

export function extractCweIds(texts: readonly string[]): readonly string[] {
  const found = new Set<string>();
  const regex = /\bCWE-(\d+)\b/gi;
  for (const text of texts) {
    let match: RegExpExecArray | null = regex.exec(text);
    while (match !== null) {
      if (match[1] !== undefined) found.add(`CWE-${match[1]}`);
      match = regex.exec(text);
    }
    regex.lastIndex = 0;
  }
  return [...found].sort();
}

function readStringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  const items: string[] = [];
  for (const entry of value) {
    const str = asNonEmptyString(entry);
    if (str !== undefined) items.push(str);
  }
  return items;
}

function parseSecuritySeverity(raw: unknown): number | undefined {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : undefined;
  if (typeof raw === "string") {
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function parseRuleMetadata(rawRule: unknown): RuleMetadata | null {
  const rec = asRecord(rawRule);
  const id = asNonEmptyString(rec?.["id"]);
  if (rec === null || id === undefined) return null;

  const props = asRecord(rec["properties"]);
  const defaultLevel = asNonEmptyString(asRecord(rec["defaultConfiguration"])?.["level"]);
  const shortText =
    asNonEmptyString(asRecord(rec["shortDescription"])?.["text"]) ??
    asNonEmptyString(rec["name"]);
  const tags = readStringArray(props?.["tags"]);
  const securitySeverity = parseSecuritySeverity(props?.["security-severity"]);
  const rawCategory = asNonEmptyString(props?.["category"]);
  const cweIds = extractCweIds([
    id,
    ...tags,
    ...(rawCategory !== undefined ? [rawCategory] : []),
  ]);

  return {
    id,
    tags,
    cweIds,
    ...(defaultLevel !== undefined ? { defaultLevel } : {}),
    ...(shortText !== undefined ? { shortText } : {}),
    ...(securitySeverity !== undefined ? { securitySeverity } : {}),
    ...(rawCategory !== undefined ? { rawCategory } : {}),
  };
}

export function buildRuleLookup(toolRecord: JsonRecord | null): RuleLookup {
  const byId = new Map<string, RuleMetadata>();
  const byIndex: RuleMetadata[] = [];
  const driver = asRecord(toolRecord?.["driver"]);
  const driverRules = Array.isArray(driver?.["rules"]) ? driver["rules"] : [];

  for (const rawRule of driverRules) {
    const parsed = parseRuleMetadata(rawRule);
    if (parsed !== null) {
      byIndex.push(parsed);
      byId.set(parsed.id, parsed);
    }
  }

  const extensions = Array.isArray(toolRecord?.["extensions"]) ? toolRecord["extensions"] : [];
  for (const ext of extensions) {
    const extRec = asRecord(ext);
    const extRules = Array.isArray(extRec?.["rules"]) ? extRec["rules"] : [];
    for (const rawRule of extRules) {
      const parsed = parseRuleMetadata(rawRule);
      if (parsed !== null && !byId.has(parsed.id)) {
        byId.set(parsed.id, parsed);
      }
    }
  }
  return { byId, byIndex };
}

export function resolveSarifSeverity(
  resultRec: JsonRecord,
  rule: RuleMetadata | undefined,
): SarifSeverity | null {
  const kind = asNonEmptyString(resultRec["kind"])?.toLowerCase();
  if (kind === "pass" || kind === "notapplicable") return null;
  if (kind === "informational") return "note";

  const rawLevel = asNonEmptyString(resultRec["level"]) ?? rule?.defaultLevel;
  if (rawLevel !== undefined) {
    const normalized = rawLevel.toLowerCase();
    if (normalized === "error") return "error";
    if (normalized === "warning") return "warning";
    if (normalized === "note" || normalized === "none") return "note";
  }
  if (rule?.securitySeverity !== undefined && rule.securitySeverity >= 7) {
    return "error";
  }
  return "warning";
}

export function resolveSarifCategory(
  ruleId: string,
  resultRec: JsonRecord,
  rule: RuleMetadata | undefined,
  cweIds: readonly string[],
): SarifCategory {
  if (cweIds.length > 0 || rule?.securitySeverity !== undefined) return "security";
  const resultProps = asRecord(resultRec["properties"]);
  const resultTags = readStringArray(resultProps?.["tags"]);
  const combined = [
    ruleId,
    rule?.rawCategory ?? "",
    asNonEmptyString(resultProps?.["category"]) ?? "",
    ...(rule?.tags ?? []),
    ...resultTags,
  ].join(" ");

  if (SECURITY_PATTERN.test(combined)) return "security";
  if (RELIABILITY_PATTERN.test(combined)) return "reliability";
  if (MAINTAINABILITY_PATTERN.test(combined)) return "maintainability";
  return "unknown";
}
