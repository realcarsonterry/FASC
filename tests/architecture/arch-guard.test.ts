import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../..");
const DEPCRUISE_CONFIG = path.join(REPO_ROOT, ".dependency-cruiser.cjs");
const ESLINT_CONFIG = path.join(REPO_ROOT, "eslint.config.js");

interface CommandResult {
  status: number;
  output: string;
}

function resolveBinEntry(packageName: string, binName: string): string {
  const pkgJsonPath = path.join(REPO_ROOT, "node_modules", packageName, "package.json");
  const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8")) as {
    bin: string | Record<string, string>;
  };
  const relativeBin = typeof pkgJson.bin === "string" ? pkgJson.bin : pkgJson.bin[binName];
  if (!relativeBin) {
    throw new Error(`Could not resolve bin '${binName}' for package '${packageName}'`);
  }
  return path.join(REPO_ROOT, "node_modules", packageName, relativeBin);
}

const DEPCRUISE_BIN = resolveBinEntry("dependency-cruiser", "depcruise");

const MINIMAL_TSCONFIG = JSON.stringify(
  {
    compilerOptions: {
      target: "ES2023",
      module: "NodeNext",
      moduleResolution: "NodeNext",
      strict: true,
      noEmit: true,
    },
    include: ["src/**/*.ts"],
  },
  null,
  2,
);

