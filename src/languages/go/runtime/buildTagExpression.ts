/**
 * Tier 0 syntax owner for Go build-constraint expressions.
 *
 * Both the modern `//go:build` grammar (`||`, `&&`, `!`, parentheses) and the legacy
 * `// +build` grammar (space = OR, comma = AND, `!` = NOT, multiple lines = AND) are
 * parsed into one shared AST and evaluated with three-valued logic
 * (`true` / `false` / `unknown`).
 *
 * A term that cannot be decided statically must stay `unknown`; it is never coerced
 * into a build / no-build answer. Input that cannot be parsed returns `null` so the
 * caller reports an explicit limitation instead of guessing.
 */

export type GoBuildTagValue = "true" | "false" | "unknown";

export type GoBuildTagExpr =
  | { readonly kind: "constant"; readonly value: boolean }
  | { readonly kind: "tag"; readonly name: string }
  | { readonly kind: "not"; readonly operand: GoBuildTagExpr }
  | { readonly kind: "and"; readonly left: GoBuildTagExpr; readonly right: GoBuildTagExpr }
  | { readonly kind: "or"; readonly left: GoBuildTagExpr; readonly right: GoBuildTagExpr };

export type GoBuildTagResolver = (tag: string) => GoBuildTagValue;

type TokenKind = "or" | "and" | "not" | "lparen" | "rparen" | "tag";

interface Token {
  readonly kind: TokenKind;
  readonly text: string;
}

interface ParserState {
  index: number;
}

const TAG_CHARACTER = /[A-Za-z0-9_.]/;
const LEGACY_TAG = /^[A-Za-z0-9_.]+$/;

const OPERATOR_TOKENS: readonly { readonly text: string; readonly kind: TokenKind }[] = [
  { text: "||", kind: "or" },
  { text: "&&", kind: "and" },
  { text: "!", kind: "not" },
  { text: "(", kind: "lparen" },
  { text: ")", kind: "rparen" },
];

function readTagTokenEnd(source: string, start: number): number {
  let end = start;
  while (end < source.length && TAG_CHARACTER.test(source[end] ?? "")) {
    end += 1;
  }
  return end;
}

function tokenizeGoBuildExpression(source: string): readonly Token[] | null {
  const tokens: Token[] = [];
  let index = 0;
  while (index < source.length) {
    const current = source[index] ?? "";
    if (current === " " || current === "\t") {
      index += 1;
      continue;
    }
    const operator = OPERATOR_TOKENS.find((candidate) => source.startsWith(candidate.text, index));
    if (operator !== undefined) {
      tokens.push({ kind: operator.kind, text: operator.text });
      index += operator.text.length;
      continue;
    }
    if (!TAG_CHARACTER.test(current)) return null;
    const end = readTagTokenEnd(source, index);
    tokens.push({ kind: "tag", text: source.slice(index, end) });
    index = end;
  }
  return tokens;
}

function peekToken(tokens: readonly Token[], state: ParserState): Token | undefined {
  return tokens[state.index];
}

function parseOrExpr(tokens: readonly Token[], state: ParserState): GoBuildTagExpr | null {
  let left = parseAndExpr(tokens, state);
  if (left === null) return null;
  while (peekToken(tokens, state)?.kind === "or") {
    state.index += 1;
    const right = parseAndExpr(tokens, state);
    if (right === null) return null;
    left = { kind: "or", left, right };
  }
  return left;
}

function parseAndExpr(tokens: readonly Token[], state: ParserState): GoBuildTagExpr | null {
  let left = parseUnaryExpr(tokens, state);
  if (left === null) return null;
  while (peekToken(tokens, state)?.kind === "and") {
    state.index += 1;
    const right = parseUnaryExpr(tokens, state);
    if (right === null) return null;
    left = { kind: "and", left, right };
  }
  return left;
}

