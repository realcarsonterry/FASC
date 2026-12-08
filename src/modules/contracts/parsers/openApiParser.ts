import path from "node:path";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ContractAsset, ContractSymbol } from "../domain/contractTypes.js";

const HTTP_METHODS = new Set([
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "head",
  "options",
  "trace",
]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function findLineNumber(lines: readonly string[], needle: string): number {
  const index = lines.findIndex((line) => line.includes(needle));
  return index >= 0 ? index + 1 : 1;
}

function collectJsonPathSymbols(
  pathsObj: Record<string, unknown> | null,
  lines: readonly string[],
  symbols: ContractSymbol[],
): void {
  if (pathsObj === null) return;
  for (const [route, operations] of Object.entries(pathsObj)) {
    if (!route.startsWith("/")) continue;
    const opRecord = asRecord(operations);
    const line = findLineNumber(lines, `"${route}"`);
    const methods =
      opRecord !== null
        ? Object.keys(opRecord).filter((key) => HTTP_METHODS.has(key.toLowerCase()))
        : [];
    if (methods.length === 0) {
      symbols.push({ kind: "endpoint", name: route, line });
      continue;
    }
    for (const method of methods) {
      symbols.push({ kind: "endpoint", name: route, method: method.toUpperCase(), line });
    }
  }
}

function collectJsonSchemaSymbols(
  root: Record<string, unknown>,
  lines: readonly string[],
  symbols: ContractSymbol[],
): void {
  const components = asRecord(root.components);
  const schemas = asRecord(components?.schemas);
  if (schemas === null) return;
  for (const schemaName of Object.keys(schemas)) {
    symbols.push({
      kind: "schema",
      name: schemaName,
      line: findLineNumber(lines, `"${schemaName}"`),
    });
  }
}

function parseOpenApiJson(filePath: WorkspacePath, content: string): ContractAsset | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }
  const root = asRecord(parsed);
  if (root === null || typeof root.openapi !== "string") return null;

  const lines = content.split(/\r?\n/);
  const symbols: ContractSymbol[] = [];
  const info = asRecord(root.info);
  const title = typeof info?.title === "string" ? info.title : undefined;

  collectJsonPathSymbols(asRecord(root.paths), lines, symbols);
  collectJsonSchemaSymbols(root, lines, symbols);

  return {
    kind: "openapi",
    path: filePath,
    ...(title !== undefined ? { title } : {}),
    symbols,
  };
}

function stripQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function extractYamlKey(trimmedLine: string): { readonly key: string; readonly rest: string } | null {
  const match = /^(['"]?[^:#'"]+['"]?)\s*:(.*)$/.exec(trimmedLine);
  if (match?.[1] === undefined) return null;
  return { key: stripQuotes(match[1]), rest: (match[2] ?? "").trim() };
}

interface YamlParseState {
  section: "none" | "info" | "paths" | "components";
  inSchemas: boolean;
  schemasIndent: number;
  schemaEntryIndent: number;
  currentRoute: string | null;
  routeIndent: number;
  title: string | undefined;
  readonly symbols: ContractSymbol[];
}

function handleYamlPathEntry(key: string, indent: number, lineNo: number, state: YamlParseState): void {
  if (key.startsWith("/") && (state.routeIndent === -1 || indent <= state.routeIndent)) {
    state.currentRoute = key;
    state.routeIndent = indent;
    return;
  }
  if (
    state.currentRoute !== null &&
    indent > state.routeIndent &&
    HTTP_METHODS.has(key.toLowerCase())
  ) {
    state.symbols.push({
      kind: "endpoint",
      name: state.currentRoute,
      method: key.toUpperCase(),
      line: lineNo,
    });
  }
}

function handleYamlComponentsEntry(
  key: string,
  indent: number,
  lineNo: number,
  state: YamlParseState,
): void {
  if (!state.inSchemas) {
    if (key === "schemas") {
      state.inSchemas = true;
      state.schemasIndent = indent;
      state.schemaEntryIndent = -1;
    }
    return;
  }
  if (indent <= state.schemasIndent) {
    state.inSchemas = false;
    state.schemaEntryIndent = -1;
    return;
  }
  if (state.schemaEntryIndent === -1) {
    state.schemaEntryIndent = indent;
  }
  if (indent === state.schemaEntryIndent) {
    state.symbols.push({ kind: "schema", name: key, line: lineNo });
  }
}

function handleYamlLine(line: string, lineNo: number, state: YamlParseState): void {
  const trimmed = line.trim();
  if (trimmed.length === 0 || trimmed.startsWith("#")) return;
  const indent = line.length - line.trimStart().length;
  const parsed = extractYamlKey(trimmed);
  if (parsed === null) return;

  if (indent === 0) {
    state.inSchemas = false;
    state.currentRoute = null;
    state.routeIndent = -1;
    state.schemasIndent = -1;
    state.schemaEntryIndent = -1;
    state.section =
      parsed.key === "paths" || parsed.key === "components" || parsed.key === "info"
        ? parsed.key
        : "none";
    return;
  }
  if (state.section === "info") {
    if (parsed.key === "title" && parsed.rest.length > 0 && state.title === undefined) {
      state.title = stripQuotes(parsed.rest);
    }
    return;
  }
  if (state.section === "paths") {
    handleYamlPathEntry(parsed.key, indent, lineNo, state);
    return;
  }
  if (state.section === "components") {
    handleYamlComponentsEntry(parsed.key, indent, lineNo, state);
  }
}

function parseOpenApiYaml(filePath: WorkspacePath, content: string): ContractAsset | null {
  if (!/^openapi\s*:\s*['"]?\d+\.\d+/m.test(content)) return null;
  const lines = content.split(/\r?\n/);
  const state: YamlParseState = {
    section: "none",
    inSchemas: false,
    schemasIndent: -1,
    schemaEntryIndent: -1,
    currentRoute: null,
    routeIndent: -1,
    title: undefined,
    symbols: [],
  };

  for (let i = 0; i < lines.length; i += 1) {
    handleYamlLine(lines[i] ?? "", i + 1, state);
  }

  return {
    kind: "openapi",
    path: filePath,
    ...(state.title !== undefined ? { title: state.title } : {}),
    symbols: state.symbols,
  };
}

export function parseOpenApiContract(
  filePath: WorkspacePath,
  content: string,
): ContractAsset | null {
  const ext = path.posix.extname(filePath).toLowerCase();
  if (ext === ".json") return parseOpenApiJson(filePath, content);
  if (ext === ".yaml" || ext === ".yml") return parseOpenApiYaml(filePath, content);
  return null;
}
