import type { ExecutionAuthorization, ExecutionAuthorizationScope } from "../../../modules/verification/public.js";

export function buildMcpExecutionAuthorization(params: {
  readonly allowProjectTests: boolean;
  readonly allowLocalToolchain: boolean;
  readonly toolName: string;
  readonly testReason?: string;
}): ExecutionAuthorization | undefined {
  const scopes: ExecutionAuthorizationScope[] = [];
  if (params.allowProjectTests) {
    scopes.push("project_test_execution");
  }
  if (params.allowLocalToolchain) {
    scopes.push("local_toolchain_execution");
  }
  if (scopes.length === 0) {
    return undefined;
  }
  const [primary, ...additional] = scopes;
  return {
    granted: true,
    scope: primary!,
    ...(additional.length > 0 ? { additionalScopes: additional } : {}),
    grantedBy: `mcp:${params.toolName}`,
    reason:
      params.testReason ??
      `Explicitly authorized via MCP ${params.toolName} (${scopes.join(", ")}).`,
  };
}
