import { createTreeSitterRuntime } from "../../platform/treesitter/index.js";
import type { TreeSitterRuntime } from "../../platform/treesitter/index.js";
import type {
  LanguageAdapter,
  LanguageCapabilityMatrix,
} from "../contracts/public.js";
import { createGoStaticAnalysisProvider } from "./analysis/goAnalysisSession.js";
import { createGoProjectDetector } from "./detector/goProjectDetector.js";
import { createGoPatchSupport } from "./patchSupport/goPatchSupport.js";
import {
  GO_BUILD_SELECTION_RULE_VERSION,
  formatGoBuildSelectionFingerprint,
  normalizeGoBuildConditions,
  parseGoBuildHeader,
  selectGoBuildFiles,
  selectGoBuildFilesForInput,
} from "./runtime/buildConstraints.js";
import type {
  GoBuildConditions,
  GoBuildConditionsInput,
  GoBuildFileDecision,
  GoBuildSelection,
} from "./runtime/buildConstraints.js";
import { GO_LANGUAGE_ID } from "./runtime/goModParser.js";
import { createGoNativeTransformProvider } from "./transforms/goNativeTransformProvider.js";
import type { GoNativeTransformOptions } from "./transforms/goNativeTransformProvider.js";
import {
  GO_PUBLIC_API_LIMITATION,
  captureGoPublicApiSnapshot,
} from "./verification/goPublicApi.js";
import { createGoDeadCodeProvider } from "./verification/goDeadCodeProvider.js";
import type { GoDeadCodeProviderOptions } from "./verification/goDeadCodeProvider.js";
import { createGoLintCheckProvider } from "./verification/goLintCheck.js";
import type { GoLintCheckOptions } from "./verification/goLintCheck.js";
import type { GoProcessRunner } from "./verification/goToolchainProbe.js";
import {
  createGoVerificationSupport,
  createGoWorktreeDependencyProvider,
} from "./verification/goVerificationSupport.js";
import type { GoVerificationSupportOptions } from "./verification/goVerificationSupport.js";

export const GO_CAPABILITY_MATRIX: LanguageCapabilityMatrix = {
  languageId: GO_LANGUAGE_ID,
  displayName: "Go",
  graphGranularity: "package",
  typecheckSource: "external_toolchain",
  capabilities: {
    dependency_graph: {
      id: "dependency_graph",
      status: "supported",
      executionTier: "tier0_static",
      notes: "Package-granularity dependency graph; intra-package .go files never produce false file cycles.",
    },
    symbols_and_references: {
      id: "symbols_and_references",
      status: "partial",
      executionTier: "tier0_static",
      notes: "L1 AST-level Go symbols and package-scoped references without invoking the Go compiler.",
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
        "Tier 0 Tree-sitter conservative move for standalone top-level Go functions within the same package and matching active build constraints (auto-migrates required imports and cleans unused imports while preserving //go:build headers and comments); cross-package moves, incompatible/unresolved build constraints, target symbol/alias conflicts, init()/var initialization order risks, methods/non-functions, and reflection/cgo/dot-imports fail closed.",
    },
    native_rename_symbol: {
      id: "native_rename_symbol",
      status: "partial",
      executionTier: "tier0_static",
      notes:
        "Tier 0 Tree-sitter static semantic rename for statically provable Go symbols within active build constraints (intra-package, _test.go / pkg_test, import aliases, receiver-typed methods, local shadowing protection); unprovable receivers, implicit interface satisfaction, reflection/cgo/dot-imports, and unresolved build tags fail closed.",
    },
    gate_typecheck: {
      id: "gate_typecheck",
      status: "requires_toolchain",
      executionTier: "tier1_exec",
      requiredTools: ["go"],
    },
    gate_public_api: {
      id: "gate_public_api",
      status: "supported",
      executionTier: "tier0_static",
      notes: GO_PUBLIC_API_LIMITATION,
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
      requiredTools: ["go"],
    },
    gate_external_checks: {
      id: "gate_external_checks",
      status: "requires_toolchain",
      executionTier: "tier1_exec",
      requiredTools: ["golangci-lint", "opengrep"],
      notes: "Optional Tier 1 external lint and security checks via external toolchain.",
    },
    dead_code_analysis: {
      id: "dead_code_analysis",
      status: "requires_toolchain",
      executionTier: "tier1_exec",
      requiredTools: ["deadcode"],
      notes: "Optional Tier 1 reachability-based dead-code analysis via external toolchain.",
    },
  },
};

export interface GoLanguageAdapterOptions {
  readonly treeSitterRuntime?: TreeSitterRuntime;
  readonly verification?: GoVerificationSupportOptions;
  readonly lint?: GoLintCheckOptions;
  readonly deadCode?: GoDeadCodeProviderOptions;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /**
   * Explicit Tier 0 build conditions (GOOS / GOARCH / build tags / cgo). When omitted
   * the host platform is mapped to Go values; an unmappable host yields `unknown`
   * conditions, which are reported as a limitation and block write operations.
   */
  readonly buildConditions?: GoBuildConditionsInput;
}

export function createGoLanguageAdapter(
  options?: GoLanguageAdapterOptions,
): LanguageAdapter {
  const ownsRuntime = options?.treeSitterRuntime === undefined;
  const runtime = options?.treeSitterRuntime ?? createTreeSitterRuntime();
  let disposed = false;
  return {
    languageId: GO_LANGUAGE_ID,
    capabilities: GO_CAPABILITY_MATRIX,
    detector: createGoProjectDetector(),
    analysis: createGoStaticAnalysisProvider(runtime, {
      capturePublicApi: captureGoPublicApiSnapshot,
      ...(options?.buildConditions !== undefined
        ? { buildConditions: options.buildConditions }
        : {}),
    }),
    syntaxAndPatch: createGoPatchSupport(runtime),
    verification: createGoVerificationSupport(options?.verification),
    worktreeDependency: createGoWorktreeDependencyProvider(options?.env),
    nativeTransform: createGoNativeTransformProvider(
      runtime,
      options?.buildConditions !== undefined
        ? { buildConditions: options.buildConditions }
        : undefined,
    ),
    tier1Extensions: {
      externalChecks: [createGoLintCheckProvider(options?.lint)],
      deadCode: createGoDeadCodeProvider(options?.deadCode),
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
  GO_BUILD_SELECTION_RULE_VERSION,
  GO_LANGUAGE_ID,
  GO_PUBLIC_API_LIMITATION,
  createGoDeadCodeProvider,
  createGoLintCheckProvider,
  createGoNativeTransformProvider,
  createGoPatchSupport,
  createGoProjectDetector,
  createGoStaticAnalysisProvider,
  createGoVerificationSupport,
  createGoWorktreeDependencyProvider,
  formatGoBuildSelectionFingerprint,
  normalizeGoBuildConditions,
  parseGoBuildHeader,
  selectGoBuildFiles,
  selectGoBuildFilesForInput,
};
export type {
  GoBuildConditions,
  GoBuildConditionsInput,
  GoBuildFileDecision,
  GoBuildSelection,
  GoDeadCodeProviderOptions,
  GoLintCheckOptions,
  GoNativeTransformOptions,
  GoProcessRunner,
  GoVerificationSupportOptions,
};
