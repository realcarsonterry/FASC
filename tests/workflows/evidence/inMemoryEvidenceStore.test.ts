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
  it("enforces maxEntries with FIFO eviction by default and paginates newest-first", async () => {
    const store = createInMemoryEvidenceStore({ maxEntries: 2, evictionPolicy: "fifo" });
    await store.save(makeRecord("evd_1"));
    await store.save(makeRecord("evd_2"));

    // Reading evd_1 does NOT prevent eviction under FIFO.
    expect((await store.getById("evd_1"))?.evidenceId).toBe("evd_1");

    await store.save(makeRecord("evd_3"));
    expect(await store.getById("evd_1")).toBeNull();
    expect((await store.getById("evd_2"))?.schemaVersion).toBe("1.0");
    expect((await store.getById("evd_3"))?.evidenceId).toBe("evd_3");

    const page = await store.listSummary({ offset: 0, limit: 1 });
    expect(page.total).toBe(2);
    expect(page.items.map((item) => item.evidenceId)).toEqual(["evd_3"]);

    const secondPage = await store.listSummary({ offset: 1, limit: 1 });
    expect(secondPage.items.map((item) => item.evidenceId)).toEqual(["evd_2"]);
  });

  it("supports LRU eviction policy when configured", async () => {
    const store = createInMemoryEvidenceStore({ maxEntries: 2, evictionPolicy: "lru" });
    await store.save(makeRecord("evd_1"));
    await store.save(makeRecord("evd_2"));

    // Touch evd_1 so evd_2 becomes least recently used.
    expect((await store.getById("evd_1"))?.evidenceId).toBe("evd_1");

    await store.save(makeRecord("evd_3"));
    expect((await store.getById("evd_1"))?.evidenceId).toBe("evd_1");
    expect(await store.getById("evd_2")).toBeNull();
    expect((await store.getById("evd_3"))?.evidenceId).toBe("evd_3");
  });

  it("rejects invalid maxEntries and validates getEvidence / listSummary pagination boundaries", async () => {
    expect(() => createInMemoryEvidenceStore({ maxEntries: 0 })).toThrow(RangeError);
    expect(() => createInMemoryEvidenceStore({ maxEntries: -5 })).toThrow(RangeError);

    const store = createInMemoryEvidenceStore();
    await store.save(makeRecord("evd_a"));

    const emptyId = await runGetEvidence(store, { evidenceId: "   " });
    expect(emptyId.ok).toBe(false);
    if (!emptyId.ok) {
      expect(emptyId.error.code).toBe("INVALID_EVIDENCE_ID");
    }

    const missing = await runGetEvidence(store, { evidenceId: "evd_missing" });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.code).toBe("EVIDENCE_NOT_FOUND");
    }

    const badOffset = await runListEvidenceSummaries(store, { offset: -1, limit: 10 });
    expect(badOffset.ok).toBe(false);
    if (!badOffset.ok) {
      expect(badOffset.error.code).toBe("INVALID_PAGINATION");
    }

    const tooLargeLimit = await runListEvidenceSummaries(store, { offset: 0, limit: 500 });
    expect(tooLargeLimit.ok).toBe(false);
    if (!tooLargeLimit.ok) {
      expect(tooLargeLimit.error.code).toBe("INVALID_PAGINATION");
    }

    const valid = await runGetEvidence(store, { evidenceId: "evd_a" });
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
        {
          gateId: "architecture_fitness",
          status: "failed",
          reasonCode: "ANTI_CHEAT_ESCAPE_HATCH_ADDED",
          summary: "Violation under C:\\Users\\Alice\\AppData\\Local\\Temp\\refact-wt-99\\src\\a.ts",
          durationMs: 3,
          warnings: [],
          details: {
            kind: "architecture_fitness",
            mode: "diff",
            baselineCycleCount: 0,
            candidateCycleCount: 0,
            cycleDelta: 0,
            netEscapeHatchDeltas: {
              explicit_any: 1,
              ts_ignore: 0,
              ts_nocheck: 0,
              ts_expect_error: 0,
              eslint_disable: 0,
              double_cast_unknown: 0,
              empty_catch: 0,
            },
            violations: [
              {
                code: "ANTI_CHEAT_ESCAPE_HATCH_ADDED",
                file: wp("src/a.ts"),
                line: 5,
                message: "Added any in C:\\Users\\Alice\\Repo\\messy-monolith\\src\\a.ts",
                suggestedFix: "Clean /Users/alice/secret.ts",
              },
            ],
          },
        },
      ],
      summary: {
        totalGates: 2,
        passed: 0,
        failed: 2,
        skipped: 0,
        needsApproval: 0,
        inconclusive: 0,
      },
      actionableFeedback: [
        {
          gateId: "architecture_fitness",
          code: "ANTI_CHEAT_ESCAPE_HATCH_ADDED",
          file: wp("src/a.ts"),
          line: 5,
          message: "Added any in C:\\Users\\Alice\\AppData\\Local\\Temp\\refact-wt-99\\src\\a.ts",
          suggestedFix: "Clean C:\\Users\\Alice\\Repo\\messy-monolith\\src\\a.ts",
        },
      ],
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

  it("sanitizes self-contained EvidenceReceiptSummary details and multi-file target summaries with symbolId=null", async () => {
    const context = {
      workspaceRoot: "C:\\Users\\Alice\\Repo\\messy-monolith",
      worktreePath: "C:\\Users\\Alice\\AppData\\Local\\Temp\\refact-wt-77",
    };

    const noisyReceipt = {
      schemaVersion: EVIDENCE_SCHEMA_VERSION,
      operation: "verifiedPatch" as const,
      planFingerprint: "patch-fp-42",
      appliedFiles: [
        {
          file: wp("src/a.ts"),
          kind: "modified" as const,
          beforeFingerprint: "sha-before-a",
          afterFingerprint: "sha-after-a",
          sourceText: "const LEAKED_CODE = 123;",
        },
        {
          file: wp("src/b.ts"),
          kind: "created" as const,
          beforeFingerprint: null,
          afterFingerprint: "sha-after-b",
        },
      ],
      untouchedFilesCount: 12,
      syntaxVerified: true,
      details: {
        patchSummary:
          "Patched C:\\Users\\Alice\\AppData\\Local\\Temp\\refact-wt-77\\src\\a.ts from C:\\Users\\Alice\\Repo\\messy-monolith",
        hunkCount: 3,
        syntaxChecked: true,
        rollbackTarget: null,
        forbiddenObject: { secret: "DO_NOT_KEEP" },
      },
      extraSecretField: "TOP_SECRET_PATCH_BODY",
    } as unknown as RefactorEvidenceRecord["transformReceipt"];

    const multiFileRecord = makeRecord("evd_multi", {
      operation: "verifiedPatch",
      target: {
        symbolId: null,
        sourceFile: null,
        targetFile: null,
        preserveReExport: null,
        touchedFiles: [wp("src/a.ts"), wp("src/b.ts")],
        summaryLabel:
          "Multi-file patch in C:\\Users\\Alice\\Repo\\messy-monolith/src/a.ts and /Users/alice/private.ts",
      },
      transformReceipt: noisyReceipt,
    });

    const sanitized = sanitizeEvidenceRecord(multiFileRecord, context);
    const serialized = JSON.stringify(sanitized);

    expect(serialized).not.toContain("Alice");
    expect(serialized).not.toContain("alice");
    expect(serialized).not.toContain("LEAKED_CODE");
    expect(serialized).not.toContain("DO_NOT_KEEP");
    expect(serialized).not.toContain("TOP_SECRET_PATCH_BODY");
    expect(sanitized.target.symbolId).toBeNull();
    expect(sanitized.target.touchedFiles).toEqual([wp("src/a.ts"), wp("src/b.ts")]);
    expect(sanitized.target.summaryLabel).toContain("<workspace>");
    expect(sanitized.target.summaryLabel).toContain("<redacted-path>");
    expect(sanitized.transformReceipt?.appliedFiles).toEqual([
      {
        file: wp("src/a.ts"),
        kind: "modified",
        beforeFingerprint: "sha-before-a",
        afterFingerprint: "sha-after-a",
      },
      {
        file: wp("src/b.ts"),
        kind: "created",
        beforeFingerprint: null,
        afterFingerprint: "sha-after-b",
      },
    ]);
    expect(sanitized.transformReceipt?.details).toEqual({
      patchSummary: "Patched <worktree>\\src\\a.ts from <workspace>",
      hunkCount: 3,
      syntaxChecked: true,
      rollbackTarget: null,
    });

    const store = createInMemoryEvidenceStore();
    await store.save(sanitized);
    const page = await store.listSummary();
    expect(page.total).toBe(1);
    expect(page.items[0]?.operation).toBe("verifiedPatch");
    expect(page.items[0]?.symbolId).toBeNull();
  });

  it("redacts host workspace and worktree paths inside public_api added/removed/changed signatures (R2v-03)", () => {
    const context = {
      workspaceRoot: "C:\\Users\\Alice\\Repo\\demo",
      worktreePath: "C:\\Users\\Alice\\AppData\\Local\\Temp\\fasc-wt-9",
    };
    const report: VerificationReport = {
      schemaVersion: "1.0",
      decision: "blocked",
      decisionReason: "Public API breaking change",
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY,
      gates: [
        {
          gateId: "public_api",
          status: "failed",
          reasonCode: "BREAKING_PUBLIC_API_CHANGE",
          summary: "Public API changed",
          durationMs: 12,
          warnings: [],
          details: {
            kind: "public_api",
            mode: "diff",
            candidateExportCount: 1,
            scopeMode: "auto",
            coverage: { protectedCount: 1, discoveredCount: 1, limitations: [] },
            uncoveredExports: [],
            added: [
              {
                entryFile: wp("src/index.ts"),
                name: "addedNs",
                category: "value",
                signature: 'typeof import("C:/Users/Alice/AppData/Local/Temp/fasc-wt-9/src/a")',
                comparisonSignature: '"C:/Users/Alice/AppData/Local/Temp/fasc-wt-9/src/a" { x: number; }',
                comparisonIndeterminateReason: null,
                identity: { projectId: "typescript:." as never, scopeId: "module:./src", qualifiedName: "addedNs" },
                reExportSource: null,
              },
            ],
            removed: [
              {
                entryFile: wp("src/index.ts"),
                name: "removedNs",
                category: "value",
                signature: 'typeof import("C:/Users/Alice/Repo/demo/src/b")',
                comparisonSignature: '"C:/Users/Alice/Repo/demo/src/b" { y: string; }',
                comparisonIndeterminateReason: null,
                identity: { projectId: "typescript:." as never, scopeId: "module:./src", qualifiedName: "removedNs" },
                reExportSource: null,
              },
            ],
            changed: [
              {
                entryFile: wp("src/index.ts"),
                name: "paymentNs",
                identity: { projectId: "typescript:." as never, scopeId: "module:./src", qualifiedName: "paymentNs" },
                beforeCategory: "value",
                afterCategory: "value",
                beforeSignature: 'typeof import("C:/Users/Alice/Repo/demo/src/payment")',
                afterSignature: 'typeof import("C:/Users/Alice/AppData/Local/Temp/fasc-wt-9/src/payment")',
                beforeComparisonSignature: '"C:/Users/Alice/Repo/demo/src/payment" { pay: () => void; }',
                afterComparisonSignature: '"C:/Users/Alice/AppData/Local/Temp/fasc-wt-9/src/payment" { pay: () => void; }',
              },
            ],
            compilerMismatch: null,
            incomparableReason: null,
            incomparableDetail: null,
          },
        },
      ],
      summary: { totalGates: 1, passed: 0, failed: 1, skipped: 0, needsApproval: 0, inconclusive: 0 },
      actionableFeedback: [],
      limitations: [],
    };

    const sanitized = sanitizeEvidenceRecord(makeRecord("evd_pubapi_leak", { gateReport: report }), context);
    const serialized = JSON.stringify(sanitized);
    expect(serialized).not.toContain("Alice");
    expect(serialized).not.toContain("fasc-wt-9");
    expect(serialized).not.toMatch(/[a-zA-Z]:[\\/]/);
    expect(serialized).toContain("<workspace>");
    expect(serialized).toContain("<worktree>");
  });
});
