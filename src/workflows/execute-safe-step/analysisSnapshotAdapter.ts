import type { StandardEscapeHatchCategory } from "../../languages/contracts/public.js";
import type {
  ArchitectureFitnessSnapshot,
  EscapeHatchKind,
  PublicApiSnapshot,
  TypeDiagnosticsReport,
} from "../../modules/analysis/public.js";
import type {
  VerificationArchitectureFitnessSnapshot,
  VerificationDiagnosticsSnapshot,
  VerificationPublicApiSnapshot,
} from "../../modules/verification/public.js";
import { createLanguageId, formatProjectUnitId } from "../../shared/languageId.js";
import type { LanguageId, ProjectUnitId } from "../../shared/languageId.js";

function resolveTsLanguageId(): LanguageId {
  const parsed = createLanguageId("typescript");
  if (!parsed.ok) {
    throw new Error(parsed.error.message);
  }
  return parsed.value;
}

const TS_LANGUAGE_ID = resolveTsLanguageId();

function resolveDefaultTsProjectId(): ProjectUnitId {
  const parsed = formatProjectUnitId({ languageId: TS_LANGUAGE_ID, rootPath: "." });
  if (!parsed.ok) {
    throw new Error(parsed.error.message);
  }
  return parsed.value;
}

const DEFAULT_TS_PROJECT_ID = resolveDefaultTsProjectId();

const LEGACY_ESCAPE_HATCH_CATEGORY_MAP: Readonly<
  Record<EscapeHatchKind, StandardEscapeHatchCategory>
> = {
  explicit_any: "type_bypass",
  ts_ignore: "checker_suppression",
  ts_nocheck: "checker_suppression",
  ts_expect_error: "checker_suppression",
  eslint_disable: "linter_suppression",
  double_cast_unknown: "unsafe_cast",
  empty_catch: "swallowed_error",
};

export function toUnifiedDiagnosticsSnapshot(
  report: TypeDiagnosticsReport,
  projectId: ProjectUnitId = DEFAULT_TS_PROJECT_ID,
): VerificationDiagnosticsSnapshot {
  return {
    languageId: TS_LANGUAGE_ID,
    projectId,
    analyzer: { name: "typescript", version: "builtin" },
    summary: report.summary,
    diagnostics: report.diagnostics.map((item) => ({
      code: item.code,
      category: item.category,
      message: item.message,
      file: item.file,
      position: item.position,
      source: "typescript",
    })),
  };
}

export function toUnifiedPublicApiSnapshot(
  snapshot: PublicApiSnapshot,
): VerificationPublicApiSnapshot {
  return {
    schemaVersion: "1.0",
    languageId: TS_LANGUAGE_ID,
    entryFiles: snapshot.entryFiles,
    analyzer: { name: "typescript", version: snapshot.typeScriptVersion },
    configFingerprint: {
      hash: snapshot.compilerOptionsFingerprint.hash,
      options: { ...snapshot.compilerOptionsFingerprint.options },
    },
    exportCount: snapshot.exportCount,
    exports: snapshot.exports.map((entry) => ({
      entryFile: entry.entryFile,
      name: entry.name,
      category: entry.category,
      signature: entry.signature,
      reExportSource: entry.reExportSource,
    })),
  };
}

export function toUnifiedFitnessSnapshot(
  snapshot: ArchitectureFitnessSnapshot,
): VerificationArchitectureFitnessSnapshot {
  return {
    cycleCount: snapshot.cycleCount,
    cycles: snapshot.cycles,
    escapeHatches: snapshot.escapeHatches.map((item) => ({
      category: LEGACY_ESCAPE_HATCH_CATEGORY_MAP[item.kind],
      rawKind: item.kind,
      file: item.file,
      position: item.position,
      detail: item.detail,
    })),
    fileComplexity: snapshot.fileComplexity,
  };
}
