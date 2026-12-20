import type { PublicExportIdentity } from "../../../languages/contracts/public.js";
import type {
  CompilerMismatchInfo,
  PublicApiDiffResult,
  PublicApiExportChange,
  PublicApiIncomparableReason,
  VerificationPublicApiExportEntry,
  VerificationPublicApiSnapshot,
} from "./verificationTypes.js";

const SUPPORTED_SNAPSHOT_SCHEMA_VERSION = "3.0";

/**
 * Unambiguous identity key (ADR-0004 §2.2): a JSON array of the frozen triple,
 * so no separator character inside a name can ever create a collision.
 */
function encodeIdentityKey(identity: PublicExportIdentity): string {
  return JSON.stringify([identity.projectId, identity.scopeId, identity.qualifiedName]);
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function detectChangedConfigOptions(
  baselineOptions: Readonly<Record<string, unknown>>,
  candidateOptions: Readonly<Record<string, unknown>>,
): readonly string[] {
  const baselineEntries = new Map(Object.entries(baselineOptions));
  const candidateEntries = new Map(Object.entries(candidateOptions));
  const keys = [...new Set([...baselineEntries.keys(), ...candidateEntries.keys()])].sort(
    compareStrings,
  );
  const changed: string[] = [];
  for (const key of keys) {
    if (JSON.stringify(baselineEntries.get(key)) !== JSON.stringify(candidateEntries.get(key))) {
      changed.push(key);
    }
  }
  return changed;
}

function checkAnalyzerCompatibility(
  baseline: VerificationPublicApiSnapshot,
  candidate: VerificationPublicApiSnapshot,
): CompilerMismatchInfo | null {
  const languageDiffers = baseline.languageId !== candidate.languageId;
  const analyzerDiffers =
    baseline.analyzer.name !== candidate.analyzer.name ||
    baseline.analyzer.version !== candidate.analyzer.version;
  const hashDiffers = baseline.configFingerprint.hash !== candidate.configFingerprint.hash;
  if (!languageDiffers && !analyzerDiffers && !hashDiffers) {
    return null;
  }

  return {
    baselineLanguageId: baseline.languageId,
    candidateLanguageId: candidate.languageId,
    baselineAnalyzer: baseline.analyzer,
    candidateAnalyzer: candidate.analyzer,
    baselineFingerprintHash: baseline.configFingerprint.hash,
    candidateFingerprintHash: candidate.configFingerprint.hash,
    changedConfigOptions: detectChangedConfigOptions(
      baseline.configFingerprint.options,
      candidate.configFingerprint.options,
    ),
  };
}

interface Incomparable {
  readonly reason: PublicApiIncomparableReason;
  readonly detail: string;
}

function checkSnapshotCompatibility(
  baseline: VerificationPublicApiSnapshot,
  candidate: VerificationPublicApiSnapshot,
): Incomparable | null {
  if (
    baseline.schemaVersion !== SUPPORTED_SNAPSHOT_SCHEMA_VERSION ||
    candidate.schemaVersion !== SUPPORTED_SNAPSHOT_SCHEMA_VERSION
  ) {
    return {
      reason: "SNAPSHOT_SCHEMA_MISMATCH",
      detail: `Public API snapshots must both be schemaVersion '${SUPPORTED_SNAPSHOT_SCHEMA_VERSION}'; got baseline '${baseline.schemaVersion}' and candidate '${candidate.schemaVersion}'. Legacy snapshots never receive a fabricated logical identity.`,
    };
  }
  if (baseline.identityVersion !== candidate.identityVersion) {
    return {
      reason: "IDENTITY_VERSION_MISMATCH",
      detail: `Public API identity rules differ: baseline '${baseline.identityVersion}' vs candidate '${candidate.identityVersion}'.`,
    };
  }
  if (baseline.scopeFingerprint !== candidate.scopeFingerprint) {
    return {
      reason: "SCOPE_INCOMPARABLE",
      detail: `Protected logical scope differs (baseline '${baseline.scopeFingerprint}' vs candidate '${candidate.scopeFingerprint}'); re-resolving a narrower scope is never silently accepted.`,
    };
  }
  if (baseline.scope.mode !== candidate.scope.mode) {
    return {
      reason: "SCOPE_INCOMPARABLE",
      detail: `Protected scope mode differs (baseline '${baseline.scope.mode}' vs candidate '${candidate.scope.mode}'); a candidate may not change the protection mode to approve itself.`,
    };
  }
  if (
    baseline.scope.buildConditionFingerprint !== candidate.scope.buildConditionFingerprint
  ) {
    return {
      reason: "BUILD_CONDITION_MISMATCH",
      detail: `Build-condition fingerprint differs (baseline '${baseline.scope.buildConditionFingerprint}' vs candidate '${candidate.scope.buildConditionFingerprint}'); the resolved build set is not comparable.`,
    };
  }
  return null;
}

function findDuplicateIdentityKey(
  entries: readonly VerificationPublicApiExportEntry[],
): string | null {
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = encodeIdentityKey(entry.identity);
    if (seen.has(key)) return key;
    seen.add(key);
  }
  return null;
}

function findIndeterminateEntry(
  entries: readonly VerificationPublicApiExportEntry[],
): VerificationPublicApiExportEntry | null {
  for (const entry of entries) {
    if (entry.comparisonSignature === null) return entry;
  }
  return null;
}

