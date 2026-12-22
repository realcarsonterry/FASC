import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type {
  LanguageAnalysisFactsSession,
  LanguagePortError,
  OpenLanguageSessionInput,
  ProjectUnitDescriptor,
  RawProjectAnalysisFacts,
  StaticAnalysisProviderPort,
} from "../../contracts/public.js";
import { JAVASCRIPT_LANGUAGE_ID, openManagedJsProject } from "../runtime/managedJsProject.js";
import type { ManagedJsProject } from "../runtime/managedJsProject.js";
import { extractJsDependencyFacts } from "./jsDependencyFactExtractor.js";

export const JS_GRAPH_FACT_CONTEXT_VERSION = "js-graph-1.0";

const JS_ANALYSIS_LIMITATIONS: readonly string[] = [
  "JavaScript support is strictly restricted to Tier 0 read-only dependency graph analysis (.js, .mjs, .cjs); symbols, slices, patches, native transforms, Public API diffing, and typecheck gates are unsupported.",
  "Static JS analysis resolves ESM imports/re-exports, static literal dynamic import(), and unshadowed CommonJS literal require() respecting module mode (.mjs/.cjs/package.json type); .jsx syntax, bundler aliases, and dynamic expressions are not resolved.",
];

function unsupportedJsPortError(operation: string): LanguagePortError {
  return {
    code: "CAPABILITY_UNSUPPORTED",
    languageId: JAVASCRIPT_LANGUAGE_ID,
    message: `JavaScript read-only graph adapter does not support '${operation}'; only Tier 0 dependency_graph analysis is supported.`,
  };
}

function createJsAnalysisSession(
  managedProject: ManagedJsProject,
  projectUnit: ProjectUnitDescriptor,
): LanguageAnalysisFactsSession {
  let cachedFacts: RawProjectAnalysisFacts | null = null;

  return {
    languageId: JAVASCRIPT_LANGUAGE_ID,
    projectId: projectUnit.projectId,
    extractProjectFacts(): Promise<Result<RawProjectAnalysisFacts, LanguagePortError>> {
      if (managedProject.isDisposed()) {
        return Promise.resolve(
          err({
            code: "ANALYSIS_FAILED",
            languageId: JAVASCRIPT_LANGUAGE_ID,
            message: "JavaScript analysis session has already been disposed.",
          }),
        );
      }
      if (cachedFacts !== null) {
        return Promise.resolve(ok(cachedFacts));
      }
      const extracted = extractJsDependencyFacts(managedProject);
      const limitations = managedProject.truncated
        ? [
            ...JS_ANALYSIS_LIMITATIONS,
            "JavaScript file scan reached the bounded limit; dependency graph covers a deterministic prefix of workspace files.",
          ]
        : JS_ANALYSIS_LIMITATIONS;
      cachedFacts = {
        languageId: projectUnit.language,
        projectId: projectUnit.projectId,
        graphGranularity: "file",
        files: extracted.files,
        dependencies: extracted.dependencies,
        unknowns: extracted.unknowns,
        escapeHatches: [],
        fileComplexity: [],
        relatedTestsByFile: {},
        limitations,
      };
      return Promise.resolve(ok(cachedFacts));
    },
    extractSliceFacts() {
      return Promise.resolve(err(unsupportedJsPortError("extractSliceFacts")));
    },
    listSymbols() {
      return Promise.resolve(err(unsupportedJsPortError("listSymbols")));
    },
    findReferences() {
      return Promise.resolve(err(unsupportedJsPortError("findReferences")));
    },
    capturePublicApi() {
      return Promise.resolve(err(unsupportedJsPortError("capturePublicApi")));
    },
    dispose(): void {
      cachedFacts = null;
      managedProject.dispose();
    },
  };
}

export function createJavaScriptStaticAnalysisProvider(): StaticAnalysisProviderPort {
  return {
    languageId: JAVASCRIPT_LANGUAGE_ID,
    executionTier: "tier0_static",
    factContextFingerprint: JS_GRAPH_FACT_CONTEXT_VERSION,
    openSession(
      input: OpenLanguageSessionInput,
    ): Promise<Result<LanguageAnalysisFactsSession, LanguagePortError>> {
      const boundaryRes = createWorkspaceBoundary(input.workspaceRootAbs);
      if (!boundaryRes.ok) {
        return Promise.resolve(
          err({
            code: "SESSION_OPEN_FAILED",
            languageId: JAVASCRIPT_LANGUAGE_ID,
            causeCode: boundaryRes.error.code,
            message: boundaryRes.error.message,
          }),
        );
      }
      const opened = openManagedJsProject(boundaryRes.value, input.projectUnit.rootPath);
      if (!opened.ok) {
        return Promise.resolve(
          err({
            code: "SESSION_OPEN_FAILED",
            languageId: JAVASCRIPT_LANGUAGE_ID,
            causeCode: opened.error.code,
            message: opened.error.message,
          }),
        );
      }
      return Promise.resolve(ok(createJsAnalysisSession(opened.value, input.projectUnit)));
    },
  };
}
