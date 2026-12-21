import fs from "node:fs";
import type {
  CommandArgvSpec,
  ManagedServiceProfile,
  ManagedServiceReadyProbeSpec,
} from "../modules/verification/public.js";
import { createWorkspaceBoundary } from "../platform/fs/workspaceBoundary.js";
import { isValidEnvKeyName } from "../platform/process/envSanitizer.js";
import { err, ok } from "../shared/result.js";
import type { Result } from "../shared/result.js";
import type { CandidateServiceError } from "../workflows/execute-safe-step/index.js";

const SHELL_META_PATTERN = /[;&|`$<>()\r\n\0]/;
const PROFILE_CONFIG_RELATIVE_PATH = ".fasc/service-profiles.json";

function isSafeCommandExecutable(value: string): boolean {
  if (value.length === 0 || SHELL_META_PATTERN.test(value)) {
    return false;
  }
  const lastSep = Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\"));
  if (lastSep === -1) {
    return !/\s/.test(value);
  }
  const baseName = value.slice(lastSep + 1);
  return baseName.length > 0 && !/\s/.test(baseName);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isSafeRelativePath(value: unknown): value is string {
  if (!isNonEmptyString(value)) return false;
  const trimmed = value.trim();
  return (
    !trimmed.includes("\0") &&
    !trimmed.startsWith("/") &&
    !trimmed.startsWith("\\") &&
    !/^[A-Za-z]:/.test(trimmed) &&
    !trimmed.split(/[\\/]+/).includes("..")
  );
}

function invalidProfile(message: string): Result<never, CandidateServiceError> {
  return err({ code: "SERVICE_PROFILE_INVALID", message });
}

function parseCommandSpec(raw: unknown, label: string): Result<CommandArgvSpec, CandidateServiceError> {
  if (typeof raw !== "object" || raw === null) {
    return invalidProfile(`${label} must be an object with command and args.`);
  }
  const obj = raw as Record<string, unknown>;
  if (!isNonEmptyString(obj["command"]) || !isSafeCommandExecutable(obj["command"].trim())) {
    return invalidProfile(
      `${label}.command must be a single executable name or path without arguments or shell syntax.`,
    );
  }
  const rawArgs = obj["args"];
  if (!Array.isArray(rawArgs) || !rawArgs.every((a) => typeof a === "string" && !a.includes("\0"))) {
    return invalidProfile(`${label}.args must be an array of strings.`);
  }
  const cwdRelative = obj["cwdRelative"];
  if (cwdRelative !== undefined && !isSafeRelativePath(cwdRelative)) {
    return invalidProfile(`${label}.cwdRelative escapes workspace boundary.`);
  }
  return ok({
    command: obj["command"].trim(),
    args: rawArgs as string[],
    ...(cwdRelative !== undefined ? { cwdRelative: cwdRelative.trim() } : {}),
  });
}

function parseReadyProbe(raw: unknown): Result<ManagedServiceReadyProbeSpec, CandidateServiceError> {
  if (typeof raw !== "object" || raw === null) {
    return invalidProfile("readyProbe must be an object.");
  }
  const obj = raw as Record<string, unknown>;
  if (!isNonEmptyString(obj["path"]) || !obj["path"].trim().startsWith("/")) {
    return invalidProfile("readyProbe.path must start with '/'.");
  }
  return ok({
    path: obj["path"].trim(),
    ...(typeof obj["timeoutMs"] === "number" ? { timeoutMs: obj["timeoutMs"] } : {}),
    ...(typeof obj["pollIntervalMs"] === "number" ? { pollIntervalMs: obj["pollIntervalMs"] } : {}),
    ...(isNonEmptyString(obj["identityHeaderInstanceId"])
      ? { identityHeaderInstanceId: obj["identityHeaderInstanceId"].trim() }
      : {}),
    ...(isNonEmptyString(obj["identityHeaderFingerprint"])
      ? { identityHeaderFingerprint: obj["identityHeaderFingerprint"].trim() }
      : {}),
    ...(isNonEmptyString(obj["identityJsonInstanceIdField"])
      ? { identityJsonInstanceIdField: obj["identityJsonInstanceIdField"].trim() }
      : {}),
    ...(isNonEmptyString(obj["identityJsonFingerprintField"])
      ? { identityJsonFingerprintField: obj["identityJsonFingerprintField"].trim() }
      : {}),
  });
}

function parseOptionalEnvKey(value: unknown, label: string): Result<string | undefined, CandidateServiceError> {
  if (value === undefined) return ok(undefined);
  if (!isNonEmptyString(value) || !isValidEnvKeyName(value.trim())) {
    return invalidProfile(`${label} must be a valid env key name.`);
  }
  return ok(value.trim());
}

function parseOptionalStringArray(
  value: unknown,
  predicate: (item: unknown) => boolean,
  errorMessage: string,
): Result<readonly string[] | undefined, CandidateServiceError> {
  if (value === undefined) return ok(undefined);
  if (!Array.isArray(value) || !value.every(predicate)) {
    return invalidProfile(errorMessage);
  }
  return ok((value as string[]).map((item) => item.trim()));
}

function parseOptionalProfileFields(
  obj: Record<string, unknown>,
): Result<
  Pick<ManagedServiceProfile, "port" | "portEnvKey" | "baseUrlEnvKey" | "buildOutputDirs" | "extraReservedEnvKeys">,
  CandidateServiceError
> {
  const port = obj["port"];
  if (port !== undefined && (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65_535)) {
    return invalidProfile("profile.port must be an integer between 1 and 65535.");
  }
  const portEnvKey = parseOptionalEnvKey(obj["portEnvKey"], "profile.portEnvKey");
  if (!portEnvKey.ok) return portEnvKey;
  const baseUrlEnvKey = parseOptionalEnvKey(obj["baseUrlEnvKey"], "profile.baseUrlEnvKey");
  if (!baseUrlEnvKey.ok) return baseUrlEnvKey;
  const buildOutputDirs = parseOptionalStringArray(
    obj["buildOutputDirs"],
    isSafeRelativePath,
    "profile.buildOutputDirs must be workspace-relative paths.",
  );
  if (!buildOutputDirs.ok) return buildOutputDirs;
  const extraReservedEnvKeys = parseOptionalStringArray(
    obj["extraReservedEnvKeys"],
    (item) => isNonEmptyString(item) && isValidEnvKeyName(item.trim()),
    "profile.extraReservedEnvKeys must be valid env key names.",
  );
  if (!extraReservedEnvKeys.ok) return extraReservedEnvKeys;

  return ok({
    ...(port !== undefined ? { port } : {}),
    ...(portEnvKey.value !== undefined ? { portEnvKey: portEnvKey.value } : {}),
    ...(baseUrlEnvKey.value !== undefined ? { baseUrlEnvKey: baseUrlEnvKey.value } : {}),
    ...(buildOutputDirs.value !== undefined ? { buildOutputDirs: buildOutputDirs.value } : {}),
    ...(extraReservedEnvKeys.value !== undefined ? { extraReservedEnvKeys: extraReservedEnvKeys.value } : {}),
  });
}

function parseProfileObject(
  profileId: string,
  raw: unknown,
): Result<ManagedServiceProfile, CandidateServiceError> {
  if (typeof raw !== "object" || raw === null) {
    return invalidProfile(`Managed service profile '${profileId}' must be an object.`);
  }
  const obj = raw as Record<string, unknown>;
  const start = parseCommandSpec(obj["start"], `profile '${profileId}'.start`);
  if (!start.ok) return start;
  const readyProbe = parseReadyProbe(obj["readyProbe"]);
  if (!readyProbe.ok) return readyProbe;
  const build =
    obj["build"] !== undefined ? parseCommandSpec(obj["build"], `profile '${profileId}'.build`) : undefined;
  if (build !== undefined && !build.ok) return build;
  const optionals = parseOptionalProfileFields(obj);
  if (!optionals.ok) return optionals;

  return ok({
    profileId,
    ...(build !== undefined ? { build: build.value } : {}),
    start: start.value,
    readyProbe: readyProbe.value,
    ...optionals.value,
  });
}

export async function loadManagedServiceProfileFromWorkspace(
  worktreePath: string,
  profileId: string,
): Promise<Result<ManagedServiceProfile, CandidateServiceError>> {
  const boundary = createWorkspaceBoundary(worktreePath);
  if (!boundary.ok) return invalidProfile(boundary.error.message);
  const resolved = boundary.value.resolveInside(PROFILE_CONFIG_RELATIVE_PATH);
  if (!resolved.ok || !fs.existsSync(resolved.value.absolutePath)) {
    return invalidProfile(
      `Managed service profile '${profileId}' was not found (missing '${PROFILE_CONFIG_RELATIVE_PATH}' and no explicit serviceProfile was supplied).`,
    );
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(fs.readFileSync(resolved.value.absolutePath, "utf8"));
  } catch {
    return invalidProfile(`Failed to parse '${PROFILE_CONFIG_RELATIVE_PATH}' as valid JSON.`);
  }
  if (typeof parsedJson !== "object" || parsedJson === null || !("profiles" in parsedJson)) {
    return invalidProfile(`'${PROFILE_CONFIG_RELATIVE_PATH}' must contain a top-level 'profiles' object.`);
  }
  const profiles = (parsedJson as { readonly profiles?: unknown }).profiles;
  if (typeof profiles !== "object" || profiles === null || !(profileId in profiles)) {
    return invalidProfile(
      `Managed service profile '${profileId}' is not defined in '${PROFILE_CONFIG_RELATIVE_PATH}'.`,
    );
  }
  return parseProfileObject(profileId, (profiles as Record<string, unknown>)[profileId]);
}
