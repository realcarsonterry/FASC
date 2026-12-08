import type { ExternalEvidenceFinding } from "../../modules/analysis/public.js";
import type {
  IngestSarifInput,
  SarifError,
  SarifIngestionReport,
} from "../../modules/sarif/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";

export interface SarifIngestionPort {
  ingestSarifFiles(
    input: IngestSarifInput,
  ): Promise<Result<SarifIngestionReport, SarifError>>;
}

export interface LoadedSarifEvidence {
  readonly report: SarifIngestionReport;
  readonly externalFindings: readonly ExternalEvidenceFinding[];
}

export function mapSarifToExternalFindings(
  report: SarifIngestionReport,
): readonly ExternalEvidenceFinding[] {
  return report.findings.map((finding) => ({
    id: finding.dedupeKey,
    sourceTool: finding.toolName,
    ruleId: finding.ruleId,
    severity: finding.severity,
    category: finding.category,
    file: finding.file,
    ...(finding.line !== undefined ? { line: finding.line } : {}),
    ...(finding.column !== undefined ? { column: finding.column } : {}),
    message: finding.message,
    ...(finding.cweIds !== undefined ? { cweIds: finding.cweIds } : {}),
  }));
}

export async function loadOptionalSarifEvidence(
  port: SarifIngestionPort | undefined,
  workspaceRootAbs: string,
  sarifPaths: readonly string[] | undefined,
): Promise<Result<LoadedSarifEvidence | undefined, SarifError>> {
  if (sarifPaths === undefined || sarifPaths.length === 0) {
    return ok(undefined);
  }
  if (port === undefined) {
    return err({
      code: "SARIF_IO_ERROR",
      message: "SARIF ingestion port is not configured.",
    });
  }
  const ingested = await port.ingestSarifFiles({ workspaceRootAbs, sarifPaths });
  if (!ingested.ok) return ingested;
  return ok({
    report: ingested.value,
    externalFindings: mapSarifToExternalFindings(ingested.value),
  });
}
