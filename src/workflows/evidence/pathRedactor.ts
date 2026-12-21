import type { PathSanitizationContext } from "./types.js";

const WINDOWS_ABS_PATH_REGEX = /[a-zA-Z]:[\\/][^\s"'`<>()[\]{};,]*/g;
const UNC_PATH_REGEX = /\\\\[^\s"'`<>()[\]{};,]+\\[^\s"'`<>()[\]{};,]*/g;
const POSIX_ABS_PATH_REGEX =
  /(^|[\s"'`(=:])(\/(?:Users|home|tmp|var|private|etc|opt|srv|root|mnt)\/[^\s"'`<>()[\]{};,]*)/g;

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeRootPathVariants(rawRoot: string): readonly string[] {
  const trimmed = rawRoot.trim().replace(/[\\/]+$/, "");
  if (trimmed.length === 0) {
    return [];
  }
  const posix = trimmed.replace(/\\/g, "/");
  const win = trimmed.replace(/\//g, "\\");
  return posix === win ? [posix] : [win, posix];
}

function replacePathRoot(text: string, rawRoot: string, placeholder: string): string {
  const variants = normalizeRootPathVariants(rawRoot);
  let output = text;
  for (const variant of variants) {
    const pattern = new RegExp(escapeRegexLiteral(variant), "gi");
    output = output.replace(pattern, placeholder);
  }
  return output;
}

export function sanitizeTextForEvidence(
  text: string,
  context?: PathSanitizationContext,
): string {
  let result = text;
  // Replace the more specific worktree path before workspaceRoot to prevent partial matches.
  if (context?.worktreePath !== undefined) {
    result = replacePathRoot(result, context.worktreePath, "<worktree>");
  }
  if (context?.workspaceRoot !== undefined) {
    result = replacePathRoot(result, context.workspaceRoot, "<workspace>");
  }
  if (context?.redactedValues !== undefined) {
    const sortedSecrets = [...context.redactedValues]
      .filter((value) => value.length > 0)
      .sort((left, right) => right.length - left.length);
    for (const secret of sortedSecrets) {
      result = result.split(secret).join("<redacted-env-value>");
    }
  }
  result = result.replace(UNC_PATH_REGEX, "<redacted-path>");
  result = result.replace(WINDOWS_ABS_PATH_REGEX, "<redacted-path>");
  result = result.replace(POSIX_ABS_PATH_REGEX, "$1<redacted-path>");
  return result;
}
