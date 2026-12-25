import type {
  LanguageAdapter,
  LanguageCapabilityMatrix,
} from "../contracts/public.js";
import { createJavaScriptStaticAnalysisProvider } from "./analysis/jsAnalysisSession.js";
import { createTypeScriptStaticAnalysisProvider } from "./analysis/tsAnalysisSession.js";
import { createJavaScriptProjectDetector } from "./detector/jsProjectDetector.js";
import {
  TYPESCRIPT_LANGUAGE_ID,
  createTypeScriptProjectDetector,
} from "./detector/tsProjectDetector.js";
import { createTypeScriptPatchSupport } from "./patchSupport/tsPatchSupport.js";
import { JAVASCRIPT_LANGUAGE_ID } from "./runtime/managedJsProject.js";
import { createTypeScriptNativeTransformProvider } from "./transforms/tsNativeTransformProvider.js";
import {
  createJavaScriptPatchSupport,
  createJavaScriptVerificationSupport,
} from "./verification/jsUnsupportedPorts.js";
import { createTsDeadCodeProvider } from "./verification/tsDeadCodeProvider.js";
import type { TsDeadCodeProviderOptions } from "./verification/tsDeadCodeProvider.js";
import { createTsDepcruiseCheckProvider } from "./verification/tsDepcruiseCheck.js";
import type { TsDepcruiseCheckOptions } from "./verification/tsDepcruiseCheck.js";
import {
  TS_LINT_TOOL_IDS,
  createTsExternalLintCheckProvider,
} from "./verification/tsExternalLintCheck.js";
import type {
  TsExternalLintCheckOptions,
  TsExternalProcessRunner,
  TsLintToolId,
  TsLintToolSelection,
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
      requiredTools: ["oxlint", "biome", "eslint", "opengrep", "depcruise"],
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

export const JAVASCRIPT_CAPABILITY_MATRIX: LanguageCapabilityMatrix = {
  languageId: JAVASCRIPT_LANGUAGE_ID,
  displayName: "JavaScript (Read-Only Graph)",
  graphGranularity: "file",
  typecheckSource: "none",
  capabilities: {
    dependency_graph: {
      id: "dependency_graph",
      status: "partial",
      executionTier: "tier0_static",
      notes:
        "Restricted Tier 0 read-only dependency graph for .js/.mjs/.cjs (ESM, literal CommonJS require, static dynamic import()); .jsx and dynamic specifiers are unsupported.",
    },
    symbols_and_references: {
      id: "symbols_and_references",
      status: "unsupported",
      executionTier: "tier0_static",
      notes: "JavaScript support is limited to read-only dependency graph analysis.",
    },
    refactor_slice: {
      id: "refactor_slice",
      status: "unsupported",
      executionTier: "tier0_static",
      notes: "JavaScript support is limited to read-only dependency graph analysis.",
    },
    verified_patch: {
      id: "verified_patch",
      status: "unsupported",
      executionTier: "tier0_static",
      notes: "Write/patch transactions are unsupported for restricted JavaScript projects.",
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
      executionTier: "tier0_static",
    },
    gate_public_api: {
      id: "gate_public_api",
      status: "unsupported",
      executionTier: "tier0_static",
    },
    gate_architecture_fitness: {
      id: "gate_architecture_fitness",
      status: "unsupported",
      executionTier: "tier0_static",
    },
    gate_project_tests: {
      id: "gate_project_tests",
      status: "unsupported",
      executionTier: "tier1_exec",
    },
    gate_external_checks: {
      id: "gate_external_checks",
      status: "unsupported",
      executionTier: "tier1_exec",
    },
    dead_code_analysis: {
      id: "dead_code_analysis",
      status: "unsupported",
      executionTier: "tier1_exec",
    },
  },
};

export function createJavaScriptLanguageAdapter(): LanguageAdapter {
  return {
    languageId: JAVASCRIPT_LANGUAGE_ID,
    capabilities: JAVASCRIPT_CAPABILITY_MATRIX,
    detector: createJavaScriptProjectDetector(),
    analysis: createJavaScriptStaticAnalysisProvider(),
    syntaxAndPatch: createJavaScriptPatchSupport(),
    verification: createJavaScriptVerificationSupport(),
    worktreeDependency: null,
    nativeTransform: null,
    dispose(): void {
      // Sessions own and dispose their individual JS source maps.
    },
  };
}

export {
  JAVASCRIPT_LANGUAGE_ID,
  TS_LINT_TOOL_IDS,
  TYPESCRIPT_LANGUAGE_ID,
  createJavaScriptProjectDetector,
  createJavaScriptStaticAnalysisProvider,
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
  TsLintToolId,
  TsLintToolSelection,
  TsLocalCompilerProcessRunner,
  TypeScriptVerificationSupportOptions,
};
