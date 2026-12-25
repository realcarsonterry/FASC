import { parse as parseToml } from "smol-toml";

export interface TomlSectionSpan {
  readonly pathSegments: readonly string[];
  readonly headerLineIndex: number;
  readonly contentEndLineIndex: number;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stripInlineCommentOutsideQuotes(line: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote !== null) {
      if (quote === '"' && ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseTableHeaderSegments(line: string): readonly string[] | null {
  const withoutComment = stripInlineCommentOutsideQuotes(line).trim();
  if (!withoutComment.startsWith("[") || withoutComment.startsWith("[[")) {
    return null;
  }
  if (!withoutComment.endsWith("]")) {
    return null;
  }
  const inner = withoutComment.slice(1, -1).trim();
  if (inner.length === 0) {
    return null;
  }
  try {
    const probe = parseToml(`[${inner}]\n__k = 1\n`) as Record<string, unknown>;
    const segments: string[] = [];
    let current: Record<string, unknown> = probe;
    while (true) {
      const keys = Object.keys(current);
      if (keys.length !== 1) {
        return null;
      }
      const key = keys[0] as string;
      const next = current[key];
      if (key === "__k" && next === 1) {
        return segments;
      }
      if (!isPlainRecord(next)) {
        return null;
      }
      segments.push(key);
      current = next;
    }
  } catch {
    return null;
  }
}

function updateMultilineDelimiter(
  line: string,
  current: '"""' | "'''" | null,
): '"""' | "'''" | null {
  let state = current;
  let singleLineQuote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i += 1) {
    if (state !== null) {
      if (state === '"""' && line[i] === "\\") {
        i += 1;
        continue;
      }
      if (line.startsWith(state, i)) {
        state = null;
        i += 2;
      }
      continue;
    }
    const ch = line[i];
    if (singleLineQuote !== null) {
      if (singleLineQuote === '"' && ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === singleLineQuote) {
        singleLineQuote = null;
      }
      continue;
    }
    if (ch === "#") {
      break;
    }
    if (line.startsWith('"""', i)) {
      state = '"""';
      i += 2;
      continue;
    }
    if (line.startsWith("'''", i)) {
      state = "'''";
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      singleLineQuote = ch;
    }
  }
  return state;
}

function findLastContentLineInRange(
  lines: readonly string[],
  start: number,
  endExclusive: number,
): number {
  let last = start;
  for (let i = start; i < endExclusive; i += 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed.length > 0 && !trimmed.startsWith("#")) {
      last = i;
    }
  }
  return last;
}

export function scanTomlTableSections(lines: readonly string[]): readonly TomlSectionSpan[] {
  const headers: Array<{ readonly pathSegments: readonly string[]; readonly lineIndex: number }> = [];
  let multilineState: '"""' | "'''" | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (multilineState === null) {
      const segments = parseTableHeaderSegments(line);
      if (segments !== null) {
        headers.push({ pathSegments: segments, lineIndex: i });
      }
    }
    multilineState = updateMultilineDelimiter(line, multilineState);
  }

  return headers.map((header, idx) => {
    const nextStart = headers[idx + 1]?.lineIndex ?? lines.length;
    return {
      pathSegments: header.pathSegments,
      headerLineIndex: header.lineIndex,
      contentEndLineIndex: findLastContentLineInRange(lines, header.lineIndex, nextStart),
    };
  });
}
