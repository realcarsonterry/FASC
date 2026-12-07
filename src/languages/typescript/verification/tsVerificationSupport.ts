import fs from "node:fs";
import path from "node:path";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { createLanguageId } from "../../../shared/languageId.js";
import type { LanguageId } from "../../../shared/languageId.js";
import { err } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type {
  LanguagePortError,
  ProjectTestCommandResolution,
  ProjectUnitDescriptor,
  ResolveTestCommandInput,
  RuntimeToolchainAvailability,
  UnifiedDiagnosticsSnapshot,
  VerificationProviderPort,
} from "../../contracts/public.js";

const DEFAULT_NPM_TEST_PLACEHOLDER = /^echo\s+["']Error:\s*no test specified["']\s*&&\s*exit\s+1$/i;
const MAX_STORED_SCRIPT_CHARS = 512;

export interface NpmCommandSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly display: string;
}

export interface TypeScriptVerificationSupportOptions {
  readonly resolveNpmCommand?: () => NpmCommandSpec | null;
}

function initLanguageId(): LanguageId {
  const parsed = createLanguageId("typescript");
  if (!parsed.ok) {
    throw new Error(parsed.error.message);
  }
  return parsed.value;
}

const TS_LANGUAGE_ID: LanguageId = initLanguageId();

function sanitizeRootText(text: string, roots: readonly string[], maxChars: number): string {
  let sanitized = text;
  for (const root of roots) {
    if (root.length === 0) {
      continue;
    }
    const posixRoot = root.split(path.sep).join("/");
    sanitized = sanitized.split(root).join("<workspace>");
    if (posixRoot !== root) {
      sanitized = sanitized.split(posixRoot).join("<workspace>");
    }
  }
  const limit = Math.max(0, maxChars);
  if (sanitized.length <= limit) {
    return sanitized;
  }
  return `${sanitized.slice(0, limit)}\n...[truncated]`;
}

type PackageScriptInspection =
  | { readonly kind: "script"; readonly script: string }
  | {
      readonly kind: "skipped";
      readonly reasonCode: "NO_TEST_RUNNER" | "DEFAULT_PLACEHOLDER";
      readonly message: string;
    }
  | {
      readonly kind: "inconclusive";
      readonly reasonCode: "INVALID_PROJECT_MANIFEST";
      readonly message: string;
    };

