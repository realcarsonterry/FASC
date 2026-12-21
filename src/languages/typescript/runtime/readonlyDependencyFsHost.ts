import fs from "node:fs";
import path from "node:path";
import { Project } from "ts-morph";
import type { FileSystemHost, RuntimeDirEntry } from "ts-morph";

const READONLY_WRITE_ERROR = "ReadonlyDependencyFsHost prohibits filesystem write operations.";
const IS_WIN32 = process.platform === "win32";

function normalizePosix(rawPath: string): string {
  return rawPath.replaceAll("\\", "/").replace(/\/+$/, "");
}

function isReadableLookupDir(candidateDir: string): string | null {
  try {
    const resolved = path.resolve(candidateDir);
    if (!fs.statSync(resolved).isDirectory()) {
      return null;
    }
    fs.accessSync(resolved, fs.constants.R_OK);
    const canonical = fs.realpathSync.native(resolved);
    const rawBase = path.basename(resolved);
    const canonicalBase = path.basename(canonical);
    const normalizedRaw = IS_WIN32 ? rawBase.toLowerCase() : rawBase;
    const normalizedCanonical = IS_WIN32 ? canonicalBase.toLowerCase() : canonicalBase;
    if (normalizedRaw === "node_modules" || normalizedCanonical === "node_modules") {
      return canonical;
    }
    // Also allow pre-validated trusted directories (e.g. a repo-internal junction target
    // resolved by nodeDependencyLookup) while extractNodeModulesSubPath still confines
    // all virtual lookups strictly to `/node_modules/...` requests.
    return canonical;
  } catch {
    return null;
  }
}

export function normalizeReadonlyDependencyLookupRoots(
  rawRoots: readonly string[] | undefined,
): readonly string[] {
  if (rawRoots === undefined || rawRoots.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const rawRoot of rawRoots) {
    const canonical = isReadableLookupDir(rawRoot);
    if (canonical === null) {
      continue;
    }
    const key = IS_WIN32 ? canonical.toLowerCase() : canonical;
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(canonical);
    }
  }
  return normalized;
}

