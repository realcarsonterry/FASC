import type { ContractDiscoveryReport } from "../../modules/contracts/public.js";
import type { WorkspaceStackInventory } from "../../modules/workspace/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspaceDoctorPort } from "./ports.js";
import type {
  DiscoverWorkspaceInput,
  DiscoverWorkspaceReport,
  WorkflowError,
} from "./types.js";

const EMPTY_CONTRACTS: ContractDiscoveryReport = {
  assets: [],
  impactLinks: [],
  unknowns: [],
  limitations: [],
};

const EMPTY_STACK_INVENTORY: WorkspaceStackInventory = {
  totalFiles: 0,
  languages: [],
  frameworks: [],
  unmanagedPaths: [],
  truncated: false,
  limitations: [],
};

export async function runDiscoverWorkspace(
  ports: WorkspaceDoctorPort,
  input: DiscoverWorkspaceInput,
): Promise<Result<DiscoverWorkspaceReport, WorkflowError>> {
  const inspected = await ports.inspectWorkspace({
    targetPath: input.targetPath,
    includeStackInventory: true,
    ...(input.tsconfigPath !== undefined ? { tsconfigPath: input.tsconfigPath } : {}),
  });
  if (!inspected.ok) {
    return err({ code: inspected.error.code, message: inspected.error.message });
  }

  const doctor = inspected.value;
  const projects = doctor.descriptor.projects;
  const stackInventory = doctor.descriptor.stackInventory ?? EMPTY_STACK_INVENTORY;

  let contracts: ContractDiscoveryReport = EMPTY_CONTRACTS;
  if (ports.discoverContracts !== undefined) {
    const discovered = await ports.discoverContracts({
      workspaceRootAbs: input.targetPath,
      projects,
    });
    if (!discovered.ok) {
      return err({ code: discovered.error.code, message: discovered.error.message });
    }
    contracts = discovered.value;
  }

  const allMatrices = ports.listCapabilityMatrices?.() ?? [];
  const detectedLangs = new Set(projects.map((unit) => unit.language));
  const capabilities =
    detectedLangs.size > 0
      ? allMatrices.filter((matrix) => detectedLangs.has(matrix.languageId))
      : allMatrices;

  const unmanagedPaths =
    doctor.descriptor.unmanagedPaths.length > 0
      ? doctor.descriptor.unmanagedPaths
      : stackInventory.unmanagedPaths;

  const limitations = [
    ...new Set([...stackInventory.limitations, ...contracts.limitations]),
  ];

  return ok({
    schemaVersion: "1.0",
    workspace: doctor.descriptor,
    health: {
      status: doctor.status,
      checks: doctor.checks,
    },
    projects,
    stackInventory,
    capabilities,
    contracts,
    unmanagedPaths,
    limitations,
  });
}
