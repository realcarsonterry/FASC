import type { DeadCodeFinding, ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import type { AssessArchitecturePorts } from "./ports.js";

const DEFAULT_DEAD_CODE_SCAN_TIMEOUT_MS = 60_000;

export interface CollectedDeadCodeEvidence {
  readonly findings: readonly DeadCodeFinding[];
  readonly limitations: readonly string[];
}

export async function collectOptionalDeadCodeEvidence(params: {
  readonly ports: AssessArchitecturePorts;
  readonly targetPath: string;
  readonly targetUnits: readonly ProjectUnitDescriptor[];
  readonly includeDeadCode: boolean;
}): Promise<CollectedDeadCodeEvidence | undefined> {
  if (!params.includeDeadCode) return undefined;

  const findings: DeadCodeFinding[] = [];
  const limitations: string[] = [];

  for (const unit of params.targetUnits) {
    const provider = params.ports.getDeadCodeProvider?.(unit.language) ?? null;
    if (provider === null) {
      limitations.push(
        `Dead-code analysis is not supported for '${unit.language}' (project '${unit.projectId}'; skipped).`,
      );
      continue;
    }

    const probe = await provider.probe({
      workspaceRootAbs: params.targetPath,
      projectRootAbs: params.targetPath,
      projectUnit: unit,
    });
    if (!probe.available) {
      limitations.push(
        `Dead-code tool '${probe.toolId}' unavailable for project '${unit.projectId}' (TOOL_NOT_AVAILABLE): ${probe.detail}`,
      );
      continue;
    }
    if (probe.requiresExecutableConfigAuth) {
      limitations.push(
        `Dead-code tool '${probe.toolId}' skipped for project '${unit.projectId}' (EXECUTABLE_CONFIG_AUTH_REQUIRED): ${probe.detail}`,
      );
      continue;
    }

    const scanRes = await provider.scanDeadCode({
      workspaceRootAbs: params.targetPath,
      projectRootAbs: params.targetPath,
      projectUnit: unit,
      executableConfigAuthorized: false,
      timeoutMs: DEFAULT_DEAD_CODE_SCAN_TIMEOUT_MS,
    });
    if (!scanRes.ok) {
      const tag =
        scanRes.error.code === "TOOLCHAIN_UNAVAILABLE" ? "TOOL_NOT_AVAILABLE" : scanRes.error.code;
      limitations.push(
        `Dead-code scan '${provider.id}' degraded for project '${unit.projectId}' (${tag}): ${scanRes.error.message}`,
      );
      continue;
    }

    findings.push(...scanRes.value.findings);
    limitations.push(...scanRes.value.limitations);
  }

  return { findings, limitations };
}
