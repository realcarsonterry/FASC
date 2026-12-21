import { getFsErrorCode } from "../fs/retryFs.js";

export const DEFAULT_LOCK_HEARTBEAT_INTERVAL_MS = 5_000;
export const DEFAULT_LOCK_HEARTBEAT_TTL_MS = 30_000;

export type FileLockStatus = "unlocked" | "active" | "stale_dead_pid" | "unknown_owner";

export interface FileLockRecord {
  readonly pid: number;
  readonly txId: string;
  readonly lockToken?: string;
  readonly startedAt: string;
  readonly heartbeatAt: string;
}

export interface FileLockInspection {
  readonly status: FileLockStatus;
  readonly ownerId?: string;
  readonly pid?: number;
  readonly lockToken?: string;
  readonly startedAt?: string;
  readonly heartbeatAt?: string;
  readonly detail?: string;
}

export function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    const code = getFsErrorCode(error);
    if (code === "ESRCH") {
      return false;
    }
    // EPERM (owned by another user/elevation) and unknown errors must be treated as alive (fail-closed).
    return true;
  }
}

export function classifyLockRecord(
  record: FileLockRecord,
  nowMs: number,
  isPidAlive: (pid: number) => boolean = defaultIsPidAlive,
  heartbeatTtlMs: number = DEFAULT_LOCK_HEARTBEAT_TTL_MS,
): "active" | "stale_dead_pid" {
  if (!isPidAlive(record.pid)) {
    return "stale_dead_pid";
  }
  const heartbeatMs = Date.parse(record.heartbeatAt);
  if (!Number.isFinite(heartbeatMs)) {
    return "stale_dead_pid";
  }
  // Heartbeat TTL defends against OS PID reuse after an older owner died.
  return nowMs - heartbeatMs > heartbeatTtlMs ? "stale_dead_pid" : "active";
}

export function isValidLockRecord(raw: unknown): raw is FileLockRecord {
  if (typeof raw !== "object" || raw === null) {
    return false;
  }
  const obj = raw as Record<string, unknown>;
  const hasValidToken =
    obj["lockToken"] === undefined ||
    (typeof obj["lockToken"] === "string" && obj["lockToken"].length > 0);
  return (
    typeof obj["pid"] === "number" &&
    Number.isInteger(obj["pid"]) &&
    obj["pid"] > 0 &&
    typeof obj["txId"] === "string" &&
    obj["txId"].length > 0 &&
    typeof obj["startedAt"] === "string" &&
    typeof obj["heartbeatAt"] === "string" &&
    hasValidToken
  );
}

export function isLockRecordOwnedBy(
  record: FileLockRecord,
  ownerId: string,
  pid: number,
  lockToken: string,
): boolean {
  return record.txId === ownerId && record.pid === pid && record.lockToken === lockToken;
}

export function isSameLockRecord(left: FileLockRecord, right: FileLockRecord): boolean {
  return (
    left.pid === right.pid &&
    left.txId === right.txId &&
    left.lockToken === right.lockToken &&
    left.startedAt === right.startedAt &&
    left.heartbeatAt === right.heartbeatAt
  );
}
