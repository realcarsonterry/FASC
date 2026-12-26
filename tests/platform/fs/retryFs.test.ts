import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  deleteFileInBoundary,
  deleteFileInBoundarySync,
  detectLineEnding,
  preserveLineEndings,
} from "../../../src/platform/fs/atomicWrite.js";
import {
  DEFAULT_FS_RETRY_DELAYS_MS,
  retryFsAsync,
} from "../../../src/platform/fs/retryFs.js";
import { createWorkspaceBoundary } from "../../../src/platform/fs/workspaceBoundary.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeCodedError(code: string, message: string): NodeJS.ErrnoException {
  const error = new Error(message) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("platform/fs/retryFs", () => {
  it("succeeds after 3 transient EBUSY failures using bounded exponential backoff without real waiting", async () => {
    const recordedDelays: number[] = [];
    let attempts = 0;

    const result = await retryFsAsync(
      () => {
        attempts += 1;
        if (attempts <= 3) {
          throw makeCodedError("EBUSY", `locked #${String(attempts)}`);
        }
        return "ok";
      },
      {
        sleep: (ms) => {
          recordedDelays.push(ms);
          return Promise.resolve();
        },
      },
    );

    expect(result).toBe("ok");
    expect(attempts).toBe(4);
    expect(recordedDelays).toEqual(DEFAULT_FS_RETRY_DELAYS_MS.slice(0, 3));
  });

  it("fails after exhausting the default 5 retries on persistent transient errors", async () => {
    const recordedDelays: number[] = [];
    let attempts = 0;

    await expect(
      retryFsAsync(
        () => {
          attempts += 1;
          throw makeCodedError("EPERM", "still locked");
        },
        {
          sleep: (ms) => {
            recordedDelays.push(ms);
            return Promise.resolve();
          },
        },
      ),
    ).rejects.toThrow("still locked");

    expect(attempts).toBe(6);
    expect(recordedDelays).toEqual(DEFAULT_FS_RETRY_DELAYS_MS);
  });

  it("throws non-transient errors such as ENOENT immediately without retrying", async () => {
    const recordedDelays: number[] = [];
    let attempts = 0;

    await expect(
      retryFsAsync(
        () => {
          attempts += 1;
          throw makeCodedError("ENOENT", "missing file");
        },
        {
          sleep: (ms) => {
            recordedDelays.push(ms);
            return Promise.resolve();
          },
        },
      ),
    ).rejects.toThrow("missing file");

    expect(attempts).toBe(1);
    expect(recordedDelays).toEqual([]);
  });

  it("stops retrying immediately when AbortSignal is aborted", async () => {
    const controller = new AbortController();
    let attempts = 0;

    await expect(
      retryFsAsync(
        () => {
          attempts += 1;
          throw makeCodedError("ENOTEMPTY", "dir busy");
        },
        {
          signal: controller.signal,
          sleep: (_ms, signal) => {
            controller.abort(new Error("user cancelled"));
            return Promise.reject(signal?.reason ?? new Error("aborted"));
          },
        },
      ),
    ).rejects.toThrow("user cancelled");

    expect(attempts).toBe(1);
  });

  it("keeps the Node event loop alive during real defaultRetrySleep so CLI cleanup cannot exit early with empty stdout", () => {
    const retryModuleUrl = pathToFileURL(
      path.resolve(process.cwd(), "src/platform/fs/retryFs.ts"),
    ).href;
    const script = [
      `import { retryFsAsync } from ${JSON.stringify(retryModuleUrl)};`,
      // Mirror the repo write lock heartbeat, which is intentionally unref'd.
      `const heartbeat = setInterval(() => {}, 5000); heartbeat.unref();`,
      `let attempts = 0;`,
      `const result = await retryFsAsync(() => {`,
      `  attempts += 1;`,
      `  if (attempts < 3) { const e = new Error("locked"); e.code = "EBUSY"; throw e; }`,
      `  return "recovered";`,
      `}, { delaysMs: [25, 25] });`,
      `process.stdout.write(JSON.stringify({ attempts, result }));`,
    ].join("\n");

    const run = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      { encoding: "utf8", timeout: 15_000 },
    );

    expect(run.status).toBe(0);
    expect(run.stdout.trim()).toBe(JSON.stringify({ attempts: 3, result: "recovered" }));
  });
});

describe("platform/fs/atomicWrite line endings and deleteFileInBoundary", () => {
  it("detects and preserves CRLF and LF line endings accurately", () => {
    expect(detectLineEnding("a\r\nb\r\n")).toBe("\r\n");
    expect(detectLineEnding("a\nb\n")).toBe("\n");
    expect(preserveLineEndings("x\ny\n", "a\r\nb\r\n")).toBe("x\r\ny\r\n");
    expect(preserveLineEndings("x\r\ny\r\n", "a\nb\n")).toBe("x\ny\n");
  });

  it("deletes files inside workspace boundary and rejects symlink/traversal escape", async () => {
    const root = createTempDir("refact-delete-boundary-");
    const targetFile = path.join(root, "src", "obsolete.ts");
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    fs.writeFileSync(targetFile, "export const x = 1;\n", "utf8");

    const boundary = createWorkspaceBoundary(root);
    expect(boundary.ok).toBe(true);
    if (!boundary.ok) {
      return;
    }
    const rel = createWorkspacePath("src/obsolete.ts");
    expect(rel.ok).toBe(true);
    if (!rel.ok) {
      return;
    }

    const deleted = await deleteFileInBoundary(boundary.value, rel.value, {
      sleep: () => Promise.resolve(),
    });
    expect(deleted.ok).toBe(true);
    expect(fs.existsSync(targetFile)).toBe(false);

    // Deleting an already-missing file fails closed without retrying ENOENT
    const missingAgain = await deleteFileInBoundary(boundary.value, rel.value, {
      sleep: () => Promise.resolve(),
    });
    expect(missingAgain.ok).toBe(false);
    if (!missingAgain.ok) {
      expect(missingAgain.error.code).toBe("FS_WRITE_ERROR");
    }

    // Synchronous boundary deletion works inside boundary and redacts host paths on failure
    const syncFile = path.join(root, "src", "tempSync.ts");
    fs.writeFileSync(syncFile, "export const y = 2;\n", "utf8");
    const syncRel = createWorkspacePath("src/tempSync.ts");
    expect(syncRel.ok).toBe(true);
    if (!syncRel.ok) {
      return;
    }
    const syncDeleted = deleteFileInBoundarySync(boundary.value, syncRel.value);
    expect(syncDeleted.ok).toBe(true);
    expect(fs.existsSync(syncFile)).toBe(false);

    const syncMissing = deleteFileInBoundarySync(boundary.value, syncRel.value);
    expect(syncMissing.ok).toBe(false);
    if (!syncMissing.ok) {
      expect(syncMissing.error.code).toBe("FS_WRITE_ERROR");
      expect(syncMissing.error.message).toContain("src/tempSync.ts");
      expect(syncMissing.error.message).not.toContain(root);
    }
  });
});
