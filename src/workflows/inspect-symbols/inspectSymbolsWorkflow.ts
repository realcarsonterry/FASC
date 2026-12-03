import type {
  AnalysisError,
  ExtractRefactorSliceInput,
  ListSymbolsInput,
} from "../../modules/analysis/public.js";
import type { WorkspaceDoctorReport } from "../../modules/workspace/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { InspectSymbolsPorts, SymbolInspectionSessionPort } from "./ports.js";
import type {
  FindReferencesWorkflowInput,
  FindReferencesWorkflowReport,
  GetRefactorSliceWorkflowInput,
  GetRefactorSliceWorkflowReport,
  InspectSymbolsError,
  ListSymbolsWorkflowInput,
  ListSymbolsWorkflowReport,
} from "./types.js";

function executeWithManagedSession<T>(
  session: SymbolInspectionSessionPort,
  work: (activeSession: SymbolInspectionSessionPort) => Result<T, AnalysisError>,
): Result<T, AnalysisError> {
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

async function openWorkspaceAndSession(
  ports: InspectSymbolsPorts,
  targetPath: string,
  tsconfigPath: string | undefined,
): Promise<
  Result<
    {
      readonly doctor: WorkspaceDoctorReport;
      readonly session: SymbolInspectionSessionPort;
    },
    InspectSymbolsError
  >
> {
  const inspectInput =
    tsconfigPath !== undefined ? { targetPath, tsconfigPath } : { targetPath };
  const workspaceResult = await ports.inspectWorkspace(inspectInput);
  if (!workspaceResult.ok) {
    return err({
      code: workspaceResult.error.code,
      message: workspaceResult.error.message,
    });
  }

  const doctor = workspaceResult.value;
  if (doctor.descriptor.tsconfigPath === null) {
    return err({
      code: "TSCONFIG_NOT_FOUND",
      message: "Cannot inspect symbols without a readable tsconfig file.",
    });
  }

  const opened = ports.openAnalysisSession({
    targetPath,
    tsconfigPath: doctor.descriptor.tsconfigPath,
  });
  if (!opened.ok) {
    return err({
      code: opened.error.code,
      message: opened.error.message,
    });
  }

  return ok({ doctor, session: opened.value });
}

function buildListSymbolsQuery(input: ListSymbolsWorkflowInput): ListSymbolsInput {
  return {
    ...(input.file !== undefined ? { file: input.file } : {}),
    ...(input.kind !== undefined ? { kind: input.kind } : {}),
    ...(input.exportedOnly !== undefined ? { exportedOnly: input.exportedOnly } : {}),
    ...(input.offset !== undefined ? { offset: input.offset } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
  };
}

export async function runListSymbols(
  ports: InspectSymbolsPorts,
  input: ListSymbolsWorkflowInput,
): Promise<Result<ListSymbolsWorkflowReport, InspectSymbolsError>> {
  const opened = await openWorkspaceAndSession(ports, input.targetPath, input.tsconfigPath);
  if (!opened.ok) {
    return opened;
  }

  const query = buildListSymbolsQuery(input);
  const listed = executeWithManagedSession(opened.value.session, (session) =>
    session.listSymbols(query),
  );
  if (!listed.ok) {
    return err({
      code: listed.error.code,
      message: listed.error.message,
    });
  }

  return ok({
    schemaVersion: "1.0",
    workspace: opened.value.doctor.descriptor,
    health: {
      status: opened.value.doctor.status,
      checks: opened.value.doctor.checks,
    },
    symbols: listed.value,
  });
}

export async function runFindReferences(
  ports: InspectSymbolsPorts,
  input: FindReferencesWorkflowInput,
): Promise<Result<FindReferencesWorkflowReport, InspectSymbolsError>> {
  const opened = await openWorkspaceAndSession(ports, input.targetPath, input.tsconfigPath);
  if (!opened.ok) {
    return opened;
  }

  const refInput =
    input.includeDeclaration !== undefined
      ? { symbolId: input.symbolId, includeDeclaration: input.includeDeclaration }
      : { symbolId: input.symbolId };

  const found = executeWithManagedSession(opened.value.session, (session) =>
    session.findReferences(refInput),
  );
  if (!found.ok) {
    return err({
      code: found.error.code,
      message: found.error.message,
    });
  }

  return ok({
    schemaVersion: "1.0",
    workspace: opened.value.doctor.descriptor,
    health: {
      status: opened.value.doctor.status,
      checks: opened.value.doctor.checks,
    },
    references: found.value,
  });
}

export async function runGetRefactorSlice(
  ports: InspectSymbolsPorts,
  input: GetRefactorSliceWorkflowInput,
): Promise<Result<GetRefactorSliceWorkflowReport, InspectSymbolsError>> {
  const opened = await openWorkspaceAndSession(ports, input.targetPath, input.tsconfigPath);
  if (!opened.ok) {
    return opened;
  }

  const sliceInput: ExtractRefactorSliceInput = {
    file: input.file,
    ...(input.symbolId !== undefined ? { symbolId: input.symbolId } : {}),
    ...(input.maxConsumers !== undefined ? { maxConsumers: input.maxConsumers } : {}),
  };

  const sliced = executeWithManagedSession(opened.value.session, (session) =>
    session.extractRefactorSlice(sliceInput),
  );
  if (!sliced.ok) {
    return err({
      code: sliced.error.code,
      message: sliced.error.message,
    });
  }

  return ok({
    schemaVersion: "1.0",
    workspace: opened.value.doctor.descriptor,
    health: {
      status: opened.value.doctor.status,
      checks: opened.value.doctor.checks,
    },
    slice: sliced.value,
  });
}
