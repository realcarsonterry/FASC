import { describe, expect, it } from "vitest";
import {
  buildCanonicalCacheScope,
  createMcpReadCache,
  createWorkspaceConcurrencyGuard,
  deriveRevisionFingerprint,
  sanitizeMcpMessage,
} from "../../../src/adapters/mcp/index.js";

describe("McpReadCache", () => {
  it("enforces bounded LRU eviction and refreshes recency on get", () => {
    const cache = createMcpReadCache(2);
    const keyA = {
      workspaceKey: "ws_a",
      revisionFingerprint: "git:aaa",
      projectKey: "tsconfig.json",
      scope: "analyzeWorkspace",
    };
    const keyB = {
      workspaceKey: "ws_b",
      revisionFingerprint: "git:bbb",
      projectKey: "tsconfig.json",
      scope: "analyzeWorkspace",
    };
    const keyC = {
      workspaceKey: "ws_c",
      revisionFingerprint: "git:ccc",
      projectKey: "tsconfig.json",
      scope: "analyzeWorkspace",
    };

    cache.set(keyA, { id: "A" });
    cache.set(keyB, { id: "B" });
    // Access A so B becomes least-recently-used.
    expect(cache.get(keyA)).toEqual({ id: "A" });

    cache.set(keyC, { id: "C" });
    expect(cache.get(keyB)).toBeUndefined();
    expect(cache.get(keyA)).toEqual({ id: "A" });
    expect(cache.get(keyC)).toEqual({ id: "C" });
    expect(cache.getStats().evictions).toBe(1);
    expect(cache.getStats().size).toBe(2);
  });

  it("never cross-reads entries computed under a different language fact context", () => {
    const cache = createMcpReadCache(10);
    const base = {
      workspaceKey: "ws_a",
      revisionFingerprint: "git:111",
      projectKey: "go.mod",
      scope: "analyzeWorkspace",
    };
    const linuxKey = {
      ...base,
      analysisContextFingerprint: "rule=1.0.0;goos=linux;goarch=amd64;cgo=1;tags=",
    };
    const windowsKey = {
      ...base,
      analysisContextFingerprint: "rule=1.0.0;goos=windows;goarch=amd64;cgo=1;tags=",
    };

    cache.set(linuxKey, { id: "linux" });
    expect(cache.get(linuxKey)).toEqual({ id: "linux" });
    expect(cache.get(windowsKey)).toBeUndefined();
    expect(cache.get(base)).toBeUndefined();

    cache.set(windowsKey, { id: "windows" });
    expect(cache.get(linuxKey)).toEqual({ id: "linux" });
    expect(cache.get(windowsKey)).toEqual({ id: "windows" });
    expect(cache.getStats().size).toBe(2);
  });

  it("invalidates only entries belonging to the target workspace and clears cleanly", () => {
    const cache = createMcpReadCache(10);
    const keyA1 = {
      workspaceKey: "ws_a",
      revisionFingerprint: "git:111",
      projectKey: "tsconfig.json",
      scope: "analyzeWorkspace",
    };
    const keyA2 = {
      workspaceKey: "ws_a",
      revisionFingerprint: "git:111",
      projectKey: "tsconfig.json",
      scope: buildCanonicalCacheScope("listSymbols", { offset: 0, limit: 10 }),
    };
    const keyB = {
      workspaceKey: "ws_b",
      revisionFingerprint: "git:222",
      projectKey: "tsconfig.json",
      scope: "analyzeWorkspace",
    };

    cache.set(keyA1, 1);
    cache.set(keyA2, 2);
    cache.set(keyB, 3);

    const removed = cache.invalidateWorkspace("ws_a");
    expect(removed).toBe(2);
    expect(cache.get(keyA1)).toBeUndefined();
    expect(cache.get(keyA2)).toBeUndefined();
    expect(cache.get(keyB)).toBe(3);

    cache.clear();
    expect(cache.getStats().size).toBe(0);
  });

  it("bypasses dirty git revisions and builds collision-free canonical scopes", () => {
    expect(
      deriveRevisionFingerprint({
        kind: "git",
        value: "abc123",
        dirty: true,
        gitScope: "repo-root",
      }),
    ).toBeNull();

    expect(
      deriveRevisionFingerprint({
        kind: "git",
        value: "abc123",
        dirty: false,
        gitScope: "repo-root",
      }),
    ).toBe("git:abc123");

    expect(
      deriveRevisionFingerprint({
        kind: "content-hash",
        value: "sha256:deadbeef",
        degradedReason: "not_a_git_repository",
      }),
    ).toBe("content:sha256:deadbeef");

    const scope1 = buildCanonicalCacheScope("listSymbols", {
      limit: 10,
      offset: 0,
      file: "src/a.ts",
      kind: undefined,
    });
    const scope2 = buildCanonicalCacheScope("listSymbols", {
      file: "src/a.ts",
      offset: 0,
      limit: 10,
    });
    const scope3 = buildCanonicalCacheScope("listSymbols", {
      file: "src/a.ts",
      offset: 10,
      limit: 10,
    });

    expect(scope1).toBe(scope2);
    expect(scope1).not.toBe(scope3);
  });
});