function withTempWorkspace<T>(files: Record<string, string>, fn: (workspaceDir: string) => T): T {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-arch-"));
  try {
    fs.writeFileSync(path.join(tempDir, "tsconfig.json"), MINIMAL_TSCONFIG, "utf8");
    for (const [relativePath, content] of Object.entries(files)) {
      const fullPath = path.join(tempDir, relativePath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content, "utf8");
    }
    return fn(tempDir);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

async function withTempWorkspaceAsync<T>(
  files: Record<string, string>,
  fn: (workspaceDir: string) => Promise<T>,
): Promise<T> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-arch-"));
  try {
    fs.writeFileSync(path.join(tempDir, "tsconfig.json"), MINIMAL_TSCONFIG, "utf8");
    for (const [relativePath, content] of Object.entries(files)) {
      const fullPath = path.join(tempDir, relativePath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content, "utf8");
    }
    return await fn(tempDir);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function runDepcruise(cwd: string): CommandResult {
  try {
    const stdout = execFileSync(
      process.execPath,
      [DEPCRUISE_BIN, "src", "--config", DEPCRUISE_CONFIG],
      {
        // Keep the rule base aligned with the resolver's physical paths,
        // including redirected temporary folders.
        cwd: fs.realpathSync.native(cwd),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    return { status: 0, output: stdout };
  } catch (error: unknown) {
    if (
      typeof error === "object" &&
      error !== null &&
      "status" in error &&
      "stdout" in error &&
      "stderr" in error
    ) {
      const err = error as { status: number | null; stdout: string | Buffer; stderr: string | Buffer };
      return {
        status: err.status ?? 1,
        output: `${String(err.stdout)}\n${String(err.stderr)}`,
      };
    }
    throw error;
  }
}

describe("architecture guardrails (dependency-cruiser & eslint)", () => {
  it("passes cleanly on the real repository src/", () => {
    const result = runDepcruise(REPO_ROOT);
    expect(result.status, result.output).toBe(0);
  });

  it("rejects circular dependencies between two files", () => {
    const result = withTempWorkspace(
      {
        "src/shared/a.ts": 'import { b } from "./b.js";\nexport const a = (): string => b();\n',
        "src/shared/b.ts": 'import { a } from "./a.js";\nexport const b = (): string => a();\n',
      },
      (dir) => runDepcruise(dir),
    );

    expect(result.status).not.toBe(0);
    expect(result.output).toContain("no-circular");
  });

  it("rejects cross-module deep imports that bypass public.ts", () => {
    const result = withTempWorkspace(
      {
        "src/modules/beta/internal.ts": "export const secret = 42;\n",
        "src/modules/beta/public.ts": 'import { secret } from "./internal.js";\nexport const exposed = secret;\n',
        "src/modules/alpha/service.ts": 'import { secret } from "../beta/internal.js";\nexport const value = secret;\n',
      },
      (dir) => runDepcruise(dir),
    );

    expect(result.status).not.toBe(0);
    expect(result.output).toContain("no-cross-module-deep-import");
  });

  it("rejects domain layer files importing node:fs", () => {
    const result = withTempWorkspace(
      {
        "src/modules/analysis/domain/reader.ts":
          'import fs from "node:fs";\nexport const exists = (p: string): boolean => fs.existsSync(p);\n',
      },
      (dir) => runDepcruise(dir),
    );

    expect(result.status).not.toBe(0);
    expect(result.output).toContain("domain-purity");
  });

  it("rejects adapters/cli importing adapters/mcp", () => {
    const result = withTempWorkspace(
      {
        "src/adapters/mcp/server.ts": "export const mcpVersion = '1.0';\n",
        "src/adapters/cli/main.ts": 'import { mcpVersion } from "../mcp/server.js";\nexport const out = mcpVersion;\n',
      },
      (dir) => runDepcruise(dir),
    );

    expect(result.status).not.toBe(0);
    expect(result.output).toContain("adapters-cli-no-mcp");
  });

  it("rejects `export *` inside any public.ts entrypoint", async () => {
    const lintResults = await withTempWorkspaceAsync(
      {
        "src/modules/alpha/internal.ts": "export const answer = 42;\n",
        "src/modules/alpha/public.ts": 'export * from "./internal.js";\n',
      },
      async (dir) => {
        const eslint = new ESLint({
          cwd: dir,
          overrideConfigFile: ESLINT_CONFIG,
        });
        return eslint.lintFiles([path.join(dir, "src/modules/alpha/public.ts")]);
      },
    );

    const messages = lintResults.flatMap((entry) => entry.messages);
    const hasExportAllViolation = messages.some(
      (msg) => msg.ruleId === "no-restricted-syntax" && msg.severity === 2,
    );
    expect(hasExportAllViolation, JSON.stringify(messages)).toBe(true);
  });

  it("rejects modules importing workflows", () => {
    const result = withTempWorkspace(
      {
        "src/workflows/run.ts": "export const run = (): number => 1;\n",
        "src/modules/alpha/service.ts":
          'import { run } from "../../workflows/run.js";\nexport const value = run();\n',
      },
      (dir) => runDepcruise(dir),
    );

    expect(result.status).not.toBe(0);
    expect(result.output).toContain("modules-layer-isolation");
  });

  it("rejects unregistered cross-module imports even through public.ts", () => {
    const result = withTempWorkspace(
      {
        "src/modules/beta/public.ts": "export const exposed = 1;\n",
        "src/modules/alpha/service.ts":
          'import { exposed } from "../beta/public.js";\nexport const value = exposed;\n',
      },
      (dir) => runDepcruise(dir),
    );

    expect(result.status).not.toBe(0);
    expect(result.output).toContain("no-unregistered-cross-module-import");
  });

  it("rejects workflows importing platform directly", () => {
    const result = withTempWorkspace(
      {
        "src/platform/fs/helper.ts": "export const helper = (): number => 1;\n",
        "src/workflows/demo/run.ts":
          'import { helper } from "../../platform/fs/helper.js";\nexport const value = helper();\n',
      },
      (dir) => runDepcruise(dir),
    );

    expect(result.status).not.toBe(0);
    expect(result.output).toContain("workflows-layer-isolation");
  });

  it("rejects adapters importing platform directly", () => {
    const result = withTempWorkspace(
      {
        "src/platform/fs/helper.ts": "export const helper = (): number => 1;\n",
        "src/adapters/cli/cmd.ts":
          'import { helper } from "../../platform/fs/helper.js";\nexport const value = helper();\n',
      },
      (dir) => runDepcruise(dir),
    );

    expect(result.status).not.toBe(0);
    expect(result.output).toContain("adapters-no-platform");
  });

  it("rejects runtime imports of write modules (patching and language transforms) outside composition while allowing type-only imports", () => {
    const blocked = withTempWorkspace(
      {
        "src/languages/typescript/transforms/apply.ts": "export const applyTransformPlan = (): number => 1;\n",
        "src/modules/patching/public.ts": "export const applyVerifiedPatch = (): number => 2;\n",
        "src/workflows/bypass/run.ts":
          'import { applyTransformPlan } from "../../languages/typescript/transforms/apply.js";\nexport const run = (): number => applyTransformPlan();\n',
        "src/adapters/cli/bypass.ts":
          'import { applyVerifiedPatch } from "../../modules/patching/public.js";\nexport const run = (): number => applyVerifiedPatch();\n',
      },
      (dir) => runDepcruise(dir),
    );

    expect(blocked.status).not.toBe(0);
    expect(blocked.output).toContain("no-direct-write-module-runtime-import");

    const allowed = withTempWorkspace(
      {
        "src/modules/patching/public.ts":
          "export interface Patch { readonly id: string; }\nexport const applyVerifiedPatch = (): number => 2;\n",
        "src/workflows/safe/run.ts":
          'import type { Patch } from "../../modules/patching/public.js";\nexport const idOf = (q: Patch): string => q.id;\n',
        "src/composition/app.ts":
          'import { applyVerifiedPatch } from "../modules/patching/public.js";\nexport const wire = (): number => applyVerifiedPatch();\n',
      },
      (dir) => runDepcruise(dir),
    );

    expect(allowed.status, allowed.output).toBe(0);
  });

  it("blocks ts-morph and typescript imports outside src/languages/typescript/ while allowing them inside it", () => {
    const blockedOutside = withTempWorkspace(
      {
        "src/modules/analysis/bad.ts":
          'import { Project } from "ts-morph";\nexport const make = (): unknown => Project;\n',
        "src/workflows/demo/bad.ts":
          'import ts from "typescript";\nexport const ver = (): unknown => ts;\n',
        "src/platform/fs/bad.ts":
          'import { SyntaxKind } from "ts-morph";\nexport const kind = (): unknown => SyntaxKind;\n',
      },
      (dir) => runDepcruise(dir),
    );

    expect(blockedOutside.status).not.toBe(0);
    expect(blockedOutside.output).toContain("no-ts-morph-outside-ts-language");

    const allowedInsideTs = withTempWorkspace(
      {
        "src/languages/typescript/runtime/ok.ts":
          'import { Project } from "ts-morph";\nexport const make = (): unknown => Project;\n',
      },
      (dir) => runDepcruise(dir),
    );

    expect(allowedInsideTs.status, allowedInsideTs.output).toBe(0);
  });

  it("allows domain type-only imports from languages/contracts/public.ts while blocking runtime imports", () => {
    const allowed = withTempWorkspace(
      {
        "src/languages/contracts/public.ts":
          "export interface UnifiedDto { readonly id: string; }\nexport const VALUE = 1;\n",
        "src/modules/analysis/domain/model.ts":
          'import type { UnifiedDto } from "../../../languages/contracts/public.js";\nexport const idOf = (dto: UnifiedDto): string => dto.id;\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(allowed.status, allowed.output).toBe(0);

    const blocked = withTempWorkspace(
      {
        "src/languages/contracts/public.ts": "export const VALUE = 1;\n",
        "src/modules/analysis/domain/model.ts":
          'import { VALUE } from "../../../languages/contracts/public.js";\nexport const read = (): number => VALUE;\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(blocked.status).not.toBe(0);
    expect(blocked.output).toContain("domain-contracts-type-only");
  });

  it("enforces languages-contracts-purity and languages-registry-isolation", () => {
    const contractsViolation = withTempWorkspace(
      {
        "src/languages/contracts/bad.ts":
          'import fs from "node:fs";\nexport const ok = (p: string): boolean => fs.existsSync(p);\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(contractsViolation.status).not.toBe(0);
    expect(contractsViolation.output).toContain("languages-contracts-purity");

    const registryConcreteViolation = withTempWorkspace(
      {
        "src/languages/python/public.ts": "export const py = 'python';\n",
        "src/languages/registry/reg.ts":
          'import { py } from "../python/public.js";\nexport const list = [py];\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(registryConcreteViolation.status).not.toBe(0);
    expect(registryConcreteViolation.output).toContain("languages-registry-isolation");

    const registryDeepViolation = withTempWorkspace(
      {
        "src/languages/contracts/internal.ts": "export const k = 1;\n",
        "src/languages/registry/reg.ts":
          'import { k } from "../contracts/internal.js";\nexport const v = k;\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(registryDeepViolation.status).not.toBe(0);
    expect(registryDeepViolation.output).toContain("languages-registry-isolation");
    expect(registryDeepViolation.output).toContain("no-languages-cross-pkg-deep-import");
  });

  it("enforces no-languages-deep-import, no-core-import-concrete-language, no-language-import-modules, and no-cross-language-import", () => {
    const externalDeep = withTempWorkspace(
      {
        "src/languages/contracts/internal.ts": "export const x = 1;\n",
        "src/workflows/demo/use.ts":
          'import { x } from "../../languages/contracts/internal.js";\nexport const v = x;\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(externalDeep.status).not.toBe(0);
    expect(externalDeep.output).toContain("no-languages-deep-import");

    const coreConcrete = withTempWorkspace(
      {
        "src/languages/python/public.ts": "export const py = 1;\n",
        "src/modules/analysis/use.ts":
          'import { py } from "../../languages/python/public.js";\nexport const v = py;\n',
        "src/workflows/demo/use.ts":
          'import { py } from "../../languages/python/public.js";\nexport const v = py;\n',
        "src/adapters/cli/use.ts":
          'import { py } from "../../languages/python/public.js";\nexport const v = py;\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(coreConcrete.status).not.toBe(0);
    expect(coreConcrete.output).toContain("no-core-import-concrete-language");

    const compositionConcreteAllowed = withTempWorkspace(
      {
        "src/languages/python/public.ts": "export const py = 1;\n",
        "src/composition/app.ts":
          'import { py } from "../languages/python/public.js";\nexport const wire = (): number => py;\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(compositionConcreteAllowed.status, compositionConcreteAllowed.output).toBe(0);

    const langToModules = withTempWorkspace(
      {
        "src/modules/analysis/public.ts": "export const algo = (): number => 1;\n",
        "src/languages/python/analysis/facts.ts":
          'import { algo } from "../../../modules/analysis/public.js";\nexport const v = algo();\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(langToModules.status).not.toBe(0);
    expect(langToModules.output).toContain("no-language-import-modules");

    const crossLanguage = withTempWorkspace(
      {
        "src/languages/typescript/public.ts": "export const ts = 1;\n",
        "src/languages/python/analysis/facts.ts":
          'import { ts } from "../../typescript/public.js";\nexport const v = ts;\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(crossLanguage.status).not.toBe(0);
    expect(crossLanguage.output).toContain("no-cross-language-import");
  });

  it("enforces generic language runtime layering, subdomain isolation (including patchSupport/), and transforms write guard", () => {
    const runtimeUpward = withTempWorkspace(
      {
        "src/languages/python/patchSupport/checker.ts": "export const check = (): boolean => true;\n",
        "src/languages/python/runtime/parser.ts":
          'import { check } from "../patchSupport/checker.js";\nexport const v = check();\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(runtimeUpward.status).not.toBe(0);
    expect(runtimeUpward.output).toContain("no-language-runtime-upward-import");

    const subdomainMesh = withTempWorkspace(
      {
        "src/languages/python/patchSupport/checker.ts": "export const check = (): boolean => true;\n",
        "src/languages/python/analysis/facts.ts":
          'import { check } from "../patchSupport/checker.js";\nexport const v = check();\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(subdomainMesh.status).not.toBe(0);
    expect(subdomainMesh.output).toContain("no-language-subdomain-mesh");

    const validSubdomainFlow = withTempWorkspace(
      {
        "src/shared/id.ts": "export type Id = string;\n",
        "src/platform/fs/io.ts": "export const read = (): string => '';\n",
        "src/languages/contracts/public.ts": "export interface Port { readonly id: string; }\n",
        "src/languages/python/runtime/parser.ts":
          'import type { Id } from "../../../shared/id.js";\nimport { read } from "../../../platform/fs/io.js";\nimport type { Port } from "../../contracts/public.js";\nexport const parse = (p: Port): Id => `${p.id}:${read()}`;\n',
        "src/languages/python/patchSupport/helper.ts": "export const h = (): number => 1;\n",
        "src/languages/python/patchSupport/checker.ts":
          'import { parse } from "../runtime/parser.js";\nimport { h } from "./helper.js";\nimport type { Port } from "../../contracts/public.js";\nexport const run = (p: Port): string => `${parse(p)}:${h()}`;\n',
        "src/languages/python/transforms/apply.ts": "export const apply = (): number => 1;\n",
        "src/languages/python/public.ts":
          'import { run } from "./patchSupport/checker.js";\nimport { apply } from "./transforms/apply.js";\nexport { run, apply };\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(validSubdomainFlow.status, validSubdomainFlow.output).toBe(0);

    const transformsBypass = withTempWorkspace(
      {
        "src/languages/typescript/transforms/apply.ts": "export const apply = (): number => 1;\n",
        "src/workflows/bypass/run.ts":
          'import { apply } from "../../languages/typescript/transforms/apply.js";\nexport const v = apply();\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(transformsBypass.status).not.toBe(0);
    expect(transformsBypass.output).toContain("no-direct-write-module-runtime-import");
  });

  it("enforces src/integrations/ isolation, root sealing, core blocking, and public.ts deep-import boundary", () => {
    const coreImportIntegrations = withTempWorkspace(
      {
        "src/integrations/oxlint/public.ts": "export const runOxlint = (): number => 1;\n",
        "src/modules/verification/use.ts":
          'import { runOxlint } from "../../integrations/oxlint/public.js";\nexport const a = runOxlint();\n',
        "src/languages/typescript/verification/use.ts":
          'import { runOxlint } from "../../../integrations/oxlint/public.js";\nexport const b = runOxlint();\n',
        "src/workflows/verify-workspace/use.ts":
          'import { runOxlint } from "../../integrations/oxlint/public.js";\nexport const c = runOxlint();\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(coreImportIntegrations.status).not.toBe(0);
    expect(coreImportIntegrations.output).toContain("no-core-import-integrations");

    const compositionDeepImport = withTempWorkspace(
      {
        "src/integrations/oxlint/internal.ts": "export const secret = 1;\n",
        "src/integrations/rootHelper.ts": "export const rootSecret = 2;\n",
        "src/composition/app.ts":
          'import { secret } from "../integrations/oxlint/internal.js";\nimport { rootSecret } from "../integrations/rootHelper.js";\nexport const v = secret + rootSecret;\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(compositionDeepImport.status).not.toBe(0);
    expect(compositionDeepImport.output).toContain("no-integrations-deep-import");

    const integrationSubpkgViolation = withTempWorkspace(
      {
        "src/modules/analysis/public.ts": "export const coreFn = (): number => 1;\n",
        "src/languages/typescript/public.ts": "export const tsFn = (): number => 2;\n",
        "src/integrations/ruff/public.ts": "export const ruffFn = (): number => 3;\n",
        "src/integrations/oxlint/runner.ts":
          'import { coreFn } from "../../modules/analysis/public.js";\nimport { tsFn } from "../../languages/typescript/public.js";\nimport { ruffFn } from "../ruff/public.js";\nexport const v = coreFn() + tsFn() + ruffFn();\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(integrationSubpkgViolation.status).not.toBe(0);
    expect(integrationSubpkgViolation.output).toContain("integrations-isolation");

    const integrationRootFileViolation = withTempWorkspace(
      {
        "src/modules/verification/public.ts": "export const gate = (): number => 1;\n",
        "src/languages/python/public.ts": "export const py = (): number => 2;\n",
        "src/integrations/stray.ts":
          'import { gate } from "../modules/verification/public.js";\nimport { py } from "../languages/python/public.js";\nexport const v = gate() + py();\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(integrationRootFileViolation.status).not.toBe(0);
    expect(integrationRootFileViolation.output).toContain("integrations-root-isolation");

    const validIntegrationWiring = withTempWorkspace(
      {
        "src/shared/id.ts": "export type ToolId = string;\n",
        "src/platform/process/run.ts": "export const execTool = (): string => 'ok';\n",
        "src/languages/contracts/public.ts": "export interface CheckPort { readonly id: string; }\n",
        "src/integrations/oxlint/parser.ts": "export const parseOut = (s: string): string => s;\n",
        "src/integrations/oxlint/public.ts":
          'import type { ToolId } from "../../shared/id.js";\nimport { execTool } from "../../platform/process/run.js";\nimport type { CheckPort } from "../../languages/contracts/public.js";\nimport { parseOut } from "./parser.js";\nexport const makePort = (id: ToolId): CheckPort => ({ id: `${id}:${parseOut(execTool())}` });\n',
        "src/composition/wire.ts":
          'import { makePort } from "../integrations/oxlint/public.js";\nexport const port = makePort("oxlint");\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(validIntegrationWiring.status, validIntegrationWiring.output).toBe(0);
  });

  it("pre-freezes src/adapters/contracts/ isolation, type-only coupling, reverse-import, and deep-import guards", () => {
    const isolationViolation = withTempWorkspace(
      {
        "src/modules/verification/public.ts": "export const gate = (): number => 1;\n",
        "src/adapters/contracts/schema.ts":
          'import { gate } from "../../modules/verification/public.js";\nexport const v = gate();\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(isolationViolation.status).not.toBe(0);
    expect(isolationViolation.output).toContain("adapters-contracts-isolation");

    const typeOnlyViolation = withTempWorkspace(
      {
        "src/modules/patching/public.ts": "export const applyVerifiedPatch = (): number => 2;\n",
        "src/adapters/contracts/schema.ts":
          'import { applyVerifiedPatch } from "../../modules/patching/public.js";\nexport const v = applyVerifiedPatch();\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(typeOnlyViolation.status).not.toBe(0);
    expect(typeOnlyViolation.output).toContain("adapters-contracts-type-only");

    const coreImportViolation = withTempWorkspace(
      {
        "src/adapters/contracts/public.ts": "export const schema = 1;\n",
        "src/workflows/demo/use.ts":
          'import { schema } from "../../adapters/contracts/public.js";\nexport const v = schema;\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(coreImportViolation.status).not.toBe(0);
    expect(coreImportViolation.output).toContain("no-core-import-adapters-contracts");

    const deepImportViolation = withTempWorkspace(
      {
        "src/adapters/contracts/internal.ts": "export const secret = 1;\n",
        "src/adapters/cli/cmd.ts":
          'import { secret } from "../contracts/internal.js";\nexport const v = secret;\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(deepImportViolation.status).not.toBe(0);
    expect(deepImportViolation.output).toContain("no-adapters-contracts-deep-import");

    const allowedSharedContracts = withTempWorkspace(
      {
        "src/shared/id.ts": "export type Id = string;\n",
        "src/languages/contracts/public.ts":
          "export interface Port { readonly id: string; }\nexport const VALUE = 1;\n",
        "src/modules/patching/public.ts":
          "export interface Patch { readonly id: string; }\nexport const applyVerifiedPatch = (): number => 2;\n",
        "src/adapters/contracts/public.ts":
          'import type { Patch } from "../../modules/patching/public.js";\nimport type { Port } from "../../languages/contracts/public.js";\nimport type { Id } from "../../shared/id.js";\nexport const makeSchema = (patch: Patch, port: Port): Id => `${patch.id}:${port.id}`;\n',
        "src/adapters/cli/cmd.ts":
          'import { makeSchema } from "../contracts/public.js";\nexport const run = (): string => makeSchema({ id: "a" }, { id: "b" });\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(allowedSharedContracts.status, allowedSharedContracts.output).toBe(0);
  });

  it("locks the M28 task 02 entry-contract wiring with named illegal-dependency fixtures", () => {
    const isolationViolation = withTempWorkspace(
      {
        "src/modules/patching/domain/patchTypes.ts": "export const internal = 1;\n",
        "src/adapters/contracts/patchOperations.ts":
          'import { internal } from "../../modules/patching/domain/patchTypes.js";\nexport const v = internal;\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(isolationViolation.status).not.toBe(0);
    expect(isolationViolation.output).toContain("adapters-contracts-isolation");

    const typeOnlyViolation = withTempWorkspace(
      {
        "src/modules/patching/public.ts": "export const applyVerifiedPatch = (): number => 2;\n",
        "src/adapters/contracts/patchOperations.ts":
          'import { applyVerifiedPatch } from "../../modules/patching/public.js";\nexport const v = applyVerifiedPatch();\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(typeOnlyViolation.status).not.toBe(0);
    expect(typeOnlyViolation.output).toContain("adapters-contracts-type-only");

    const coreImportViolation = withTempWorkspace(
      {
        "src/adapters/contracts/public.ts": "export const schema = 1;\n",
        "src/workflows/patch-fingerprint/readPatchFingerprint.ts":
          'import { schema } from "../../adapters/contracts/public.js";\nexport const v = schema;\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(coreImportViolation.status).not.toBe(0);
    expect(coreImportViolation.output).toContain("no-core-import-adapters-contracts");

    const deepImportViolation = withTempWorkspace(
      {
        "src/adapters/contracts/patchOperations.ts": "export const secret = 1;\n",
        "src/adapters/mcp/tools/patchContractTools.ts":
          'import { secret } from "../../contracts/patchOperations.js";\nexport const v = secret;\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(deepImportViolation.status).not.toBe(0);
    expect(deepImportViolation.output).toContain("no-adapters-contracts-deep-import");

    const platformViolation = withTempWorkspace(
      {
        "src/platform/fs/atomicWrite.ts": "export const computeContentFingerprint = (): string => 'x';\n",
        "src/adapters/cli/patchFingerprintCommand.ts":
          'import { computeContentFingerprint } from "../../platform/fs/atomicWrite.js";\nexport const v = computeContentFingerprint();\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(platformViolation.status).not.toBe(0);
    expect(platformViolation.output).toContain("adapters-no-platform");

    const writeModuleViolation = withTempWorkspace(
      {
        "src/modules/patching/public.ts": "export const applyVerifiedPatch = (): number => 2;\n",
        "src/adapters/cli/patchFileLoader.ts":
          'import { applyVerifiedPatch } from "../../modules/patching/public.js";\nexport const v = applyVerifiedPatch();\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(writeModuleViolation.status).not.toBe(0);
    expect(writeModuleViolation.output).toContain("no-direct-write-module-runtime-import");

    const crossAdapterViolation = withTempWorkspace(
      {
        "src/adapters/mcp/schemas/index.ts": "export const applyVerifiedPatchArgsSchema = 1;\n",
        "src/adapters/cli/patchFileLoader.ts":
          'import { applyVerifiedPatchArgsSchema } from "../mcp/schemas/index.js";\nexport const v = applyVerifiedPatchArgsSchema;\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(crossAdapterViolation.status).not.toBe(0);
    expect(crossAdapterViolation.output).toContain("adapters-cli-no-mcp");

    const allowedWiring = withTempWorkspace(
      {
        "src/shared/result.ts": "export interface Result { readonly ok: boolean; }\n",
        "src/languages/contracts/public.ts": "export interface Port { readonly id: string; }\n",
        "src/modules/patching/public.ts":
          "export interface Patch { readonly id: string; }\nexport const applyVerifiedPatch = (): number => 2;\n",
        "src/adapters/contracts/patchOperations.ts":
          'import type { Patch } from "../../modules/patching/public.js";\nimport type { Port } from "../../languages/contracts/public.js";\nimport type { Result } from "../../shared/result.js";\nexport const make = (patch: Patch, port: Port): Result => ({ ok: patch.id === port.id });\n',
        "src/adapters/contracts/public.ts": 'export { make } from "./patchOperations.js";\n',
        "src/adapters/cli/patchFileLoader.ts":
          'import { make } from "../contracts/public.js";\nexport const run = (): boolean => make({ id: "a" }, { id: "a" }).ok;\n',
        "src/adapters/mcp/tools/patchContractTools.ts":
          'import { make } from "../../contracts/public.js";\nexport const run = (): boolean => make({ id: "a" }, { id: "a" }).ok;\n',
        "src/workflows/patch-fingerprint/readPatchFingerprint.ts":
          'import type { Result } from "../../shared/result.js";\nexport const run = (): Result => ({ ok: true });\n',
      },
      (dir) => runDepcruise(dir),
    );
    expect(allowedWiring.status, allowedWiring.output).toBe(0);
  });

  it("keeps AGENTS.md and ARCHITECTURE.md module, platform, and language directory topologies in sync with src/", () => {
    const listSubdirs = (relDir: string): string[] =>
      fs
        .readdirSync(path.join(REPO_ROOT, relDir), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();

    const moduleDirs = listSubdirs("src/modules");
    const platformDirs = listSubdirs("src/platform");
    const languageDirs = listSubdirs("src/languages");
    const agentsDoc = fs.readFileSync(path.join(REPO_ROOT, "AGENTS.md"), "utf8");
    const archDoc = fs.readFileSync(path.join(REPO_ROOT, "ARCHITECTURE.md"), "utf8");

    for (const dirName of moduleDirs) {
      expect(agentsDoc, `AGENTS.md missing module '${dirName}/'`).toContain(`${dirName}/`);
      expect(archDoc, `ARCHITECTURE.md missing module '${dirName}/'`).toContain(`${dirName}/`);
    }
    for (const dirName of platformDirs) {
      expect(agentsDoc, `AGENTS.md missing platform '${dirName}/'`).toContain(`${dirName}/`);
      expect(archDoc, `ARCHITECTURE.md missing platform '${dirName}/'`).toContain(`${dirName}/`);
    }
    for (const dirName of languageDirs) {
      expect(agentsDoc, `AGENTS.md missing language dir '${dirName}/'`).toContain(`${dirName}/`);
      expect(archDoc, `ARCHITECTURE.md missing language dir '${dirName}/'`).toContain(`${dirName}/`);
    }
    expect(agentsDoc).toContain(`${String(moduleDirs.length)} 个高内聚业务模块`);
    expect(archDoc).toContain(`${String(moduleDirs.length)} 个高内聚业务模块`);
  });
});
