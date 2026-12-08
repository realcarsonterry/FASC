import { describe, expect, it } from "vitest";
import type { ProjectUnitDescriptor } from "../../../src/languages/contracts/public.js";
import type { ContractDiscoveryReport } from "../../../src/modules/contracts/public.js";
import type { LanguageId, ProjectRootPath, ProjectUnitId } from "../../../src/shared/languageId.js";
import { ok } from "../../../src/shared/result.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";
import type { ExecuteSafeRefactorPorts } from "../../../src/workflows/execute-safe-step/ports.js";
import {
  extractTransformTargetPaths,
  runProjectBoundaryGuard,
} from "../../../src/workflows/execute-safe-step/projectBoundaryGuard.js";
import type { ExecuteSafeRefactorStepInput } from "../../../src/workflows/execute-safe-step/types.js";

const FRONTEND: ProjectUnitDescriptor = {
  projectId: "typescript:frontend" as ProjectUnitId,
  language: "typescript" as LanguageId,
  ecosystem: "node",
  displayName: "TS Frontend",
  rootPath: "frontend" as ProjectRootPath,
  configFiles: ["frontend/tsconfig.json" as WorkspacePath],
  sourceRoots: ["frontend" as ProjectRootPath],
  manifestPath: "frontend/package.json" as WorkspacePath,
  graphGranularity: "file",
};

const BACKEND: ProjectUnitDescriptor = {
  projectId: "python:backend" as ProjectUnitId,
  language: "python" as LanguageId,
  ecosystem: "python",
  displayName: "PY Backend",
  rootPath: "backend" as ProjectRootPath,
  configFiles: ["backend/pyproject.toml" as WorkspacePath],
  sourceRoots: ["backend" as ProjectRootPath],
  manifestPath: "backend/pyproject.toml" as WorkspacePath,
  graphGranularity: "file",
};

const CONTRACT_REPORT: ContractDiscoveryReport = {
  assets: [
    {
      kind: "openapi",
      path: "contracts/orders.openapi.yaml" as WorkspacePath,
      title: "Orders",
      symbols: [{ kind: "endpoint", name: "/api/orders", method: "GET", line: 5 }],
    },
  ],
  impactLinks: [
    {
      assetPath: "contracts/orders.openapi.yaml" as WorkspacePath,
      assetKind: "openapi",
      projectId: FRONTEND.projectId,
      file: "frontend/src/api.ts" as WorkspacePath,
      line: 2,
      confidence: "deterministic",
      matchedSymbol: "contracts/orders.openapi.yaml",
      evidence: "Explicit reference",
    },
    {
      assetPath: "contracts/orders.openapi.yaml" as WorkspacePath,
      assetKind: "openapi",
      projectId: BACKEND.projectId,
      file: "backend/app/orders.py" as WorkspacePath,
      line: 3,
      confidence: "inferred",
      matchedSymbol: "/api/orders",
      evidence: "Inferred match",
    },
  ],
  unknowns: [],
  limitations: [],
};

function makePorts(contractReport?: ContractDiscoveryReport): ExecuteSafeRefactorPorts {
  return {
    ...(contractReport !== undefined
      ? { discoverContracts: async () => ok(contractReport) }
      : {}),
  } as unknown as ExecuteSafeRefactorPorts;
}

