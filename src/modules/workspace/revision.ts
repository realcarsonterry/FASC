import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isSameCanonicalPath } from "../../platform/fs/workspaceBoundary.js";
import type { WorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import { readGitRevision } from "../../platform/git-cli/readGitRevision.js";
import type { WorkspaceRevision } from "./types.js";

const IGNORED_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".git",
]);

const HASHED_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".py",
  ".pyi",
  ".go",
  ".json",
  ".toml",
  ".mod",
]);

function compareStrings(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

function shouldHashFile(fileName: string): boolean {
  return HASHED_EXTENSIONS.has(path.extname(fileName).toLowerCase());
}

function collectFilesRecursively(
  rootDir: string,
  currentDir: string,
  results: string[],
): void {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  entries.sort((a, b) => compareStrings(a.name, b.name));

  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      continue;
    }
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      if (!IGNORED_DIRECTORIES.has(entry.name)) {
        collectFilesRecursively(rootDir, fullPath, results);
      }
      continue;
    }
    if (entry.isFile() && shouldHashFile(entry.name)) {
      results.push(fullPath);
    }
  }
}

function computeContentHash(canonicalRoot: string): string {
  const files: string[] = [];
  collectFilesRecursively(canonicalRoot, canonicalRoot, files);
  const hash = crypto.createHash("sha256");

  for (const filePath of files) {
    const relativePosix = path.relative(canonicalRoot, filePath).split(path.sep).join("/");
    const content = fs.readFileSync(filePath);
    hash.update(relativePosix);
    hash.update("\0");
    hash.update(content);
    hash.update("\0");
  }

  return `sha256:${hash.digest("hex").slice(0, 32)}`;
}

export async function computeWorkspaceRevision(
  boundary: WorkspaceBoundary,
): Promise<WorkspaceRevision> {
  const gitProbe = await readGitRevision(boundary.canonicalRoot);
  if (gitProbe.ok) {
    const gitScope = isSameCanonicalPath(gitProbe.topLevelDir, boundary.canonicalRoot)
      ? "repo-root"
      : "subdirectory";
    return {
      kind: "git",
      value: gitProbe.commitHash,
      dirty: gitProbe.dirty,
      branch: gitProbe.branch,
      gitScope,
    };
  }

  return {
    kind: "content-hash",
    value: computeContentHash(boundary.canonicalRoot),
    degradedReason: gitProbe.reason,
  };
}
