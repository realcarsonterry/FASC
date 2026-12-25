import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApplication } from "../../src/composition/createApplication.js";
import type {
  CaptureUnifiedPublicApiInput,
  LanguageAdapter,
  ProjectUnitDescriptor,
  UnifiedPublicApiSnapshot,
} from "../../src/languages/contracts/public.js";
import { createGoLanguageAdapter } from "../../src/languages/go/public.js";
import { createPythonLanguageAdapter } from "../../src/languages/python/public.js";
import { createTypeScriptLanguageAdapter } from "../../src/languages/typescript/public.js";
import { runPublicApiGate } from "../../src/modules/verification/public.js";
import { createTreeSitterRuntime } from "../../src/platform/treesitter/index.js";
import { err, ok } from "../../src/shared/result.js";

/**
 * R2 three-language (TypeScript + Python + Go) synthetic mixed-repo verification evidence.
 * Proves that workspace discovery, standalone verifyWorkspace, schema 3.0 Public API capture,
 * frozen-scope candidate re-resolution, and the language-agnostic PublicApiGate work
 * independently and honestly across all three control-plane languages in one monorepo.
 */

const tempDirs: string[] = [];

function writeFiles(root: string, files: Readonly<Record<string, string>>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
}

function createTriLanguageMonorepo(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-trilang-api-"));
  tempDirs.push(root);
  writeFiles(root, {
    "web-ts/package.json": JSON.stringify({
      name: "web-ts",
      version: "1.0.0",
      private: true,
      type: "module",
      exports: { ".": "./src/index.ts", "./alias": "./src/index.ts" },
    }),
    "web-ts/tsconfig.json": JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        allowImportingTsExtensions: true,
        strict: true,
        noEmit: true,
      },
      include: ["src/**/*.ts"],
    }),
    "web-ts/src/payment.ts": [
      "export function pay(cents: number): number { return cents; }",
      "export function refund(cents: number): number { return cents; }",
      "",
    ].join("\n"),
    "web-ts/src/index.ts": "export { pay } from './payment.ts';\n",

    "svc-py/pyproject.toml": '[project]\nname = "svc_py"\nversion = "0.1.0"\n',
    "svc-py/src/svc_py/__init__.py": [
      "def quote(amount: int) -> int:",
      "    return amount * 2",
      "",
    ].join("\n"),

    "core-go/go.mod": "module example.com/trilang/core\n\ngo 1.22\n",
    "core-go/pkg/ledger/a.go": [
      "package ledger",
      "",
      "func Balance(cents int) int { return cents }",
      "",
    ].join("\n"),
  });
  return root;
}

async function captureUnitSnapshot(
  adapter: LanguageAdapter,
  workspaceRootAbs: string,
  projectUnit: ProjectUnitDescriptor,
  input?: CaptureUnifiedPublicApiInput,
) {
  const opened = await adapter.analysis.openSession({ workspaceRootAbs, projectUnit });
  expect(opened.ok, JSON.stringify(opened)).toBe(true);
  if (!opened.ok) throw new Error("unreachable");
  try {
    return await opened.value.capturePublicApi(input);
  } finally {
    await opened.value.dispose();
  }
}

async function runGateForCapture(
  baseline: UnifiedPublicApiSnapshot,
  candidate: Awaited<ReturnType<typeof captureUnitSnapshot>>,
) {
  return runPublicApiGate({
    provider: {
      captureBaseline: () => Promise.resolve(ok(baseline)),
      captureCandidate: () =>
        Promise.resolve(
          candidate.ok
            ? ok(candidate.value)
            : err({
                code: candidate.error.causeCode ?? candidate.error.code,
                message: candidate.error.message,
              }),
        ),
    },
    policy: { failOnAddedExports: false },
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    }
  }
});

