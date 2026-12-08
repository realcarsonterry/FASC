import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ContractAsset, ContractSymbol } from "../domain/contractTypes.js";

const CREATE_TABLE_PATTERN =
  /\bCREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:[`"[\]]?([a-zA-Z_][a-zA-Z0-9_]*)[`"[\]]?\.)?[`"[\]]?([a-zA-Z_][a-zA-Z0-9_]*)[`"[\]]?/gi;

function stripSqlCommentsPreserveLines(content: string): string {
  const withoutBlock = content.replace(/\/\*[\s\S]*?\*\//g, (match) =>
    match.replace(/[^\n]/g, " "),
  );
  return withoutBlock.replace(/--[^\n]*/g, "");
}

function lineNumberAtOffset(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i += 1) {
    if (text[i] === "\n") line += 1;
  }
  return line;
}

export function parseSqlSchemaContract(
  filePath: WorkspacePath,
  content: string,
): ContractAsset | null {
  const cleaned = stripSqlCommentsPreserveLines(content);
  const symbols: ContractSymbol[] = [];
  const seen = new Set<string>();
  CREATE_TABLE_PATTERN.lastIndex = 0;

  let match = CREATE_TABLE_PATTERN.exec(cleaned);
  while (match !== null) {
    const schemaName = match[1];
    const tableName = match[2];
    if (tableName !== undefined) {
      const line = lineNumberAtOffset(cleaned, match.index);
      const dedupeKey = `${schemaName ?? ""}:${tableName}:${String(line)}`;
      if (!seen.has(dedupeKey)) {
        seen.add(dedupeKey);
        symbols.push({
          kind: "table",
          name: tableName,
          ...(schemaName !== undefined ? { packageName: schemaName } : {}),
          line,
        });
      }
    }
    match = CREATE_TABLE_PATTERN.exec(cleaned);
  }

  if (symbols.length === 0) {
    return null;
  }

  return {
    kind: "sql_schema",
    path: filePath,
    symbols,
  };
}
