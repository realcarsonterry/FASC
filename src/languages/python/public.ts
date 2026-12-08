import { createTreeSitterRuntime } from "../../platform/treesitter/index.js";
import type { TreeSitterRuntime } from "../../platform/treesitter/index.js";
import type {
  LanguageAdapter,
  LanguageCapabilityMatrix,
} from "../contracts/public.js";
import { createPythonStaticAnalysisProvider } from "./analysis/pythonAnalysisSession.js";
import { createPythonProjectDetector } from "./detector/pythonProjectDetector.js";
import { PYTHON_LANGUAGE_ID } from "./runtime/pythonConfigParser.js";
import {
  createPythonPhase4PatchSupport,
  createPythonPhase4VerificationSupport,
} from "./runtime/pythonPhase4StubPorts.js";

export const PYTHON_CAPABILITY_MATRIX: LanguageCapabilityMatrix = {
  languageId: PYTHON_LANGUAGE_ID,
  displayName: "Python",
  graphGranularity: "file",
  typecheckSource: "none",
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
      status: "unsupported",
      executionTier: "tier0_static",
      notes: "Python write-time syntax validation is scheduled for P5/M19B.",
    },
    native_move_symbol: {
      id: "native_move_symbol",
      status: "unsupported",
      executionTier: "tier0_static",
    },
    native_rename_symbol: {
      id: "native_rename_symbol",
      status: "unsupported",
      executionTier: "tier0_static",
    },
    gate_typecheck: {
      id: "gate_typecheck",
      status: "unsupported",
      executionTier: "tier1_exec",
      notes: "External Pyright/Mypy typecheck integration is scheduled for P5/M19B.",
    },
    gate_public_api: {
      id: "gate_public_api",
      status: "unsupported",
      executionTier: "tier0_static",
      notes: "Python public API snapshot comparison is scheduled for P5/M19B.",
    },
    gate_architecture_fitness: {
      id: "gate_architecture_fitness",
      status: "supported",
      executionTier: "tier0_static",
    },
    gate_project_tests: {
      id: "gate_project_tests",
      status: "unsupported",
      executionTier: "tier1_exec",
      notes: "External Pytest/Unittest execution is scheduled for P5/M19B.",
    },
  },
};

export interface PythonLanguageAdapterOptions {
  readonly treeSitterRuntime?: TreeSitterRuntime;
}

export function createPythonLanguageAdapter(
  options?: PythonLanguageAdapterOptions,
): LanguageAdapter {
  const runtime = options?.treeSitterRuntime ?? createTreeSitterRuntime();
  return {
    languageId: PYTHON_LANGUAGE_ID,
    capabilities: PYTHON_CAPABILITY_MATRIX,
    detector: createPythonProjectDetector(),
    analysis: createPythonStaticAnalysisProvider(runtime),
    syntaxAndPatch: createPythonPhase4PatchSupport(),
    verification: createPythonPhase4VerificationSupport(),
    worktreeDependency: null,
    nativeTransform: null,
  };
}

export {
  PYTHON_LANGUAGE_ID,
  createPythonProjectDetector,
  createPythonStaticAnalysisProvider,
};
