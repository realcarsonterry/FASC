import type { WorkspaceDoctorReport } from "../../modules/workspace/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspaceDoctorPort } from "./ports.js";
import type { DoctorWorkspaceInput, WorkflowError } from "./types.js";

export async function runDoctorWorkspace(
  ports: WorkspaceDoctorPort,
  input: DoctorWorkspaceInput,
): Promise<Result<WorkspaceDoctorReport, WorkflowError>> {
  const inspectInput = {
    targetPath: input.targetPath,
    includeStackInventory: input.includeStackInventory ?? true,
    ...(input.tsconfigPath !== undefined ? { tsconfigPath: input.tsconfigPath } : {}),
  };

  const result = await ports.inspectWorkspace(inspectInput);
  if (!result.ok) {
    return err({ code: result.error.code, message: result.error.message });
  }

  if (ports.listCapabilityMatrices === undefined) {
    return result;
  }

  const allMatrices = ports.listCapabilityMatrices();
  const detectedLanguages = new Set(
    result.value.descriptor.projects.map((project) => project.language),
  );
  const capabilities =
    detectedLanguages.size > 0
      ? allMatrices.filter((matrix) => detectedLanguages.has(matrix.languageId))
      : allMatrices;

  return ok({
    ...result.value,
    capabilities,
  });
}
