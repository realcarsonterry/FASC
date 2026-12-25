/**
 * Single owner of "does this Go file participate in the build".
 *
 * `selectGoBuildFiles` consumes the raw scanner output plus normalized build
 * conditions and returns ONE selection result that every consumer (package index,
 * public API, symbols, references, dependency graph, snapshot cache) must use.
 *
 * Decisions come only from explicit Go rules — `//go:build`, `// +build`, platform
 * file-name suffixes and the normalized condition set. There is deliberately no
 * string blacklist: an ordinary comment mentioning `ignore` never excludes a file.
 * When participation cannot be confirmed statically the file is kept for read-only
 * analysis, recorded under `unresolvedConditions`, and every write operation that
 * depends on that evidence must be blocked by the caller.
 */

import type { WorkspacePath } from "../../../shared/workspacePath.js";
import {
  combineGoBuildTagAnd,
  evaluateGoBuildTagExpr,
  parseGoBuildTagExpression,
  parseGoLegacyBuildLines,
} from "./buildTagExpression.js";
import type { GoBuildTagExpr, GoBuildTagResolver, GoBuildTagValue } from "./buildTagExpression.js";
import {
  GO_BUILD_SELECTION_RULE_VERSION,
  GO_UNKNOWN_CONDITION,
  createGoBuildTagResolver,
  describeGoFileNameBuildConstraint,
  evaluateGoFileNameConstraint,
  formatGoBuildSelectionFingerprint,
  normalizeGoBuildConditions,
  parseGoVersionMinor,
} from "./buildConditions.js";
import type {
  GoBuildConditions,
  GoBuildConditionsInput,
  GoFileNameBuildConstraint,
} from "./buildConditions.js";
import type { ScannedGoFile } from "./goFileScanner.js";

export {
  GO_BUILD_SELECTION_RULE_VERSION,
  GO_UNKNOWN_CONDITION,
  createGoBuildTagResolver,
  describeGoFileNameBuildConstraint,
  evaluateGoFileNameConstraint,
  formatGoBuildSelectionFingerprint,
  normalizeGoBuildConditions,
  parseGoVersionMinor,
};
export type { GoBuildConditions, GoBuildConditionsInput, GoFileNameBuildConstraint };

export type GoBuildFileRole = "source" | "test";

export type GoBuildDecisionReason =
  | "unconstrained"
  | "constraint_satisfied"
  | "constraint_unsatisfied"
  | "unresolved";

export interface GoBuildFileDecision {
  readonly workspacePath: WorkspacePath;
  readonly role: GoBuildFileRole;
  readonly included: boolean;
  readonly reason: GoBuildDecisionReason;
  readonly unresolvedReasons: readonly string[];
}

export interface GoBuildSelection {
  readonly ruleVersion: string;
  readonly conditions: GoBuildConditions;
  readonly fingerprint: string;
  readonly decisions: readonly GoBuildFileDecision[];
  readonly includedFiles: readonly ScannedGoFile[];
  readonly unresolvedPaths: readonly WorkspacePath[];
  readonly unresolvedConditions: readonly string[];
}

export interface GoBuildHeader {
  readonly modernExpression: string | null;
  readonly legacyExpressions: readonly string[];
  readonly malformed: readonly string[];
}

const GO_BUILD_DIRECTIVE = "//go:build";
const PLUS_BUILD_DIRECTIVE = "+build";

interface HeaderScanState {
  modern: string | null;
  legacy: string[];
  malformed: string[];
  lastWasBlank: boolean;
  sawConstraint: boolean;
}

function splitModernDirective(line: string): string | null {
  if (!line.startsWith(GO_BUILD_DIRECTIVE)) return null;
  const rest = line.slice(GO_BUILD_DIRECTIVE.length);
  if (rest.length > 0 && rest[0] !== " " && rest[0] !== "\t") return null;
  return rest.trim();
}

function splitLegacyDirective(line: string): string | null {
  const body = line.slice(2).trim();
  if (!body.startsWith(PLUS_BUILD_DIRECTIVE)) return null;
  const rest = body.slice(PLUS_BUILD_DIRECTIVE.length);
  if (rest.length > 0 && rest[0] !== " " && rest[0] !== "\t") return null;
  // A trailing `//` comment disqualifies the line, mirroring go/build.
  if (rest.includes("//")) return null;
  return rest.trim();
}

function applyHeaderCommentLine(line: string, state: HeaderScanState): void {
  state.lastWasBlank = false;
  const modern = splitModernDirective(line);
  if (modern !== null) {
    state.sawConstraint = true;
    if (state.modern !== null) {
      state.malformed.push("more than one //go:build line in the file header");
    } else if (modern.length === 0) {
      state.malformed.push("empty //go:build expression");
    } else {
      state.modern = modern;
    }
    return;
  }
  const legacy = splitLegacyDirective(line);
  if (legacy !== null) {
    state.sawConstraint = true;
    state.legacy.push(legacy);
  }
}

function finishHeaderRun(line: string, state: HeaderScanState): void {
  if (!state.sawConstraint) return;
  const isPackageClause = line === "package" || line.startsWith("package ");
  if (!isPackageClause) {
    state.malformed.push("build constraints are not followed by a package clause");
    return;
  }
  if (!state.lastWasBlank) {
    state.malformed.push(
      "build constraints are not separated from the package clause by a blank line",
    );
  }
}

/**
 * Reads constraints from the leading run of blank lines and `//` comments only.
 * Anything after the first non-comment line (including a late `//go:build`) is
 * plain source text and never a constraint.
 */
