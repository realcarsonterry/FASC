import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import type { FsBoundaryError, WorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import { compareSarifFindings, parseSarifDocument } from "./domain/sarifParser.js";
import { SARIF_MAX_FILE_BYTES } from "./domain/sarifTypes.js";
import type {
  IngestSarifInput,
  NormalizedSarifFinding,
  SarifError,
  SarifIngestionReport,
  SarifUriResolver,
} from "./domain/sarifTypes.js";

const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[/\\]/;
const URI_SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
const UTF8_STRICT_DECODER = new TextDecoder("utf-8", { fatal: true });

function mapBoundaryError(error: FsBoundaryError, context: string): SarifError {
  if (error.code === "PATH_OUTSIDE_WORKSPACE") {
    return {
      code: "SARIF_PATH_OUTSIDE_WORKSPACE",
      message: `${context} resolves outside the workspace boundary.`,
    };
  }
  if (error.code === "SYMLINK_ESCAPE") {
    return {
      code: "SARIF_SYMLINK_ESCAPE",
      message: `${context} escapes the workspace boundary via symlink.`,
    };
  }
  return {
    code: "SARIF_IO_ERROR",
    message: `${context} failed workspace boundary validation (${error.code}).`,
  };
}

function getNodeErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

function decodeFileUriToCandidatePath(uri: string): string | null {
  try {
    const parsedUrl = new URL(uri);
    if (parsedUrl.protocol !== "file:") return null;
    if (parsedUrl.hostname !== "" && parsedUrl.hostname.toLowerCase() !== "localhost") {
      return null;
    }
    const decodedPathname = decodeURIComponent(parsedUrl.pathname);
    // Detect Windows drive URIs (e.g. file:///C:/Windows/win.ini) on any OS
    if (/^\/[a-zA-Z]:\//.test(decodedPathname)) {
      return process.platform === "win32" ? fileURLToPath(parsedUrl) : null;
    }
    if (process.platform === "win32") {
      // POSIX absolute file URI like file:///etc/passwd on Windows is always outside workspace
      return null;
    }
    return fileURLToPath(parsedUrl);
  } catch {
    return null;
  }
}

function combineBaseUri(
  rawUri: string,
  uriBaseId: string | undefined,
  originalUriBaseIds: Readonly<Record<string, string>>,
): string {
  if (uriBaseId === undefined) return rawUri;
  const baseUri = originalUriBaseIds[uriBaseId];
  if (baseUri === undefined) return rawUri;
  if (URI_SCHEME_RE.test(rawUri) || rawUri.startsWith("/") || WINDOWS_DRIVE_RE.test(rawUri)) {
    return rawUri;
  }
  const normalizedBase = baseUri.endsWith("/") ? baseUri : `${baseUri}/`;
  return `${normalizedBase}${rawUri.replace(/^\.\//, "")}`;
}

function normalizeCandidateUri(rawUri: string): string | null {
  const trimmed = rawUri.trim();
  if (trimmed.length === 0 || trimmed.includes("\0")) return null;

  if (trimmed.toLowerCase().startsWith("file:")) {
    return decodeFileUriToCandidatePath(trimmed);
  }
  if (WINDOWS_DRIVE_RE.test(trimmed)) {
    return process.platform === "win32" ? path.normalize(trimmed) : null;
  }
  if (URI_SCHEME_RE.test(trimmed)) {
    return null;
  }
  if (trimmed.startsWith("/")) {
    return process.platform === "win32" ? null : trimmed;
  }
  try {
    return decodeURIComponent(trimmed).replace(/\\/g, "/");
  } catch {
    return trimmed.replace(/\\/g, "/");
  }
}

function createSarifUriResolver(boundary: WorkspaceBoundary): SarifUriResolver {
  return (rawUri, uriBaseId, originalUriBaseIds): WorkspacePath | null => {
    const combined = combineBaseUri(rawUri, uriBaseId, originalUriBaseIds);
    const candidate = normalizeCandidateUri(combined);
    if (candidate === null) return null;

    const resolved = boundary.resolveInside(candidate);
    return resolved.ok ? resolved.value.workspacePath : null;
  };
}

async function readSingleSarifJson(
  boundary: WorkspaceBoundary,
  rawSarifPath: string,
): Promise<Result<{ readonly workspacePath: WorkspacePath; readonly document: unknown }, SarifError>> {
  const resolved = boundary.resolveInside(rawSarifPath);
  if (!resolved.ok) {
    return err(mapBoundaryError(resolved.error, "SARIF report path"));
  }

  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(resolved.value.absolutePath);
  } catch (error: unknown) {
    const code = getNodeErrorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return err({
        code: "SARIF_FILE_NOT_FOUND",
        message: `SARIF report '${resolved.value.workspacePath}' does not exist.`,
      });
    }
    return err({
      code: "SARIF_IO_ERROR",
      message: `Unable to inspect SARIF report '${resolved.value.workspacePath}'.`,
    });
  }

  if (!stat.isFile()) {
    return err({
      code: "SARIF_IO_ERROR",
      message: `SARIF report '${resolved.value.workspacePath}' is not a regular file.`,
    });
  }
  if (stat.size > SARIF_MAX_FILE_BYTES) {
    return err({
      code: "SARIF_FILE_TOO_LARGE",
      message: `SARIF report '${resolved.value.workspacePath}' exceeds the ${SARIF_MAX_FILE_BYTES}-byte safety limit.`,
    });
  }

  let rawText: string;
  try {
    const buffer = await fs.readFile(resolved.value.absolutePath);
    rawText = UTF8_STRICT_DECODER.decode(buffer);
  } catch {
    return err({
      code: "SARIF_INVALID_JSON",
      message: `SARIF report '${resolved.value.workspacePath}' is not valid UTF-8 text.`,
    });
  }

  try {
    return ok({
      workspacePath: resolved.value.workspacePath,
      document: JSON.parse(rawText) as unknown,
    });
  } catch {
    return err({
      code: "SARIF_INVALID_JSON",
      message: `SARIF report '${resolved.value.workspacePath}' contains malformed JSON.`,
    });
  }
}

