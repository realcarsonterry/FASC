import { describe, expect, it } from "vitest";
import { computeEvolutionMetrics } from "../../../src/modules/analysis/public.js";
import type { EvolutionFileChange } from "../../../src/modules/analysis/public.js";
import { parseGitNumstatOutput } from "../../../src/platform/git-cli/gitEvolutionOps.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

function wp(raw: string): WorkspacePath {
  const res = createWorkspacePath(raw);
  if (!res.ok) throw new Error(`Invalid test WorkspacePath: ${raw}`);
  return res.value;
}

describe("evolutionMetrics & gitEvolutionOps parser", () => {
  it("computes per-file churn, recency, and cross-language co-change coupling above threshold", () => {
    const orderApi = wp("frontend/src/orderApi.ts");
    const ordersPy = wp("backend/app/orders.py");
    const noisyDoc = wp("docs/notes.md");

    const changes: EvolutionFileChange[] = [];
    for (let i = 1; i <= 5; i += 1) {
      const sha = `commit-${i}`;
      const iso = `2026-12-0${i}T12:00:00Z`;
      changes.push({ commitSha: sha, committedAtIso: iso, file: orderApi, addedLines: 12, deletedLines: 4 });
      changes.push({ commitSha: sha, committedAtIso: iso, file: ordersPy, addedLines: 10, deletedLines: 2 });
    }
    // Only 2 co-changes with noisyDoc (below default minCoChangeCount = 3)
    changes.push({ commitSha: "commit-1", committedAtIso: "2026-12-01T12:00:00Z", file: noisyDoc, addedLines: 2, deletedLines: 0 });
    changes.push({ commitSha: "commit-2", committedAtIso: "2026-12-02T12:00:00Z", file: noisyDoc, addedLines: 1, deletedLines: 1 });

    const report = computeEvolutionMetrics({
      available: true,
      degradedReason: null,
      windowDays: 90,
      maxCommits: 500,
      scannedCommitCount: 5,
      changes,
      referenceTimeIso: "2026-12-06T12:00:00Z",
    });

    expect(report.available).toBe(true);
    expect(report.analyzedCommitCount).toBe(5);

    const apiChurn = report.fileChurn.find((f) => f.file === orderApi);
    expect(apiChurn).toBeDefined();
    expect(apiChurn?.commitCount).toBe(5);
    expect(apiChurn?.addedLines).toBe(60);
    expect(apiChurn?.deletedLines).toBe(20);
    expect(apiChurn?.netLines).toBe(40);
    expect(apiChurn?.totalChurnLines).toBe(80);
    expect(apiChurn?.recencyScore).toBeGreaterThan(0.95);

    expect(report.coChangePairs).toHaveLength(1);
    const pair = report.coChangePairs[0];
    expect(pair).toBeDefined();
    expect(pair?.fileA).toBe(ordersPy);
    expect(pair?.fileB).toBe(orderApi);
    expect(pair?.coChangeCount).toBe(5);
    expect(pair?.couplingRatio).toBe(1);
    expect(pair?.isCrossLanguage).toBe(true);
    expect(pair?.isCrossDirectory).toBe(true);
  });

  it("skips >50-file bulk formatting commits to prevent co-change noise", () => {
    const fileA = wp("src/a.ts");
    const fileB = wp("src/b.ts");
    const changes: EvolutionFileChange[] = [];

    // 4 bulk formatting commits touching 55 files each
    for (let c = 1; c <= 4; c += 1) {
      const sha = `bulk-${c}`;
      const iso = `2026-11-0${c}T00:00:00Z`;
      changes.push({ commitSha: sha, committedAtIso: iso, file: fileA, addedLines: 1, deletedLines: 1 });
      changes.push({ commitSha: sha, committedAtIso: iso, file: fileB, addedLines: 1, deletedLines: 1 });
      for (let f = 0; f < 53; f += 1) {
        changes.push({ commitSha: sha, committedAtIso: iso, file: wp(`src/gen/file_${f}.ts`), addedLines: 1, deletedLines: 1 });
      }
    }

    const report = computeEvolutionMetrics({
      available: true,
      degradedReason: null,
      windowDays: 90,
      maxCommits: 500,
      scannedCommitCount: 4,
      changes,
    });

    expect(report.analyzedCommitCount).toBe(0);
    expect(report.skippedBulkCommitCount).toBe(4);
    expect(report.coChangePairs).toHaveLength(0);
    expect(report.limitations.some((l) => l.includes("Skipped 4 bulk commit(s)"))).toBe(true);
  });

  it("parses binary numstat dashes safely as 0 without NaN and discards partial line on stdout truncation", () => {
    const rawStdout = [
      "__FASC_COMMIT__\u001faaa111\u001f2026-12-01T10:00:00Z",
      "10\t2\tsrc/app.ts",
      "-\t-\tassets/logo.png",
      "__FASC_COMMIT__\u001fbbb222\u001f2026-12-02T10:00:00Z",
      "5\t1\tsrc/truncated-partial",
    ].join("\n");

    const parsedTruncated = parseGitNumstatOutput(rawStdout, true, 50, "");
    expect(parsedTruncated.scannedCommitCount).toBe(2);
    expect(parsedTruncated.changes).toHaveLength(2);
    const binary = parsedTruncated.changes.find((c) => c.file === wp("assets/logo.png"));
    expect(binary).toBeDefined();
    expect(binary?.addedLines).toBe(0);
    expect(binary?.deletedLines).toBe(0);
    expect(Number.isNaN(binary?.addedLines)).toBe(false);
    expect(binary?.isBinary).toBe(true);
    // Partial trailing line from commit bbb222 was dropped safely
    expect(parsedTruncated.changes.some((c) => c.file === wp("src/truncated-partial"))).toBe(false);

    const report = computeEvolutionMetrics({
      available: true,
      degradedReason: null,
      windowDays: 90,
      maxCommits: 500,
      scannedCommitCount: parsedTruncated.scannedCommitCount,
      truncated: true,
      changes: parsedTruncated.changes,
    });
    expect(report.truncated).toBe(true);
    expect(report.limitations.some((l) => l.includes("truncated"))).toBe(true);
  });

  it("degrades honestly when Git history is unavailable", () => {
    const report = computeEvolutionMetrics({
      available: false,
      degradedReason: "NOT_A_GIT_REPOSITORY",
      degradedDetail: "Directory is outside any Git repo.",
      windowDays: 90,
      maxCommits: 500,
      scannedCommitCount: 0,
      changes: [],
    });

    expect(report.available).toBe(false);
    expect(report.degradedReason).toBe("NOT_A_GIT_REPOSITORY");
    expect(report.fileChurn).toHaveLength(0);
    expect(report.coChangePairs).toHaveLength(0);
    expect(report.limitations.some((l) => l.includes("NOT_A_GIT_REPOSITORY"))).toBe(true);
  });
});