export function parseGoBuildHeader(content: string): GoBuildHeader {
  const state: HeaderScanState = {
    modern: null,
    legacy: [],
    malformed: [],
    lastWasBlank: true,
    sawConstraint: false,
  };
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) {
      state.lastWasBlank = true;
      continue;
    }
    if (line.startsWith("//")) {
      applyHeaderCommentLine(line, state);
      continue;
    }
    finishHeaderRun(line, state);
    break;
  }
  return {
    modernExpression: state.modern,
    legacyExpressions: state.legacy,
    malformed: state.malformed,
  };
}

interface HeaderExpressions {
  readonly modern: GoBuildTagExpr | null;
  readonly legacy: GoBuildTagExpr | null;
}

function parseHeaderExpressions(
  header: GoBuildHeader,
  reasons: string[],
): HeaderExpressions | null {
  if (header.malformed.length > 0) {
    reasons.push(...header.malformed);
    return null;
  }
  let modern: GoBuildTagExpr | null = null;
  if (header.modernExpression !== null) {
    modern = parseGoBuildTagExpression(header.modernExpression);
    if (modern === null) {
      reasons.push(`unparseable //go:build expression '${header.modernExpression}'`);
      return null;
    }
  }
  let legacy: GoBuildTagExpr | null = null;
  if (header.legacyExpressions.length > 0) {
    legacy = parseGoLegacyBuildLines(header.legacyExpressions);
    if (legacy === null) {
      reasons.push("unparseable // +build constraint");
      return null;
    }
  }
  return { modern, legacy };
}

function evaluateGoHeaderConstraints(
  header: GoBuildHeader,
  resolve: GoBuildTagResolver,
  reasons: string[],
): GoBuildTagValue {
  const parsed = parseHeaderExpressions(header, reasons);
  if (parsed === null) return "unknown";
  const modernValue =
    parsed.modern === null ? null : evaluateGoBuildTagExpr(parsed.modern, resolve);
  const legacyValue =
    parsed.legacy === null ? null : evaluateGoBuildTagExpr(parsed.legacy, resolve);
  if (modernValue !== null && legacyValue !== null && modernValue !== legacyValue) {
    reasons.push("//go:build and // +build constraints disagree");
    return "unknown";
  }
  const value = modernValue ?? legacyValue ?? "true";
  if (value === "unknown") {
    reasons.push("build constraint depends on a condition that cannot be statically resolved");
  }
  return value;
}

interface FileParticipation {
  readonly value: GoBuildTagValue;
  readonly constrained: boolean;
  readonly reasons: readonly string[];
}

function evaluateGoFileParticipation(
  file: ScannedGoFile,
  resolve: GoBuildTagResolver,
): FileParticipation {
  const reasons: string[] = [];
  const fileName = file.workspacePath.slice(file.workspacePath.lastIndexOf("/") + 1);
  const nameValue = evaluateGoFileNameConstraint(fileName, resolve);
  if (nameValue === "false") return { value: "false", constrained: true, reasons };
  if (nameValue === "unknown") {
    reasons.push("file name platform suffix depends on an unresolved condition");
  }
  const header = parseGoBuildHeader(file.content);
  const headerValue = evaluateGoHeaderConstraints(header, resolve, reasons);
  if (headerValue === "false") return { value: "false", constrained: true, reasons };
  const constrained =
    nameValue !== "true" ||
    header.modernExpression !== null ||
    header.legacyExpressions.length > 0;
  return { value: combineGoBuildTagAnd(nameValue, headerValue), constrained, reasons };
}

function toDecisionReason(participation: FileParticipation): GoBuildDecisionReason {
  if (participation.value === "unknown") return "unresolved";
  if (participation.value === "false") return "constraint_unsatisfied";
  return participation.constrained ? "constraint_satisfied" : "unconstrained";
}

/** Unified build-participation selection for one Go project. */
export function selectGoBuildFiles(
  files: readonly ScannedGoFile[],
  conditions: GoBuildConditions,
  goVersion: string | null,
): GoBuildSelection {
  const resolve = createGoBuildTagResolver(conditions, parseGoVersionMinor(goVersion));
  const decisions: GoBuildFileDecision[] = [];
  const includedFiles: ScannedGoFile[] = [];
  const unresolvedPaths: WorkspacePath[] = [];
  const unresolvedConditions: string[] = [];

  for (const file of files) {
    const participation = evaluateGoFileParticipation(file, resolve);
    const unresolved = participation.value === "unknown";
    decisions.push({
      workspacePath: file.workspacePath,
      role: file.isTestFile ? "test" : "source",
      included: participation.value !== "false",
      reason: toDecisionReason(participation),
      unresolvedReasons: unresolved ? participation.reasons : [],
    });
    if (participation.value !== "false") includedFiles.push(file);
    if (unresolved) {
      unresolvedPaths.push(file.workspacePath);
      for (const reason of participation.reasons) {
        unresolvedConditions.push(`${file.workspacePath}: ${reason}`);
      }
    }
  }

  return {
    ruleVersion: GO_BUILD_SELECTION_RULE_VERSION,
    conditions,
    fingerprint: formatGoBuildSelectionFingerprint(conditions),
    decisions,
    includedFiles,
    unresolvedPaths,
    unresolvedConditions,
  };
}

/** Convenience wrapper used by callers that only hold raw condition input. */
export function selectGoBuildFilesForInput(
  files: readonly ScannedGoFile[],
  input: GoBuildConditionsInput | undefined,
  goVersion: string | null,
): GoBuildSelection {
  return selectGoBuildFiles(files, normalizeGoBuildConditions(input), goVersion);
}
