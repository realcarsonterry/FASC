import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ContractAsset, ContractSymbol } from "../domain/contractTypes.js";

function stripCommentsPreserveLines(content: string): string {
  const withoutBlock = content.replace(/\/\*[\s\S]*?\*\//g, (match) =>
    match.replace(/[^\n]/g, " "),
  );
  return withoutBlock.replace(/\/\/[^\n]*/g, "");
}

function countChar(text: string, target: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === target) count += 1;
  }
  return count;
}

interface ProtoParseState {
  packageName: string | undefined;
  currentService: string | null;
  serviceBraceDepth: number;
  readonly symbols: ContractSymbol[];
}

function pushProtoSymbol(
  state: ProtoParseState,
  kind: ContractSymbol["kind"],
  name: string,
  line: number,
): void {
  state.symbols.push({
    kind,
    name,
    ...(state.packageName !== undefined ? { packageName: state.packageName } : {}),
    line,
  });
}

function processProtoLine(line: string, lineNo: number, state: ProtoParseState): void {
  if (state.packageName === undefined) {
    const pkgMatch = /^\s*package\s+([a-zA-Z_][a-zA-Z0-9_.]*)\s*;/.exec(line);
    if (pkgMatch?.[1] !== undefined) state.packageName = pkgMatch[1];
  }

  const svcMatch = /^\s*service\s+([a-zA-Z_][a-zA-Z0-9_]*)\b/.exec(line);
  if (svcMatch?.[1] !== undefined) {
    state.currentService = svcMatch[1];
    state.serviceBraceDepth = 0;
    pushProtoSymbol(state, "service", svcMatch[1], lineNo);
  }

  if (state.currentService !== null) {
    const rpcMatch = /^\s*rpc\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/.exec(line);
    if (rpcMatch?.[1] !== undefined) {
      pushProtoSymbol(state, "rpc", `${state.currentService}.${rpcMatch[1]}`, lineNo);
    }
    state.serviceBraceDepth += countChar(line, "{") - countChar(line, "}");
    if (state.serviceBraceDepth <= 0 && line.includes("}")) {
      state.currentService = null;
      state.serviceBraceDepth = 0;
    }
  }

  const msgMatch = /^\s*message\s+([a-zA-Z_][a-zA-Z0-9_]*)\b/.exec(line);
  if (msgMatch?.[1] !== undefined) {
    pushProtoSymbol(state, "message", msgMatch[1], lineNo);
  }
}

export function parseProtobufContract(
  filePath: WorkspacePath,
  content: string,
): ContractAsset | null {
  const lines = stripCommentsPreserveLines(content).split(/\r?\n/);
  const state: ProtoParseState = {
    packageName: undefined,
    currentService: null,
    serviceBraceDepth: 0,
    symbols: [],
  };

  for (let index = 0; index < lines.length; index += 1) {
    processProtoLine(lines[index] ?? "", index + 1, state);
  }

  if (state.symbols.length === 0 && state.packageName === undefined) {
    return null;
  }

  return {
    kind: "protobuf",
    path: filePath,
    ...(state.packageName !== undefined ? { packageName: state.packageName } : {}),
    symbols: state.symbols,
  };
}
