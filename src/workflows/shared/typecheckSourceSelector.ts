import type {
  LanguageCapabilityMatrix,
  ProjectUnitDescriptor,
  VerificationProviderPort,
} from "../../languages/contracts/public.js";
import { isLocalToolchainAuthorized } from "../../modules/verification/public.js";
import type { ExecutionAuthorization } from "../../modules/verification/public.js";

export type TypecheckEnginePreference = "builtin" | "local";

export type SelectedTypecheckSource =
  | { readonly kind: "builtin" }
  | { readonly kind: "external_toolchain" }
  | { readonly kind: "local_tsc" }
  | { readonly kind: "unauthorized_local"; readonly message: string }
  | { readonly kind: "local_unavailable"; readonly message: string };

export async function selectTypecheckSource(params: {
  readonly capabilityMatrix: LanguageCapabilityMatrix | null;
  readonly verificationProvider: VerificationProviderPort | null;
  readonly projectRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly readonlyLookupRoots?: readonly string[];
  readonly requestedEngine?: TypecheckEnginePreference;
  readonly authorization?: ExecutionAuthorization;
}): Promise<SelectedTypecheckSource> {
  if (params.capabilityMatrix?.typecheckSource === "external_toolchain") {
    return { kind: "external_toolchain" };
  }

  const localAuthorized = isLocalToolchainAuthorized(params.authorization);
  if (params.requestedEngine === "builtin") {
    return { kind: "builtin" };
  }

  if (params.requestedEngine === "local") {
    if (!localAuthorized) {
      return {
        kind: "unauthorized_local",
        message:
          "Executing the target project's local compiler requires explicit ExecutionAuthorization with scope 'local_toolchain_execution' (--allow-local-toolchain); 'project_test_execution' does not imply this permission.",
      };
    }
    if (params.verificationProvider === null) {
      return {
        kind: "local_unavailable",
        message: "No local toolchain verification provider is registered for this language.",
      };
    }
    return { kind: "local_tsc" };
  }

  // Default behavior: use builtin Tier 0 static check unless local_toolchain_execution is
  // explicitly authorized AND a local compiler exists in trusted roots.
  if (!localAuthorized || params.verificationProvider?.inspectLocalToolchainStatic === undefined) {
    return { kind: "builtin" };
  }

  const staticInfo = await params.verificationProvider.inspectLocalToolchainStatic({
    projectRootAbs: params.projectRootAbs,
    projectUnit: params.projectUnit,
    ...(params.readonlyLookupRoots !== undefined
      ? { readonlyLookupRoots: params.readonlyLookupRoots }
      : {}),
  });
  if (staticInfo !== null && staticInfo.detected) {
    return { kind: "local_tsc" };
  }
  return { kind: "builtin" };
}
