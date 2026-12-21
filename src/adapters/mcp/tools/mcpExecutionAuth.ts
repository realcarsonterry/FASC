import type {
  EnvPassThroughPurpose,
  ExecutionAuthorization,
  ExecutionAuthorizationScope,
} from "../../../modules/verification/public.js";

export function buildMcpExecutionAuthorization(params: {
  readonly allowProjectTests: boolean;
  readonly allowLocalToolchain: boolean;
  readonly allowCandidateBuild?: boolean;
  readonly allowManagedService?: boolean;
  readonly passEnvKeys?: readonly string[];
  readonly toolName: string;
  readonly testReason?: string;
}): ExecutionAuthorization | undefined {
  const scopes: ExecutionAuthorizationScope[] = [];
  const envTargets: EnvPassThroughPurpose[] = [];
  if (params.allowProjectTests) {
    scopes.push("project_test_execution");
    envTargets.push("project_tests");
  }
  if (params.allowLocalToolchain) {
    scopes.push("local_toolchain_execution");
  }
  if (params.allowCandidateBuild === true) {
    scopes.push("candidate_build_execution");
    envTargets.push("candidate_build");
  }
  if (params.allowManagedService === true) {
    scopes.push("managed_service_execution");
    envTargets.push("managed_service");
  }
  if (scopes.length === 0) {
    return undefined;
  }
  const [primary, ...additional] = scopes;
  const passEnvKeys = params.passEnvKeys ?? [];
  return {
    granted: true,
    scope: primary!,
    ...(additional.length > 0 ? { additionalScopes: additional } : {}),
    grantedBy: `mcp:${params.toolName}`,
    reason:
      params.testReason ??
      `Explicitly authorized via MCP ${params.toolName} (${scopes.join(", ")}).`,
    ...(passEnvKeys.length > 0 && envTargets.length > 0
      ? { allowedEnvKeys: passEnvKeys, allowedEnvTargets: envTargets }
      : {}),
  };
}
