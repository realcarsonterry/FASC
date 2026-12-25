import fs from "node:fs";
import { fileURLToPath } from "node:url";

const DEFAULT_PACKAGE_JSON_PATH = fileURLToPath(new URL("../../package.json", import.meta.url));

/**
 * Reads the single product version source of truth from `package.json`.
 *
 * Resolves relative to this module's URL (works identically from `src/composition/` and
 * `dist/composition/` regardless of `process.cwd()`). Fails closed if the manifest is missing
 * or does not declare a non-empty `version` string.
 */
export function readProductVersion(packageJsonPath: string = DEFAULT_PACKAGE_JSON_PATH): string {
  let raw: string;
  try {
    raw = fs.readFileSync(packageJsonPath, "utf8");
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : "Unknown read error.";
    throw new Error(`Failed to read product version from package.json: ${detail}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : "Invalid JSON.";
    throw new Error(`Failed to parse package.json for product version: ${detail}`);
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Invalid package.json: expected a top-level JSON object.");
  }

  const version = (parsed as Record<string, unknown>)["version"];
  if (typeof version !== "string" || version.trim().length === 0) {
    throw new Error("Invalid package.json: missing non-empty string 'version' field.");
  }

  return version.trim();
}
