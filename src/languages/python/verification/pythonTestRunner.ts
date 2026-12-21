import fs from "node:fs";
import path from "node:path";
import { resolveProjectRoot } from "../../../platform/fs/projectRootResolver.js";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type {
  DependencyLookupSource,
  LanguagePortError,
  ProjectTestCommandResolution,
  ResolveTestCommandInput,
  ResolveWorktreeDependencyInput,
  WorktreeDependencyCapabilities,
  WorktreeDependencyContextSummary,
  WorktreeDependencyProviderPort,
} from "../../contracts/public.js";
import { PYTHON_LANGUAGE_ID, inspectPythonProjectConfig } from "../runtime/pythonConfigParser.js";
import {
  DEFAULT_PYTHON_PROCESS_RUNNER,
  READONLY_VENV_ENV_KEY,
  discoverVenvInfo,
  probePythonTestRunnerTool,
} from "./pythonToolchainProbe.js";
import type { PythonProcessRunner } from "./pythonToolchainProbe.js";

export interface PythonTestRunnerOptions {
  readonly processRunner?: PythonProcessRunner;
  readonly platform?: NodeJS.Platform;
}

const READONLY_VENV_LIMITATION =
  "Main repository Python virtual environment is mounted read-only via PYTHONPATH with PYTHONDONTWRITEBYTECODE=1; temporary worktrees never modify main .venv.";

function buildWorktreeSourcePythonPath(
  workspaceRootAbs: string,
  projectRootAbs: string,
  sourceRoots: readonly string[],
): string | null {
  const boundaryRes = createWorkspaceBoundary(workspaceRootAbs);
  if (!boundaryRes.ok) return null;
  const entries: string[] = [];
  for (const rel of sourceRoots) {
    const abs = rel === "." ? projectRootAbs : path.resolve(boundaryRes.value.canonicalRoot, rel);
    const inside = boundaryRes.value.resolveInside(abs);
    if (inside.ok) {
      entries.push(inside.value.absolutePath);
    }
  }
  const deduped = [...new Set(entries)];
  return deduped.length > 0 ? deduped.join(path.delimiter) : null;
}

function hasSubdirectory(parentDir: string, childName: string): boolean {
  try {
    return fs.statSync(path.join(parentDir, childName)).isDirectory();
  } catch {
    return false;
  }
}

function buildPythonTestSpec(
  tool: { readonly toolName: string; readonly command: string; readonly baseArgs: readonly string[]; readonly display: string },
  projectRootAbs: string,
  envOverrides: Readonly<Record<string, string>>,
): ProjectTestCommandResolution {
  if (tool.toolName === "pytest") {
    return {
      kind: "command",
      spec: {
        command: tool.command,
        args: [...tool.baseArgs, "-p", "no:cacheprovider"],
        display: `${tool.display} -p no:cacheprovider`,
        cwdAbs: projectRootAbs,
        runnerLabel: tool.display,
        envOverrides,
        extraAllowedEnvKeys: ["PYTHONPATH", "VIRTUAL_ENV"],
      },
    };
  }
  const hasTestsDir = hasSubdirectory(projectRootAbs, "tests");
  return {
    kind: "command",
    spec: {
      command: tool.command,
      args: hasTestsDir ? [...tool.baseArgs, "discover", "-s", "tests"] : [...tool.baseArgs, "discover"],
      display: hasTestsDir ? "python -m unittest discover -s tests" : "python -m unittest discover",
      cwdAbs: projectRootAbs,
      runnerLabel: "python -m unittest",
      envOverrides,
      extraAllowedEnvKeys: ["PYTHONPATH", "VIRTUAL_ENV"],
    },
  };
}

export async function resolvePythonTestCommand(
  input: ResolveTestCommandInput,
  options?: PythonTestRunnerOptions,
): Promise<ProjectTestCommandResolution> {
  const runner = options?.processRunner ?? DEFAULT_PYTHON_PROCESS_RUNNER;
  const platform = options?.platform ?? process.platform;
  const boundaryRes = createWorkspaceBoundary(input.workspaceRootAbs);
  if (!boundaryRes.ok) {
    return {
      kind: "inconclusive",
      reasonCode: "INVALID_PROJECT_MANIFEST",
      message: `Workspace boundary validation failed [${boundaryRes.error.code}]: ${boundaryRes.error.message}`,
    };
  }
  const projectRootRes = resolveProjectRoot(boundaryRes.value.canonicalRoot, input.projectUnit.rootPath);
  if (!projectRootRes.ok) {
    return {
      kind: "inconclusive",
      reasonCode: "INVALID_PROJECT_MANIFEST",
      message: `Project root boundary validation failed [${projectRootRes.error.code}]: ${projectRootRes.error.message}`,
    };
  }
  const projectRootAbs = projectRootRes.value;
  const venvInfo = discoverVenvInfo(
    [projectRootAbs, boundaryRes.value.canonicalRoot, ...(input.readonlyLookupRoots ?? [])],
    platform,
  );
  const tool = await probePythonTestRunnerTool(
    runner,
    projectRootAbs,
    venvInfo !== null ? [venvInfo.venvDir] : [],
    platform,
  );
  if (tool === null) {
    return {
      kind: "skipped",
      reasonCode: "TOOL_NOT_AVAILABLE",
      message: "No Python test runner (pytest or python -m unittest) was found in .venv or PATH.",
    };
  }

  const configRes = inspectPythonProjectConfig(boundaryRes.value, input.projectUnit.rootPath);
  const sourceRoots = configRes.ok ? configRes.value.sourceRoots : input.projectUnit.sourceRoots;
  const worktreePythonPath = buildWorktreeSourcePythonPath(
    boundaryRes.value.canonicalRoot,
    projectRootAbs,
    sourceRoots,
  );
  const envOverrides: Record<string, string> = {
    PYTHONDONTWRITEBYTECODE: "1",
    ...(worktreePythonPath !== null ? { PYTHONPATH: worktreePythonPath } : {}),
  };
  return buildPythonTestSpec(tool, projectRootAbs, envOverrides);
}

