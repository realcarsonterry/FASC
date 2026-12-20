import type { ApiCoverage } from "../../../languages/contracts/public.js";

/**
 * Narrow-scope disclosure (plan M29 decision table): the default `auto` scope commits deep
 * deletions BY DESIGN, but it must name every export outside the resolved protection scope
 * so the blind spot is explicit instead of silent. Strict `all-exports` is the mode that
 * blocks deep-module deletion. Unknown totals are never turned into a percentage.
 */
export interface ScopeDisclosure {
  readonly uncoveredExports: readonly string[];
  readonly warnings: readonly string[];
}

const STRICT_SCOPE_HINT =
  'Protect them with --public-api-mode all-exports (MCP publicApiMode: "all-exports").';

function uncoveredNames(coverage: ApiCoverage | null): readonly string[] {
  return coverage?.uncoveredExports ?? [];
}

/**
 * Pure disclosure computation shared by every diff-mode Public API verdict. An export that
 * the baseline disclosed as uncovered and the candidate no longer declares anywhere is
 * called out as "removed while uncovered": the gate passing is NOT evidence that deleting
 * it was safe.
 */
export function discloseNarrowScope(params: {
  readonly baselineCoverage: ApiCoverage | null;
  readonly candidateCoverage: ApiCoverage | null;
  readonly candidateExportKeys: ReadonlySet<string>;
}): ScopeDisclosure {
  const baselineNames = uncoveredNames(params.baselineCoverage);
  const candidateNames = uncoveredNames(params.candidateCoverage);
  const uncoveredExports = [...new Set([...baselineNames, ...candidateNames])].sort(
    (left, right) => (left < right ? -1 : left > right ? 1 : 0),
  );
  if (uncoveredExports.length === 0) {
    return { uncoveredExports: [], warnings: [] };
  }

  const candidateUncovered = new Set(candidateNames);
  const removedWhileUncovered = baselineNames.filter(
    (name) => !candidateUncovered.has(name) && !params.candidateExportKeys.has(name),
  );
  const warnings = [
    `Narrow protection scope: ${String(uncoveredExports.length)} export(s) outside the resolved Public API scope are NOT covered by this gate: ${uncoveredExports.join(", ")}. ${STRICT_SCOPE_HINT}`,
  ];
  if (removedWhileUncovered.length > 0) {
    warnings.push(
      `The candidate removed ${String(removedWhileUncovered.length)} export(s) that were outside the protected scope, so this gate did NOT verify their removal: ${removedWhileUncovered.join(", ")}. A pass under a narrow scope is not evidence that deleting them was safe. ${STRICT_SCOPE_HINT}`,
    );
  }
  return { uncoveredExports, warnings };
}