describe("projectBoundaryGuard (multi-project & shared contract write defense)", () => {
  it("extracts paths from verifiedPatch, moveSymbol, and renameSymbol transforms", () => {
    const movePaths = extractTransformTargetPaths({
      targetPath: "/repo",
      transform: {
        kind: "moveSymbol",
        symbolId: "sym:v1|frontend/src/a.ts|function|foo",
        targetFile: "backend/app/b.py",
      },
    });
    expect(movePaths.map((p) => p.path)).toEqual(["frontend/src/a.ts", "backend/app/b.py"]);

    const renamePaths = extractTransformTargetPaths({
      targetPath: "/repo",
      transform: {
        kind: "renameSymbol",
        symbolId: "sym:v1|frontend/src/a.ts|function|foo",
        newName: "bar",
      },
    });
    expect(renamePaths.map((p) => p.path)).toEqual(["frontend/src/a.ts"]);
  });

  it("blocks cross-project patches with CROSS_PROJECT_PATCH_BLOCKED even when projectId is omitted", async () => {
    const input: ExecuteSafeRefactorStepInput = {
      targetPath: "/repo",
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "general_refactor",
        operations: [
          { kind: "create", path: "frontend/src/new.ts", content: "export const a = 1;\n" },
          { kind: "create", path: "backend/app/new.py", content: "x = 1\n" },
        ],
      },
    };
    const result = await runProjectBoundaryGuard(makePorts(), input, [FRONTEND, BACKEND]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure.code).toBe("CROSS_PROJECT_PATCH_BLOCKED");
      expect(result.failure.message).toContain("typescript:frontend");
      expect(result.failure.message).toContain("python:backend");
    }
  });

  it("blocks when explicit projectId conflicts with an affected file's owning ProjectUnit", async () => {
    const input: ExecuteSafeRefactorStepInput = {
      targetPath: "/repo",
      projectId: FRONTEND.projectId,
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "general_refactor",
        operations: [{ kind: "create", path: "backend/app/new.py", content: "x = 1\n" }],
      },
    };
    const result = await runProjectBoundaryGuard(makePorts(), input, [FRONTEND, BACKEND]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure.code).toBe("CROSS_PROJECT_PATCH_BLOCKED");
    }
  });

  it("auto-derives projectId when all paths fall cleanly into a single ProjectUnit", async () => {
    const input: ExecuteSafeRefactorStepInput = {
      targetPath: "/repo",
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "general_refactor",
        operations: [{ kind: "create", path: "frontend/src/helper.ts", content: "export const x = 1;\n" }],
      },
    };
    const result = await runProjectBoundaryGuard(makePorts(), input, [FRONTEND, BACKEND]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.resolvedProjectId).toBe("typescript:frontend");
    }
  });

  it("leaves unowned non-contract files ambiguous so resolveProjectUnit returns AMBIGUOUS_PROJECT_UNIT", async () => {
    const input: ExecuteSafeRefactorStepInput = {
      targetPath: "/repo",
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "general_refactor",
        operations: [{ kind: "create", path: "deploy/Dockerfile", content: "FROM node:22\n" }],
      },
    };
    const result = await runProjectBoundaryGuard(makePorts(CONTRACT_REPORT), input, [FRONTEND, BACKEND]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.resolvedProjectId).toBeUndefined();
    }
  });

  it("prioritizes CONTRACT_IMPACT_WARNING for root shared contracts and unblocks when fingerprint-bound approval is supplied", async () => {
    const baseInput: ExecuteSafeRefactorStepInput = {
      targetPath: "/repo",
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "general_refactor",
        operations: [
          {
            kind: "replace_full",
            path: "contracts/orders.openapi.yaml",
            expectedBeforeFingerprint: "sha256-orders-v1",
            content: 'openapi: "3.0.3"\npaths:\n  /api/orders:\n    get: {}\n',
          },
        ],
      },
    };

    // Unapproved: fails closed with CONTRACT_IMPACT_WARNING listing both projects BEFORE subproject ambiguity
    const blocked = await runProjectBoundaryGuard(makePorts(CONTRACT_REPORT), baseInput, [FRONTEND, BACKEND]);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.failure.code).toBe("CONTRACT_IMPACT_WARNING");
      expect(blocked.failure.message).toContain("typescript:frontend");
      expect(blocked.failure.message).toContain("python:backend");
      expect(blocked.contractLimitations[0]).toContain("CONTRACT_IMPACT_WARNING");
    }

    // Wrong fingerprint or empty metadata: still blocked
    const wrongFp = await runProjectBoundaryGuard(
      makePorts(CONTRACT_REPORT),
      {
        ...baseInput,
        approvals: [
          {
            unknownId: "contract_impact:contracts/orders.openapi.yaml",
            sourceFingerprint: "wrong-fp",
            scope: { operation: "verifiedPatch", touchedFiles: ["contracts/orders.openapi.yaml" as WorkspacePath] },
            approvedBy: "architect",
            reason: "Reviewed",
          },
        ],
      },
      [FRONTEND, BACKEND],
    );
    expect(wrongFp.ok).toBe(false);

    // Valid approval: passes guard and retains CONTRACT_IMPACT_WARNING in contractLimitations
    const approved = await runProjectBoundaryGuard(
      makePorts(CONTRACT_REPORT),
      {
        ...baseInput,
        projectId: FRONTEND.projectId,
        approvals: [
          {
            unknownId: "contract_impact:contracts/orders.openapi.yaml",
            sourceFingerprint: "sha256-orders-v1",
            scope: { operation: "verifiedPatch", touchedFiles: ["contracts/orders.openapi.yaml" as WorkspacePath] },
            approvedBy: "architect",
            reason: "Coordinated schema rollout",
          },
        ],
      },
      [FRONTEND, BACKEND],
    );
    expect(approved.ok).toBe(true);
    if (approved.ok) {
      expect(approved.contractLimitations).toHaveLength(1);
      expect(approved.contractLimitations[0]).toContain("CONTRACT_IMPACT_WARNING");
    }
  });

  it("short-circuits cleanly on single-project workspaces without cross-project errors", async () => {
    const input: ExecuteSafeRefactorStepInput = {
      targetPath: "/repo",
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "general_refactor",
        operations: [{ kind: "create", path: "frontend/src/a.ts", content: "export const a = 1;\n" }],
      },
    };
    const result = await runProjectBoundaryGuard(makePorts(), input, [FRONTEND]);
    expect(result.ok).toBe(true);
  });
});
