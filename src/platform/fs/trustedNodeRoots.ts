import fs from "node:fs";
import path from "node:path";

const MONOREPO_ANCESTOR_MARKERS: readonly string[] = [
  "package.json",
  "pnpm-workspace.yaml",
  "turbo.json",
  "nx.json",
  "lerna.json",
  ".git",
];

const MAX_MONOREPO_ANCESTOR_DEPTH = 6;
const IS_WIN32 = process.platform === "win32";

export function isReadableDirectory(dirPath: string): boolean {
  try {
    if (!fs.statSync(dirPath).isDirectory()) {
      return false;
    }
    fs.accessSync(dirPath, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

export function isPathInsideRoot(canonicalRoot: string, candidatePath: string): boolean {
  const root = IS_WIN32 ? canonicalRoot.toLowerCase() : canonicalRoot;
  const candidate = IS_WIN32 ? candidatePath.toLowerCase() : candidatePath;
  const rel = path.relative(root, candidate);
  return rel === "" || (!path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${path.sep}`));
}

export function isAnyTrustedRoot(
  trustedRoots: readonly string[],
  candidateRealPath: string,
): boolean {
  return trustedRoots.some((root) => isPathInsideRoot(root, candidateRealPath));
}

function hasMonorepoMarker(dirPath: string): boolean {
  return MONOREPO_ANCESTOR_MARKERS.some((marker) => fs.existsSync(path.join(dirPath, marker)));
}

export function collectMarkedAncestors(canonicalRepoRoot: string): readonly string[] {
  const ancestors: string[] = [];
  let current = path.dirname(canonicalRepoRoot);

  for (let depth = 0; depth < MAX_MONOREPO_ANCESTOR_DEPTH; depth += 1) {
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    if (hasMonorepoMarker(current)) {
      try {
        ancestors.push(fs.realpathSync.native(current));
      } catch {
        // Ignore unreadable ancestor directories.
      }
    }
    current = parent;
  }
  return ancestors;
}

export function collectTrustedAncestorNodeModulesRoots(
  ancestors: readonly string[],
): readonly string[] {
  const roots: string[] = [];
  for (const ancestor of ancestors) {
    const candidate = path.join(ancestor, "node_modules");
    try {
      const real = fs.realpathSync.native(candidate);
      if (isPathInsideRoot(ancestor, real) && isReadableDirectory(real)) {
        roots.push(real);
      }
    } catch {
      // Ignore missing or unreadable ancestor node_modules.
    }
  }
  return roots;
}

function canonicalizeRootPath(rootPath: string): string {
  const resolved = path.resolve(rootPath);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

export function collectTrustedNodeBoundaryRoots(
  canonicalRepoRoot: string,
  extraTrustedRoots: readonly string[] = [],
): readonly string[] {
  const canonicalRoot = canonicalizeRootPath(canonicalRepoRoot);
  const markedAncestors = collectMarkedAncestors(canonicalRoot);
  const ancestorNodeModulesRoots = collectTrustedAncestorNodeModulesRoots(markedAncestors);
  const roots: string[] = [canonicalRoot, ...ancestorNodeModulesRoots];
  const seen = new Set<string>(roots.map((item) => (IS_WIN32 ? item.toLowerCase() : item)));

  for (const extraRoot of extraTrustedRoots) {
    try {
      const canonicalExtra = fs.realpathSync.native(extraRoot);
      const key = IS_WIN32 ? canonicalExtra.toLowerCase() : canonicalExtra;
      if (!seen.has(key) && isReadableDirectory(canonicalExtra)) {
        seen.add(key);
        roots.push(canonicalExtra);
      }
    } catch {
      // Ignore missing or unreadable extra lookup roots.
    }
  }
  return roots;
}
