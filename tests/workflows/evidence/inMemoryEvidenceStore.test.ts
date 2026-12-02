import { describe, expect, it } from "vitest";
import { DEFAULT_REFACTOR_VERIFICATION_POLICY } from "../../../src/modules/verification/public.js";
import type { VerificationReport } from "../../../src/modules/verification/public.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";
import {
  EVIDENCE_SCHEMA_VERSION,
  createInMemoryEvidenceStore,
  runGetEvidence,
  runListEvidenceSummaries,
  sanitizeEvidenceRecord,
  sanitizeTextForEvidence,
} from "../../../src/workflows/evidence/index.js";
import type { RefactorEvidenceRecord } from "../../../src/workflows/evidence/index.js";

function wp(raw: string): WorkspacePath {
  const result = createWorkspacePath(raw);
  if (!result.ok) {
    throw new Error(`Invalid test WorkspacePath: ${raw}`);
  }
  return result.value;
}

function makeRecord(
  id: string,
  overrides?: Partial<RefactorEvidenceRecord>,
): RefactorEvidenceRecord {
  return {
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    evidenceId: id,
    createdAt: "2026-12-02T10:00:00.000Z",
    workspaceId: "ws_123",
    workspaceName: "messy-monolith",
    operation: "moveSymbol",
    dryRun: false,
    outcome: "committed",
    target: {
      symbolId: "sym:v1|src/godService.ts|function|buildCustomerNotice",
      sourceFile: wp("src/godService.ts"),
      targetFile: wp("src/customerNotice.ts"),
      preserveReExport: true,
    },
    baseRevision: {
      kind: "git",
      value: "abc1234",
      dirty: false,
      gitScope: "repo-root",
    },
    baseSha: "abc1234",
    mergedCommitSha: "def5678",
    planFingerprint: "plan-fp-1",
    approvalsEvaluated: [],
    transformReceipt: null,
    gateReport: null,
    transactionState: "committed",
    manualRecovery: null,
    error: null,
    cleanupDiagnostics: [],
    limitations: [],
    ...overrides,
  };
}

