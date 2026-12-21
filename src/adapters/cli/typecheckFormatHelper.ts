import type { VerificationGateReport, VerificationTypeDiagnostic } from "../../modules/verification/public.js";

function formatDiagnosticCode(diag: VerificationTypeDiagnostic): string {
  if (
    typeof diag.code === "number" &&
    (diag.source === undefined ||
      diag.source === "typescript" ||
      diag.source === "builtin" ||
      diag.source === "local_tsc")
  ) {
    return `TS${String(diag.code)}`;
  }
  return String(diag.code);
}

function formatDiagnosticLocation(diag: VerificationTypeDiagnostic): string {
  if (diag.file !== null && diag.position !== null) {
    return `${diag.file}:${String(diag.position.line)}:${String(diag.position.column)}`;
  }
  if (diag.file !== null) {
    return diag.file;
  }
  return "<config>";
}

export function appendTypeCheckGateDetailLines(
  gate: VerificationGateReport,
  lines: string[],
  indent = "      ",
): void {
  if (gate.details.kind !== "typecheck") {
    return;
  }
  const { details } = gate;
  if (details.toolchainSource !== undefined || details.analyzerName !== undefined) {
    const sourceLabel = details.toolchainSource ?? "builtin";
    const analyzerLabel =
      details.analyzerName !== undefined
        ? details.analyzerVersion !== undefined && details.analyzerVersion.length > 0
          ? `${details.analyzerName}@${details.analyzerVersion}`
          : details.analyzerName
        : "unknown";
    lines.push(`${indent}source: ${sourceLabel} (${analyzerLabel})`);
  }

  if (details.incomparableDetail !== undefined && details.incomparableDetail !== null) {
    lines.push(`${indent}incomparable: ${details.incomparableDetail}`);
  }

  for (const diag of details.newErrors) {
    const code = formatDiagnosticCode(diag);
    const location = formatDiagnosticLocation(diag);
    const diagSource = details.toolchainSource ?? diag.source ?? "builtin";
    lines.push(`${indent}[${diagSource}] ${code} ${location} — ${diag.message}`);
  }
}
