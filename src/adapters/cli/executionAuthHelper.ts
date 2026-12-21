import type { ExecutionAuthorization, ExecutionAuthorizationScope } from "../../modules/verification/public.js";

export function buildExecutionAuthorizationFromFlags(params: {
  readonly allowProjectTests: boolean;
  readonly allowLocalToolchain: boolean;
  readonly grantedByPrefix: string;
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
  const grantedBy =
    params.allowProjectTests && params.allowLocalToolchain
      ? `${params.grantedByPrefix}:tests+local_toolchain`
      : params.allowProjectTests
        ? `${params.grantedByPrefix}:tests`
        : `${params.grantedByPrefix}:local_toolchain`;
  const reason =
    params.testReason ??
    `Explicitly authorized scopes: ${scopes.join(", ")}.`;

  return {
    granted: true,
    scope: primary!,
    ...(additional.length > 0 ? { additionalScopes: additional } : {}),
    grantedBy,
    reason,
  };
}
