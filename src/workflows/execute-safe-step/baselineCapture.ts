import type {
  AnalysisError,
  PublicApiSnapshot,
  TypeDiagnosticsReport,
} from "../../modules/analysis/public.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { CleanupDiagnostic } from "../evidence/index.js";
import type { ExecuteSafeRefactorPorts } from "./ports.js";
import type { SafeRefactorFailureDetail } from "./types.js";

export interface BaselineEvidence {
  readonly diagnostics: TypeDiagnosticsReport;
  readonly publicApi: Result<PublicApiSnapshot, AnalysisError>;
}

export interface CaptureBaselineInput {
  readonly targetPath: string;
  readonly tsconfigPath: WorkspacePath;
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
}

export type CaptureBaselineResult =
  | { readonly ok: true; readonly baseline: BaselineEvidence }
  | { readonly ok: false; readonly failure: SafeRefactorFailureDetail };

export function captureBaselineEvidence(
  ports: ExecuteSafeRefactorPorts,
  input: CaptureBaselineInput,
  cleanupDiagnostics: CleanupDiagnostic[],
): CaptureBaselineResult {
  const opened = ports.openAnalysisSession({
    targetPath: input.targetPath,
    tsconfigPath: input.tsconfigPath,
  });
  if (!opened.ok) {
    return {
      ok: false,
      failure: {
        code: opened.error.code,
        message: opened.error.message,
      },
    };
  }

  const session = opened.value;
  try {
    const diagnostics = session.collectTypeDiagnostics();
    const publicApi =
      input.publicApiEntryFiles !== undefined
        ? session.capturePublicApi({ entryFiles: input.publicApiEntryFiles })
        : session.capturePublicApi();
    return {
      ok: true,
      baseline: { diagnostics, publicApi },
    };
  } finally {
    try {
      session.dispose();
    } catch (disposeError: unknown) {
      const detail =
        disposeError instanceof Error ? disposeError.message : "Unknown baseline dispose error.";
      cleanupDiagnostics.push({
        stage: "baseline_session_dispose",
        severity: "warning",
        message: `Main workspace baseline session dispose failed: ${detail}`,
      });
    }
  }
}