function inspectPackageTestScript(
  rootsToSanitize: readonly string[],
  resolvedPkgPath: string,
): PackageScriptInspection {
  if (!fs.existsSync(resolvedPkgPath)) {
    return {
      kind: "skipped",
      reasonCode: "NO_TEST_RUNNER",
      message: "No package.json found in project root; project test gate skipped.",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(resolvedPkgPath, "utf8"));
  } catch {
    return {
      kind: "inconclusive",
      reasonCode: "INVALID_PROJECT_MANIFEST",
      message: "Project package.json could not be read or contains invalid JSON.",
    };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      kind: "inconclusive",
      reasonCode: "INVALID_PROJECT_MANIFEST",
      message: "Project package.json root value must be a JSON object.",
    };
  }

  const scripts = (parsed as { scripts?: unknown }).scripts;
  if (typeof scripts !== "object" || scripts === null || Array.isArray(scripts)) {
    return {
      kind: "skipped",
      reasonCode: "NO_TEST_RUNNER",
      message: "Project package.json defines no scripts.test entry.",
    };
  }

  const rawTest = (scripts as { test?: unknown }).test;
  if (typeof rawTest !== "string" || rawTest.trim().length === 0) {
    return {
      kind: "skipped",
      reasonCode: "NO_TEST_RUNNER",
      message: "Project package.json scripts.test is missing or empty.",
    };
  }

  const trimmed = rawTest.trim();
  if (DEFAULT_NPM_TEST_PLACEHOLDER.test(trimmed)) {
    return {
      kind: "skipped",
      reasonCode: "DEFAULT_PLACEHOLDER",
      message: "Project package.json contains only the default npm placeholder test script.",
    };
  }

  return {
    kind: "script",
    script: sanitizeRootText(trimmed, rootsToSanitize, MAX_STORED_SCRIPT_CHARS),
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

async function resolveTypeScriptTestCommand(
  input: ResolveTestCommandInput,
  resolveNpmCommand: () => NpmCommandSpec | null,
): Promise<ProjectTestCommandResolution> {
  const boundaryResult = createWorkspaceBoundary(input.projectRootAbs);
  if (!boundaryResult.ok) {
    return {
      kind: "inconclusive",
      reasonCode: "INVALID_PROJECT_MANIFEST",
      message: `Project root boundary check failed [${boundaryResult.error.code}]: ${boundaryResult.error.message}`,
    };
  }

  const pkgResolved = boundaryResult.value.resolveInside("package.json");
  if (!pkgResolved.ok) {
    return {
      kind: "inconclusive",
      reasonCode: "INVALID_PROJECT_MANIFEST",
      message: `package.json boundary check failed [${pkgResolved.error.code}]: ${pkgResolved.error.message}`,
    };
  }

  const inspection = inspectPackageTestScript(
    [input.projectRootAbs, input.workspaceRootAbs],
    pkgResolved.value.absolutePath,
  );
  if (inspection.kind !== "script") {
    return inspection;
  }

  const npmSpec = resolveNpmCommand();
  if (npmSpec === null) {
    return {
      kind: "inconclusive",
      reasonCode: "TEST_RUNNER_UNAVAILABLE",
      message:
        "Could not locate npm-cli.js or a safe npm executable to run project tests without a shell.",
    };
  }

  return {
    kind: "command",
    spec: {
      command: npmSpec.command,
      args: npmSpec.args,
      display: npmSpec.display,
      cwdAbs: boundaryResult.value.canonicalRoot,
      runnerLabel: inspection.script,
    },
  };
}

async function probeTypeScriptToolchain(
  resolveNpmCommand: () => NpmCommandSpec | null,
): Promise<RuntimeToolchainAvailability> {
  const npmSpec = resolveNpmCommand();
  return {
    typecheck: {
      available: true,
      toolName: "typescript",
      version: null,
      detail: "TypeScript diagnostics are provided in-process via builtin analysis session.",
    },
    projectTests: {
      available: npmSpec !== null,
      toolName: npmSpec !== null ? "npm" : null,
      version: null,
      detail:
        npmSpec !== null
          ? "Safe non-shell npm test runner is available."
          : "No safe non-shell npm executable was located.",
    },
  };
}

async function collectTypeScriptDiagnosticsPlaceholder(): Promise<
  Result<UnifiedDiagnosticsSnapshot, LanguagePortError>
> {
  return err({
    code: "TOOLCHAIN_UNAVAILABLE",
    languageId: TS_LANGUAGE_ID,
    message:
      "TypeScript diagnostics are collected through builtin_session rather than external toolchain execution.",
  });
}

function describeTypeScriptLockBehaviorRequirement(projectUnit: ProjectUnitDescriptor): string {
  const manifest = projectUnit.manifestPath ?? "package.json";
  return `Mode 'lock_behavior' requires an executable ${manifest}#scripts.test script; configure scripts.test before locking behavior.`;
}

export function createTypeScriptVerificationSupport(
  options?: TypeScriptVerificationSupportOptions,
): VerificationProviderPort {
  const resolveNpm = options?.resolveNpmCommand ?? (() => resolveDefaultNpmCommand());
  return {
    languageId: TS_LANGUAGE_ID,
    typecheckTier: "tier0_static",
    projectTestsTier: "tier1_exec",
    probeToolchain: () => probeTypeScriptToolchain(resolveNpm),
    collectTypeDiagnostics: () => collectTypeScriptDiagnosticsPlaceholder(),
    resolveTestCommand: (input) => resolveTypeScriptTestCommand(input, resolveNpm),
    describeLockBehaviorTestRequirement: (projectUnit) =>
      describeTypeScriptLockBehaviorRequirement(projectUnit),
  };
}
