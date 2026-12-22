import fs from "node:fs";
import path from "node:path";
import {
  collectTrustedNodeBoundaryRoots,
  isAnyTrustedRoot,
} from "../../../platform/fs/trustedNodeRoots.js";

export interface LocatedLocalCompiler {
  readonly tscScriptAbs: string;
  readonly version: string;
  readonly entryLabel: string;
}

export type LocateLocalCompilerResult =
  | { readonly kind: "found"; readonly compiler: LocatedLocalCompiler }
  | { readonly kind: "not_found" }
  | { readonly kind: "rejected_escape"; readonly entryLabel: string; readonly detail: string };

function getNodeErrCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

function readPackageVersion(pkgJsonPath: string): string | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const version = (parsed as { version?: unknown }).version;
    return typeof version === "string" && version.trim().length > 0 ? version.trim() : null;
  } catch {
    return null;
  }
}

function resolveTrustedRealPath(
  targetAbs: string,
  trustedRoots: readonly string[],
  entryLabel: string,
): { readonly ok: true; readonly realPath: string } | { readonly ok: false; readonly detail: string } {
  let realPath: string;
  try {
    realPath = fs.realpathSync.native(targetAbs);
  } catch {
    return {
      ok: false,
      detail: `Local TypeScript compiler path '${entryLabel}' could not be canonicalized and cannot be trusted.`,
    };
  }
  if (!isAnyTrustedRoot(trustedRoots, realPath)) {
    return {
      ok: false,
      detail: `Local TypeScript compiler '${entryLabel}' resolves outside the trusted repository boundary (symlink/junction escape rejected).`,
    };
  }
  return { ok: true, realPath };
}

function pathExistsOrIsLink(targetAbs: string): boolean {
  try {
    fs.lstatSync(targetAbs);
    return true;
  } catch (error: unknown) {
    const code = getNodeErrCode(error);
    return code !== "ENOENT" && code !== "ENOTDIR";
  }
}

function tryLocateInNodeModulesRoot(
  nodeModulesRootAbs: string,
  labelPrefix: string,
  trustedRoots: readonly string[],
): LocateLocalCompilerResult {
  const entryLabel = `${labelPrefix}/typescript/bin/tsc`;
  const tsPkgDirAbs = path.join(nodeModulesRootAbs, "typescript");
  const tscScriptAbs = path.join(tsPkgDirAbs, "bin", "tsc");
  const pkgJsonPath = path.join(tsPkgDirAbs, "package.json");

  if (!pathExistsOrIsLink(nodeModulesRootAbs)) {
    return { kind: "not_found" };
  }
  const rootCheck = resolveTrustedRealPath(nodeModulesRootAbs, trustedRoots, `${labelPrefix}`);
  if (!rootCheck.ok) {
    return { kind: "rejected_escape", entryLabel, detail: rootCheck.detail };
  }

  if (!pathExistsOrIsLink(tsPkgDirAbs) || !pathExistsOrIsLink(tscScriptAbs)) {
    return { kind: "not_found" };
  }

  const pkgDirCheck = resolveTrustedRealPath(tsPkgDirAbs, trustedRoots, `${labelPrefix}/typescript`);
  if (!pkgDirCheck.ok) {
    return { kind: "rejected_escape", entryLabel, detail: pkgDirCheck.detail };
  }

  const tscCheck = resolveTrustedRealPath(tscScriptAbs, trustedRoots, entryLabel);
  if (!tscCheck.ok) {
    return { kind: "rejected_escape", entryLabel, detail: tscCheck.detail };
  }

  try {
    if (!fs.statSync(tscCheck.realPath).isFile()) {
      return { kind: "not_found" };
    }
  } catch {
    return { kind: "not_found" };
  }

  let version = "unknown";
  if (pathExistsOrIsLink(pkgJsonPath)) {
    const pkgJsonCheck = resolveTrustedRealPath(
      pkgJsonPath,
      trustedRoots,
      `${labelPrefix}/typescript/package.json`,
    );
    if (!pkgJsonCheck.ok) {
      return { kind: "rejected_escape", entryLabel, detail: pkgJsonCheck.detail };
    }
    version = readPackageVersion(pkgJsonCheck.realPath) ?? "unknown";
  }

  return {
    kind: "found",
    compiler: { tscScriptAbs: tscCheck.realPath, version, entryLabel },
  };
}

export function locateLocalTypeScriptCompiler(params: {
  readonly projectRootAbs: string;
  readonly workspaceRootAbs: string;
  readonly readonlyLookupRoots?: readonly string[];
}): LocateLocalCompilerResult {
  const trustedRoots = collectTrustedNodeBoundaryRoots(
    params.workspaceRootAbs,
    params.readonlyLookupRoots ?? [],
  );
  const candidates: Array<{ readonly dir: string; readonly label: string }> = [
    { dir: path.join(params.projectRootAbs, "node_modules"), label: "node_modules" },
  ];
  if (path.resolve(params.workspaceRootAbs) !== path.resolve(params.projectRootAbs)) {
    candidates.push({
      dir: path.join(params.workspaceRootAbs, "node_modules"),
      label: "<repo>/node_modules",
    });
  }
  for (const root of params.readonlyLookupRoots ?? []) {
    candidates.push({ dir: root, label: "<readonly-deps>" });
  }

  for (const candidate of candidates) {
    const result = tryLocateInNodeModulesRoot(candidate.dir, candidate.label, trustedRoots);
    if (result.kind !== "not_found") {
      return result;
    }
  }
  return { kind: "not_found" };
}
