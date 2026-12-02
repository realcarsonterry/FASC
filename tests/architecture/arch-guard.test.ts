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
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "refact-mcp-arch-"));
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
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "refact-mcp-arch-"));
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
        cwd,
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
});
