import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { resolveProjectUnit } from "../shared/projectUnitResolver.js";
import { buildWorkspaceVerificationPreflightPlan } from "../shared/verificationPreflightPlan.js";
import type { WorkspaceDoctorPort } from "./ports.js";
import type {
  DoctorWorkspaceInput,
  DoctorWorkspaceReport,
  WorkflowError,
} from "./types.js";

function selectProjectsForGatePlan(
  projects: DoctorWorkspaceReport["descriptor"]["projects"],
  input: DoctorWorkspaceInput,
): Result<DoctorWorkspaceReport["descriptor"]["projects"], WorkflowError> {
  if (input.projectId === undefined && input.tsconfigPath === undefined) {
    return ok(projects);
  }
  const resolved = resolveProjectUnit(projects, {
    ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
    ...(input.tsconfigPath !== undefined ? { tsconfigPath: input.tsconfigPath } : {}),
  });
  if (!resolved.ok) {
    return err({ code: resolved.error.code, message: resolved.error.message });
  }
  return ok([resolved.value]);
}

function selectCapabilitiesForWorkspace(
  ports: WorkspaceDoctorPort,
  projects: DoctorWorkspaceReport["descriptor"]["projects"],
) {
  const allMatrices = ports.listCapabilityMatrices?.();
  if (allMatrices === undefined) {
    return undefined;
  }
  const detectedLanguages = new Set(projects.map((project) => project.language));
  return detectedLanguages.size > 0
    ? allMatrices.filter((matrix) => detectedLanguages.has(matrix.languageId))
    : allMatrices;
}

export async function runDoctorWorkspace(
  ports: WorkspaceDoctorPort,
  input: DoctorWorkspaceInput,
): Promise<Result<DoctorWorkspaceReport, WorkflowError>> {
  const inspectInput = {
    targetPath: input.targetPath,
    includeStackInventory: input.includeStackInventory ?? true,
    ...(input.tsconfigPath !== undefined ? { tsconfigPath: input.tsconfigPath } : {}),
  };

  const result = await ports.inspectWorkspace(inspectInput);
  if (!result.ok) {
    return err({ code: result.error.code, message: result.error.message });
  }

  const capabilities = selectCapabilitiesForWorkspace(ports, result.value.descriptor.projects);
  const baseReport: DoctorWorkspaceReport = {
    ...result.value,
    ...(capabilities !== undefined ? { capabilities } : {}),
  };

  if (input.explainGates !== true) {
    return ok(baseReport);
  }

  const selectedProjects = selectProjectsForGatePlan(result.value.descriptor.projects, input);
  if (!selectedProjects.ok) {
    return selectedProjects;
  }

  const gatePlan = await buildWorkspaceVerificationPreflightPlan({
    ports,
    targetPath: input.targetPath,
    workspace: result.value.descriptor,
    targetProjects: selectedProjects.value,
    ...(input.policy !== undefined ? { policy: input.policy } : {}),
    ...(input.dependencyStrategy !== undefined
      ? { dependencyStrategy: input.dependencyStrategy }
      : {}),
    ...(input.publicApiScope !== undefined ? { publicApiScope: input.publicApiScope } : {}),
    ...(input.publicApiEntryFiles !== undefined
      ? { publicApiEntryFiles: input.publicApiEntryFiles }
      : {}),
    ...(input.typecheckEngine !== undefined ? { typecheckEngine: input.typecheckEngine } : {}),
    ...(input.executionAuthorization !== undefined
      ? { authorization: input.executionAuthorization }
      : {}),
  });

  return ok({ ...baseReport, gatePlan });
}
