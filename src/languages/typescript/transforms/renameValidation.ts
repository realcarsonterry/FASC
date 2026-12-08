import type { RefactoringError } from "../../contracts/public.js";

const VALID_TS_IDENTIFIER_PATTERN = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u;

const RESERVED_IDENTIFIER_NAMES = new Set<string>([
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "new",
  "null",
  "return",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "as",
  "implements",
  "interface",
  "let",
  "package",
  "private",
  "protected",
  "public",
  "static",
  "yield",
  "await",
  "eval",
  "arguments",
  "undefined",
  "NaN",
  "Infinity",
  "any",
  "unknown",
  "never",
  "string",
  "number",
  "boolean",
  "symbol",
  "bigint",
  "object",
]);

export function validateNewIdentifierName(
  newName: string,
  symbolId: string,
): RefactoringError | null {
  if (
    newName.length === 0 ||
    newName.trim() !== newName ||
    !VALID_TS_IDENTIFIER_PATTERN.test(newName) ||
    RESERVED_IDENTIFIER_NAMES.has(newName)
  ) {
    return {
      code: "INVALID_NEW_NAME",
      message: `New symbol name '${newName}' is not a valid non-reserved TypeScript identifier.`,
      evidence: { symbolId },
    };
  }
  return null;
}
