import type {
  ProbeToolchainInput,
  ProjectUnitDescriptor,
  RuntimeToolchainAvailability,
  VerificationProviderPort,
} from "../../contracts/public.js";
import { PYTHON_LANGUAGE_ID } from "../runtime/pythonConfigParser.js";
import { resolvePythonTestCommand } from "./pythonTestRunner.js";
import {
  DEFAULT_PYTHON_PROCESS_RUNNER,
  discoverVenvInfo,
  probePythonTestRunnerTool,
  probePythonTypeCheckerTool,
  resolveEffectivePythonProjectRoot,
} from "./pythonToolchainProbe.js";
import type { PythonProcessRunner } from "./pythonToolchainProbe.js";
import { collectPythonTypeDiagnostics } from "./pythonTypeChecker.js";

export interface PythonVerificationSupportOptions {
  readonly processRunner?: PythonProcessRunner;
  readonly platform?: NodeJS.Platform;
}

async function probePythonToolchain(
  input: ProbeToolchainInput,
  runner: PythonProcessRunner,
  platform: NodeJS.Platform,
): Promise<RuntimeToolchainAvailability> {
  const effectiveRoot = resolveEffectivePythonProjectRoot(
    input.projectRootAbs,
    input.projectUnit.rootPath,
  );
  const venvInfo = discoverVenvInfo(
    [effectiveRoot, input.projectRootAbs, ...(input.readonlyLookupRoots ?? [])],
    platform,
  );
  const venvDirs = venvInfo !== null ? [venvInfo.venvDir] : [];

  const [typeChecker, testRunner] = await Promise.all([
    probePythonTypeCheckerTool(runner, effectiveRoot, venvDirs, platform),
    probePythonTestRunnerTool(runner, effectiveRoot, venvDirs, platform),
  ]);

  return {
    typecheck:
      typeChecker !== null
        ? {
            available: true,
            toolName: typeChecker.toolName,
            version: typeChecker.version,
            detail: `${typeChecker.display} is available for Python L2 type checking.`,
          }
        : {
            available: false,
            toolName: null,
            version: null,
            detail: "Neither 'pyright' nor 'mypy' is installed in .venv or PATH.",
          },
    projectTests:
      testRunner !== null
        ? {
            available: true,
            toolName: testRunner.toolName,
            version: testRunner.version,
            detail: `${testRunner.display} is available for authorized Python test execution.`,
          }
        : {
            available: false,
            toolName: null,
            version: null,
            detail: "Neither 'pytest' nor a usable Python interpreter for unittest was found.",
          },
  };
}

function describePythonLockBehaviorRequirement(projectUnit: ProjectUnitDescriptor): string {
  return `Mode 'lock_behavior' for Python project '${projectUnit.projectId}' requires an executable pytest or python -m unittest runner and explicit execution authorization.`;
}

export function createPythonVerificationSupport(
  options?: PythonVerificationSupportOptions,
): VerificationProviderPort {
  const runner = options?.processRunner ?? DEFAULT_PYTHON_PROCESS_RUNNER;
  const platform = options?.platform ?? process.platform;
  const runnerOpts = { processRunner: runner, platform };

  return {
    languageId: PYTHON_LANGUAGE_ID,
    typecheckTier: "tier1_exec",
    projectTestsTier: "tier1_exec",
    probeToolchain: (input) => probePythonToolchain(input, runner, platform),
    collectTypeDiagnostics: (input) => collectPythonTypeDiagnostics(input, runnerOpts),
    resolveTestCommand: (input) => resolvePythonTestCommand(input, runnerOpts),
    describeLockBehaviorTestRequirement: (projectUnit) =>
      describePythonLockBehaviorRequirement(projectUnit),
  };
}
