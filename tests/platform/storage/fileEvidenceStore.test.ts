import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CorruptStorageRecordError,
  STATE_DIR_ENV_VAR,
  computeRepoHash,
  createFileAtomicRecordStore,
  isSafeRecordFileSegment,
  resolveRepoEvidenceDir,
  resolveStateRoot,
} from "../../../src/platform/storage/index.js";

interface TestRecord {
  readonly id: string;
  readonly bucket: string;
  readonly createdAtMs: number;
  readonly label: string;
}

interface TestSummary {
  readonly id: string;
  readonly label: string;
}

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function isValidTestRecord(raw: unknown): raw is TestRecord {
  if (typeof raw !== "object" || raw === null) {
    return false;
  }
  const obj = raw as Record<string, unknown>;
  return (
    typeof obj["id"] === "string" &&
    typeof obj["bucket"] === "string" &&
    typeof obj["createdAtMs"] === "number" &&
    typeof obj["label"] === "string"
  );
}

function createStore(stateRoot: string, maxEntries = 200) {
  return createFileAtomicRecordStore<TestRecord, TestSummary>({
    stateRoot,
    maxEntries,
    getRecordId: (r) => r.id,
    getBucketKey: (r) => r.bucket,
    getCreatedAtMs: (r) => r.createdAtMs,
    sanitize: (r) => ({ ...r, label: r.label.trim() }),
    validate: isValidTestRecord,
    toSummary: (r) => ({ id: r.id, label: r.label }),
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("stateDirectory & FileAtomicRecordStore", () => {
  it("resolves OS state directories with precedence: explicit > REFACT_MCP_STATE_DIR > OS default", () => {
    const explicit = resolveStateRoot({
      stateRoot: "/custom/explicit",
      environment: {
        platform: "linux",
        env: { [STATE_DIR_ENV_VAR]: "/env/override", XDG_STATE_HOME: "/xdg/state" },
        homedir: () => "/home/alice",
      },
    });
    expect(explicit).toBe(path.resolve("/custom/explicit"));

    const fromEnv = resolveStateRoot({
      environment: {
        platform: "linux",
        env: { [STATE_DIR_ENV_VAR]: "/env/override", XDG_STATE_HOME: "/xdg/state" },
        homedir: () => "/home/alice",
      },
    });
    expect(fromEnv).toBe(path.resolve("/env/override"));

    const linuxXdg = resolveStateRoot({
      environment: {
        platform: "linux",
        env: { XDG_STATE_HOME: "/xdg/state" },
        homedir: () => "/home/alice",
      },
    });
    expect(linuxXdg).toBe(path.resolve("/xdg/state", "refact-mcp"));

    const mac = resolveStateRoot({
      environment: {
        platform: "darwin",
        env: {},
        homedir: () => "/Users/alice",
      },
    });
    expect(mac).toBe(path.resolve("/Users/alice", "Library", "Application Support", "refact-mcp"));

    const win = resolveStateRoot({
      environment: {
        platform: "win32",
        env: { LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local" },
        homedir: () => "C:\\Users\\Alice",
      },
    });
    expect(win).toBe(path.resolve("C:\\Users\\Alice\\AppData\\Local", "refact-mcp"));
  });

  it("handles concurrent writes with zero lost updates, no index.json, and deterministic eviction", async () => {
    const stateRoot = makeTempDir("refact-store-");
    const bucket = computeRepoHash(path.join(stateRoot, "repo-a"));
    const store = createStore(stateRoot, 15);

    const baseTime = 1_733_220_000_000;
    const writes = Array.from({ length: 20 }, (_, i) =>
      store.save({
        id: `evd_${String(i).padStart(2, "0")}`,
        bucket,
        createdAtMs: baseTime + i * 100,
        label: `step-${i}`,
      }),
    );
    await Promise.all(writes);

    const bucketDir = resolveRepoEvidenceDir(stateRoot, bucket);
    const files = fs.readdirSync(bucketDir);
    expect(files.includes("index.json")).toBe(false);
    expect(files.length).toBe(15);

    const page = await store.listSummary({ offset: 0, limit: 20 });
    expect(page.total).toBe(15);
    expect(page.items[0]?.id).toBe("evd_19");
    expect(page.items[14]?.id).toBe("evd_05");

    const loaded = await store.getById("evd_19");
    expect(loaded?.label).toBe("step-19");
    expect(await store.getById("evd_00")).toBeNull();
  });

  it("rejects unsafe traversal record IDs and fails closed on corrupt JSON files", async () => {
    const stateRoot = makeTempDir("refact-corrupt-");
    const bucket = "abc123def4567890";
    const store = createStore(stateRoot);

    expect(isSafeRecordFileSegment("../escape")).toBe(false);
    expect(isSafeRecordFileSegment("a/b")).toBe(false);
    expect(isSafeRecordFileSegment("a\\b")).toBe(false);
    expect(isSafeRecordFileSegment("evd_valid-1.0")).toBe(true);

    await expect(
      store.save({ id: "../evil", bucket, createdAtMs: Date.now(), label: "bad" }),
    ).rejects.toThrow(/Unsafe evidence record ID/);

    const bucketDir = resolveRepoEvidenceDir(stateRoot, bucket);
    fs.mkdirSync(bucketDir, { recursive: true });
    fs.writeFileSync(
      path.join(bucketDir, "001733220000999_evd_broken.json"),
      "{not-valid-json",
      "utf8",
    );

    await expect(store.listSummary()).rejects.toBeInstanceOf(CorruptStorageRecordError);
    await expect(store.getById("evd_broken")).rejects.toMatchObject({
      code: "CORRUPT_EVIDENCE_FILE",
    });
  });
});
