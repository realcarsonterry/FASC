export { compareSarifFindings, parseSarifDocument } from "./domain/sarifParser.js";
export {
  SARIF_CATEGORIES,
  SARIF_MAX_FILE_BYTES,
  SARIF_SEVERITIES,
  SARIF_SUPPORTED_VERSION,
} from "./domain/sarifTypes.js";
export type {
  IngestSarifInput,
  NormalizedSarifFinding,
  ParsedSarifDocument,
  SarifCategory,
  SarifError,
  SarifErrorCode,
  SarifIngestionReport,
  SarifSeverity,
  SarifUriResolver,
} from "./domain/sarifTypes.js";
export { ingestSarifFiles } from "./sarifLoader.js";
