import fs from "node:fs";
import path from "node:path";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { joinProjectRelativePath } from "../../../shared/languageId.js";
import type { LanguageId, ProjectRootPath } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { LanguagePortError } from "../../contracts/public.js";

export const GO_LANGUAGE_ID = "go" as LanguageId;

const MAX_GO_MOD_BYTES = 512 * 1024;

export interface GoProjectConfigInfo {
  readonly rootPath: ProjectRootPath;
  readonly manifestPath: WorkspacePath;
  readonly modulePath: string;
  readonly goVersion: string | null;
  readonly displayName: string;
}

export function makeGoError(
  code: LanguagePortError["code"],
  message: string,
  causeCode?: string,
): LanguagePortError {
  return {
    code,
    languageId: GO_LANGUAGE_ID,
    message,
    ...(causeCode !== undefined ? { causeCode } : {}),
  };
}

function stripGoLineComment(line: string): string {
  const commentIdx = line.indexOf("//");
  return (commentIdx >= 0 ? line.slice(0, commentIdx) : line).trim();
}

function unquoteGoModToken(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith("\"") && trimmed.endsWith("\"")) ||
    (trimmed.startsWith("`") && trimmed.endsWith("`"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function parseGoModContent(content: string): {
  readonly modulePath: string | null;
  readonly goVersion: string | null;
} {
  let modulePath: string | null = null;
  let goVersion: string | null = null;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = stripGoLineComment(rawLine);
    if (line.length === 0) continue;

    if (modulePath === null && line.startsWith("module ")) {
      const rest = line.slice("module ".length).trim();
      const firstToken = rest.split(/\s+/)[0] ?? "";
      const parsed = unquoteGoModToken(firstToken);
      if (parsed.length > 0) {
        modulePath = parsed;
      }
      continue;
    }

    if (goVersion === null && line.startsWith("go ")) {
      const rest = line.slice("go ".length).trim();
      const versionToken = rest.split(/\s+/)[0] ?? "";
      if (/^\d+\.\d+(?:\.\d+)?$/.test(versionToken)) {
        goVersion = versionToken;
      }
    }
  }

  return { modulePath, goVersion };
}

function deriveDisplayName(modulePath: string, rootPath: ProjectRootPath): string {
  const segments = modulePath.split("/").filter((seg) => seg.length > 0);
  const tail = segments[segments.length - 1];
  if (tail !== undefined && tail.length > 0) return tail;
  if (rootPath !== ".") {
    const rootParts = rootPath.split("/");
    return rootParts[rootParts.length - 1] ?? "go-module";
  }
  return "go-module";
}

export function inspectGoProjectConfig(
  boundary: WorkspaceBoundary,
  rootPath: ProjectRootPath,
): Result<GoProjectConfigInfo, LanguagePortError> {
  const manifestRelRes = joinProjectRelativePath(rootPath, "go.mod");
  if (!manifestRelRes.ok) {
    return err(
      makeGoError("INVALID_INPUT", `Invalid Go project root '${rootPath}'.`, "INVALID_WORKSPACE_PATH"),
    );
  }
  const manifestRel = manifestRelRes.value;
  const resolved = boundary.resolveInside(path.join(boundary.canonicalRoot, manifestRel));
  if (!resolved.ok) {
    return err(
      makeGoError(
        "SESSION_OPEN_FAILED",
        resolved.error.message,
        resolved.error.code,
      ),
    );
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved.value.absolutePath);
  } catch {
    return err(
      makeGoError("SESSION_OPEN_FAILED", `Go manifest '${manifestRel}' does not exist.`),
    );
  }
  if (!stat.isFile() || stat.size > MAX_GO_MOD_BYTES) {
    return err(
      makeGoError("SESSION_OPEN_FAILED", `Go manifest '${manifestRel}' is unreadable or exceeds size limit.`),
    );
  }

  let rawText: string;
  try {
    rawText = fs.readFileSync(resolved.value.absolutePath, "utf8");
  } catch (readError: unknown) {
    const detail = readError instanceof Error ? readError.message : String(readError);
    return err(makeGoError("SESSION_OPEN_FAILED", `Failed to read '${manifestRel}': ${detail}`));
  }

  const parsed = parseGoModContent(rawText);
  if (parsed.modulePath === null) {
    return err(
      makeGoError("SESSION_OPEN_FAILED", `Go manifest '${manifestRel}' is missing a valid 'module' directive.`),
    );
  }

  return ok({
    rootPath,
    manifestPath: manifestRel,
    modulePath: parsed.modulePath,
    goVersion: parsed.goVersion,
    displayName: deriveDisplayName(parsed.modulePath, rootPath),
  });
}
