import fs from "node:fs";
import path from "node:path";
import { getFsErrorCode, retryFsAsync } from "../fs/retryFs.js";
import { isLockRecordOwnedBy, isValidLockRecord } from "./lockRecordClassifier.js";
import type { FileLockRecord } from "./lockRecordClassifier.js";

export class LockCoordinationUnavailableError extends Error {
  readonly code = "LOCK_COORDINATION_UNAVAILABLE" as const;
  readonly causeCode?: string;

  constructor(message: string, causeCode?: string) {
    super(message);
    this.name = "LockCoordinationUnavailableError";
    if (causeCode !== undefined) {
      this.causeCode = causeCode;
    }
  }
}

export type LockFileReadResult =
  | { readonly kind: "missing" }
  | { readonly kind: "valid"; readonly record: FileLockRecord }
  | { readonly kind: "unknown_owner"; readonly detail: string };

export function assertLocksRootUsableForInspect(locksRoot: string): void {
  let current = path.resolve(locksRoot);
  while (true) {
    try {
      const stat = fs.statSync(current);
      if (!stat.isDirectory()) {
        throw new LockCoordinationUnavailableError(
          "Write lock coordination directory path is blocked by a non-directory entry.",
          "ENOTDIR",
        );
      }
      return;
    } catch (error: unknown) {
      if (error instanceof LockCoordinationUnavailableError) {
        throw error;
      }
      const code = getFsErrorCode(error);
      if (code === "ENOENT") {
        const parent = path.dirname(current);
        if (parent === current) {
          throw new LockCoordinationUnavailableError(
            "Write lock coordination directory root does not exist.",
            "ENOENT",
          );
        }
        current = parent;
        continue;
      }
      throw new LockCoordinationUnavailableError(
        "Write lock coordination directory is not accessible.",
        code,
      );
    }
  }
}

export function readLockFileSync(lockPath: string): LockFileReadResult {
  let content: string;
  try {
    content = fs.readFileSync(lockPath, "utf8");
  } catch (error: unknown) {
    const code = getFsErrorCode(error);
    if (code === "ENOENT") {
      return { kind: "missing" };
    }
    return {
      kind: "unknown_owner",
      detail: `Unable to read existing lock file (${code ?? "IO_ERROR"}).`,
    };
  }
  try {
    const parsed: unknown = JSON.parse(content);
    if (isValidLockRecord(parsed)) {
      return { kind: "valid", record: parsed };
    }
  } catch {
    return {
      kind: "unknown_owner",
      detail: "Existing lock file does not contain valid JSON.",
    };
  }
  return {
    kind: "unknown_owner",
    detail: "Existing lock file has unrecognized schema or missing owner metadata.",
  };
}

export async function unlinkLockFileIfOwned(
  lockPath: string,
  ownerId: string,
  lockToken: string,
): Promise<void> {
  const current = readLockFileSync(lockPath);
  if (
    current.kind !== "valid" ||
    !isLockRecordOwnedBy(current.record, ownerId, process.pid, lockToken)
  ) {
    return;
  }
  try {
    await retryFsAsync(() => fs.promises.unlink(lockPath));
  } catch (error: unknown) {
    if (getFsErrorCode(error) !== "ENOENT") {
      throw error;
    }
  }
}

export async function writeHeartbeatIfOwned(params: {
  readonly lockPath: string;
  readonly ownerId: string;
  readonly lockToken: string;
  readonly payload: string;
  readonly isReleased: () => boolean;
}): Promise<boolean> {
  if (params.isReleased()) {
    return false;
  }
  let fh: fs.promises.FileHandle | null = null;
  try {
    // Open without O_CREAT so a displaced owner can never recreate or overwrite a new lock inode.
    fh = await fs.promises.open(params.lockPath, "r+");
    const existingRaw = await fh.readFile({ encoding: "utf8" });
    const parsed: unknown = JSON.parse(existingRaw);
    if (
      !isValidLockRecord(parsed) ||
      !isLockRecordOwnedBy(parsed, params.ownerId, process.pid, params.lockToken)
    ) {
      return false;
    }
    if (params.isReleased()) {
      return false;
    }
    const buf = Buffer.from(params.payload, "utf8");
    await fh.write(buf, 0, buf.length, 0);
    await fh.truncate(buf.length);
    return true;
  } catch {
    return false;
  } finally {
    if (fh !== null) {
      await fh.close().catch(() => undefined);
    }
  }
}

export function tryCreateExclusiveLockFile(
  locksRoot: string,
  lockPath: string,
  ownerId: string,
  lockToken: string,
  startedAt: string,
): boolean {
  try {
    fs.mkdirSync(locksRoot, { recursive: true });
  } catch (error: unknown) {
    throw new LockCoordinationUnavailableError(
      "Failed to create write lock coordination directory.",
      getFsErrorCode(error),
    );
  }
  const record: FileLockRecord = {
    pid: process.pid,
    txId: ownerId,
    lockToken,
    startedAt,
    heartbeatAt: startedAt,
  };
  let fd: number;
  try {
    fd = fs.openSync(lockPath, "wx");
  } catch (error: unknown) {
    const code = getFsErrorCode(error);
    if (code === "EEXIST") {
      return false;
    }
    throw new LockCoordinationUnavailableError(
      "Failed to create write lock file in coordination directory.",
      code,
    );
  }
  try {
    fs.writeFileSync(fd, `${JSON.stringify(record)}\n`, "utf8");
  } catch (error: unknown) {
    const code = getFsErrorCode(error);
    try {
      fs.closeSync(fd);
    } catch {
      // Ignore close error while unwinding failed initial write.
    }
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // Best-effort cleanup of half-written lock file.
    }
    throw new LockCoordinationUnavailableError(
      "Failed to write lock ownership metadata in coordination directory.",
      code,
    );
  }
  fs.closeSync(fd);
  return true;
}