function parseUnaryExpr(tokens: readonly Token[], state: ParserState): GoBuildTagExpr | null {
  const token = peekToken(tokens, state);
  if (token === undefined) return null;
  if (token.kind === "not") {
    state.index += 1;
    const operand = parseUnaryExpr(tokens, state);
    return operand === null ? null : { kind: "not", operand };
  }
  if (token.kind === "lparen") {
    state.index += 1;
    const inner = parseOrExpr(tokens, state);
    if (inner === null) return null;
    if (peekToken(tokens, state)?.kind !== "rparen") return null;
    state.index += 1;
    return inner;
  }
  if (token.kind !== "tag") return null;
  state.index += 1;
  return { kind: "tag", name: token.text };
}

/** Parses a modern `//go:build` expression; `null` means "not statically parseable". */
export function parseGoBuildTagExpression(source: string): GoBuildTagExpr | null {
  const tokens = tokenizeGoBuildExpression(source);
  if (tokens === null || tokens.length === 0) return null;
  const state: ParserState = { index: 0 };
  const expr = parseOrExpr(tokens, state);
  if (expr === null || state.index !== tokens.length) return null;
  return expr;
}

function parseLegacyFactor(raw: string): GoBuildTagExpr | null {
  if (raw.length === 0) return null;
  if (raw.startsWith("!")) {
    const operand = parseLegacyFactor(raw.slice(1));
    return operand === null ? null : { kind: "not", operand };
  }
  return LEGACY_TAG.test(raw) ? { kind: "tag", name: raw } : null;
}

function parseLegacyTerm(raw: string): GoBuildTagExpr | null {
  let acc: GoBuildTagExpr | null = null;
  for (const factor of raw.split(",")) {
    const parsed = parseLegacyFactor(factor);
    if (parsed === null) return null;
    acc = acc === null ? parsed : { kind: "and", left: acc, right: parsed };
  }
  return acc;
}

function parseLegacyLine(line: string): GoBuildTagExpr | null {
  const terms = line.split(/\s+/).filter((term) => term.length > 0);
  // A `// +build` line without any term never builds.
  if (terms.length === 0) return { kind: "constant", value: false };
  let acc: GoBuildTagExpr | null = null;
  for (const term of terms) {
    const parsed = parseLegacyTerm(term);
    if (parsed === null) return null;
    acc = acc === null ? parsed : { kind: "or", left: acc, right: parsed };
  }
  return acc;
}

/** Parses every legacy `// +build` line of one file; lines are ANDed together. */
export function parseGoLegacyBuildLines(lines: readonly string[]): GoBuildTagExpr | null {
  if (lines.length === 0) return null;
  let acc: GoBuildTagExpr | null = null;
  for (const line of lines) {
    const parsed = parseLegacyLine(line);
    if (parsed === null) return null;
    acc = acc === null ? parsed : { kind: "and", left: acc, right: parsed };
  }
  return acc;
}

function invertGoBuildTagValue(value: GoBuildTagValue): GoBuildTagValue {
  if (value === "true") return "false";
  if (value === "false") return "true";
  return "unknown";
}

export function combineGoBuildTagAnd(
  left: GoBuildTagValue,
  right: GoBuildTagValue,
): GoBuildTagValue {
  if (left === "false" || right === "false") return "false";
  if (left === "true" && right === "true") return "true";
  return "unknown";
}

export function combineGoBuildTagOr(
  left: GoBuildTagValue,
  right: GoBuildTagValue,
): GoBuildTagValue {
  if (left === "true" || right === "true") return "true";
  if (left === "false" && right === "false") return "false";
  return "unknown";
}

/** Three-valued evaluation; `unknown` propagates unless a decisive operand absorbs it. */
export function evaluateGoBuildTagExpr(
  expr: GoBuildTagExpr,
  resolve: GoBuildTagResolver,
): GoBuildTagValue {
  switch (expr.kind) {
    case "constant":
      return expr.value ? "true" : "false";
    case "tag":
      return resolve(expr.name);
    case "not":
      return invertGoBuildTagValue(evaluateGoBuildTagExpr(expr.operand, resolve));
    case "and":
      return combineGoBuildTagAnd(
        evaluateGoBuildTagExpr(expr.left, resolve),
        evaluateGoBuildTagExpr(expr.right, resolve),
      );
    case "or":
      return combineGoBuildTagOr(
        evaluateGoBuildTagExpr(expr.left, resolve),
        evaluateGoBuildTagExpr(expr.right, resolve),
      );
  }
}
