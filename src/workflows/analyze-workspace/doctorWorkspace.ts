import type { WorkspaceDoctorReport } from "../../modules/workspace/public.js";
import { err } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspaceDoctorPort } from "./ports.js";
import type { DoctorWorkspaceInput, WorkflowError } from "./types.js";

export async function runDoctorWorkspace(
  ports: WorkspaceDoctorPort,
  input: DoctorWorkspaceInput,
): Promise<Result<WorkspaceDoctorReport, WorkflowError>> {
  const inspectInput =
    input.tsconfigPath !== undefined
      ? { targetPath: input.targetPath, tsconfigPath: input.tsconfigPath }
      : { targetPath: input.targetPath };

  const result = await ports.inspectWorkspace(inspectInput);
  if (!result.ok) {
    return err({ code: result.error.code, message: result.error.message });
  }
  return result;
}