describe("InMemoryEvidenceStore and evidence sanitization", () => {
  it("enforces maxEntries with FIFO eviction by default and paginates newest-first", () => {
    const store = createInMemoryEvidenceStore({ maxEntries: 2, evictionPolicy: "fifo" });
    store.save(makeRecord("evd_1"));
    store.save(makeRecord("evd_2"));

    // Reading evd_1 does NOT prevent eviction under FIFO.
    expect(store.getById("evd_1")?.evidenceId).toBe("evd_1");

    store.save(makeRecord("evd_3"));
    expect(store.getById("evd_1")).toBeNull();
    expect(store.getById("evd_2")?.schemaVersion).toBe("1.0");
    expect(store.getById("evd_3")?.evidenceId).toBe("evd_3");

    const page = store.listSummary({ offset: 0, limit: 1 });
    expect(page.total).toBe(2);
    expect(page.items.map((item) => item.evidenceId)).toEqual(["evd_3"]);

    const secondPage = store.listSummary({ offset: 1, limit: 1 });
    expect(secondPage.items.map((item) => item.evidenceId)).toEqual(["evd_2"]);
  });

  it("supports LRU eviction policy when configured", () => {
    const store = createInMemoryEvidenceStore({ maxEntries: 2, evictionPolicy: "lru" });
    store.save(makeRecord("evd_1"));
    store.save(makeRecord("evd_2"));

    // Touch evd_1 so evd_2 becomes least recently used.
    expect(store.getById("evd_1")?.evidenceId).toBe("evd_1");

    store.save(makeRecord("evd_3"));
    expect(store.getById("evd_1")?.evidenceId).toBe("evd_1");
    expect(store.getById("evd_2")).toBeNull();
    expect(store.getById("evd_3")?.evidenceId).toBe("evd_3");
  });

  it("rejects invalid maxEntries and validates getEvidence / listSummary pagination boundaries", () => {
    expect(() => createInMemoryEvidenceStore({ maxEntries: 0 })).toThrow(RangeError);
    expect(() => createInMemoryEvidenceStore({ maxEntries: -5 })).toThrow(RangeError);

    const store = createInMemoryEvidenceStore();
    store.save(makeRecord("evd_a"));

    const emptyId = runGetEvidence(store, { evidenceId: "   " });
    expect(emptyId.ok).toBe(false);
    if (!emptyId.ok) {
      expect(emptyId.error.code).toBe("INVALID_EVIDENCE_ID");
    }

    const missing = runGetEvidence(store, { evidenceId: "evd_missing" });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.code).toBe("EVIDENCE_NOT_FOUND");
    }

    const badOffset = runListEvidenceSummaries(store, { offset: -1, limit: 10 });
    expect(badOffset.ok).toBe(false);
    if (!badOffset.ok) {
      expect(badOffset.error.code).toBe("INVALID_PAGINATION");
    }

    const tooLargeLimit = runListEvidenceSummaries(store, { offset: 0, limit: 500 });
    expect(tooLargeLimit.ok).toBe(false);
    if (!tooLargeLimit.ok) {
      expect(tooLargeLimit.error.code).toBe("INVALID_PAGINATION");
    }

    const valid = runGetEvidence(store, { evidenceId: "evd_a" });
    expect(valid.ok).toBe(true);
  });

  it("redacts both workspaceRoot and worktreePath across Windows/POSIX forms and strips extra unallowed fields", () => {
    const context = {
      workspaceRoot: "C:\\Users\\Alice\\Repo\\messy-monolith",
      worktreePath: "C:\\Users\\Alice\\AppData\\Local\\Temp\\refact-wt-99",
    };

    const sanitizedText = sanitizeTextForEvidence(
      "Failed in c:/users/alice/appdata/local/temp/refact-wt-99/src/godService.ts while comparing with C:\\Users\\Alice\\Repo\\messy-monolith\\src\\index.ts and /Users/alice/secret.env",
      context,
    );
    expect(sanitizedText).not.toContain("Alice");
    expect(sanitizedText).not.toContain("alice");
    expect(sanitizedText).not.toMatch(/[a-zA-Z]:[\\/]/);
    expect(sanitizedText).toContain("<worktree>");
    expect(sanitizedText).toContain("<workspace>");
    expect(sanitizedText).toContain("<redacted-path>");

    const gateReport: VerificationReport = {
      schemaVersion: "1.0",
      decision: "blocked",
      decisionReason: "Error at C:\\Users\\Alice\\AppData\\Local\\Temp\\refact-wt-99\\src\\godService.ts",
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY,
      gates: [
        {
          gateId: "project_tests",
          status: "failed",
          reasonCode: "TEST_EXIT_NON_ZERO",
          summary: "Failed under c:\\users\\alice\\repo\\messy-monolith",
          durationMs: 12,
          warnings: ["Warning in /tmp/refact-wt-99/foo.ts"],
          details: {
            kind: "project_tests",
            scriptPresent: true,
            testScript: "node --test",
            authorized: true,
            commandDisplay: "npm test",
            exitCode: 1,
            signal: null,
            terminationReason: "completed",
            timedOut: false,
            durationMs: 12,
            stdoutTruncated: false,
            stderrTruncated: false,
            stdoutSummary: "at C:\\Users\\Alice\\AppData\\Local\\Temp\\refact-wt-99\\tests\\a.test.ts:10",
            stderrSummary: "at /home/dev/project/src/a.ts:5",
            environmentFingerprint: {
              platform: "win32",
              nodeVersion: "v22.0.0",
              allowedEnvKeys: ["PATH"],
              overrideEnvKeys: [],
            },
          },
        },
      ],
      summary: {
        totalGates: 1,
        passed: 0,
        failed: 1,
        skipped: 0,
        needsApproval: 0,
        inconclusive: 0,
      },
      limitations: [],
    };

    const noisyRecord = {
      ...makeRecord("evd_sec", {
        gateReport,
        error: {
          code: "TEST_FAIL",
          message: "Boom at C:\\Users\\Alice\\AppData\\Local\\Temp\\refact-wt-99\\src\\a.ts",
        },
      }),
      rawSourceCode: "export const SECRET_KEY = 'do-not-store';",
      env: { API_TOKEN: "top-secret" },
    } as unknown as RefactorEvidenceRecord;

    const sanitized = sanitizeEvidenceRecord(noisyRecord, context);
    const serialized = JSON.stringify(sanitized);
    expect(serialized).not.toContain("Alice");
    expect(serialized).not.toContain("alice");
    expect(serialized).not.toContain("SECRET_KEY");
    expect(serialized).not.toContain("top-secret");
    expect(serialized).not.toMatch(/[a-zA-Z]:\\\\/);
    expect(serialized).not.toContain("/home/dev/project");
    expect(sanitized.error?.message).toContain("<worktree>");
  });
});
