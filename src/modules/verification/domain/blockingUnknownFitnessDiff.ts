import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  ArchitectureFitnessViolation,
  VerificationArchitectureFitnessSnapshot,
  VerificationBlockingUnknownFinding,
} from "./architectureFitnessTypes.js";

interface UnknownCountBucket {
  total: number;
  readonly byFile: Map<WorkspacePath, VerificationBlockingUnknownFinding[]>;
}

function formatBlockingUnknownKey(finding: VerificationBlockingUnknownFinding): string {
  return `${finding.category}:${finding.rawCategory}`;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function groupBlockingUnknownsByKey(
  findings: readonly VerificationBlockingUnknownFinding[],
  fileSet: ReadonlySet<WorkspacePath>,
): Map<string, UnknownCountBucket> {
  const grouped = new Map<string, UnknownCountBucket>();
  for (const finding of findings) {
    if (!fileSet.has(finding.file)) {
      continue;
    }
    const key = formatBlockingUnknownKey(finding);
    let bucket = grouped.get(key);
    if (bucket === undefined) {
      bucket = { total: 0, byFile: new Map() };
      grouped.set(key, bucket);
    }
    bucket.total += 1;
    const list = bucket.byFile.get(finding.file);
    if (list !== undefined) {
      list.push(finding);
    } else {
      bucket.byFile.set(finding.file, [finding]);
    }
  }
  return grouped;
}

function findPrimaryAddedLocation(
  baseByFile: ReadonlyMap<WorkspacePath, VerificationBlockingUnknownFinding[]>,
  candByFile: ReadonlyMap<WorkspacePath, VerificationBlockingUnknownFinding[]>,
): { readonly file: WorkspacePath | null; readonly line: number | null } {
  const sortedFiles = [...candByFile.keys()].sort(compareWorkspacePaths);
  for (const file of sortedFiles) {
    const candList = candByFile.get(file) ?? [];
    const baseCount = baseByFile.get(file)?.length ?? 0;
    if (candList.length > baseCount && candList[0] !== undefined) {
      return { file, line: candList[0].position.line };
    }
  }
  const firstFile = sortedFiles[0];
  const firstFinding = firstFile !== undefined ? candByFile.get(firstFile)?.[0] : undefined;
  return { file: firstFile ?? null, line: firstFinding?.position.line ?? null };
}

export function evaluateBlockingUnknownAdditions(params: {
  readonly baseline: VerificationArchitectureFitnessSnapshot;
  readonly candidate: VerificationArchitectureFitnessSnapshot;
  readonly files: readonly WorkspacePath[];
  readonly scopeLabel: string;
  readonly violations: ArchitectureFitnessViolation[];
}): void {
  if (params.files.length === 0) {
    return;
  }
  const fileSet = new Set(params.files);
  const baseGrouped = groupBlockingUnknownsByKey(params.baseline.blockingUnknowns ?? [], fileSet);
  const candGrouped = groupBlockingUnknownsByKey(params.candidate.blockingUnknowns ?? [], fileSet);
  const allKeys = [...new Set([...baseGrouped.keys(), ...candGrouped.keys()])].sort(compareStrings);

  for (const key of allKeys) {
    const base = baseGrouped.get(key) ?? { total: 0, byFile: new Map() };
    const cand = candGrouped.get(key) ?? { total: 0, byFile: new Map() };
    const delta = cand.total - base.total;
    if (delta > 0) {
      const loc = findPrimaryAddedLocation(base.byFile, cand.byFile);
      params.violations.push({
        code: "BLOCKING_UNKNOWN_ADDED",
        file: loc.file,
        line: loc.line,
        message: `Added +${String(delta)} blocking unknown(s) '${key}' across ${params.scopeLabel} (baseline=${String(base.total)}, candidate=${String(cand.total)}).`,
        suggestedFix: `Remove the newly introduced blocking unknown '${key}' (such as eval(), new Function(), or dynamic execution/import) so static analysis and verification remain sound.`,
      });
    }
  }
}