export async function ingestSarifFiles(
  input: IngestSarifInput,
): Promise<Result<SarifIngestionReport, SarifError>> {
  const boundaryRes = createWorkspaceBoundary(input.workspaceRootAbs);
  if (!boundaryRes.ok) {
    return err(mapBoundaryError(boundaryRes.error, "Workspace root"));
  }
  const boundary = boundaryRes.value;
  const resolveUri = createSarifUriResolver(boundary);

  const sourceFiles: WorkspacePath[] = [];
  const toolNames = new Set<string>();
  const seenKeys = new Set<string>();
  const findings: NormalizedSarifFinding[] = [];
  let suppressedCount = 0;
  let droppedOutsideWorkspaceCount = 0;
  let duplicateCount = 0;

  for (const rawPath of input.sarifPaths) {
    const readRes = await readSingleSarifJson(boundary, rawPath);
    if (!readRes.ok) return readRes;

    const parsedRes = parseSarifDocument(readRes.value.document, resolveUri);
    if (!parsedRes.ok) return parsedRes;

    sourceFiles.push(readRes.value.workspacePath);
    for (const tool of parsedRes.value.toolNames) toolNames.add(tool);
    suppressedCount += parsedRes.value.suppressedCount;
    droppedOutsideWorkspaceCount += parsedRes.value.droppedOutsideWorkspaceCount;
    duplicateCount += parsedRes.value.duplicateCount;

    for (const finding of parsedRes.value.findings) {
      if (seenKeys.has(finding.dedupeKey)) {
        duplicateCount += 1;
        continue;
      }
      seenKeys.add(finding.dedupeKey);
      findings.push(finding);
    }
  }

  findings.sort(compareSarifFindings);
  const limitations: string[] = [];
  if (droppedOutsideWorkspaceCount > 0) {
    limitations.push(
      `Dropped ${droppedOutsideWorkspaceCount} SARIF finding(s) referencing paths outside workspace boundary.`,
    );
  }
  if (suppressedCount > 0) {
    limitations.push(`Skipped ${suppressedCount} suppressed SARIF finding(s).`);
  }

  return ok({
    sourceFiles: [...new Set(sourceFiles)],
    toolNames: [...toolNames].sort(),
    findings,
    suppressedCount,
    droppedOutsideWorkspaceCount,
    duplicateCount,
    limitations,
  });
}