async function verifyGoFrozenScenarios(
  root: string,
  goAdapter: LanguageAdapter,
  goUnit: Parameters<LanguageAdapter["analysis"]["openSession"]>[0]["projectUnit"],
  goBase: UnifiedPublicApiSnapshot,
): Promise<void> {
  // Go same-package move keeps logical identity stable and passes PublicApiGate.
  fs.rmSync(path.join(root, "core-go/pkg/ledger/a.go"));
  writeFiles(root, {
    "core-go/pkg/ledger/b.go": [
      "package ledger",
      "",
      "func Balance(cents int) int { return cents }",
      "",
    ].join("\n"),
  });
  const goMoved = await captureUnitSnapshot(goAdapter, root, goUnit, {
    frozenScope: goBase.scope,
  });
  const goMoveGate = await runGateForCapture(goBase, goMoved);
  expect(goMoveGate.status).toBe("passed");
  expect(goMoveGate.reasonCode).toBe("PASSED");

  // Go breaking signature change fails PublicApiGate.
  writeFiles(root, {
    "core-go/pkg/ledger/b.go": [
      "package ledger",
      "",
      "func Balance(cents int64) int64 { return cents }",
      "",
    ].join("\n"),
  });
  const goBroken = await captureUnitSnapshot(goAdapter, root, goUnit, {
    frozenScope: goBase.scope,
  });
  const goBrokenGate = await runGateForCapture(goBase, goBroken);
  expect(goBrokenGate.status).toBe("failed");
  expect(goBrokenGate.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
}

async function verifyPythonAndTsFrozenScenarios(params: {
  readonly root: string;
  readonly pyAdapter: LanguageAdapter;
  readonly pyUnit: Parameters<LanguageAdapter["analysis"]["openSession"]>[0]["projectUnit"];
  readonly pyBase: UnifiedPublicApiSnapshot;
  readonly tsAdapter: LanguageAdapter;
  readonly tsUnit: Parameters<LanguageAdapter["analysis"]["openSession"]>[0]["projectUnit"];
  readonly tsBase: UnifiedPublicApiSnapshot;
}): Promise<void> {
  // Python deleting its frozen entry fails closed with BREAKING_PUBLIC_API_CHANGE.
  fs.rmSync(path.join(params.root, "svc-py/src/svc_py/__init__.py"));
  const pyRemoved = await captureUnitSnapshot(params.pyAdapter, params.root, params.pyUnit, {
    frozenScope: params.pyBase.scope,
  });
  expect(pyRemoved.ok).toBe(false);
  const pyGate = await runGateForCapture(params.pyBase, pyRemoved);
  expect(pyGate.status).toBe("failed");
  expect(pyGate.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");

  // TypeScript deleting its './alias' key fails closed while Python/Go stayed isolated.
  writeFiles(params.root, {
    "web-ts/package.json": JSON.stringify({
      name: "web-ts",
      version: "1.0.0",
      private: true,
      type: "module",
      exports: { ".": "./src/index.ts" },
    }),
  });
  const tsShrunk = await captureUnitSnapshot(params.tsAdapter, params.root, params.tsUnit, {
    frozenScope: params.tsBase.scope,
  });
  expect(tsShrunk.ok).toBe(false);
  const tsGate = await runGateForCapture(params.tsBase, tsShrunk);
  expect(tsGate.status).toBe("failed");
  expect(tsGate.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
}

async function verifyStandaloneUnits(
  app: ReturnType<typeof createApplication>,
  root: string,
  units: readonly Parameters<LanguageAdapter["analysis"]["openSession"]>[0]["projectUnit"][],
): Promise<void> {
  for (const unit of units) {
    const verified = await app.verifyWorkspace({ targetPath: root, projectId: unit.projectId });
    expect(verified.ok, `${unit.language}: ${JSON.stringify(verified)}`).toBe(true);
    if (!verified.ok) throw new Error(`verifyWorkspace failed for ${unit.language}`);
    const apiGate = verified.value.verification.gates.find((g) => g.gateId === "public_api");
    expect(apiGate).toBeDefined();
    if (apiGate === undefined) throw new Error("missing public_api gate");
    expect(apiGate.reasonCode).toBe("NO_BASELINE_SNAPSHOT");
    expect(apiGate.details.kind).toBe("public_api");
    if (apiGate.details.kind === "public_api") {
      expect(apiGate.details.candidateExportCount).toBeGreaterThan(0);
    }
  }
}

function requireUnit(
  byLang: ReadonlyMap<string, Parameters<LanguageAdapter["analysis"]["openSession"]>[0]["projectUnit"]>,
  lang: string,
  expectedRoot: string,
) {
  const unit = byLang.get(lang);
  expect(unit?.rootPath).toBe(expectedRoot);
  if (unit === undefined) throw new Error(`missing ${lang} unit`);
  return unit;
}

describe("Three-language synthetic mixed repo Public API verification (R2)", () => {
  for (const [lang, expectedRoot] of [
    ["typescript", "web-ts"],
    ["python", "svc-py"],
    ["go", "core-go"],
  ] as const) {
    it(`discovers TS, Python, and Go units independently and verifies standalone Public API capture (${lang})`, async () => {
      const root = createTriLanguageMonorepo();
      const app = createApplication({ storageMode: "memory" });
      try {
        const discovered = await app.discoverWorkspace({ targetPath: root });
        expect(discovered.ok, JSON.stringify(discovered)).toBe(true);
        if (!discovered.ok) return;

        const byLang = new Map(discovered.value.projects.map((unit) => [unit.language, unit]));
        requireUnit(byLang, "typescript", "web-ts");
        requireUnit(byLang, "python", "svc-py");
        requireUnit(byLang, "go", "core-go");

        await verifyStandaloneUnits(app, root, [requireUnit(byLang, lang, expectedRoot)]);
      } finally {
        await app.dispose();
      }
    });
  }

  it("enforces frozen Public API contracts independently across TS, Python, and Go", async () => {
    const root = createTriLanguageMonorepo();
    const app = createApplication({ storageMode: "memory" });
    const treeSitterRuntime = createTreeSitterRuntime();
    try {
      const discovered = await app.discoverWorkspace({ targetPath: root });
      expect(discovered.ok, JSON.stringify(discovered)).toBe(true);
      if (!discovered.ok) return;

      const byLang = new Map(discovered.value.projects.map((unit) => [unit.language, unit]));
      const tsUnit = requireUnit(byLang, "typescript", "web-ts");
      const pyUnit = requireUnit(byLang, "python", "svc-py");
      const goUnit = requireUnit(byLang, "go", "core-go");

      const tsAdapter = createTypeScriptLanguageAdapter();
      const pyAdapter = createPythonLanguageAdapter({ treeSitterRuntime });
      const goAdapter = createGoLanguageAdapter({ treeSitterRuntime });

      const tsBase = await captureUnitSnapshot(tsAdapter, root, tsUnit);
      const pyBase = await captureUnitSnapshot(pyAdapter, root, pyUnit);
      const goBase = await captureUnitSnapshot(goAdapter, root, goUnit);
      expect(tsBase.ok && pyBase.ok && goBase.ok).toBe(true);
      if (!tsBase.ok || !pyBase.ok || !goBase.ok) return;

      expect(tsBase.value.identityVersion).toBe("ts-identity-1.6");
      expect(pyBase.value.identityVersion).toBe("py-identity-1.0");
      expect(goBase.value.identityVersion).toBe("go-identity-1.0");
      expect(tsBase.value.coverage.uncoveredExports).toEqual(["web-ts/src/payment.ts::refund"]);
      expect(tsBase.value.coverage.protectedCount).toBe(1);
      expect(tsBase.value.exportCount).toBe(2);

      await verifyGoFrozenScenarios(root, goAdapter, goUnit, goBase.value);
      await verifyPythonAndTsFrozenScenarios({
        root,
        pyAdapter,
        pyUnit,
        pyBase: pyBase.value,
        tsAdapter,
        tsUnit,
        tsBase: tsBase.value,
      });
    } finally {
      treeSitterRuntime.dispose();
      await app.dispose();
    }
  });
});