describe("WorkspaceConcurrencyGuard", () => {
  it("rejects same-workspace concurrent writes with WORKSPACE_BUSY while allowing distinct workspaces", () => {
    const guard = createWorkspaceConcurrencyGuard(4);
    const leaseA1 = guard.acquireWrite("ws_a");
    expect(leaseA1.ok).toBe(true);

    const leaseA2 = guard.acquireWrite("ws_a");
    expect(leaseA2.ok).toBe(false);
    if (!leaseA2.ok) {
      expect(leaseA2.error.code).toBe("WORKSPACE_BUSY");
    }

    const leaseB1 = guard.acquireWrite("ws_b");
    expect(leaseB1.ok).toBe(true);
    expect(guard.getActiveCounts().globalActive).toBe(2);
    expect(guard.getActiveCounts().activeWriteWorkspaces).toBe(2);

    if (leaseA1.ok) {
      leaseA1.value.release();
      leaseA1.value.release(); // idempotent
    }
    const leaseA3 = guard.acquireWrite("ws_a");
    expect(leaseA3.ok).toBe(true);
    if (leaseA3.ok) {
      leaseA3.value.release();
    }
    if (leaseB1.ok) {
      leaseB1.value.release();
    }
    expect(guard.getActiveCounts().globalActive).toBe(0);
  });

  it("enforces global concurrency cap, client cancellation, and graceful shutdown drain", async () => {
    const guard = createWorkspaceConcurrencyGuard(2);
    const r1 = guard.acquireRead();
    const r2 = guard.acquireRead();
    const r3 = guard.acquireRead();
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r3.ok).toBe(false);
    if (!r3.ok) {
      expect(r3.error.code).toBe("MAX_CONCURRENCY_EXCEEDED");
    }

    const cancelled = new AbortController();
    cancelled.abort();
    const cancelledLease = guard.acquireRead(cancelled.signal);
    expect(cancelledLease.ok).toBe(false);
    if (!cancelledLease.ok) {
      expect(cancelledLease.error.code).toBe("REQUEST_CANCELLED");
    }

    guard.beginShutdown();
    if (r1.ok) {
      expect(r1.value.signal.aborted).toBe(true);
    }
    const afterShutdown = guard.acquireRead();
    expect(afterShutdown.ok).toBe(false);
    if (!afterShutdown.ok) {
      expect(afterShutdown.error.code).toBe("SERVER_SHUTTING_DOWN");
    }

    const drainPromise = guard.waitForDrain(2_000);
    if (r1.ok) {
      r1.value.release();
    }
    if (r2.ok) {
      r2.value.release();
    }
    expect(await drainPromise).toBe(true);
  });

  it("redacts Windows and POSIX host absolute paths from sanitized messages", () => {
    const msg = sanitizeMcpMessage(
      "Failed reading C:\\Users\\Alice\\secret\\repo\\src\\a.ts and /Users/alice/private/file.ts\nwith stack line",
    );
    expect(msg).not.toContain("C:\\Users");
    expect(msg).not.toContain("/Users/alice");
    expect(msg).not.toContain("\n");
    expect(msg).toContain("<redacted-path>");
  });
});
