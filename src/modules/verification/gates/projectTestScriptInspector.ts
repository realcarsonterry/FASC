import fs from "node:fs";
import path from "node:path";

const DEFAULT_NPM_TEST_PLACEHOLDER = /^echo\s+["']Error:\s*no test specified["']\s*&&\s*exit\s+1$/i;
const MAX_STORED_SCRIPT_CHARS = 512;

export interface NpmCommandSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly display: string;
}

export type PackageScriptInspection =
  | { readonly kind: "script"; readonly script: string }
  | {
      readonly kind: "skipped";
      readonly reasonCode: "NO_TEST_SCRIPT" | "DEFAULT_NPM_PLACEHOLDER";
      readonly message: string;
    }
  | {
      readonly kind: "invalid";
      readonly reasonCode: "INVALID_PACKAGE_JSON";
      readonly message: string;
    };

export function sanitizeWorkspaceOutput(
  text: string,
  canonicalRoot: string,
  maxChars: number,
): string {
  const posixRoot = canonicalRoot.split(path.sep).join("/");
  let sanitized = text.split(canonicalRoot).join("<workspace>");
  if (posixRoot !== canonicalRoot) {
    sanitized = sanitized.split(posixRoot).join("<workspace>");
  }
  const limit = Math.max(0, maxChars);
  if (sanitized.length <= limit) {
    return sanitized;
  }
  return `${sanitized.slice(0, limit)}\n...[truncated]`;
}

export function inspectPackageTestScript(
  canonicalRoot: string,
  resolvedPkgPath: string,
): PackageScriptInspection {
  if (!fs.existsSync(resolvedPkgPath)) {
    return {
      kind: "skipped",
      reasonCode: "NO_TEST_SCRIPT",
      message: "No package.json found in workspace; project test gate skipped.",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(resolvedPkgPath, "utf8"));
  } catch {
    return {
      kind: "invalid",
      reasonCode: "INVALID_PACKAGE_JSON",
      message: "Workspace package.json could not be read or contains invalid JSON.",
    };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      kind: "invalid",
      reasonCode: "INVALID_PACKAGE_JSON",
      message: "Workspace package.json root value must be a JSON object.",
    };
  }

  const scripts = (parsed as { scripts?: unknown }).scripts;
  if (typeof scripts !== "object" || scripts === null || Array.isArray(scripts)) {
    return {
      kind: "skipped",
      reasonCode: "NO_TEST_SCRIPT",
      message: "Workspace package.json defines no scripts.test entry.",
    };
  }

  const rawTest = (scripts as { test?: unknown }).test;
  if (typeof rawTest !== "string" || rawTest.trim().length === 0) {
    return {
      kind: "skipped",
      reasonCode: "NO_TEST_SCRIPT",
      message: "Workspace package.json scripts.test is missing or empty.",
    };
  }

  const trimmed = rawTest.trim();
  if (DEFAULT_NPM_TEST_PLACEHOLDER.test(trimmed)) {
    return {
      kind: "skipped",
      reasonCode: "DEFAULT_NPM_PLACEHOLDER",
      message: "Workspace package.json contains only the default npm placeholder test script.",
    };
  }

  return {
    kind: "script",
    script: sanitizeWorkspaceOutput(trimmed, canonicalRoot, MAX_STORED_SCRIPT_CHARS),
  };
}

export function resolveDefaultNpmCommand(
  platform: NodeJS.Platform = process.platform,
  execPath: string = process.execPath,
  env: NodeJS.ProcessEnv = process.env,
): NpmCommandSpec | null {
  const npmExecPath = env.npm_execpath;
  if (
    typeof npmExecPath === "string" &&
    npmExecPath.length > 0 &&
    path.basename(npmExecPath).toLowerCase() === "npm-cli.js" &&
    fs.existsSync(npmExecPath)
  ) {
    return { command: execPath, args: [npmExecPath, "run", "test"], display: "npm run test" };
  }

  const execDir = path.dirname(execPath);
  const bundledNpmCli =
    platform === "win32"
      ? path.join(execDir, "node_modules", "npm", "bin", "npm-cli.js")
      : path.resolve(execDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js");

  if (fs.existsSync(bundledNpmCli)) {
    return { command: execPath, args: [bundledNpmCli, "run", "test"], display: "npm run test" };
  }

  if (platform !== "win32") {
    return { command: "npm", args: ["run", "test"], display: "npm run test" };
  }
  return null;
}
