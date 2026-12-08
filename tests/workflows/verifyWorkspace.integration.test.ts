import path from "node:path";
import { describe, expect, it } from "vitest";
import { createApplication } from "../../src/composition/createApplication.js";
import { createTypeScriptProjectDetector, createTypeScriptStaticAnalysisProvider } from "../../src/languages/typescript/public.js";
import { openAnalysisSession } from "../../src/modules/analysis/public.js";
import { runVerificationPipeline } from "../../src/modules/verification/public.js";
import { inspectWorkspace } from "../../src/modules/workspace/public.js";
import { ok } from "../../src/shared/result.js";
import { runVerifyWorkspace } from "../../src/workflows/verify-workspace/index.js";
import type { VerifyWorkspacePorts } from "../../src/workflows/verify-workspace/index.js";

const FIXTURE_DIR = path.resolve(process.cwd(), "fixtures/messy-monolith");

describe("workflows/verify-workspace integration", () => {
  it("returns requires_human_approval by default when execution is not authorized", async () => {
    const app = createApplication();
    const result = await app.verifyWorkspace({ targetPath: FIXTURE_DIR });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const { verification } = result.value;
    expect(verification.decision).toBe("requires_human_approval");
    expect(verification.gates.map((g) => [g.gateId, g.status])).toEqual([
      ["typecheck", "passed"],
      ["public_api", "skipped"],
      ["project_tests", "needs_approval"],
    ]);
    expect(verification.limitations.some((note) => note.includes("Standalone"))).toBe(true);
  });

  it("executes fixture tests and returns safe_to_commit when explicitly authorized", async () => {
    const app = createApplication();
    const result = await app.verifyWorkspace({
      targetPath: FIXTURE_DIR,
      authorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "integration-test",
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const { verification } = result.value;
    expect(verification.decision).toBe("safe_to_commit");
    expect(verification.gates.map((g) => [g.gateId, g.status])).toEqual([
      ["typecheck", "passed"],
      ["public_api", "skipped"],
      ["project_tests", "passed"],
    ]);
  }, 30_000);

  it("disposes AnalysisSession cleanly without masking primary errors", async () => {
    let disposedCount = 0;
    const tsDetector = createTypeScriptProjectDetector();
    const tsProvider = createTypeScriptStaticAnalysisProvider();
    const ports: VerifyWorkspacePorts = {
      inspectWorkspace: (input) => inspectWorkspace({ ...input, projectDetectors: [tsDetector] }),
      runVerificationPipeline,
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
          collectTypeDiagnostics: async () => {
            throw new Error("primary diagnostics failure");
          },
          capturePublicApi: () => opened.value.capturePublicApi(),
          dispose: async () => {
            disposedCount += 1;
            await opened.value.dispose();
            throw new Error("secondary dispose failure");
          },
        });
      },
    };

    await expect(runVerifyWorkspace(ports, { targetPath: FIXTURE_DIR })).rejects.toThrow(
      "primary diagnostics failure",
    );
    expect(disposedCount).toBe(1);
  });
});
