import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const STATE_DIR_ENV_VAR = "FASC_STATE_DIR";
export const LOCK_COORDINATION_DIR_ENV_VAR = "FASC_LOCK_COORDINATION_DIR";
const APP_STATE_SUBDIR = "fasc";
const EVIDENCE_SUBDIR = "evidence";
const LOCKS_SUBDIR = "locks";
const CACHE_SUBDIR = "cache";

export interface StateDirectoryEnvironment {
  readonly platform?: NodeJS.Platform;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homedir?: () => string;
}

export interface ResolveStateRootOptions {
  readonly stateRoot?: string;
  readonly environment?: StateDirectoryEnvironment;
}

export interface ResolveLockCoordinationRootOptions {
  readonly coordinationRoot?: string;
  readonly environment?: StateDirectoryEnvironment;
}

function getTrimmedEnv(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): string | null {
  const raw = env[key];
  if (raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function resolveOsDefaultStateRoot(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
  home: string,
): string {
  if (platform === "win32") {
    const localAppData = getTrimmedEnv(env, "LOCALAPPDATA");
    const base = localAppData ?? path.join(home, "AppData", "Local");
    return path.resolve(base, APP_STATE_SUBDIR);
  }
  if (platform === "darwin") {
    return path.resolve(home, "Library", "Application Support", APP_STATE_SUBDIR);
  }
  const xdgStateHome = getTrimmedEnv(env, "XDG_STATE_HOME");
  const linuxBase = xdgStateHome ?? path.join(home, ".local", "state");
  return path.resolve(linuxBase, APP_STATE_SUBDIR);
}

export function resolveStateRoot(options?: ResolveStateRootOptions): string {
  const explicit = options?.stateRoot?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return path.resolve(explicit);
  }

  const environment = options?.environment;
  const env = environment?.env ?? process.env;
  const envOverride = getTrimmedEnv(env, STATE_DIR_ENV_VAR);
  if (envOverride !== null) {
    return path.resolve(envOverride);
  }

  const platform = environment?.platform ?? process.platform;
  const home = (environment?.homedir ?? os.homedir)();
  return resolveOsDefaultStateRoot(platform, env, home);
}

export function resolveLockCoordinationRoot(
  options?: ResolveLockCoordinationRootOptions,
): string {
  const explicit = options?.coordinationRoot?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return path.resolve(explicit);
  }

  const environment = options?.environment;
  const env = environment?.env ?? process.env;
  const envOverride = getTrimmedEnv(env, LOCK_COORDINATION_DIR_ENV_VAR);
  if (envOverride !== null) {
    return path.resolve(envOverride);
  }

  const platform = environment?.platform ?? process.platform;
  const home = (environment?.homedir ?? os.homedir)();
  return resolveOsDefaultStateRoot(platform, env, home);
}

function canonicalizeRepoIdentityKey(
  canonicalRepoRoot: string,
  platform: NodeJS.Platform,
): string {
  let normalized = path.resolve(canonicalRepoRoot);
  if (platform === process.platform) {
    try {
      normalized = fs.realpathSync.native(normalized);
    } catch {
      // Non-existent path in unit tests or offline hash calculation: keep path.resolve result.
    }
  }
  return platform === "win32" ? normalized.toLowerCase() : normalized;
}

export function computeRepoHash(
  canonicalRepoRoot: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const key = canonicalizeRepoIdentityKey(canonicalRepoRoot, platform);
  return crypto.createHash("sha256").update(key, "utf8").digest("hex").slice(0, 16);
}

export function resolveEvidenceRootDir(stateRoot: string): string {
  return path.join(path.resolve(stateRoot), EVIDENCE_SUBDIR);
}

export function resolveRepoEvidenceDir(stateRoot: string, repoHash: string): string {
  return path.join(resolveEvidenceRootDir(stateRoot), repoHash);
}

export function resolveLocksRootDir(stateRoot: string): string {
  return path.join(path.resolve(stateRoot), LOCKS_SUBDIR);
}

export function resolveRepoLockFilePath(
  stateRoot: string,
  canonicalRepoRoot: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const repoHash = computeRepoHash(canonicalRepoRoot, platform);
  return path.join(resolveLocksRootDir(stateRoot), `${repoHash}.lock.json`);
}

export function resolveCacheRootDir(stateRoot: string): string {
  return path.join(path.resolve(stateRoot), CACHE_SUBDIR);
}

export function resolveRepoCacheDir(stateRoot: string, repoHash: string): string {
  return path.join(resolveCacheRootDir(stateRoot), repoHash);
}