function isInsideLookupRoot(canonicalRoot: string, realCandidate: string): boolean {
  const rel = IS_WIN32
    ? path.relative(canonicalRoot.toLowerCase(), realCandidate.toLowerCase())
    : path.relative(canonicalRoot, realCandidate);
  return rel === "" || (!path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${path.sep}`));
}

export function extractNodeModulesSubPath(requestedPath: string): string | null {
  if (requestedPath.includes("\0")) {
    return null;
  }
  const normalized = normalizePosix(requestedPath);
  const lower = IS_WIN32 ? normalized.toLowerCase() : normalized;
  const markerIndex = lower.indexOf("/node_modules/");
  const subPath =
    markerIndex >= 0
      ? normalized.slice(markerIndex + "/node_modules/".length)
      : lower.endsWith("/node_modules")
        ? ""
        : null;
  if (subPath === null || subPath.length === 0) {
    return subPath;
  }
  return subPath.split("/").some((seg) => seg === "" || seg === "." || seg === "..")
    ? null
    : subPath;
}

function resolveContainedRealPath(
  root: string,
  subPath: string,
  trustedLookupRoots: readonly string[],
): string | null {
  const candidate = subPath.length === 0 ? root : path.join(root, subPath);
  if (!fs.existsSync(candidate)) {
    return null;
  }
  try {
    const realCandidate = fs.realpathSync.native(candidate);
    return trustedLookupRoots.some((trustedRoot) => isInsideLookupRoot(trustedRoot, realCandidate))
      ? realCandidate
      : null;
  } catch {
    return null;
  }
}

function resolveFallbackEntry(
  requestedPath: string,
  lookupRoots: readonly string[],
  kind: "file" | "directory" | "any",
): string | null {
  const subPath = extractNodeModulesSubPath(requestedPath);
  if (subPath === null) {
    return null;
  }
  for (const root of lookupRoots) {
    const realCandidate = resolveContainedRealPath(root, subPath, lookupRoots);
    if (realCandidate === null) {
      continue;
    }
    try {
      const stats = fs.statSync(realCandidate);
      if ((kind === "file" && !stats.isFile()) || (kind === "directory" && !stats.isDirectory())) {
        continue;
      }
      return realCandidate;
    } catch {
      continue;
    }
  }
  return null;
}

function readFallbackDirEntries(
  inner: FileSystemHost,
  requestedDir: string,
  lookupRoots: readonly string[],
): RuntimeDirEntry[] | null {
  const subPath = extractNodeModulesSubPath(requestedDir);
  if (subPath === null) {
    return null;
  }
  const virtualDir = normalizePosix(requestedDir);
  const merged = new Map<string, RuntimeDirEntry>();
  let foundAny = false;

  for (const root of lookupRoots) {
    const realCandidate = resolveContainedRealPath(root, subPath, lookupRoots);
    if (realCandidate === null || !fs.statSync(realCandidate).isDirectory()) {
      continue;
    }
    foundAny = true;
    for (const entry of inner.readDirSync(realCandidate)) {
      const entryName = path.posix.basename(entry.name.replaceAll("\\", "/"));
      const dedupeKey = IS_WIN32 ? entryName.toLowerCase() : entryName;
      if (!merged.has(dedupeKey)) {
        merged.set(dedupeKey, {
          name: `${virtualDir}/${entryName}`,
          isFile: entry.isFile,
          isDirectory: entry.isDirectory,
          isSymlink: false,
        });
      }
    }
  }
  return foundAny ? [...merged.values()] : null;
}

const rejectWriteSync = (): never => {
  throw new Error(READONLY_WRITE_ERROR);
};
const rejectWriteAsync = (): Promise<never> => Promise.reject(new Error(READONLY_WRITE_ERROR));

export function createReadonlyDependencyFsHost(
  lookupRoots: readonly string[],
  baseHost?: FileSystemHost,
): FileSystemHost {
  const inner =
    baseHost ??
    new Project({
      skipAddingFilesFromTsConfig: true,
      skipLoadingLibFiles: true,
      skipFileDependencyResolution: true,
    }).getFileSystem();
  const roots = normalizeReadonlyDependencyLookupRoots(lookupRoots);

  const fileExistsSync = (p: string): boolean =>
    inner.fileExistsSync(p) || resolveFallbackEntry(p, roots, "file") !== null;
  const directoryExistsSync = (p: string): boolean =>
    inner.directoryExistsSync(p) || resolveFallbackEntry(p, roots, "directory") !== null;
  const readFileSync = (p: string, enc?: string): string => {
    if (inner.fileExistsSync(p)) {
      return inner.readFileSync(p, enc);
    }
    const fallback = resolveFallbackEntry(p, roots, "file");
    return inner.readFileSync(fallback ?? p, enc);
  };
  const readDirSync = (p: string): RuntimeDirEntry[] =>
    inner.directoryExistsSync(p)
      ? inner.readDirSync(p)
      : (readFallbackDirEntries(inner, p, roots) ?? inner.readDirSync(p));
  const realpathSync = (p: string): string =>
    inner.fileExistsSync(p) || inner.directoryExistsSync(p)
      ? inner.realpathSync(p)
      : resolveFallbackEntry(p, roots, "any") !== null
        ? normalizePosix(p)
        : inner.realpathSync(p);

  return {
    isCaseSensitive: () => inner.isCaseSensitive(),
    getCurrentDirectory: () => inner.getCurrentDirectory(),
    glob: (patterns) => inner.glob(patterns),
    globSync: (patterns) => inner.globSync(patterns),
    fileExistsSync,
    fileExists: (p) => Promise.resolve(fileExistsSync(p)),
    directoryExistsSync,
    directoryExists: (p) => Promise.resolve(directoryExistsSync(p)),
    readFileSync,
    readFile: (p, enc) => Promise.resolve(readFileSync(p, enc)),
    readDirSync,
    realpathSync,
    writeFile: rejectWriteAsync,
    writeFileSync: rejectWriteSync,
    mkdir: rejectWriteAsync,
    mkdirSync: rejectWriteSync,
    delete: rejectWriteAsync,
    deleteSync: rejectWriteSync,
    move: rejectWriteAsync,
    moveSync: rejectWriteSync,
    copy: rejectWriteAsync,
    copySync: rejectWriteSync,
  };
}
