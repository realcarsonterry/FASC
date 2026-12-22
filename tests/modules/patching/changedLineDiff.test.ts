import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTypeScriptPatchSupport } from "../../../src/languages/typescript/public.js";
import {
  DEFAULT_DIFF_BUDGET,
  measureChangedLines,
} from "../../../src/modules/patching/domain/changedLineDiff.js";
import {
  ABSOLUTE_MAX_PATCH_CHANGED_LINES,
  planVerifiedPatch,
} from "../../../src/modules/patching/public.js";
import { computeContentFingerprint } from "../../../src/platform/fs/atomicWrite.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";

const tsSyntaxSupport = createTypeScriptPatchSupport();
const tempDirs: string[] = [];

function createTempWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-diff-budget-"));
  tempDirs.push(dir);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true } }));
  return dir;
}

function wp(raw: string) {
  const result = createWorkspacePath(raw);
  if (!result.ok) {
    throw new Error(`Invalid workspace path in test: ${raw}`);
  }
  return result.value;
}

function makeNumberedTsFile(lineCount: number, prefix = "export const line"): string {
  const lines: string[] = [];
  for (let i = 1; i <= lineCount; i += 1) {
    lines.push(`${prefix}_${String(i)} = ${String(i)};`);
  }
  return `${lines.join("\n")}\n`;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("changedLineDiff (M31 31.3 / D-10)", () => {
  it("counts added + removed accurately for basic, empty, CRLF/LF, and reordered inputs", () => {
    const single = measureChangedLines("a\nb\nc\n", "a\nB\nc\n", DEFAULT_DIFF_BUDGET);
    expect(single).toEqual({ ok: true, value: { added: 1, removed: 1 } });

    const created = measureChangedLines("", "a\nb\n", DEFAULT_DIFF_BUDGET);
    expect(created).toEqual({ ok: true, value: { added: 2, removed: 0 } });

    const deleted = measureChangedLines("a\nb\n", "", DEFAULT_DIFF_BUDGET);
    expect(deleted).toEqual({ ok: true, value: { added: 0, removed: 2 } });

    const identicalCrlf = measureChangedLines("a\r\nb\r\n", "a\nb\n", DEFAULT_DIFF_BUDGET);
    expect(identicalCrlf).toEqual({ ok: true, value: { added: 0, removed: 0 } });

    const swapped = measureChangedLines("x\ny\n", "y\nx\n", DEFAULT_DIFF_BUDGET);
    expect(swapped).toEqual({ ok: true, value: { added: 1, removed: 1 } });
  });

  it("accounts 3000-line single edit as 2, first+last edit as 4, and full equal-length replacement as 6000", () => {
    const base = makeNumberedTsFile(3000);
    const baseLines = base.trimEnd().split("\n");

    // 1) Modify 1 line in the middle -> added 1 + removed 1 = 2
    const oneLineEdited = [...baseLines];
    oneLineEdited[1499] = "export const line_1500 = 999999;";
    const oneStats = measureChangedLines(base, `${oneLineEdited.join("\n")}\n`, DEFAULT_DIFF_BUDGET);
    expect(oneStats).toEqual({ ok: true, value: { added: 1, removed: 1 } });

    // 2) Modify first and last lines -> added 2 + removed 2 = 4 (even with shared middle lines)
    const twoEndsEdited = [...baseLines];
    twoEndsEdited[0] = "export const line_1 = 100001;";
    twoEndsEdited[2999] = "export const line_3000 = 300003;";
    const twoEndsStats = measureChangedLines(base, `${twoEndsEdited.join("\n")}\n`, DEFAULT_DIFF_BUDGET);
    expect(twoEndsStats).toEqual({ ok: true, value: { added: 2, removed: 2 } });

    // 2b) First and last lines changed to values that ALSO appear elsewhere in the file (forces Myers run)
    const reusedLinesEdited = [...baseLines];
    reusedLinesEdited[0] = baseLines[500] as string;
    reusedLinesEdited[2999] = baseLines[1000] as string;
    const reusedStats = measureChangedLines(
      base,
      `${reusedLinesEdited.join("\n")}\n`,
      DEFAULT_DIFF_BUDGET,
    );
    expect(reusedStats).toEqual({ ok: true, value: { added: 2, removed: 2 } });

    // 3) Full 3000-line equal-length replacement -> 3000 removed + 3000 added = 6000 (NOT net diff 0!)
    const fullReplaced = makeNumberedTsFile(3000, "export const replaced");
    const fullStats = measureChangedLines(base, fullReplaced, DEFAULT_DIFF_BUDGET);
    expect(fullStats).toEqual({ ok: true, value: { added: 3000, removed: 3000 } });
    if (fullStats.ok) {
      expect(fullStats.value.added + fullStats.value.removed).toBe(6000);
    }
  });

  it("fails closed with DIFF_BUDGET_EXCEEDED on maxBytes, maxLines, maxSteps, maxEditDistance, and invalid budgets", () => {
    const a = "line1\nline2\nline3\nline4\n";
    const b = "line4\nline3\nline2\nline1\n";

    const bytesErr = measureChangedLines(a, b, { maxBytes: 10, maxLines: 100, maxSteps: 1000 });
    expect(bytesErr.ok).toBe(false);
    if (!bytesErr.ok) expect(bytesErr.error.code).toBe("DIFF_BUDGET_EXCEEDED");

    const linesErr = measureChangedLines(a, b, { maxBytes: 10_000, maxLines: 4, maxSteps: 1000 });
    expect(linesErr.ok).toBe(false);
    if (!linesErr.ok) expect(linesErr.error.code).toBe("DIFF_BUDGET_EXCEEDED");

    const stepsErr = measureChangedLines(a, b, { maxBytes: 10_000, maxLines: 100, maxSteps: 2 });
    expect(stepsErr.ok).toBe(false);
    if (!stepsErr.ok) expect(stepsErr.error.code).toBe("DIFF_BUDGET_EXCEEDED");

    const distErr = measureChangedLines(a, b, {
      maxBytes: 10_000,
      maxLines: 100,
      maxSteps: 10_000,
      maxEditDistance: 2,
    });
    expect(distErr.ok).toBe(false);
    if (!distErr.ok) expect(distErr.error.code).toBe("DIFF_BUDGET_EXCEEDED");

    const invalidBudget = measureChangedLines(a, b, { maxBytes: 0, maxLines: 100, maxSteps: 100 });
    expect(invalidBudget.ok).toBe(false);
    if (!invalidBudget.ok) expect(invalidBudget.error.code).toBe("DIFF_BUDGET_EXCEEDED");
  });

  it("gives identical changedLines/addedLines/removedLines for replace_full vs edit_hunks on 3000-line files, and enforces 600/2000 & cross-file & diff-budget limits with zero writes", () => {
    const root = createTempWorkspace();
    const bigContent = makeNumberedTsFile(3000);
    const bigPath = path.join(root, "src/big.ts");
    fs.writeFileSync(bigPath, bigContent, "utf8");
    const fp = computeContentFingerprint(bigContent);

    const editedLines = bigContent.trimEnd().split("\n");
    editedLines[0] = "export const line_1 = 9001;";
    editedLines[2999] = "export const line_3000 = 9002;";
    const nextBig = `${editedLines.join("\n")}\n`;

    const fullPlan = planVerifiedPatch({
      workspaceRoot: root,
      tsconfigPath: wp("tsconfig.json"),
      syntaxSupport: tsSyntaxSupport,
      mode: "refactor",
      intent: "general_refactor",
      operations: [
        {
          kind: "replace_full",
          path: "src/big.ts",
          expectedBeforeFingerprint: fp,
          content: nextBig,
        },
      ],
    });
    const hunksPlan = planVerifiedPatch({
      workspaceRoot: root,
      tsconfigPath: wp("tsconfig.json"),
      syntaxSupport: tsSyntaxSupport,
      mode: "refactor",
      intent: "general_refactor",
      operations: [
        {
          kind: "edit_hunks",
          path: "src/big.ts",
          expectedBeforeFingerprint: fp,
          hunks: [
            { oldText: "export const line_1 = 1;", newText: "export const line_1 = 9001;" },
            { oldText: "export const line_3000 = 3000;", newText: "export const line_3000 = 9002;" },
          ],
        },
      ],
    });

    expect(fullPlan.ok).toBe(true);
    expect(hunksPlan.ok).toBe(true);
    if (fullPlan.ok && hunksPlan.ok) {
      expect(fullPlan.value.blastRadiusSummary.totalChangedLines).toBe(4);
      expect(fullPlan.value.blastRadiusSummary.addedLines).toBe(2);
      expect(fullPlan.value.blastRadiusSummary.removedLines).toBe(2);
      expect(hunksPlan.value.blastRadiusSummary.totalChangedLines).toBe(
        fullPlan.value.blastRadiusSummary.totalChangedLines,
      );
      expect(hunksPlan.value.blastRadiusSummary.addedLines).toBe(
        fullPlan.value.blastRadiusSummary.addedLines,
      );
      expect(hunksPlan.value.blastRadiusSummary.removedLines).toBe(
        fullPlan.value.blastRadiusSummary.removedLines,
      );
      expect(fullPlan.value.operations[0]?.changedLines).toBe(4);
      expect(hunksPlan.value.operations[0]?.changedLines).toBe(4);
    }

    // 3000-line equal-length full replacement -> 6000 changed lines -> rejected even at absolute max 2000
    const fullRewrite = planVerifiedPatch({
      workspaceRoot: root,
      tsconfigPath: wp("tsconfig.json"),
      syntaxSupport: tsSyntaxSupport,
      mode: "refactor",
      intent: "general_refactor",
      policy: { maxTotalChangedLines: ABSOLUTE_MAX_PATCH_CHANGED_LINES },
      operations: [
        {
          kind: "replace_full",
          path: "src/big.ts",
          expectedBeforeFingerprint: fp,
          content: makeNumberedTsFile(3000, "export const rewritten"),
        },
      ],
    });
    expect(fullRewrite.ok).toBe(false);
    if (!fullRewrite.ok) {
      expect(fullRewrite.error.code).toBe("BLAST_RADIUS_EXCEEDED");
      expect(fullRewrite.error.message).toContain("6000");
    }

    // Cross-file cumulative totalChangedLines exceeding default 600 -> rejected with zero writes
    const fileA = makeNumberedTsFile(350, "export const a");
    const fileB = makeNumberedTsFile(350, "export const b");
    const crossFileExceeded = planVerifiedPatch({
      workspaceRoot: root,
      tsconfigPath: wp("tsconfig.json"),
      syntaxSupport: tsSyntaxSupport,
      mode: "refactor",
      intent: "split_module",
      operations: [
        { kind: "create", path: "src/partA.ts", content: fileA },
        { kind: "create", path: "src/partB.ts", content: fileB },
      ],
    });
    expect(crossFileExceeded.ok).toBe(false);
    if (!crossFileExceeded.ok) {
      expect(crossFileExceeded.error.code).toBe("BLAST_RADIUS_EXCEEDED");
      expect(crossFileExceeded.error.message).toContain("700");
    }
    expect(fs.existsSync(path.join(root, "src/partA.ts"))).toBe(false);
    expect(fs.existsSync(path.join(root, "src/partB.ts"))).toBe(false);

    // Oversized file exceeding DEFAULT_DIFF_BUDGET.maxLines (20,000 combined) -> DIFF_BUDGET_EXCEEDED, zero writes
    const hugeBefore = makeNumberedTsFile(10_500, "export const h");
    const hugePath = path.join(root, "src/huge.ts");
    fs.writeFileSync(hugePath, hugeBefore, "utf8");
    const hugeFp = computeContentFingerprint(hugeBefore);
    const budgetFail = planVerifiedPatch({
      workspaceRoot: root,
      tsconfigPath: wp("tsconfig.json"),
      syntaxSupport: tsSyntaxSupport,
      mode: "refactor",
      intent: "general_refactor",
      operations: [
        {
          kind: "replace_full",
          path: "src/huge.ts",
          expectedBeforeFingerprint: hugeFp,
          content: hugeBefore.replace("h_1 = 1;", "h_1 = 2;"),
        },
      ],
    });
    expect(budgetFail.ok).toBe(false);
    if (!budgetFail.ok) {
      expect(budgetFail.error.code).toBe("DIFF_BUDGET_EXCEEDED");
      expect(budgetFail.error.file).toBe("src/huge.ts");
    }
    expect(fs.readFileSync(hugePath, "utf8")).toBe(hugeBefore);
  });
});