function indexExports(
  entries: readonly VerificationPublicApiExportEntry[],
): Map<string, VerificationPublicApiExportEntry> {
  const map = new Map<string, VerificationPublicApiExportEntry>();
  for (const entry of entries) {
    map.set(encodeIdentityKey(entry.identity), entry);
  }
  return map;
}

function compareEntries(
  left: { readonly entryFile: string; readonly name: string },
  right: { readonly entryFile: string; readonly name: string },
): number {
  const fileCmp = compareStrings(left.entryFile, right.entryFile);
  return fileCmp !== 0 ? fileCmp : compareStrings(left.name, right.name);
}

function incomparableResult(
  reason: PublicApiIncomparableReason,
  detail: string,
  compilerMismatch: CompilerMismatchInfo | null,
): PublicApiDiffResult {
  return {
    comparable: false,
    incomparableReason: reason,
    incomparableDetail: detail,
    compilerMismatch,
    added: [],
    removed: [],
    changed: [],
  };
}

interface SnapshotSide {
  readonly label: string;
  readonly entries: readonly VerificationPublicApiExportEntry[];
}

/**
 * Fail-closed pre-index guard: duplicate logical identities and indeterminate
 * comparison signatures are both refused before any Map is built, so one entry
 * can never silently overwrite another.
 */
function checkEntriesComparable(sides: readonly SnapshotSide[]): Incomparable | null {
  for (const side of sides) {
    const duplicate = findDuplicateIdentityKey(side.entries);
    if (duplicate !== null) {
      return {
        reason: "IDENTITY_COLLISION",
        detail: `The ${side.label} snapshot declares the same logical export identity twice: ${duplicate}. Duplicate identities are rejected before indexing instead of silently overwriting each other.`,
      };
    }
    const indeterminate = findIndeterminateEntry(side.entries);
    if (indeterminate !== null) {
      return {
        reason: "SIGNATURE_INCONCLUSIVE",
        detail: `The ${side.label} snapshot has no determinate comparison signature for '${indeterminate.identity.scopeId}::${indeterminate.identity.qualifiedName}': ${indeterminate.comparisonIndeterminateReason ?? "unspecified"}.`,
      };
    }
  }
  return null;
}

interface EntryDiff {
  readonly added: VerificationPublicApiExportEntry[];
  readonly removed: VerificationPublicApiExportEntry[];
  readonly changed: PublicApiExportChange[];
}

function diffIndexedExports(
  baselineMap: ReadonlyMap<string, VerificationPublicApiExportEntry>,
  candidateMap: ReadonlyMap<string, VerificationPublicApiExportEntry>,
): EntryDiff {
  const added: VerificationPublicApiExportEntry[] = [];
  const removed: VerificationPublicApiExportEntry[] = [];
  const changed: PublicApiExportChange[] = [];

  for (const [key, baseEntry] of baselineMap.entries()) {
    const nextEntry = candidateMap.get(key);
    if (nextEntry === undefined) {
      removed.push(baseEntry);
      continue;
    }
    if (
      baseEntry.category !== nextEntry.category ||
      baseEntry.comparisonSignature !== nextEntry.comparisonSignature
    ) {
      changed.push({
        entryFile: baseEntry.entryFile,
        name: baseEntry.name,
        identity: baseEntry.identity,
        beforeCategory: baseEntry.category,
        afterCategory: nextEntry.category,
        beforeSignature: baseEntry.signature,
        afterSignature: nextEntry.signature,
        beforeComparisonSignature: baseEntry.comparisonSignature,
        afterComparisonSignature: nextEntry.comparisonSignature,
      });
    }
  }

  for (const [key, nextEntry] of candidateMap.entries()) {
    if (!baselineMap.has(key)) {
      added.push(nextEntry);
    }
  }

  added.sort(compareEntries);
  removed.sort(compareEntries);
  changed.sort(compareEntries);
  return { added, removed, changed };
}

/**
 * Language-agnostic comparison of two public API snapshots. The comparator only
 * reads the stable contract produced by each language pack (logical identity,
 * canonical comparison signature, scope fingerprint, identity version); it never
 * branches on the language id.
 */
export function diffPublicApiSnapshots(
  baseline: VerificationPublicApiSnapshot,
  candidate: VerificationPublicApiSnapshot,
): PublicApiDiffResult {
  const compatibility = checkSnapshotCompatibility(baseline, candidate);
  if (compatibility !== null) {
    return incomparableResult(compatibility.reason, compatibility.detail, null);
  }

  const mismatch = checkAnalyzerCompatibility(baseline, candidate);
  if (mismatch !== null) {
    return incomparableResult(
      "TOOLCHAIN_MISMATCH",
      "Analyzer or configuration fingerprint differs between baseline and candidate.",
      mismatch,
    );
  }

  const sides: readonly SnapshotSide[] = [
    { label: "baseline", entries: baseline.exports },
    { label: "candidate", entries: candidate.exports },
  ];
  const entriesIncomparable = checkEntriesComparable(sides);
  if (entriesIncomparable !== null) {
    return incomparableResult(entriesIncomparable.reason, entriesIncomparable.detail, null);
  }

  const diff = diffIndexedExports(indexExports(baseline.exports), indexExports(candidate.exports));

  return {
    comparable: true,
    incomparableReason: null,
    incomparableDetail: null,
    compilerMismatch: null,
    added: diff.added,
    removed: diff.removed,
    changed: diff.changed,
  };
}
