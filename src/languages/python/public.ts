import { createTreeSitterRuntime } from "../../platform/treesitter/index.js";
import type { TreeSitterRuntime } from "../../platform/treesitter/index.js";
import type {
  LanguageAdapter,
  LanguageCapabilityMatrix,
} from "../contracts/public.js";
import { createPythonStaticAnalysisProvider } from "./analysis/pythonAnalysisSession.js";
import { createPythonProjectDetector } from "./detector/pythonProjectDetector.js";
import { createPythonPatchSupport } from "./patchSupport/pythonPatchSupport.js";
import { PYTHON_LANGUAGE_ID } from "./runtime/pythonConfigParser.js";
import { createPythonNativeTransformProvider } from "./transforms/pythonNativeTransformProvider.js";
import {
  PYTHON_PUBLIC_API_LIMITATION,
  capturePythonPublicApiSnapshot,
} from "./verification/pythonPublicApi.js";
import { createPythonRuffCheckProvider } from "./verification/pythonRuffCheck.js";
import type { PythonRuffCheckOptions } from "./verification/pythonRuffCheck.js";
import { createPythonTachCheckProvider } from "./verification/pythonTachCheck.js";
import type { PythonTachCheckOptions } from "./verification/pythonTachCheck.js";
import { createPythonWorktreeDependencyProvider } from "./verification/pythonTestRunner.js";
import type { PythonProcessRunner } from "./verification/pythonToolchainProbe.js";
import { createPythonVerificationSupport } from "./verification/pythonVerificationSupport.js";
import type { PythonVerificationSupportOptions } from "./verification/pythonVerificationSupport.js";

export const PYTHON_CAPABILITY_MATRIX: LanguageCapabilityMatrix = {
  languageId: PYTHON_LANGUAGE_ID,
  displayName: "Python",
  graphGranularity: "file",
  typecheckSource: "external_toolchain",
  capabilities: {
    dependency_graph: {
      id: "dependency_graph",
      status: "supported",
      executionTier: "tier0_static",
    },
    symbols_and_references: {
      id: "symbols_and_references",
      status: "partial",
      executionTier: "tier0_static",
      notes: "L1 AST-level symbols and import-scoped references without Python runtime execution.",
    },
    refactor_slice: {
      id: "refactor_slice",
      status: "supported",
      executionTier: "tier0_static",
    },
    verified_patch: {
      id: "verified_patch",
      status: "supported",
      executionTier: "tier0_static",
    },
    native_move_symbol: {
      id: "native_move_symbol",
      status: "partial",
      executionTier: "tier0_static",
      notes:
        "Tier 0 conservative static AST move for standalone top-level Python functions within the same project (relative/absolute imports, aliases, package re-exports, static __all__, comments/indentation preservation, and post-write syntax+indentation checks); mutable module state, private dependencies, decorators, circular imports, wildcard imports, dynamic attributes/reflection, non-top-level functions, and unprovable consumers fail closed (fallback: verified_patch).",
    },
    native_rename_symbol: {
      id: "native_rename_symbol",
      status: "partial",
      executionTier: "tier0_static",
      notes:
        "Tier 0 conservative static AST rename for top-level Python symbols (relative/absolute imports, aliases, __init__.py re-exports, static __all__, and lexical shadowing protection); wildcard imports, dynamic attributes/reflection, decorators, and unresolved/non-top-level consumers fail closed.",
    },
    gate_typecheck: {
      id: "gate_typecheck",
      status: "requires_toolchain",
      executionTier: "tier1_exec",
      requiredTools: ["pyright", "mypy"],
    },
    gate_public_api: {
      id: "gate_public_api",
      status: "supported",
      executionTier: "tier0_static",
      notes: PYTHON_PUBLIC_API_LIMITATION,
    },
    gate_architecture_fitness: {
      id: "gate_architecture_fitness",
      status: "supported",
      executionTier: "tier0_static",
    },
    gate_project_tests: {
      id: "gate_project_tests",
      status: "requires_toolchain",
      executionTier: "tier1_exec",
      requiredTools: ["pytest", "python"],
    },
    gate_external_checks: {
      id: "gate_external_checks",
      status: "requires_toolchain",
      executionTier: "tier1_exec",
      requiredTools: ["ruff", "opengrep"],
      notes: "Optional Tier 1 external lint and security checks via external toolchain.",
    },
    dead_code_analysis: {
      id: "dead_code_analysis",
      status: "unsupported",
      executionTier: "tier1_exec",
      notes: "No Tier 1 dead-code provider is currently registered for Python.",
    },
  },
};

export interface PythonLanguageAdapterOptions {
  readonly treeSitterRuntime?: TreeSitterRuntime;
  readonly verification?: PythonVerificationSupportOptions;
  readonly ruff?: PythonRuffCheckOptions;
  readonly tach?: PythonTachCheckOptions;
}

export function createPythonLanguageAdapter(
  options?: PythonLanguageAdapterOptions,
): LanguageAdapter {
  const ownsRuntime = options?.treeSitterRuntime === undefined;
  const runtime = options?.treeSitterRuntime ?? createTreeSitterRuntime();
  let disposed = false;
  return {
    languageId: PYTHON_LANGUAGE_ID,
    capabilities: PYTHON_CAPABILITY_MATRIX,
    detector: createPythonProjectDetector(),
    analysis: createPythonStaticAnalysisProvider(runtime, {
      capturePublicApi: capturePythonPublicApiSnapshot,
    }),
    syntaxAndPatch: createPythonPatchSupport(runtime),
    verification: createPythonVerificationSupport(options?.verification),
    worktreeDependency: createPythonWorktreeDependencyProvider(options?.verification?.platform),
    nativeTransform: createPythonNativeTransformProvider(runtime),
    tier1Extensions: {
      externalChecks: [
        createPythonRuffCheckProvider(options?.ruff),
        createPythonTachCheckProvider(options?.tach),
      ],
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      if (ownsRuntime) {
        runtime.dispose();
      }
    },
  };
}

export {
  PYTHON_LANGUAGE_ID,
  PYTHON_PUBLIC_API_LIMITATION,
  createPythonNativeTransformProvider,
  createPythonPatchSupport,
  createPythonProjectDetector,
  createPythonRuffCheckProvider,
  createPythonStaticAnalysisProvider,
  createPythonTachCheckProvider,
  createPythonVerificationSupport,
  createPythonWorktreeDependencyProvider,
};
export type {
  PythonProcessRunner,
  PythonRuffCheckOptions,
  PythonTachCheckOptions,
  PythonVerificationSupportOptions,
};
