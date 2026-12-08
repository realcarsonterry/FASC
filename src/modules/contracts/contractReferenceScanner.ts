import path from "node:path";
import type { UnifiedResidualUnknown } from "../../languages/contracts/public.js";
import { createWorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { compareWorkspacePaths } from "../../shared/workspacePath.js";
import {
  readBoundedTextFile,
  scanContractWorkspaceFiles,
} from "./contractAssetDiscovery.js";
import type { ScannedProjectSourceFile } from "./contractAssetDiscovery.js";
import type {
  ContractAsset,
  ContractDiscoveryReport,
  ContractError,
  ContractImpactLink,
  ContractSymbol,
  DiscoverContractsInput,
} from "./domain/contractTypes.js";

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildGeneratedModulePatterns(asset: ContractAsset): readonly RegExp[] {
  const base = path.posix.basename(asset.path);
  const stem = base.replace(/\.(?:openapi\.(?:ya?ml|json)|proto|sql|ya?ml|json)$/i, "");
  if (stem.length < 2) return [];
  const escapedStem = escapeRegExp(stem);
  if (asset.kind === "protobuf") {
    return [
      new RegExp(`\\b${escapedStem}_pb2(?:_grpc)?\\b`),
      new RegExp(`\\b${escapedStem}[._]pb\\b`),
    ];
  }
  if (asset.kind === "openapi") {
    return [
      new RegExp(`(?:generated|openapi)[/\\\\._-]${escapedStem}\\b`, "i"),
      new RegExp(`\\b${escapedStem}[._-]openapi\\b`, "i"),
    ];
  }
  return [];
}

function findDeterministicLinkOnLine(
  line: string,
  lineNo: number,
  asset: ContractAsset,
  genPatterns: readonly RegExp[],
  source: ScannedProjectSourceFile,
): ContractImpactLink | null {
  const baseName = path.posix.basename(asset.path);
  const hasFullPath = line.includes(asset.path);
  const hasRelativeBase =
    !hasFullPath &&
    (line.includes(`/${baseName}`) || line.includes(`\\${baseName}`) || line.includes(`"${baseName}"`) || line.includes(`'${baseName}'`));

  if (hasFullPath || hasRelativeBase) {
    return {
      assetPath: asset.path,
      assetKind: asset.kind,
      projectId: source.projectUnit.projectId,
      file: source.workspacePath,
      line: lineNo,
      confidence: "deterministic",
      matchedSymbol: asset.path,
      evidence: `Explicit contract asset reference '${hasFullPath ? asset.path : baseName}'.`,
    };
  }

  for (const pattern of genPatterns) {
    const match = pattern.exec(line);
    if (match !== null) {
      return {
        assetPath: asset.path,
        assetKind: asset.kind,
        projectId: source.projectUnit.projectId,
        file: source.workspacePath,
        line: lineNo,
        confidence: "deterministic",
        matchedSymbol: match[0],
        evidence: `Explicit generated contract client/module import '${match[0]}'.`,
      };
    }
  }
  return null;
}

function matchesEndpointLiteral(line: string, route: string): boolean {
  const normalizedPrefix = route.replace(/\{[^}]+\}/g, "").replace(/\/+$/, "");
  const candidates = normalizedPrefix.length >= 2 && normalizedPrefix !== route
    ? [route, normalizedPrefix]
    : [route];
  for (const candidate of candidates) {
    const quoted = new RegExp(`['"\`]${escapeRegExp(candidate)}(?:['"\`/\\?]|\\$)`);
    if (quoted.test(line)) return true;
  }
  return false;
}

function matchesSqlTableReference(line: string, tableName: string): boolean {
  const escaped = escapeRegExp(tableName);
  const sqlClause = new RegExp(`\\b(?:FROM|INTO|UPDATE|JOIN|TABLE)\\s+[\`"\\[]?${escaped}\\b`, "i");
  const ormBinding = new RegExp(`(?:__tablename__|tableName|table_name)\\s*[:=]\\s*['"]${escaped}['"]`);
  return sqlClause.test(line) || ormBinding.test(line);
}

function matchesNamedContractSymbol(line: string, symbol: ContractSymbol): boolean {
  if (symbol.kind === "endpoint") {
    return matchesEndpointLiteral(line, symbol.name);
  }
  if (symbol.kind === "table") {
    return matchesSqlTableReference(line, symbol.name);
  }
  const token = symbol.kind === "rpc" ? symbol.name.split(".").pop() ?? symbol.name : symbol.name;
  if (token.length < 4) return false;
  return new RegExp(`\\b${escapeRegExp(token)}\\b`).test(line);
}

