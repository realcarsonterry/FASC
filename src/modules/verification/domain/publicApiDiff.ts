import type {
  CompilerMismatchInfo,
  PublicApiDiffResult,
  PublicApiExportChange,
  VerificationPublicApiExportEntry,
  VerificationPublicApiSnapshot,
} from "./verificationTypes.js";

function buildExportKey(entry: VerificationPublicApiExportEntry): string {
  return `${entry.entryFile}::${entry.name}`;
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

function indexExports(
  entries: readonly VerificationPublicApiExportEntry[],
): Map<string, VerificationPublicApiExportEntry> {
  const map = new Map<string, VerificationPublicApiExportEntry>();
  for (const entry of entries) {
    map.set(buildExportKey(entry), entry);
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

export function diffPublicApiSnapshots(
  baseline: VerificationPublicApiSnapshot,
  candidate: VerificationPublicApiSnapshot,
): PublicApiDiffResult {
  const mismatch = checkAnalyzerCompatibility(baseline, candidate);
  if (mismatch !== null) {
    return {
      comparable: false,
      compilerMismatch: mismatch,
      added: [],
      removed: [],
      changed: [],
    };
  }

  const baselineMap = indexExports(baseline.exports);
  const candidateMap = indexExports(candidate.exports);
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
      baseEntry.signature !== nextEntry.signature
    ) {
      changed.push({
        entryFile: baseEntry.entryFile,
        name: baseEntry.name,
        beforeCategory: baseEntry.category,
        afterCategory: nextEntry.category,
        beforeSignature: baseEntry.signature,
        afterSignature: nextEntry.signature,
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

  return {
    comparable: true,
    compilerMismatch: null,
    added,
    removed,
    changed,
  };
}
