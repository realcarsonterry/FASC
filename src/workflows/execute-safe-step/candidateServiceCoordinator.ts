import type { CleanupDiagnostic } from "../evidence/index.js";
import type { CandidateServiceLease } from "../shared/candidateServiceCoordinator.js";

export {
  prepareManagedCandidateService,
  resolveManagedServiceProfileForTarget,
} from "../shared/candidateServiceCoordinator.js";
export type {
  PreparedCandidateServiceContext,
  ResolvedManagedServiceProfile,
} from "../shared/candidateServiceCoordinator.js";

export async function stopCandidateServiceSafely(
  lease: CandidateServiceLease | null,
  cleanupDiagnostics: CleanupDiagnostic[],
): Promise<void> {
  if (lease === null) {
    return;
  }
  try {
    await lease.stop();
  } catch (stopError: unknown) {
    const detail =
      stopError instanceof Error ? stopError.message : "Unknown candidate service stop failure.";
    cleanupDiagnostics.push({
      stage: "candidate_service_stop",
      severity: "error",
      message: `Managed candidate service '${lease.instanceId}' stop failed: ${detail}`,
    });
  }
}
