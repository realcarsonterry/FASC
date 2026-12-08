import type {
  LanguageAdapter,
  LanguageCapabilityMatrix,
} from "../contracts/public.js";
import { createTypeScriptStaticAnalysisProvider } from "./analysis/tsAnalysisSession.js";
import {
  TYPESCRIPT_LANGUAGE_ID,
  createTypeScriptProjectDetector,
} from "./detector/tsProjectDetector.js";
import { createTypeScriptPatchSupport } from "./patchSupport/tsPatchSupport.js";
import { createTypeScriptNativeTransformProvider } from "./transforms/tsNativeTransformProvider.js";
import { createTypeScriptVerificationSupport } from "./verification/tsVerificationSupport.js";
import type {
  NpmCommandSpec,
  TypeScriptVerificationSupportOptions,
} from "./verification/tsVerificationSupport.js";

export const TYPESCRIPT_CAPABILITY_MATRIX: LanguageCapabilityMatrix = {
  languageId: TYPESCRIPT_LANGUAGE_ID,
  displayName: "TypeScript",
  graphGranularity: "file",
  typecheckSource: "builtin_session",
  capabilities: {
    dependency_graph: {
      id: "dependency_graph",
      status: "supported",
      executionTier: "tier0_static",
    },
    symbols_and_references: {
      id: "symbols_and_references",
      status: "supported",
      executionTier: "tier0_static",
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
      status: "supported",
      executionTier: "tier0_static",
    },
    native_rename_symbol: {
      id: "native_rename_symbol",
      status: "supported",
      executionTier: "tier0_static",
    },
    gate_typecheck: {
      id: "gate_typecheck",
      status: "supported",
      executionTier: "tier0_static",
    },
    gate_public_api: {
      id: "gate_public_api",
      status: "supported",
      executionTier: "tier0_static",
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
      requiredTools: ["node", "npm"],
    },
  },
};

export interface TypeScriptLanguageAdapterOptions {
  readonly verification?: TypeScriptVerificationSupportOptions;
}

export function createTypeScriptLanguageAdapter(
  options?: TypeScriptLanguageAdapterOptions,
): LanguageAdapter {
  return {
    languageId: TYPESCRIPT_LANGUAGE_ID,
    capabilities: TYPESCRIPT_CAPABILITY_MATRIX,
    detector: createTypeScriptProjectDetector(),
    analysis: createTypeScriptStaticAnalysisProvider(),
    syntaxAndPatch: createTypeScriptPatchSupport(),
    verification: createTypeScriptVerificationSupport(options?.verification),
    worktreeDependency: null,
    nativeTransform: createTypeScriptNativeTransformProvider(),
  };
}

export {
  TYPESCRIPT_LANGUAGE_ID,
  createTypeScriptNativeTransformProvider,
  createTypeScriptPatchSupport,
  createTypeScriptProjectDetector,
  createTypeScriptStaticAnalysisProvider,
  createTypeScriptVerificationSupport,
};
export type { NpmCommandSpec, TypeScriptVerificationSupportOptions };
