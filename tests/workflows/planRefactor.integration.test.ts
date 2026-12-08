import path from "node:path";
import { describe, expect, it } from "vitest";
import { createApplication } from "../../src/composition/createApplication.js";
import { createTypeScriptProjectDetector, createTypeScriptStaticAnalysisProvider } from "../../src/languages/typescript/public.js";
import { openAnalysisSession } from "../../src/modules/analysis/public.js";
import { inspectWorkspace } from "../../src/modules/workspace/public.js";
import { ok } from "../../src/shared/result.js";
import { runPlanRefactor } from "../../src/workflows/plan-refactor/index.js";
import type { PlanRefactorPorts } from "../../src/workflows/plan-refactor/index.js";

const FIXTURE_DIR = path.resolve(process.cwd(), "fixtures/messy-monolith");

describe("workflows/plan-refactor integration", () => {
  it("runs planRefactor via Application composition root against fixtures/messy-monolith", async () => {
    const app = createApplication();
    const result = await app.planRefactor({ targetPath: FIXTURE_DIR });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.plan.blockedFiles.map((item) => item.file)).toEqual([
      "src/dynamicLoader.ts",
    ]);
    expect(result.value.plan.cycleBreakSteps).toHaveLength(1);
    expect(result.value.diagnostics.summary.errorCount).toBe(0);
  });

  it("disposes analysis session cleanly without masking primary errors", async () => {
    let disposedCount = 0;
    const tsDetector = createTypeScriptProjectDetector();
    const tsProvider = createTypeScriptStaticAnalysisProvider();
    const ports: PlanRefactorPorts = {
      inspectWorkspace: (input) => inspectWorkspace({ ...input, projectDetectors: [tsDetector] }),
      openAnalysisSession: async (input) => {
        const opened = await openAnalysisSession({
          workspaceRootAbs: input.targetPath,
          projectUnit: input.projectUnit,
          provider: tsProvider,
        });
        if (!opened.ok) {
          return opened;
        }
        return ok({
          analyzeDependencyGraph: async () => {
            throw new Error("primary analysis failure");
          },
          scanUnknowns: () => opened.value.scanUnknowns(),
          collectTypeDiagnostics: () => opened.value.collectTypeDiagnostics(),
          captureArchitectureFitness: (graph) => opened.value.captureArchitectureFitness(graph),
          discoverRelatedTests: () => opened.value.discoverRelatedTests(),
          dispose: async () => {
            disposedCount += 1;
            await opened.value.dispose();
            throw new Error("secondary dispose failure");
          },
        });
      },
    };

    await expect(runPlanRefactor(ports, { targetPath: FIXTURE_DIR })).rejects.toThrow(
      "primary analysis failure",
    );
    expect(disposedCount).toBe(1);
  });
});
