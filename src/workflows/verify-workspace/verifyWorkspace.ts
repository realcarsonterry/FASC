import type { PublicApiSnapshot, TypeDiagnosticsReport } from "../../modules/analysis/public.js";
import { STANDALONE_VERIFY_POLICY } from "../../modules/verification/public.js";
import type {
  PublicApiProviderPort,
  TypeDiagnosticsProviderPort,
  VerificationDiagnosticsSnapshot,
  VerificationPublicApiSnapshot,
} from "../../modules/verification/public.js";
import { createLanguageId, formatProjectUnitId } from "../../shared/languageId.js";
import type { LanguageId, ProjectUnitId } from "../../shared/languageId.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { VerifyAnalysisSessionPort, VerifyWorkspacePorts } from "./ports.js";
import type {
  VerifyWorkflowError,
  VerifyWorkspaceInput,
  VerifyWorkspaceReport,
} from "./types.js";

const STANDALONE_LIMITATION_NOTE =
  "Standalone workspace verification has no baseline revision; Public API diff was skipped rather than assuming equivalence.";

function resolveTsLanguageId(): LanguageId {
  const parsed = createLanguageId("typescript");
  if (!parsed.ok) {
    throw new Error(parsed.error.message);
  }
  return parsed.value;
}

const TS_LANGUAGE_ID = resolveTsLanguageId();

function resolveDefaultTsProjectId(): ProjectUnitId {
  const parsed = formatProjectUnitId({ languageId: TS_LANGUAGE_ID, rootPath: "." });
  if (!parsed.ok) {
    throw new Error(parsed.error.message);
  }
  return parsed.value;
}

const DEFAULT_TS_PROJECT_ID = resolveDefaultTsProjectId();

function projectDiagnostics(report: TypeDiagnosticsReport): VerificationDiagnosticsSnapshot {
  return {
    languageId: TS_LANGUAGE_ID,
    projectId: DEFAULT_TS_PROJECT_ID,
    analyzer: { name: "typescript", version: "builtin" },
    summary: report.summary,
    diagnostics: report.diagnostics.map((item) => ({
      code: item.code,
      category: item.category,
      message: item.message,
      file: item.file,
      position: item.position,
      source: "typescript",
    })),
  };
}

function projectPublicApi(snapshot: PublicApiSnapshot): VerificationPublicApiSnapshot {
  return {
    schemaVersion: "1.0",
    languageId: TS_LANGUAGE_ID,
    entryFiles: snapshot.entryFiles,
    analyzer: { name: "typescript", version: snapshot.typeScriptVersion },
    configFingerprint: {
      hash: snapshot.compilerOptionsFingerprint.hash,
      options: { ...snapshot.compilerOptionsFingerprint.options },
    },
    exportCount: snapshot.exportCount,
    exports: snapshot.exports.map((entry) => ({
      entryFile: entry.entryFile,
      name: entry.name,
      category: entry.category,
      signature: entry.signature,
      reExportSource: entry.reExportSource,
    })),
  };
}

function executeWithManagedSession<T>(
  session: VerifyAnalysisSessionPort,
  work: (activeSession: VerifyAnalysisSessionPort) => T,
): T {
  let hasPrimaryError = false;
  try {
    return work(session);
  } catch (error: unknown) {
    hasPrimaryError = true;
    throw error;
  } finally {
    try {
      session.dispose();
    } catch (disposeError: unknown) {
      if (!hasPrimaryError) {
        throw disposeError;
      }
    }
  }
}

export async function runVerifyWorkspace(
  ports: VerifyWorkspacePorts,
  input: VerifyWorkspaceInput,
): Promise<Result<VerifyWorkspaceReport, VerifyWorkflowError>> {
  const inspectInput =
    input.tsconfigPath !== undefined
      ? { targetPath: input.targetPath, tsconfigPath: input.tsconfigPath }
      : { targetPath: input.targetPath };

  const workspaceResult = await ports.inspectWorkspace(inspectInput);
  if (!workspaceResult.ok) {
    return err({
      code: workspaceResult.error.code,
      message: workspaceResult.error.message,
    });
  }

  const doctorReport = workspaceResult.value;
  if (doctorReport.descriptor.tsconfigPath === null) {
    return err({
      code: "TSCONFIG_NOT_FOUND",
      message: "Cannot verify workspace without a readable tsconfig file.",
    });
  }

  const opened = ports.openAnalysisSession({
    targetPath: input.targetPath,
    tsconfigPath: doctorReport.descriptor.tsconfigPath,
  });
  if (!opened.ok) {
    return err({
      code: opened.error.code,
      message: opened.error.message,
    });
  }

  const captured = executeWithManagedSession(opened.value, (session) => ({
    diagnostics: session.collectTypeDiagnostics(),
    publicApi: session.capturePublicApi(),
  }));

  const typeDiagnosticsProvider: TypeDiagnosticsProviderPort = {
    collectCandidate: () => ok(projectDiagnostics(captured.diagnostics)),
  };

  const publicApiProvider: PublicApiProviderPort = {
    captureCandidate: () =>
      captured.publicApi.ok ? ok(projectPublicApi(captured.publicApi.value)) : captured.publicApi,
  };

  const verification = await ports.runVerificationPipeline({
    workspacePath: input.targetPath,
    policy: input.policy ?? STANDALONE_VERIFY_POLICY,
    typeDiagnosticsProvider,
    publicApiProvider,
    additionalLimitations: [STANDALONE_LIMITATION_NOTE],
    ...(ports.testCommandResolver !== undefined
      ? { testCommandResolver: ports.testCommandResolver }
      : {}),
    ...(input.authorization !== undefined ? { authorization: input.authorization } : {}),
    ...(input.envOverrides !== undefined ? { envOverrides: input.envOverrides } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
    ...(ports.processRunner !== undefined ? { processRunner: ports.processRunner } : {}),
  });

  return ok({
    schemaVersion: "1.0",
    workspace: doctorReport.descriptor,
    health: {
      status: doctorReport.status,
      checks: doctorReport.checks,
    },
    verification,
  });
}
