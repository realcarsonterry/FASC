import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { ProcessExecutionError } from "./types.js";

const POSIX_MINIMAL_ENV_KEYS = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
] as const;

const WINDOWS_MINIMAL_ENV_KEYS = [
  "PATH",
  "PATHEXT",
  "SystemRoot",
  "ComSpec",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "HOME",
  "LANG",
  "LC_ALL",
] as const;

const VALID_ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function isValidEnvKeyName(key: string): boolean {
  return VALID_ENV_KEY_PATTERN.test(key);
}

export function getMinimalAllowedEnvKeys(
  platform: NodeJS.Platform = process.platform,
): readonly string[] {
  return platform === "win32" ? WINDOWS_MINIMAL_ENV_KEYS : POSIX_MINIMAL_ENV_KEYS;
}

function findEnvEntry(
  sourceEnv: NodeJS.ProcessEnv,
  requestedKey: string,
  caseInsensitive: boolean,
): { readonly key: string; readonly value: string } | null {
  const direct = sourceEnv[requestedKey];
  if (direct !== undefined) {
    return { key: requestedKey, value: direct };
  }
  if (!caseInsensitive) {
    return null;
  }

  const targetLower = requestedKey.toLowerCase();
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value !== undefined && key.toLowerCase() === targetLower) {
      return { key, value };
    }
  }
  return null;
}

function setNormalizedEnvKey(
  target: Record<string, string>,
  key: string,
  value: string,
  caseInsensitive: boolean,
): void {
  if (caseInsensitive) {
    const keyLower = key.toLowerCase();
    for (const existingKey of Object.keys(target)) {
      if (existingKey.toLowerCase() === keyLower && existingKey !== key) {
        delete target[existingKey];
      }
    }
  }
  target[key] = value;
}

function validateEnvOverride(key: string, value: string): ProcessExecutionError | null {
  if (!VALID_ENV_KEY_PATTERN.test(key)) {
    return {
      code: "INVALID_ENV_OVERRIDE",
      message: "Environment override key contains invalid characters.",
    };
  }
  if (value.includes("\0")) {
    return {
      code: "INVALID_ENV_OVERRIDE",
      message: `Environment override '${key}' must not contain null bytes.`,
    };
  }
  return null;
}

export function buildSanitizedProcessEnv(options?: {
  readonly sourceEnv?: NodeJS.ProcessEnv;
  readonly extraAllowedKeys?: readonly string[];
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly platform?: NodeJS.Platform;
}): Result<NodeJS.ProcessEnv, ProcessExecutionError> {
  const platform = options?.platform ?? process.platform;
  const sourceEnv = options?.sourceEnv ?? process.env;
  const caseInsensitive = platform === "win32";
  const extraAllowedKeys = options?.extraAllowedKeys ?? [];
  for (const key of extraAllowedKeys) {
    if (!VALID_ENV_KEY_PATTERN.test(key)) {
      return err({
        code: "INVALID_ENV_OVERRIDE",
        message: "Allowed environment key contains invalid characters.",
      });
    }
  }

  const allowedKeys = [
    ...getMinimalAllowedEnvKeys(platform),
    ...extraAllowedKeys,
  ];

  const sanitized: Record<string, string> = {};
  for (const key of allowedKeys) {
    const entry = findEnvEntry(sourceEnv, key, caseInsensitive);
    if (entry !== null) {
      setNormalizedEnvKey(sanitized, entry.key, entry.value, caseInsensitive);
    }
  }

  const overrides = options?.envOverrides;
  if (overrides !== undefined) {
    for (const [key, value] of Object.entries(overrides)) {
      const validationError = validateEnvOverride(key, value);
      if (validationError !== null) {
        return err(validationError);
      }
      setNormalizedEnvKey(sanitized, key, value, caseInsensitive);
    }
  }

  return ok(sanitized);
}
