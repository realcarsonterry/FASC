import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openTsAnalysisSession } from "../../helpers/openTsAnalysis.js";

const tempDirs: string[] = [];

function createTempTsWorkspace(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "fasc-fitness-analysis-"));
  tempDirs.push(root);
  writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
        },
        include: ["src/**/*.ts"],
      },
      null,
      2,
    ),
    "utf8",
  );
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(root, relPath);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  return root;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("analysis/captureArchitectureFitness & AST escape hatch scanner", () => {
  it("captures real escape hatches while ignoring directives inside string and template literals", async () => {
    const root = createTempTsWorkspace({
      "src/cheating.ts": [
        "// @ts-nocheck",
        "export const fakeDirective1 = '// @ts-ignore';",
        "export const fakeDirective2 = `prefix ${1 + 2} /* eslint-disable */ // @ts-expect-error`;",
        "export const fakeDirective3 = '/* @ts-nocheck */';",
        "export function risky(input: any): number {",
        "  // @ts-ignore",
        "  const a = (input as unknown) as string;",
        "  /* eslint-disable-next-line no-console */",
        "  const b = <number><unknown>a;",
        "  // @ts-expect-error intentional",
        "  const c: number = b;",
        "  try {",
        "    return c;",
        "  } catch {}",
        "}",
        "export function explainedCatch(): number {",
        "  try {",
        "    return 1;",
        "  } catch {",
        "    /* intentionally ignore cleanup errors */",
        "  }",
        "  return 0;",
        "}",
      ].join("\n"),
    });

    const opened = await openTsAnalysisSession({ targetPath: root });
    expect(opened.ok).toBe(true);
    if (!opened.ok) {
      return;
    }

    try {
      const fitnessResult = await opened.value.captureArchitectureFitness();
      const unknownsResult = await opened.value.scanUnknowns();
      expect(fitnessResult.ok && unknownsResult.ok).toBe(true);
      if (!fitnessResult.ok || !unknownsResult.ok) return;
      const fitness = fitnessResult.value;
      const unknowns = unknownsResult.value;

      const byKind = new Map<string, number>();
      for (const item of fitness.escapeHatches) {
        byKind.set(item.rawKind, (byKind.get(item.rawKind) ?? 0) + 1);
      }

      expect(byKind.get("ts_nocheck")).toBe(1);
      expect(byKind.get("ts_ignore")).toBe(1);
      expect(byKind.get("ts_expect_error")).toBe(1);
      expect(byKind.get("eslint_disable")).toBe(1);
      expect(byKind.get("explicit_any")).toBe(1);
      expect(byKind.get("double_cast_unknown")).toBe(2);
      expect(byKind.get("empty_catch")).toBe(1);

      // Verify 100% alignment between scanUnknowns and captureArchitectureFitness for explicit_any
      expect(unknowns.summary.byCategory.explicit_any).toBe(byKind.get("explicit_any"));
    } finally {
      await opened.value.dispose();
    }
  });

  it("matches scanUnknowns explicit_any counts on messy-monolith fixture", async () => {
    const fixtureRoot = path.resolve(process.cwd(), "fixtures/messy-monolith");
    const opened = await openTsAnalysisSession({ targetPath: fixtureRoot });
    expect(opened.ok).toBe(true);
    if (!opened.ok) {
      return;
    }

    try {
      const unknownsResult = await opened.value.scanUnknowns();
      const fitnessResult = await opened.value.captureArchitectureFitness();
      expect(unknownsResult.ok && fitnessResult.ok).toBe(true);
      if (!unknownsResult.ok || !fitnessResult.ok) return;
      const fitnessAnyCount = fitnessResult.value.escapeHatches.filter(
        (h) => h.rawKind === "explicit_any",
      ).length;
      expect(fitnessAnyCount).toBe(unknownsResult.value.summary.byCategory.explicit_any);
      expect(fitnessResult.value.cycleCount).toBeGreaterThan(0);
    } finally {
      await opened.value.dispose();
    }
  });

  it("measures effective lines, max function lines, and cyclomatic complexity accurately", async () => {
    const root = createTempTsWorkspace({
      "src/complex.ts": [
        "// leading comment line",
        "",
        "/* block comment",
        "   second line */",
        "export function branchy(a: number, b: number, c?: string): number {",
        "  if (a > 0 && b > 0) {",
        "    return 1;",
        "  } else if (a < 0 || b < 0) {",
        "    return c ? 2 : 3;",
        "  }",
        "  const text = c ?? 'fallback';",
        "  let sum = 0;",
        "  for (let i = 0; i < text.length; i += 1) {",
        "    switch (i) {",
        "      case 0:",
        "        sum += 1;",
        "        break;",
        "      case 1:",
        "        sum += 2;",
        "        break;",
        "      default:",
        "        sum += 3;",
        "    }",
        "  }",
        "  try {",
        "    while (sum < 0) { sum += 1; }",
        "  } catch {",
        "    /* keep */",
        "  }",
        "  const nested = (x: number) => (x > 0 ? x : -x);",
        "  return nested(sum);",
        "}",
      ].join("\n"),
    });

    const opened = await openTsAnalysisSession({ targetPath: root });
    expect(opened.ok).toBe(true);
    if (!opened.ok) {
      return;
    }

    try {
      const fitnessResult = await opened.value.captureArchitectureFitness();
      expect(fitnessResult.ok).toBe(true);
      if (!fitnessResult.ok) return;
      const fitness = fitnessResult.value;
      expect(fitness.fileComplexity).toHaveLength(1);
      const metrics = fitness.fileComplexity[0];
      expect(metrics).toBeDefined();
      if (metrics === undefined) {
        return;
      }
      // 32 total lines minus 4 comment/blank lines minus 1 inner comment line = 27 effective lines
      expect(metrics.effectiveLines).toBe(27);
      expect(metrics.maxFunctionLinesName).toBe("branchy");
      expect(metrics.maxFunctionLinesLine).toBe(5);
      expect(metrics.maxFunctionLines).toBe(27);
      // Base(1) + if + && + else-if + || + ?: + ?? + for + case0 + case1 + while + catch = 12 (nested arrow excluded!)
      expect(metrics.maxComplexityFunctionName).toBe("branchy");
      expect(metrics.maxCyclomaticComplexity).toBe(12);
    } finally {
      await opened.value.dispose();
    }
  });
});