function buildPythonDependencyCapabilities(params: {
  readonly strategy: ResolveWorktreeDependencyInput["strategy"];
  readonly hasVenv: boolean;
  readonly hasSitePackages: boolean;
}): WorktreeDependencyCapabilities {
  if (params.strategy === "none") {
    return {
      staticResolution: {
        status: "unavailable",
        detail: "Strategy 'none' exposes no external Python virtual environment to the worktree.",
      },
      runtimeResolution: {
        status: "unavailable",
        detail: "Strategy 'none' exposes no external Python site-packages to the worktree.",
      },
      isolatedRecovery: {
        status: "unavailable",
        detail: "Automatic isolated Python virtualenv installation is not supported; pre-create a local .venv instead.",
      },
    };
  }
  if (!params.hasVenv) {
    return {
      staticResolution: {
        status: "unavailable",
        detail: "No readable .venv/venv directory was found in the project or repository root.",
      },
      runtimeResolution: {
        status: "unavailable",
        detail: "No local Python site-packages directory is available for readonly PYTHONPATH fallback.",
      },
      isolatedRecovery: {
        status: "unavailable",
        detail: "Automatic isolated Python dependency installation is not supported.",
      },
    };
  }
  return {
    staticResolution: {
      status: "available",
      detail: "Main repository .venv is exposed read-only for static Python tooling (pyright/mypy).",
    },
    runtimeResolution: {
      status: params.hasSitePackages ? "partial" : "unavailable",
      detail: params.hasSitePackages
        ? "Main .venv site-packages are appended read-only via PYTHONPATH with PYTHONDONTWRITEBYTECODE=1; editable/C-extension layouts may still vary."
        : "Virtual environment located, but no readable site-packages directory was found.",
    },
    isolatedRecovery: {
      status: "unavailable",
      detail: "Isolated Python dependency re-installation inside the worktree is not supported; readonly .venv mounting is used instead.",
    },
  };
}

function buildEmptyPythonDependencySummary(
  strategy: ResolveWorktreeDependencyInput["strategy"],
  limitations: readonly string[],
): WorktreeDependencyContextSummary {
  return {
    strategy,
    readonlyLookupRoots: [],
    envOverrides: { PYTHONDONTWRITEBYTECODE: "1" },
    capabilities: buildPythonDependencyCapabilities({
      strategy,
      hasVenv: false,
      hasSitePackages: false,
    }),
    lookupSources: [],
    limitations,
  };
}

async function resolvePythonDependencyContext(
  input: ResolveWorktreeDependencyInput,
  platform: NodeJS.Platform,
): Promise<Result<WorktreeDependencyContextSummary, LanguagePortError>> {
  if (input.strategy === "none") {
    return ok(
      buildEmptyPythonDependencySummary("none", [
        "Strategy 'none' does not mount main repository Python virtual environments into the worktree.",
      ]),
    );
  }

  const boundaryRes = createWorkspaceBoundary(input.canonicalRepoRootAbs);
  if (!boundaryRes.ok) {
    return err({
      code: "DEPENDENCY_RESOLUTION_FAILED",
      languageId: PYTHON_LANGUAGE_ID,
      message: boundaryRes.error.message,
    });
  }
  const projectRootRes = resolveProjectRoot(
    boundaryRes.value.canonicalRoot,
    input.projectUnit.rootPath,
  );
  if (!projectRootRes.ok) {
    return err({
      code: "DEPENDENCY_RESOLUTION_FAILED",
      languageId: PYTHON_LANGUAGE_ID,
      message: projectRootRes.error.message,
    });
  }

  const venvInfo = discoverVenvInfo(
    [projectRootRes.value, boundaryRes.value.canonicalRoot],
    platform,
  );
  if (venvInfo === null) {
    return ok(buildEmptyPythonDependencySummary(input.strategy, []));
  }

  const hasSitePackages = venvInfo.sitePackagesDirs.length > 0;
  const envOverrides: Record<string, string> = {
    PYTHONDONTWRITEBYTECODE: "1",
    [READONLY_VENV_ENV_KEY]: venvInfo.venvDir,
    ...(hasSitePackages ? { PYTHONPATH: venvInfo.sitePackagesDirs.join(path.delimiter) } : {}),
  };
  const lookupSources: readonly DependencyLookupSource[] = [
    { kind: "python_venv", label: path.basename(venvInfo.venvDir), readOnly: true },
  ];
  return ok({
    strategy: input.strategy,
    readonlyLookupRoots: [venvInfo.venvDir],
    envOverrides,
    capabilities: buildPythonDependencyCapabilities({
      strategy: input.strategy,
      hasVenv: true,
      hasSitePackages,
    }),
    lookupSources,
    limitations: [READONLY_VENV_LIMITATION],
  });
}

export function createPythonWorktreeDependencyProvider(
  platform: NodeJS.Platform = process.platform,
): WorktreeDependencyProviderPort {
  return {
    languageId: PYTHON_LANGUAGE_ID,
    executionTier: "tier0_static",
    resolveDependencyContext: (input) => resolvePythonDependencyContext(input, platform),
  };
}