function scanSourceAgainstAsset(
  source: ScannedProjectSourceFile,
  lines: readonly string[],
  asset: ContractAsset,
  links: ContractImpactLink[],
): void {
  const genPatterns = buildGeneratedModulePatterns(asset);
  const dedupe = new Set<string>();
  const uniqueSymbols: ContractSymbol[] = [];
  const seenSymbols = new Set<string>();
  for (const sym of asset.symbols) {
    const key = `${sym.kind}:${sym.name}`;
    if (!seenSymbols.has(key)) {
      seenSymbols.add(key);
      uniqueSymbols.push(sym);
    }
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const lineNo = i + 1;
    const det = findDeterministicLinkOnLine(line, lineNo, asset, genPatterns, source);
    if (det !== null) {
      const detKey = `det:${det.matchedSymbol}`;
      if (!dedupe.has(detKey)) {
        dedupe.add(detKey);
        links.push(det);
      }
      continue;
    }
    for (const sym of uniqueSymbols) {
      const infKey = `inf:${sym.kind}:${sym.name}`;
      if (dedupe.has(infKey)) continue;
      if (matchesNamedContractSymbol(line, sym)) {
        dedupe.add(infKey);
        links.push({
          assetPath: asset.path,
          assetKind: asset.kind,
          projectId: source.projectUnit.projectId,
          file: source.workspacePath,
          line: lineNo,
          confidence: "inferred",
          matchedSymbol: sym.name,
          evidence: `Inferred ${sym.kind} literal match '${sym.name}' against '${asset.path}'.`,
        });
      }
    }
  }
}

function buildCrossLanguageUnknowns(
  links: readonly ContractImpactLink[],
): readonly UnifiedResidualUnknown[] {
  const unknowns: UnifiedResidualUnknown[] = [];
  const seen = new Set<string>();
  for (const link of links) {
    if (link.confidence !== "inferred") continue;
    const key = `${link.file}:${String(link.line)}:${link.matchedSymbol}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unknowns.push({
      id: `cross_language_boundary:${link.file}:${String(link.line)}:${link.matchedSymbol}`,
      category: "cross_language_boundary",
      severity: "warning",
      file: link.file,
      position: { line: link.line, column: 1 },
      reason: `Inferred cross-language contract reference to '${link.matchedSymbol}' (${link.assetPath}) cannot be statically proved across service boundaries.`,
      impact: `Changes to contract '${link.assetPath}' or '${link.file}' may break cross-project consumers at runtime without static compiler errors.`,
      suggestedAction: `Add characterization or contract integration tests covering '${link.matchedSymbol}' before refactoring producer or consumer.`,
    });
  }
  return unknowns;
}

function compareLinks(left: ContractImpactLink, right: ContractImpactLink): number {
  const assetCmp = compareWorkspacePaths(left.assetPath, right.assetPath);
  if (assetCmp !== 0) return assetCmp;
  if (left.projectId !== right.projectId) return left.projectId.localeCompare(right.projectId);
  const fileCmp = compareWorkspacePaths(left.file, right.file);
  if (fileCmp !== 0) return fileCmp;
  if (left.line !== right.line) return left.line - right.line;
  return left.matchedSymbol.localeCompare(right.matchedSymbol);
}

export async function discoverWorkspaceContracts(
  input: DiscoverContractsInput,
): Promise<Result<ContractDiscoveryReport, ContractError>> {
  const boundaryResult = createWorkspaceBoundary(input.workspaceRootAbs);
  if (!boundaryResult.ok) {
    const code =
      boundaryResult.error.code === "WORKSPACE_ROOT_NOT_FOUND" ||
      boundaryResult.error.code === "WORKSPACE_ROOT_NOT_DIRECTORY" ||
      boundaryResult.error.code === "SYMLINK_ESCAPE"
        ? boundaryResult.error.code
        : "CONTRACT_IO_ERROR";
    return err({ code, message: boundaryResult.error.message });
  }

  const scanned = scanContractWorkspaceFiles(boundaryResult.value, input.projects);
  if (!scanned.ok) return scanned;

  const { assets, projectSources, truncated } = scanned.value;
  const links: ContractImpactLink[] = [];

  if (assets.length > 0) {
    for (const source of projectSources) {
      const content = readBoundedTextFile(source.absolutePath);
      if (content === null) continue;
      const lines = content.split(/\r?\n/);
      for (const asset of assets) {
        scanSourceAgainstAsset(source, lines, asset, links);
      }
    }
  }

  links.sort(compareLinks);
  const unknowns = buildCrossLanguageUnknowns(links);
  const limitations: string[] = [
    "Contract discovery only parses explicit declarative OpenAPI, Protobuf, and SQL CREATE TABLE assets; implicit HTTP/RPC calls without declared contracts are not guessed.",
    "Links marked 'inferred' rely on exact endpoint/table/schema literal matching and never imply static runtime proof.",
  ];
  if (truncated) {
    limitations.push("Contract scan reached the bounded file limit; assets beyond the scan bound may be omitted.");
  }

  return ok({ assets, impactLinks: links, unknowns, limitations });
}
