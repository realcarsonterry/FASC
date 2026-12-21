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
import { createTsDeadCodeProvider } from "./verification/tsDeadCodeProvider.js";
import type { TsDeadCodeProviderOptions } from "./verification/tsDeadCodeProvider.js";
import { createTsDepcruiseCheckProvider } from "./verification/tsDepcruiseCheck.js";
import type { TsDepcruiseCheckOptions } from "./verification/tsDepcruiseCheck.js";
import { createTsExternalLintCheckProvider } from "./verification/tsExternalLintCheck.js";
import type {
  TsExternalLintCheckOptions,
  TsExternalProcessRunner,
} from "./verification/tsExternalLintCheck.js";
import type { TsLocalCompilerProcessRunner } from "./verification/tsLocalCompiler.js";
import { createTypeScriptVerificationSupport } from "./verification/tsVerificationSupport.js";
import type {
  NpmCommandSpec,
  TypeScriptVerificationSupportOptions,
} from "./verification/tsVerificationSupport.js";
import { createTypeScriptWorktreeDependencyProvider } from "./verification/tsWorktreeDependency.js";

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
    gate_external_checks: {
      id: "gate_external_checks",
      status: "requires_toolchain",
      executionTier: "tier1_exec",
      requiredTools: ["oxlint", "opengrep", "depcruise"],
      notes: "Optional Tier 1 external lint, security, and architecture-rule checks; executable configs require explicit authorization.",
    },
    dead_code_analysis: {
      id: "dead_code_analysis",
      status: "requires_toolchain",
      executionTier: "tier1_exec",
      requiredTools: ["knip"],
      notes: "Optional Tier 1 dead-code and unused-export analysis via external toolchain.",
    },
  },
};

export interface TypeScriptLanguageAdapterOptions {
  readonly verification?: TypeScriptVerificationSupportOptions;
  readonly externalLint?: TsExternalLintCheckOptions;
  readonly depcruise?: TsDepcruiseCheckOptions;
  readonly deadCode?: TsDeadCodeProviderOptions;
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
    worktreeDependency: createTypeScriptWorktreeDependencyProvider(),
    nativeTransform: createTypeScriptNativeTransformProvider(),
    tier1Extensions: {
      externalChecks: [
        createTsExternalLintCheckProvider(options?.externalLint),
        createTsDepcruiseCheckProvider(options?.depcruise),
      ],
      deadCode: createTsDeadCodeProvider(options?.deadCode),
    },
    dispose(): void {
      // Sessions created by openSession() own and dispose their individual ts-morph Projects.
    },
  };
}

export {
  TYPESCRIPT_LANGUAGE_ID,
  createTsDeadCodeProvider,
  createTsDepcruiseCheckProvider,
  createTsExternalLintCheckProvider,
  createTypeScriptNativeTransformProvider,
  createTypeScriptPatchSupport,
  createTypeScriptProjectDetector,
  createTypeScriptStaticAnalysisProvider,
  createTypeScriptVerificationSupport,
  createTypeScriptWorktreeDependencyProvider,
};
export type {
  NpmCommandSpec,
  TsDeadCodeProviderOptions,
  TsDepcruiseCheckOptions,
  TsExternalLintCheckOptions,
  TsExternalProcessRunner,
  TsLocalCompilerProcessRunner,
  TypeScriptVerificationSupportOptions,
};
