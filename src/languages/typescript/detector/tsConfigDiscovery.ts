import fs from "node:fs";
import path from "node:path";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";

export const DEFAULT_TSCONFIG_FILENAME = "tsconfig.json";
export const PACKAGE_MANIFEST_FILENAME = "package.json";

export const FALLBACK_SUBPROJECT_TSCONFIG_FILENAMES = [
  "tsconfig.lib.json",
  "tsconfig.build.json",
  "tsconfig.app.json",
] as const;

const MONOREPO_ROOT_MARKERS = [
  "pnpm-workspace.yaml",
  "pnpm-workspace.yml",
  "lerna.json",
  "rush.json",
] as const;

export function isReadableRegularFile(absolutePath: string): boolean {
  if (!fs.existsSync(absolutePath)) {
    return false;
  }
  try {
    const stats = fs.statSync(absolutePath);
    if (!stats.isFile()) return false;
    fs.accessSync(absolutePath, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function consumeJsonString(raw: string, start: number): { readonly text: string; readonly next: number } {
  let i = start + 1;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "\"") {
      return { text: raw.slice(start, i + 1), next: i + 1 };
    }
    i += 1;
  }
  return { text: raw.slice(start), next: raw.length };
}

function skipJsonComment(raw: string, start: number): number | null {
  if (raw[start] !== "/") return null;
  const next = raw[start + 1];
  if (next === "/") {
    let i = start + 2;
    while (i < raw.length && raw[i] !== "\n") i += 1;
    return i;
  }
  if (next === "*") {
    let i = start + 2;
    while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i += 1;
    return i + 2;
  }
  return null;
}

function stripJsonComments(raw: string): string {
  let out = "";
  let i = 0;
  while (i < raw.length) {
    if (raw[i] === "\"") {
      const str = consumeJsonString(raw, i);
      out += str.text;
      i = str.next;
      continue;
    }
    const afterComment = skipJsonComment(raw, i);
    if (afterComment !== null) {
      i = afterComment;
      continue;
    }
    out += raw[i] ?? "";
    i += 1;
  }
  return out;
}

function rootPackageDeclaresWorkspaces(boundary: WorkspaceBoundary): boolean {
  const resolved = boundary.resolveInside(PACKAGE_MANIFEST_FILENAME);
  if (!resolved.ok || !isReadableRegularFile(resolved.value.absolutePath)) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(resolved.value.absolutePath, "utf8")) as {
      workspaces?: unknown;
    };
    return (
      Array.isArray(parsed.workspaces) ||
      (typeof parsed.workspaces === "object" && parsed.workspaces !== null)
    );
  } catch {
    return false;
  }
}

function hasMonorepoRootMarker(boundary: WorkspaceBoundary): boolean {
  for (const marker of MONOREPO_ROOT_MARKERS) {
    const resolved = boundary.resolveInside(marker);
    if (resolved.ok && isReadableRegularFile(resolved.value.absolutePath)) {
      return true;
    }
  }
  return false;
}

function rootTsConfigDeclaresReferences(boundary: WorkspaceBoundary): boolean {
  const resolved = boundary.resolveInside(DEFAULT_TSCONFIG_FILENAME);
  if (!resolved.ok || !isReadableRegularFile(resolved.value.absolutePath)) return false;
  try {
    const raw = fs.readFileSync(resolved.value.absolutePath, "utf8");
    const cleaned = stripJsonComments(raw).replace(/,\s*([}\]])/g, "$1");
    const parsed = JSON.parse(cleaned) as { references?: unknown };
    return Array.isArray(parsed.references) && parsed.references.length > 0;
  } catch {
    return false;
  }
}

export function shouldScanSubdirectoryTsProjects(boundary: WorkspaceBoundary): boolean {
  return (
    rootPackageDeclaresWorkspaces(boundary) ||
    hasMonorepoRootMarker(boundary) ||
    rootTsConfigDeclaresReferences(boundary)
  );
}

export function selectSubdirectoryTsConfigName(entries: readonly fs.Dirent[]): string | null {
  const names = new Set(entries.map((entry) => entry.name));
  if (names.has(DEFAULT_TSCONFIG_FILENAME)) {
    return DEFAULT_TSCONFIG_FILENAME;
  }
  if (!names.has(PACKAGE_MANIFEST_FILENAME)) {
    return null;
  }
  for (const candidate of FALLBACK_SUBPROJECT_TSCONFIG_FILENAMES) {
    if (names.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function hasAnyTsConfigInDir(boundary: WorkspaceBoundary, dirAbs: string): boolean {
  const defaultResolved = boundary.resolveInside(path.join(dirAbs, DEFAULT_TSCONFIG_FILENAME));
  if (defaultResolved.ok && isReadableRegularFile(defaultResolved.value.absolutePath)) {
    return true;
  }
  const manifestResolved = boundary.resolveInside(path.join(dirAbs, PACKAGE_MANIFEST_FILENAME));
  if (!manifestResolved.ok || !isReadableRegularFile(manifestResolved.value.absolutePath)) {
    return false;
  }
  for (const candidate of FALLBACK_SUBPROJECT_TSCONFIG_FILENAMES) {
    const resolved = boundary.resolveInside(path.join(dirAbs, candidate));
    if (resolved.ok && isReadableRegularFile(resolved.value.absolutePath)) {
      return true;
    }
  }
  return false;
}
