import { err, ok } from "./result.js";
import type { Result } from "./result.js";
import { createWorkspacePath } from "./workspacePath.js";
import type { WorkspacePath } from "./workspacePath.js";

declare const symbolIdBrand: unique symbol;

export type SymbolId = string & {
  readonly [symbolIdBrand]: "SymbolId";
};

export const SYMBOL_ID_VERSION = "sym:v1";
export const ANONYMOUS_DEFAULT_SYMBOL_NAME = "<default>";

export const SYMBOL_KINDS = [
  "function",
  "class",
  "interface",
  "type",
  "variable",
  "method",
  "module",
  "struct",
  "enum",
  "trait",
  "constant",
] as const;

export type SymbolKind = (typeof SYMBOL_KINDS)[number];

export interface SymbolIdParts {
  readonly file: WorkspacePath;
  readonly kind: SymbolKind;
  readonly name: string;
  readonly disambiguator?: string;
}

export interface ParsedSymbolId {
  readonly raw: SymbolId;
  readonly file: WorkspacePath;
  readonly kind: SymbolKind;
  readonly name: string;
  readonly disambiguator?: string;
}

export type SymbolIdErrorCode =
  | "INVALID_SYMBOL_ID_FORMAT"
  | "UNSUPPORTED_SYMBOL_ID_VERSION"
  | "INVALID_SYMBOL_PATH"
  | "INVALID_SYMBOL_KIND"
  | "INVALID_SYMBOL_NAME"
  | "INVALID_SYMBOL_DISAMBIGUATOR";

export interface SymbolIdError {
  readonly code: SymbolIdErrorCode;
  readonly message: string;
  readonly rawValue: string;
}

const SYMBOL_KIND_SET: ReadonlySet<string> = new Set(SYMBOL_KINDS);
const VALID_DISAMBIGUATOR = /^(?:ov:[0-9a-f]{8}(?:#[1-9]\d*)?|impl(?:#[1-9]\d*)?|#[1-9]\d*)$/;

function makeError(code: SymbolIdErrorCode, message: string, rawValue: string): SymbolIdError {
  return { code, message, rawValue };
}

function escapeField(value: string): string {
  return value.replaceAll("%", "%25").replaceAll("|", "%7C");
}

function unescapeField(encoded: string): string | null {
  let result = "";
  let index = 0;
  while (index < encoded.length) {
    const ch = encoded[index];
    if (ch !== "%") {
      result += ch ?? "";
      index += 1;
      continue;
    }
    const token = encoded.slice(index, index + 3).toUpperCase();
    if (token === "%25") {
      result += "%";
      index += 3;
    } else if (token === "%7C") {
      result += "|";
      index += 3;
    } else {
      return null;
    }
  }
  return result;
}

function isValidSymbolName(name: string): boolean {
  return name.length > 0 && !name.includes("\0") && !name.includes("\n") && !name.includes("\r");
}

function isSymbolKind(value: string): value is SymbolKind {
  return SYMBOL_KIND_SET.has(value);
}

export function formatSymbolId(parts: SymbolIdParts): Result<SymbolId, SymbolIdError> {
  if (!isSymbolKind(parts.kind)) {
    return err(
      makeError("INVALID_SYMBOL_KIND", `Unsupported symbol kind '${String(parts.kind)}'.`, String(parts.kind)),
    );
  }
  if (!isValidSymbolName(parts.name)) {
    return err(
      makeError("INVALID_SYMBOL_NAME", "Symbol name must be non-empty without control newlines.", parts.name),
    );
  }
  if (parts.disambiguator !== undefined && !VALID_DISAMBIGUATOR.test(parts.disambiguator)) {
    return err(
      makeError(
        "INVALID_SYMBOL_DISAMBIGUATOR",
        `Invalid symbol disambiguator '${parts.disambiguator}'.`,
        parts.disambiguator,
      ),
    );
  }

  const base = `${SYMBOL_ID_VERSION}|${escapeField(parts.file)}|${parts.kind}|${escapeField(parts.name)}`;
  const raw = parts.disambiguator !== undefined ? `${base}|${parts.disambiguator}` : base;
  return ok(raw as SymbolId);
}

function validateParsedParts(
  raw: string,
  segments: readonly string[],
): Result<ParsedSymbolId, SymbolIdError> {
  const [version, encodedPath, rawKind, encodedName, rawDisambiguator] = segments;
  if (version !== SYMBOL_ID_VERSION) {
    return err(
      makeError(
        "UNSUPPORTED_SYMBOL_ID_VERSION",
        `SymbolId must start with '${SYMBOL_ID_VERSION}'.`,
        raw,
      ),
    );
  }
  const decodedPath = encodedPath !== undefined ? unescapeField(encodedPath) : null;
  if (decodedPath === null) {
    return err(makeError("INVALID_SYMBOL_PATH", "Malformed percent encoding in SymbolId path.", raw));
  }
  const workspacePath = createWorkspacePath(decodedPath);
  if (!workspacePath.ok) {
    return err(makeError("INVALID_SYMBOL_PATH", workspacePath.error.message, raw));
  }
  if (rawKind === undefined || !isSymbolKind(rawKind)) {
    return err(makeError("INVALID_SYMBOL_KIND", `Invalid symbol kind '${rawKind ?? ""}'.`, raw));
  }
  const decodedName = encodedName !== undefined ? unescapeField(encodedName) : null;
  if (decodedName === null || !isValidSymbolName(decodedName)) {
    return err(makeError("INVALID_SYMBOL_NAME", "Invalid or malformed symbol name in SymbolId.", raw));
  }
  if (rawDisambiguator !== undefined && !VALID_DISAMBIGUATOR.test(rawDisambiguator)) {
    return err(
      makeError(
        "INVALID_SYMBOL_DISAMBIGUATOR",
        `Invalid symbol disambiguator '${rawDisambiguator}'.`,
        raw,
      ),
    );
  }

  const parsed: ParsedSymbolId =
    rawDisambiguator !== undefined
      ? {
          raw: raw as SymbolId,
          file: workspacePath.value,
          kind: rawKind,
          name: decodedName,
          disambiguator: rawDisambiguator,
        }
      : {
          raw: raw as SymbolId,
          file: workspacePath.value,
          kind: rawKind,
          name: decodedName,
        };
  return ok(parsed);
}

export function parseSymbolId(raw: string): Result<ParsedSymbolId, SymbolIdError> {
  if (raw.length === 0) {
    return err(makeError("INVALID_SYMBOL_ID_FORMAT", "SymbolId must not be empty.", raw));
  }
  const segments = raw.split("|");
  if (segments.length !== 4 && segments.length !== 5) {
    return err(
      makeError(
        "INVALID_SYMBOL_ID_FORMAT",
        "SymbolId must have 4 or 5 '|'-separated segments.",
        raw,
      ),
    );
  }
  return validateParsedParts(raw, segments);
}

export function isSymbolId(value: unknown): value is SymbolId {
  return typeof value === "string" && parseSymbolId(value).ok;
}

export function compareSymbolIds(left: SymbolId, right: SymbolId): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}
