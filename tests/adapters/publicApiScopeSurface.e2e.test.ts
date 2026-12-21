import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/adapters/cli/runCli.js";
import { createMcpServerInstance } from "../../src/adapters/mcp/index.js";
import { createApplication } from "../../src/composition/createApplication.js";
import type { Application } from "../../src/composition/createApplication.js";
import { computeContentFingerprint } from "../../src/platform/fs/atomicWrite.js";

/**
 * D-01 callable-surface proof: every scope parameter suggested by the gate contract
 * (`--public-api-mode`, `--entry-files`, MCP `publicApiMode` / `entryFiles`) must actually
 * resolve from the real CLI / MCP entries, and every conflicting / out-of-bounds /
 * cross-project / empty-array value must be rejected before any write.
 */

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../..");
const DEEP_FIXTURE_REL = "fixtures/regression/ts-deep-export-delete/project";
const DEEP_EXPORT_NAMES = ["src/deep/beta.ts::beta", "src/deep/beta.ts::gamma"];
const ALIAS_FIXTURE_REL = "fixtures/regression/ts-alias-subpath-delete/project";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function initRepo(repoDir: string): void {
  runGit(repoDir, ["init", "-b", "main"]);
  runGit(repoDir, ["config", "core.autocrlf", "false"]);
  runGit(repoDir, ["config", "user.name", "Fasc Scope Surface"]);
  runGit(repoDir, ["config", "user.email", "scope-surface@fasc.local"]);
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-m", "chore: scope surface fixture"]);
}

interface Fixture {
  readonly repoDir: string;
  readonly patchDir: string;
  readonly app: Application;
  readonly initialSha: string;
}

function createFixtureFrom(relFixtureDir: string): Fixture {
  const outer = makeTempDir("fasc-scope-surface-");
  const repoDir = path.join(outer, "repo");
  const patchDir = path.join(outer, "patches");
  fs.cpSync(path.join(REPO_ROOT, relFixtureDir), repoDir, { recursive: true });
  fs.mkdirSync(patchDir, { recursive: true });
  // The default CLI/MCP policy requires project_tests; give our OWN fixture a trivial
  // passing smoke test so an explicitly authorized (--allow-exec) transaction can commit.
  const pkgPath = path.join(repoDir, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as Record<string, unknown>;
  pkg["scripts"] = { test: "node --test tests/smoke.test.mjs" };
  fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
  fs.mkdirSync(path.join(repoDir, "tests"), { recursive: true });
  fs.writeFileSync(
    path.join(repoDir, "tests", "smoke.test.mjs"),
    'import { test } from "node:test";\ntest("smoke", () => {});\n',
    "utf8",
  );
  initRepo(repoDir);
  const app = createApplication({
    storageMode: "file",
    stateRoot: path.join(outer, "state"),
    sandboxOptions: { managedTempRoot: path.join(outer, "sandbox") },
  });
  return { repoDir, patchDir, app, initialSha: runGit(repoDir, ["rev-parse", "HEAD"]) };
}

const TS_PROJECT_FILES: Readonly<Record<string, string>> = {
  "package.json": JSON.stringify({ name: "scope-surface-pkg", version: "1.0.0", private: true, type: "module" }),
  "tsconfig.json": JSON.stringify({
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
  "src/index.ts": "export const root = 1;\n",
};

function writeProjectFiles(repoDir: string, prefix: string, extra: Readonly<Record<string, string>>): void {
  for (const [rel, content] of Object.entries({ ...TS_PROJECT_FILES, ...extra })) {
    const abs = path.join(repoDir, prefix, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
}

/** Two sibling TS projects so an entry file can genuinely cross a project boundary. */
function createCrossProjectFixture(): Fixture {
  const outer = makeTempDir("fasc-scope-cross-");
  const repoDir = path.join(outer, "repo");
  const patchDir = path.join(outer, "patches");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(patchDir, { recursive: true });
  writeProjectFiles(repoDir, "a", { "src/deep/beta.ts": "export const beta = 2;\nexport const gamma = 3;\n" });
  writeProjectFiles(repoDir, "b", {});
  initRepo(repoDir);
  const app = createApplication({
    storageMode: "file",
    stateRoot: path.join(outer, "state"),
    sandboxOptions: { managedTempRoot: path.join(outer, "sandbox") },
  });
  return { repoDir, patchDir, app, initialSha: runGit(repoDir, ["rev-parse", "HEAD"]) };
}

function writeDeepDeletePatch(fixture: Fixture, targetPath: string): string {
  const existing = fs.readFileSync(path.join(fixture.repoDir, targetPath), "utf8");
  const target = path.join(fixture.patchDir, "deep-delete.json");
  fs.writeFileSync(
    target,
    `${JSON.stringify(
      {
        mode: "refactor",
        intent: "general_refactor",
        operations: [
          {
            kind: "replace_full",
            path: targetPath,
            expectedBeforeFingerprint: computeContentFingerprint(existing),
            content: "export {};\n",
          },
        ],
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  return target;
}

interface CliRun {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function runCliCapture(app: Application, argv: readonly string[]): Promise<CliRun> {
  let stdout = "";
  let stderr = "";
  const exitCode = await runCli(["node", "fasc", ...argv], app, {
    writeStdout: (text) => {
      stdout += text;
    },
    writeStderr: (text) => {
      stderr += text;
    },
  });
  return { exitCode, stdout, stderr };
}

interface PublicApiGateShape {
  readonly gateId: string;
  readonly status: string;
  readonly reasonCode: string;
  readonly warnings: readonly string[];
  readonly details: {
    readonly kind: string;
    readonly removed?: readonly { readonly entryFile: string; readonly name: string }[];
    readonly uncoveredExports?: readonly string[];
  };
}

interface OutcomeShape {
  readonly status: string;
  readonly evidenceId?: string;
  readonly reason?: { readonly code: string; readonly message: string };
  readonly gateReport?: { readonly gates: readonly PublicApiGateShape[] } | null;
}

function publicApiGate(outcome: OutcomeShape): PublicApiGateShape {
  const gate = outcome.gateReport?.gates.find((item) => item.gateId === "public_api");
  if (gate === undefined) {
    throw new Error(`outcome ${outcome.status} carries no public_api gate report`);
  }
  return gate;
}

function removedKeys(gate: PublicApiGateShape): readonly string[] {
  return (gate.details.removed ?? []).map((entry) => `${entry.entryFile}::${entry.name}`).sort();
}

function expectRepoUntouched(fixture: Fixture): void {
  expect(runGit(fixture.repoDir, ["status", "--porcelain"])).toBe("");
  expect(runGit(fixture.repoDir, ["rev-parse", "HEAD"])).toBe(fixture.initialSha);
}

function extractText(result: unknown): string {
  const content = (result as { readonly content?: unknown }).content as
    | readonly { readonly type: string; readonly text?: string }[]
    | undefined;
  return content?.[0]?.text ?? "";
}

async function withMcpClient<T>(app: Application, run: (client: Client) => Promise<T>): Promise<T> {
  const handle = createMcpServerInstance(app, { maxCacheEntries: 8 });
  const client = new Client({ name: "scope-surface-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([handle.connect(serverTransport), client.connect(clientTransport)]);
  try {
    return await run(client);
  } finally {
    await client.close();
    await handle.shutdown();
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Public API scope parameters are callable from the real CLI and MCP entries (D-01)", () => {
  it("CLI --public-api-mode all-exports blocks the deep-export deletion end-to-end", async () => {
    const fixture = createFixtureFrom(DEEP_FIXTURE_REL);
    try {
      const patchFile = writeDeepDeletePatch(fixture, "src/deep/beta.ts");
      const run = await runCliCapture(fixture.app, [
        "refactor", "patch", fixture.repoDir,
        "--patch-file", patchFile,
        "--public-api-mode", "all-exports",
        "--json",
      ]);
      expect(run.exitCode, run.stderr).toBe(1);
      const outcome = JSON.parse(run.stdout) as OutcomeShape;
      expect(outcome.status).toBe("rolled_back");
      const gate = publicApiGate(outcome);
      expect(gate.status).toBe("failed");
      expect(gate.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
      expect(removedKeys(gate)).toEqual(DEEP_EXPORT_NAMES);
      expectRepoUntouched(fixture);
    } finally {
      await fixture.app.dispose();
    }
  }, 180_000);

  it("CLI default auto commits the deep deletion but explicitly discloses the uncovered exports", async () => {
    const fixture = createFixtureFrom(DEEP_FIXTURE_REL);
    try {
      const patchFile = writeDeepDeletePatch(fixture, "src/deep/beta.ts");
      const run = await runCliCapture(fixture.app, [
        "refactor", "patch", fixture.repoDir,
        "--patch-file", patchFile,
        "--allow-exec",
        "--json",
      ]);
      expect(run.exitCode, `${run.stderr}\n${run.stdout}`).toBe(0);
      const outcome = JSON.parse(run.stdout) as OutcomeShape;
      expect(outcome.status).toBe("committed");
      const gate = publicApiGate(outcome);
      expect(gate.status).toBe("passed");
      expect([...(gate.details.uncoveredExports ?? [])].sort()).toEqual(DEEP_EXPORT_NAMES);
      const disclosure = gate.warnings.join("\n");
      expect(disclosure).toContain("NOT covered by this gate");
      expect(disclosure).toContain("did NOT verify their removal");
      expect(disclosure).toContain("--public-api-mode all-exports");
    } finally {
      await fixture.app.dispose();
    }
  }, 180_000);

  it("CLI --public-api-mode explicit-entries --entry-files protects the deep module", async () => {
    const fixture = createFixtureFrom(DEEP_FIXTURE_REL);
    try {
      const patchFile = writeDeepDeletePatch(fixture, "src/deep/beta.ts");
      const run = await runCliCapture(fixture.app, [
        "refactor", "patch", fixture.repoDir,
        "--patch-file", patchFile,
        "--public-api-mode", "explicit-entries",
        "--entry-files", "src/deep/beta.ts",
        "--json",
      ]);
      expect(run.exitCode, run.stderr).toBe(1);
      const outcome = JSON.parse(run.stdout) as OutcomeShape;
      expect(outcome.status).toBe("rolled_back");
      const gate = publicApiGate(outcome);
      expect(gate.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
      expect(removedKeys(gate)).toEqual(DEEP_EXPORT_NAMES);
      expectRepoUntouched(fixture);
    } finally {
      await fixture.app.dispose();
    }
  }, 180_000);

  it("CLI rejects conflicting, unknown, entry-less and out-of-bounds scope values with zero writes", async () => {
    const fixture = createFixtureFrom(DEEP_FIXTURE_REL);
    try {
      const patchFile = writeDeepDeletePatch(fixture, "src/deep/beta.ts");
      const base = ["refactor", "patch", fixture.repoDir, "--patch-file", patchFile, "--json"];

      const conflict = await runCliCapture(fixture.app, [...base, "--public-api-mode", "all-exports", "--entry-files", "src/index.ts"]);
      expect(conflict.exitCode).toBe(2);
      expect(conflict.stderr).toContain("conflicts with --public-api-mode 'all-exports'");

      const unknown = await runCliCapture(fixture.app, [...base, "--public-api-mode", "bogus"]);
      expect(unknown.exitCode).toBe(2);
      expect(unknown.stderr).toContain("--public-api-mode must be one of");

      const entryless = await runCliCapture(fixture.app, [...base, "--public-api-mode", "explicit-entries"]);
      expect(entryless.exitCode).toBe(2);
      expect(entryless.stderr).toContain("requires at least one --entry-files");

      const escape = await runCliCapture(fixture.app, [...base, "--public-api-mode", "explicit-entries", "--entry-files", "../outside.ts"]);
      expect(escape.exitCode).toBe(2);
      expect(escape.stderr).toContain("Invalid entry file '../outside.ts'");

      const missing = await runCliCapture(fixture.app, [...base, "--entry-files", "src/nope.ts"]);
      expect(missing.exitCode).toBe(1);
      expect(`${missing.stdout}\n${missing.stderr}`).toContain("PUBLIC_API_ENTRY_NOT_FOUND");

      expectRepoUntouched(fixture);
    } finally {
      await fixture.app.dispose();
    }
  }, 180_000);

  it("CLI rejects an entry file that crosses the owning project boundary", async () => {
    const fixture = createCrossProjectFixture();
    try {
      const patchFile = writeDeepDeletePatch(fixture, "a/src/deep/beta.ts");
      const run = await runCliCapture(fixture.app, [
        "refactor", "patch", fixture.repoDir,
        "--patch-file", patchFile,
        "--public-api-mode", "explicit-entries",
        "--entry-files", "b/src/index.ts",
        "--json",
      ]);
      expect(run.exitCode).not.toBe(0);
      const combined = `${run.stdout}\n${run.stderr}`;
      expect(combined).toContain("Cross-project entry files are rejected");
      expectRepoUntouched(fixture);
    } finally {
      await fixture.app.dispose();
    }
  }, 180_000);

  it("MCP publicApiMode all-exports blocks and default auto discloses over the real protocol", async () => {
    const fixture = createFixtureFrom(DEEP_FIXTURE_REL);
    try {
      const existing = fs.readFileSync(path.join(fixture.repoDir, "src/deep/beta.ts"), "utf8");
      const operations = [
        {
          kind: "replace_full",
          path: "src/deep/beta.ts",
          expectedBeforeFingerprint: computeContentFingerprint(existing),
          content: "export {};\n",
        },
      ];
      await withMcpClient(fixture.app, async (client) => {
        const strict = await client.callTool({
          name: "apply_verified_patch",
          arguments: { workspacePath: fixture.repoDir, operations, publicApiMode: "all-exports" },
        });
        expect(strict.isError).toBe(true);
        const strictOutcome = JSON.parse(extractText(strict)) as OutcomeShape;
        expect(strictOutcome.status).toBe("rolled_back");
        expect(removedKeys(publicApiGate(strictOutcome))).toEqual(DEEP_EXPORT_NAMES);
        expectRepoUntouched(fixture);

        const auto = await client.callTool({
          name: "apply_verified_patch",
          arguments: {
            workspacePath: fixture.repoDir,
            operations,
            allowProjectTestExecution: true,
            testExecutionReason: "Surface proof: trivial smoke test owned by this fixture.",
          },
        });
        expect(auto.isError).not.toBe(true);
        const autoOutcome = JSON.parse(extractText(auto)) as OutcomeShape;
        expect(autoOutcome.status).toBe("committed");
        const gate = publicApiGate(autoOutcome);
        expect([...(gate.details.uncoveredExports ?? [])].sort()).toEqual(DEEP_EXPORT_NAMES);
        expect(gate.warnings.join("\n")).toContain("NOT covered by this gate");
      });
    } finally {
      await fixture.app.dispose();
    }
  }, 180_000);

  it("CLI default auto blocks deleting an alias exports subpath that shares a file with a surviving key (R2-01)", async () => {
    const fixture = createFixtureFrom(ALIAS_FIXTURE_REL);
    try {
      const pkgPath = path.join(fixture.repoDir, "package.json");
      const existing = fs.readFileSync(pkgPath, "utf8");
      const pkg = JSON.parse(existing) as Record<string, unknown>;
      const shrunk = { ...pkg, exports: { ".": "./src/index.ts" } };
      const patchFile = path.join(fixture.patchDir, "alias-shrink.json");
      fs.writeFileSync(
        patchFile,
        `${JSON.stringify(
          {
            mode: "refactor",
            intent: "general_refactor",
            operations: [
              {
                kind: "replace_full",
                path: "package.json",
                expectedBeforeFingerprint: computeContentFingerprint(existing),
                content: `${JSON.stringify(shrunk)}\n`,
              },
            ],
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
      const run = await runCliCapture(fixture.app, [
        "refactor", "patch", fixture.repoDir,
        "--patch-file", patchFile,
        "--json",
      ]);
      expect(run.exitCode, `${run.stderr}\n${run.stdout}`).toBe(1);
      const outcome = JSON.parse(run.stdout) as OutcomeShape;
      expect(outcome.status).toBe("rolled_back");
      const gate = publicApiGate(outcome);
      expect(gate.status).toBe("failed");
      expect(gate.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
      expect(gate.warnings.join("\n")).toContain("may not delete a baseline entry");
      expectRepoUntouched(fixture);
    } finally {
      await fixture.app.dispose();
    }
  }, 180_000);

  it("CLI commits a declaration move behind unchanged alias exports keys with stable identities (R2-01 control)", async () => {
    const fixture = createFixtureFrom(ALIAS_FIXTURE_REL);
    try {
      const pkgPath = path.join(fixture.repoDir, "package.json");
      const existing = fs.readFileSync(pkgPath, "utf8");
      const pkg = JSON.parse(existing) as Record<string, unknown>;
      const moved = { ...pkg, exports: { ".": "./src/moved.ts", "./alias": "./src/moved.ts" } };
      const indexPath = path.join(fixture.repoDir, "src/index.ts");
      const indexExisting = fs.readFileSync(indexPath, "utf8");
      const patchFile = path.join(fixture.patchDir, "alias-move.json");
      fs.writeFileSync(
        patchFile,
        `${JSON.stringify(
          {
            mode: "refactor",
            intent: "general_refactor",
            operations: [
              { kind: "create", path: "src/moved.ts", content: "export function alpha(): number { return 1; }\n" },
              {
                kind: "replace_full",
                path: "package.json",
                expectedBeforeFingerprint: computeContentFingerprint(existing),
                content: `${JSON.stringify(moved)}\n`,
              },
              {
                kind: "replace_full",
                path: "src/index.ts",
                expectedBeforeFingerprint: computeContentFingerprint(indexExisting),
                content: "export {};\n",
              },
            ],
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
      const run = await runCliCapture(fixture.app, [
        "refactor", "patch", fixture.repoDir,
        "--patch-file", patchFile,
        "--allow-exec",
        "--json",
      ]);
      expect(run.exitCode, `${run.stderr}\n${run.stdout}`).toBe(0);
      const outcome = JSON.parse(run.stdout) as OutcomeShape;
      expect(outcome.status).toBe("committed");
      const gate = publicApiGate(outcome);
      expect(gate.status).toBe("passed");
      expect(gate.reasonCode).toBe("PASSED");
    } finally {
      await fixture.app.dispose();
    }
  }, 180_000);

  it("MCP rejects empty entryFiles, mode conflicts, unknown modes, out-of-bounds and cross-project entries", async () => {
    const fixture = createCrossProjectFixture();
    try {
      const existing = fs.readFileSync(path.join(fixture.repoDir, "a/src/deep/beta.ts"), "utf8");
      const operations = [
        {
          kind: "replace_full",
          path: "a/src/deep/beta.ts",
          expectedBeforeFingerprint: computeContentFingerprint(existing),
          content: "export {};\n",
        },
      ];
      const baseArgs = { workspacePath: fixture.repoDir, operations };
      await withMcpClient(fixture.app, async (client) => {
        const empty = await client.callTool({
          name: "apply_verified_patch",
          arguments: { ...baseArgs, entryFiles: [] },
        });
        expect(empty.isError).toBe(true);
        expect(extractText(empty)).toContain("explicit empty entryFiles array");

        const conflict = await client.callTool({
          name: "apply_verified_patch",
          arguments: { ...baseArgs, publicApiMode: "all-exports", entryFiles: ["a/src/index.ts"] },
        });
        expect(conflict.isError).toBe(true);
        expect(extractText(conflict)).toContain("conflicts with publicApiMode 'all-exports'");

        const unknown = await client.callTool({
          name: "apply_verified_patch",
          arguments: { ...baseArgs, publicApiMode: "bogus" },
        });
        expect(unknown.isError).toBe(true);

        const entryless = await client.callTool({
          name: "apply_verified_patch",
          arguments: { ...baseArgs, publicApiMode: "explicit-entries" },
        });
        expect(entryless.isError).toBe(true);
        expect(extractText(entryless)).toContain("requires at least one entryFiles entry");

        const escape = await client.callTool({
          name: "apply_verified_patch",
          arguments: { ...baseArgs, publicApiMode: "explicit-entries", entryFiles: ["../outside.ts"] },
        });
        expect(escape.isError).toBe(true);

        const crossProject = await client.callTool({
          name: "apply_verified_patch",
          arguments: { ...baseArgs, publicApiMode: "explicit-entries", entryFiles: ["b/src/index.ts"] },
        });
        expect(crossProject.isError).toBe(true);
        expect(extractText(crossProject)).toContain("Cross-project entry files are rejected");

        // Clients may never forge a frozenScope over MCP (strictObject rejects unknown keys).
        const forgedScope = await client.callTool({
          name: "apply_verified_patch",
          arguments: {
            ...baseArgs,
            frozenScope: {
              projectId: "typescript:a",
              mode: "auto",
              logicalEntries: ["."],
              entryFiles: ["a/src/index.ts"],
              buildConditionFingerprint: "forged",
            },
          },
        });
        expect(forgedScope.isError).toBe(true);
      });

      // CLI also rejects forged --frozen-scope flags with zero writes.
      const patchFile = writeDeepDeletePatch(fixture, "a/src/deep/beta.ts");
      const cliForged = await runCliCapture(fixture.app, [
        "refactor", "patch", fixture.repoDir,
        "--patch-file", patchFile,
        "--frozen-scope", "forged",
        "--json",
      ]);
      expect(cliForged.exitCode).not.toBe(0);
      expectRepoUntouched(fixture);
    } finally {
      await fixture.app.dispose();
    }
  }, 180_000);

  it("B1 end-to-end: partial re-export discloses uncovered siblings on CLI/MCP/sanitized evidence and blocks protected or all-exports deletion", async () => {
    const createPaymentFixture = (): Fixture => {
      const outer = makeTempDir("fasc-b1-payment-");
      const repoDir = path.join(outer, "repo");
      const patchDir = path.join(outer, "patches");
      fs.mkdirSync(patchDir, { recursive: true });
      writeProjectFiles(repoDir, "", {
        "package.json": JSON.stringify(
          {
            name: "payment-b1",
            version: "1.0.0",
            private: true,
            type: "module",
            scripts: { test: "node --test tests/smoke.test.mjs" },
          },
          null,
          2,
        ),
        "src/payment.ts": [
          "const PRIVATE_PAYMENT_SECRET_TOKEN = 'never-leak-into-evidence';",
          "export function pay(cents: number): number { return cents + PRIVATE_PAYMENT_SECRET_TOKEN.length; }",
          "export function refund(cents: number): number { return cents; }",
          "export function cancel(id: string): boolean { return id.length > 0; }",
          "",
        ].join("\n"),
        "src/index.ts": "export { pay } from './payment.ts';\n",
        "tests/smoke.test.mjs": 'import { test } from "node:test";\ntest("smoke", () => {});\n',
      });
      initRepo(repoDir);
      const app = createApplication({
        storageMode: "file",
        stateRoot: path.join(outer, "state"),
        sandboxOptions: { managedTempRoot: path.join(outer, "sandbox") },
      });
      return { repoDir, patchDir, app, initialSha: runGit(repoDir, ["rev-parse", "HEAD"]) };
    };

    const deleteRefundContent = [
      "const PRIVATE_PAYMENT_SECRET_TOKEN = 'never-leak-into-evidence';",
      "export function pay(cents: number): number { return cents + PRIVATE_PAYMENT_SECRET_TOKEN.length; }",
      "export function cancel(id: string): boolean { return id.length > 0; }",
      "",
    ].join("\n");

    // (a) MCP default auto commits deleting uncovered `refund`, discloses `refund` & `cancel`, and sanitizes persisted Evidence.
    const autoFixture = createPaymentFixture();
    try {
      const existing = fs.readFileSync(path.join(autoFixture.repoDir, "src/payment.ts"), "utf8");
      await withMcpClient(autoFixture.app, async (client) => {
        const res = await client.callTool({
          name: "apply_verified_patch",
          arguments: {
            workspacePath: autoFixture.repoDir,
            allowProjectTestExecution: true,
            testExecutionReason: "B1 smoke test",
            operations: [
              {
                kind: "replace_full",
                path: "src/payment.ts",
                expectedBeforeFingerprint: computeContentFingerprint(existing),
                content: deleteRefundContent,
              },
            ],
          },
        });
        expect(res.isError, extractText(res)).not.toBe(true);
        const outcome = JSON.parse(extractText(res)) as OutcomeShape;
        expect(outcome.status).toBe("committed");
        const gate = publicApiGate(outcome);
        expect(gate.status).toBe("passed");
        expect([...(gate.details.uncoveredExports ?? [])].sort()).toEqual([
          "src/payment.ts::cancel",
          "src/payment.ts::refund",
        ]);
        expect(gate.warnings.join("\n")).toContain("did NOT verify their removal");
        expect(gate.warnings.join("\n")).toContain("src/payment.ts::refund");

        const evidenceId = outcome.evidenceId;
        expect(evidenceId).toBeDefined();
        if (evidenceId !== undefined) {
          const evRes = await client.callTool({
            name: "get_evidence",
            arguments: { evidenceId },
          });
          expect(evRes.isError, extractText(evRes)).not.toBe(true);
          const evText = extractText(evRes);
          expect(evText).toContain("src/payment.ts::refund");
          expect(evText).toContain("src/payment.ts::cancel");
          expect(evText).not.toContain("PRIVATE_PAYMENT_SECRET_TOKEN");
          expect(evText).not.toContain(autoFixture.repoDir);
          expect(evText).not.toContain(autoFixture.repoDir.replaceAll("\\", "/"));
        }
      });
    } finally {
      await autoFixture.app.dispose();
    }

    // (b) CLI all-exports blocks deleting uncovered `refund`.
    const strictFixture = createPaymentFixture();
    try {
      const existing = fs.readFileSync(path.join(strictFixture.repoDir, "src/payment.ts"), "utf8");
      const patchFile = path.join(strictFixture.patchDir, "delete-refund.json");
      fs.writeFileSync(
        patchFile,
        JSON.stringify({
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: "src/payment.ts",
              expectedBeforeFingerprint: computeContentFingerprint(existing),
              content: deleteRefundContent,
            },
          ],
        }),
        "utf8",
      );
      const run = await runCliCapture(strictFixture.app, [
        "refactor", "patch", strictFixture.repoDir,
        "--patch-file", patchFile,
        "--public-api-mode", "all-exports",
        "--json",
      ]);
      expect(run.exitCode, run.stderr).toBe(1);
      const outcome = JSON.parse(run.stdout) as OutcomeShape;
      expect(outcome.status).toBe("rolled_back");
      const gate = publicApiGate(outcome);
      expect(gate.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
      expect(removedKeys(gate)).toEqual(["src/payment.ts::refund"]);
      expectRepoUntouched(strictFixture);
    } finally {
      await strictFixture.app.dispose();
    }

    // (c) CLI default auto blocks deleting protected `pay`.
    const protectedFixture = createPaymentFixture();
    try {
      const existingPay = fs.readFileSync(path.join(protectedFixture.repoDir, "src/payment.ts"), "utf8");
      const existingIdx = fs.readFileSync(path.join(protectedFixture.repoDir, "src/index.ts"), "utf8");
      const patchFile = path.join(protectedFixture.patchDir, "delete-pay.json");
      fs.writeFileSync(
        patchFile,
        JSON.stringify({
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: "src/payment.ts",
              expectedBeforeFingerprint: computeContentFingerprint(existingPay),
              content: "export function refund(cents: number): number { return cents; }\nexport function cancel(id: string): boolean { return id.length > 0; }\n",
            },
            {
              kind: "replace_full",
              path: "src/index.ts",
              expectedBeforeFingerprint: computeContentFingerprint(existingIdx),
              content: "export {};\n",
            },
          ],
        }),
        "utf8",
      );
      const run = await runCliCapture(protectedFixture.app, [
        "refactor", "patch", protectedFixture.repoDir,
        "--patch-file", patchFile,
        "--json",
      ]);
      expect(run.exitCode, run.stderr).toBe(1);
      const outcome = JSON.parse(run.stdout) as OutcomeShape;
      expect(outcome.status).toBe("rolled_back");
      const gate = publicApiGate(outcome);
      expect(gate.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
      expect(removedKeys(gate)).toEqual(["src/index.ts::pay"]);
      expectRepoUntouched(protectedFixture);
    } finally {
      await protectedFixture.app.dispose();
    }
  }, 180_000);

  it("B3 end-to-end: package-exports and all-exports both block alias deletion; all-exports also protects original module on move", async () => {
    const writeAliasShrinkPatch = (fixture: Fixture): string => {
      const existing = fs.readFileSync(path.join(fixture.repoDir, "package.json"), "utf8");
      const pkg = JSON.parse(existing) as Record<string, unknown>;
      const patchFile = path.join(fixture.patchDir, "alias-shrink.json");
      fs.writeFileSync(
        patchFile,
        JSON.stringify({
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: "package.json",
              expectedBeforeFingerprint: computeContentFingerprint(existing),
              content: `${JSON.stringify({ ...pkg, exports: { ".": "./src/index.ts" } })}\n`,
            },
          ],
        }),
        "utf8",
      );
      return patchFile;
    };

    // (a) Deleting `./alias` rolls back under BOTH package-exports and all-exports.
    for (const mode of ["package-exports", "all-exports"] as const) {
      const fixture = createFixtureFrom(ALIAS_FIXTURE_REL);
      try {
        const patchFile = writeAliasShrinkPatch(fixture);
        const run = await runCliCapture(fixture.app, [
          "refactor", "patch", fixture.repoDir,
          "--patch-file", patchFile,
          "--public-api-mode", mode,
          "--json",
        ]);
        expect(run.exitCode, `mode=${mode}\n${run.stderr}`).toBe(1);
        const outcome = JSON.parse(run.stdout) as OutcomeShape;
        expect(outcome.status).toBe("rolled_back");
        const gate = publicApiGate(outcome);
        expect(gate.status).toBe("failed");
        expect(gate.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
        expect(gate.warnings.join("\n")).toContain("may not delete a baseline entry");
        expectRepoUntouched(fixture);
      } finally {
        await fixture.app.dispose();
      }
    }

    // (b) Moving declaration behind unchanged keys while emptying src/index.ts:
    //     - package-exports commits;
    //     - all-exports rolls back because original module src/index.ts lost `alpha`.
    const writeMovePatch = (fixture: Fixture, indexContent: string): string => {
      const pkgExisting = fs.readFileSync(path.join(fixture.repoDir, "package.json"), "utf8");
      const pkg = JSON.parse(pkgExisting) as Record<string, unknown>;
      const idxExisting = fs.readFileSync(path.join(fixture.repoDir, "src/index.ts"), "utf8");
      const patchFile = path.join(fixture.patchDir, "move.json");
      fs.writeFileSync(
        patchFile,
        JSON.stringify({
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            { kind: "create", path: "src/moved.ts", content: "export function alpha(): number { return 1; }\n" },
            {
              kind: "replace_full",
              path: "package.json",
              expectedBeforeFingerprint: computeContentFingerprint(pkgExisting),
              content: `${JSON.stringify({ ...pkg, exports: { ".": "./src/moved.ts", "./alias": "./src/moved.ts" } })}\n`,
            },
            {
              kind: "replace_full",
              path: "src/index.ts",
              expectedBeforeFingerprint: computeContentFingerprint(idxExisting),
              content: indexContent,
            },
          ],
        }),
        "utf8",
      );
      return patchFile;
    };

    const pkgMoveFixture = createFixtureFrom(ALIAS_FIXTURE_REL);
    try {
      const patchFile = writeMovePatch(pkgMoveFixture, "export {};\n");
      const run = await runCliCapture(pkgMoveFixture.app, [
        "refactor", "patch", pkgMoveFixture.repoDir,
        "--patch-file", patchFile,
        "--public-api-mode", "package-exports",
        "--allow-exec",
        "--json",
      ]);
      expect(run.exitCode, `${run.stderr}\n${run.stdout}`).toBe(0);
      expect((JSON.parse(run.stdout) as OutcomeShape).status).toBe("committed");
    } finally {
      await pkgMoveFixture.app.dispose();
    }

    const strictMoveBlocked = createFixtureFrom(ALIAS_FIXTURE_REL);
    try {
      const patchFile = writeMovePatch(strictMoveBlocked, "export {};\n");
      const run = await runCliCapture(strictMoveBlocked.app, [
        "refactor", "patch", strictMoveBlocked.repoDir,
        "--patch-file", patchFile,
        "--public-api-mode", "all-exports",
        "--allow-exec",
        "--json",
      ]);
      expect(run.exitCode, run.stderr).toBe(1);
      const outcome = JSON.parse(run.stdout) as OutcomeShape;
      expect(outcome.status).toBe("rolled_back");
      const gate = publicApiGate(outcome);
      expect(gate.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
      expect(removedKeys(gate)).toEqual(["src/index.ts::alpha"]);
      expectRepoUntouched(strictMoveBlocked);
    } finally {
      await strictMoveBlocked.app.dispose();
    }

    // (c) Moving declaration while keeping src/index.ts re-exporting `alpha` satisfies strict all-exports and commits.
    const strictMoveReExport = createFixtureFrom(ALIAS_FIXTURE_REL);
    try {
      const patchFile = writeMovePatch(strictMoveReExport, "export { alpha } from './moved.ts';\n");
      const run = await runCliCapture(strictMoveReExport.app, [
        "refactor", "patch", strictMoveReExport.repoDir,
        "--patch-file", patchFile,
        "--public-api-mode", "all-exports",
        "--allow-exec",
        "--json",
      ]);
      expect(run.exitCode, `${run.stderr}\n${run.stdout}`).toBe(0);
      expect((JSON.parse(run.stdout) as OutcomeShape).status).toBe("committed");
    } finally {
      await strictMoveReExport.app.dispose();
    }
  }, 180_000);

  it("handles `export * as ns` and `as const` in real Git worktree transactions without false rollback or evidence path leakage (R2v-02, R2v-03, R2v-04)", async () => {
    const createNsFixture = (): Fixture => {
      const outer = makeTempDir("fasc-r2v-ns-");
      const repoDir = path.join(outer, "repo");
      const patchDir = path.join(outer, "patches");
      fs.mkdirSync(repoDir, { recursive: true });
      fs.mkdirSync(patchDir, { recursive: true });
      writeProjectFiles(repoDir, "", {
        "package.json": JSON.stringify({
          name: "r2v-ns-pkg",
          version: "1.0.0",
          private: true,
          type: "module",
          scripts: { test: "node --test tests/smoke.test.mjs" },
        }),
        "src/payment.ts": [
          "export function pay(cents: number): number { return cents; }",
          "export interface Receipt { id: string; }",
          "",
        ].join("\n"),
        "src/index.ts": [
          'export * as paymentNs from "./payment.ts";',
          'export const cfg = { a: 1, b: "x" } as const;',
          "",
        ].join("\n"),
        "tests/smoke.test.mjs": 'import { test } from "node:test";\ntest("smoke", () => {});\n',
      });
      initRepo(repoDir);
      const app = createApplication({
        storageMode: "file",
        stateRoot: path.join(outer, "state"),
        sandboxOptions: { managedTempRoot: path.join(outer, "sandbox") },
      });
      return { repoDir, patchDir, app, initialSha: runGit(repoDir, ["rev-parse", "HEAD"]) };
    };

    const writeReplacePatch = (fixture: Fixture, relPath: string, content: string, name: string): string => {
      const existing = fs.readFileSync(path.join(fixture.repoDir, relPath), "utf8");
      const patchFile = path.join(fixture.patchDir, `${name}.json`);
      fs.writeFileSync(
        patchFile,
        JSON.stringify({
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: relPath,
              expectedBeforeFingerprint: computeContentFingerprint(existing),
              content,
            },
          ],
        }),
        "utf8",
      );
      return patchFile;
    };

    // (a) Harmless comment inside `export * as paymentNs` target MUST commit cleanly across worktree paths.
    const commentFixture = createNsFixture();
    try {
      const patchFile = writeReplacePatch(
        commentFixture,
        "src/payment.ts",
        [
          "// harmless documentation comment",
          "export function pay(cents: number): number { return cents; }",
          "export interface Receipt { id: string; }",
          "",
        ].join("\n"),
        "harmless-comment",
      );
      const run = await runCliCapture(commentFixture.app, [
        "refactor", "patch", commentFixture.repoDir,
        "--patch-file", patchFile,
        "--allow-exec",
        "--json",
      ]);
      expect(run.exitCode, `${run.stderr}\n${run.stdout}`).toBe(0);
      const outcome = JSON.parse(run.stdout) as OutcomeShape;
      expect(outcome.status).toBe("committed");
      expect(publicApiGate(outcome).status).toBe("passed");
    } finally {
      await commentFixture.app.dispose();
    }

    // (b) Deleting `export interface Receipt` from namespace target MUST roll back AND evidence must leak zero host/worktree paths.
    const breakNsFixture = createNsFixture();
    try {
      const patchFile = writeReplacePatch(
        breakNsFixture,
        "src/payment.ts",
        "export function pay(cents: number): number { return cents; }\n",
        "delete-ns-interface",
      );
      const run = await runCliCapture(breakNsFixture.app, [
        "refactor", "patch", breakNsFixture.repoDir,
        "--patch-file", patchFile,
        "--allow-exec",
        "--json",
      ]);
      expect(run.exitCode, run.stderr).toBe(1);
      const outcome = JSON.parse(run.stdout) as OutcomeShape & { readonly evidenceId?: string };
      expect(outcome.status).toBe("rolled_back");
      expect(publicApiGate(outcome).reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
      expectRepoUntouched(breakNsFixture);

      expect(typeof outcome.evidenceId).toBe("string");
      const evd = await breakNsFixture.app.getEvidence({ evidenceId: outcome.evidenceId ?? "" });
      expect(evd.ok).toBe(true);
      if (evd.ok) {
        const serialized = JSON.stringify(evd.value);
        const repoPosix = breakNsFixture.repoDir.replace(/\\/g, "/");
        const sandboxPosix = path.join(path.dirname(breakNsFixture.repoDir), "sandbox").replace(/\\/g, "/");
        expect(serialized).not.toContain(breakNsFixture.repoDir);
        expect(serialized).not.toContain(repoPosix);
        expect(serialized).not.toContain(sandboxPosix);
        expect(serialized).not.toMatch(/[a-zA-Z]:[\\/]/);
      }
    } finally {
      await breakNsFixture.app.dispose();
    }

    // (c) Dropping `as const` readonly-ness MUST roll back with BREAKING_PUBLIC_API_CHANGE.
    const breakConstFixture = createNsFixture();
    try {
      const patchFile = writeReplacePatch(
        breakConstFixture,
        "src/index.ts",
        [
          'export * as paymentNs from "./payment.ts";',
          'export const cfg: { a: 1; b: "x" } = { a: 1, b: "x" };',
          "",
        ].join("\n"),
        "drop-as-const",
      );
      const run = await runCliCapture(breakConstFixture.app, [
        "refactor", "patch", breakConstFixture.repoDir,
        "--patch-file", patchFile,
        "--allow-exec",
        "--json",
      ]);
      expect(run.exitCode, run.stderr).toBe(1);
      const outcome = JSON.parse(run.stdout) as OutcomeShape;
      expect(outcome.status).toBe("rolled_back");
      expect(publicApiGate(outcome).reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
      expectRepoUntouched(breakConstFixture);
    } finally {
      await breakConstFixture.app.dispose();
    }
  }, 180_000);

  it("rolls back class visibility/abstract narrowing and `export * as mod` -> `export type * as mod` in real Git worktree transactions (R2v2-01, R2v2-02)", async () => {
    const createR2v2Fixture = (): Fixture => {
      const outer = makeTempDir("fasc-r2v2-e2e-");
      const repoDir = path.join(outer, "repo");
      const patchDir = path.join(outer, "patches");
      fs.mkdirSync(repoDir, { recursive: true });
      fs.mkdirSync(patchDir, { recursive: true });
      writeProjectFiles(repoDir, "", {
        "package.json": JSON.stringify({
          name: "r2v2-pkg",
          version: "1.0.0",
          private: true,
          type: "module",
          scripts: { test: "node --test tests/smoke.test.mjs" },
        }),
        "src/mod.ts": [
          "export class Widget { id = 1; }",
          "export interface Spec { name: string; }",
          "",
        ].join("\n"),
        "src/index.ts": [
          "export class Svc {",
          '  public token = "a";',
          "  public run(): number { return 1; }",
          "}",
          'export * as mod from "./mod.ts";',
          "",
        ].join("\n"),
        "tests/smoke.test.mjs": 'import { test } from "node:test";\ntest("smoke", () => {});\n',
      });
      initRepo(repoDir);
      const app = createApplication({
        storageMode: "file",
        stateRoot: path.join(outer, "state"),
        sandboxOptions: { managedTempRoot: path.join(outer, "sandbox") },
      });
      return { repoDir, patchDir, app, initialSha: runGit(repoDir, ["rev-parse", "HEAD"]) };
    };

    const writeReplacePatch = (fixture: Fixture, relPath: string, content: string, name: string): string => {
      const existing = fs.readFileSync(path.join(fixture.repoDir, relPath), "utf8");
      const patchFile = path.join(fixture.patchDir, `${name}.json`);
      fs.writeFileSync(
        patchFile,
        JSON.stringify({
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: relPath,
              expectedBeforeFingerprint: computeContentFingerprint(existing),
              content,
            },
          ],
        }),
        "utf8",
      );
      return patchFile;
    };

    // (a) R2v2-01: changing `class Svc` -> `abstract class Svc` and `public` -> `private`/`protected` MUST roll back.
    const classFixture = createR2v2Fixture();
    try {
      const patchFile = writeReplacePatch(
        classFixture,
        "src/index.ts",
        [
          "export abstract class Svc {",
          '  private token = "a";',
          "  protected run(): number { return 1; }",
          "}",
          'export * as mod from "./mod.ts";',
          "",
        ].join("\n"),
        "narrow-class-visibility",
      );
      const run = await runCliCapture(classFixture.app, [
        "refactor", "patch", classFixture.repoDir,
        "--patch-file", patchFile,
        "--allow-exec",
        "--json",
      ]);
      expect(run.exitCode, `${run.stderr}\n${run.stdout}`).toBe(1);
      const outcome = JSON.parse(run.stdout) as OutcomeShape;
      expect(outcome.status).toBe("rolled_back");
      expect(publicApiGate(outcome).reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
      expectRepoUntouched(classFixture);
    } finally {
      await classFixture.app.dispose();
    }

    // (b) R2v2-02: changing `export * as mod` -> `export type * as mod` MUST roll back.
    const nsFixture = createR2v2Fixture();
    try {
      const patchFile = writeReplacePatch(
        nsFixture,
        "src/index.ts",
        [
          "export class Svc {",
          '  public token = "a";',
          "  public run(): number { return 1; }",
          "}",
          'export type * as mod from "./mod.ts";',
          "",
        ].join("\n"),
        "narrow-ns-type-only",
      );
      const run = await runCliCapture(nsFixture.app, [
        "refactor", "patch", nsFixture.repoDir,
        "--patch-file", patchFile,
        "--allow-exec",
        "--json",
      ]);
      expect(run.exitCode, `${run.stderr}\n${run.stdout}`).toBe(1);
      const outcome = JSON.parse(run.stdout) as OutcomeShape;
      expect(outcome.status).toBe("rolled_back");
      expect(publicApiGate(outcome).reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
      expectRepoUntouched(nsFixture);
    } finally {
      await nsFixture.app.dispose();
    }
  }, 180_000);

  it("rolls back constructor visibility narrowing and barrel/import type-only alias chains in real Git worktree transactions (R2v3-01, R2v3-02)", async () => {
    const createR2v3Fixture = (): Fixture => {
      const outer = makeTempDir("fasc-r2v3-e2e-");
      const repoDir = path.join(outer, "repo");
      const patchDir = path.join(outer, "patches");
      fs.mkdirSync(repoDir, { recursive: true });
      fs.mkdirSync(patchDir, { recursive: true });
      writeProjectFiles(repoDir, "", {
        "package.json": JSON.stringify({
          name: "r2v3-pkg",
          version: "1.0.0",
          private: true,
          type: "module",
          scripts: { test: "node --test tests/smoke.test.mjs" },
        }),
        "src/mod.ts": "export class Widget { id = 1; }\nexport function compute(x: number): number { return x; }\n",
        "src/cls.ts": "export class MyClass { value = 1; }\n",
        "src/barrel.ts": [
          'export * as mod from "./mod.ts";',
          'export { MyClass } from "./cls.ts";',
          "",
        ].join("\n"),
        "src/index.ts": [
          "export class Service {",
          "  public constructor(public readonly id: string) {}",
          "}",
          'export * from "./barrel.ts";',
          'import { MyClass as LocalClass } from "./cls.ts";',
          "export { LocalClass };",
          "",
        ].join("\n"),
        "tests/smoke.test.mjs": 'import { test } from "node:test";\ntest("smoke", () => {});\n',
      });
      initRepo(repoDir);
      const app = createApplication({
        storageMode: "file",
        stateRoot: path.join(outer, "state"),
        sandboxOptions: { managedTempRoot: path.join(outer, "sandbox") },
      });
      return { repoDir, patchDir, app, initialSha: runGit(repoDir, ["rev-parse", "HEAD"]) };
    };

    const runReplaceAndAssertRollback = async (
      relPath: string,
      newContent: string,
      patchName: string,
    ): Promise<void> => {
      const fixture = createR2v3Fixture();
      try {
        const existing = fs.readFileSync(path.join(fixture.repoDir, relPath), "utf8");
        const patchFile = path.join(fixture.patchDir, `${patchName}.json`);
        fs.writeFileSync(
          patchFile,
          JSON.stringify({
            mode: "refactor",
            intent: "general_refactor",
            operations: [
              {
                kind: "replace_full",
                path: relPath,
                expectedBeforeFingerprint: computeContentFingerprint(existing),
                content: newContent,
              },
            ],
          }),
          "utf8",
        );
        const run = await runCliCapture(fixture.app, [
          "refactor", "patch", fixture.repoDir,
          "--patch-file", patchFile,
          "--allow-exec",
          "--json",
        ]);
        expect(run.exitCode, `${patchName}:\n${run.stderr}\n${run.stdout}`).toBe(1);
        const outcome = JSON.parse(run.stdout) as OutcomeShape;
        expect(outcome.status, patchName).toBe("rolled_back");
        expect(publicApiGate(outcome).reasonCode, patchName).toBe("BREAKING_PUBLIC_API_CHANGE");
        expectRepoUntouched(fixture);
      } finally {
        await fixture.app.dispose();
      }
    };

    // (a) R2v3-01: `public constructor` -> `protected constructor` and `private constructor` MUST roll back.
    await runReplaceAndAssertRollback(
      "src/index.ts",
      [
        "export class Service {",
        "  protected constructor(public readonly id: string) {}",
        "}",
        'export * from "./barrel.ts";',
        'import { MyClass as LocalClass } from "./cls.ts";',
        "export { LocalClass };",
        "",
      ].join("\n"),
      "narrow-ctor-protected",
    );
    await runReplaceAndAssertRollback(
      "src/index.ts",
      [
        "export class Service {",
        "  private constructor(public readonly id: string) {}",
        "}",
        'export * from "./barrel.ts";',
        'import { MyClass as LocalClass } from "./cls.ts";',
        "export { LocalClass };",
        "",
      ].join("\n"),
      "narrow-ctor-private",
    );

    // (b) R2v3-02: `export * from "./barrel.ts"` forwarding `export type * as mod` / `export type { MyClass }`,
    // and `import type { MyClass as LocalClass }; export { LocalClass };` MUST roll back.
    await runReplaceAndAssertRollback(
      "src/barrel.ts",
      [
        'export type * as mod from "./mod.ts";',
        'export { MyClass } from "./cls.ts";',
        "",
      ].join("\n"),
      "barrel-type-ns",
    );
    await runReplaceAndAssertRollback(
      "src/barrel.ts",
      [
        'export * as mod from "./mod.ts";',
        'export type { MyClass } from "./cls.ts";',
        "",
      ].join("\n"),
      "barrel-type-class",
    );
    await runReplaceAndAssertRollback(
      "src/index.ts",
      [
        "export class Service {",
        "  public constructor(public readonly id: string) {}",
        "}",
        'export * from "./barrel.ts";',
        'import type { MyClass as LocalClass } from "./cls.ts";',
        "export { LocalClass };",
        "",
      ].join("\n"),
      "import-type-reexport",
    );
  }, 240_000);

  it("rolls back `export *` -> `export type *` and top-level type-only pure-value mutations in real Git worktree transactions (R2v4-01, R2v4-02)", async () => {
    const createR2v4Fixture = (files: Readonly<Record<string, string>>): Fixture => {
      const outer = makeTempDir("fasc-r2v4-e2e-");
      const repoDir = path.join(outer, "repo");
      const patchDir = path.join(outer, "patches");
      fs.mkdirSync(repoDir, { recursive: true });
      fs.mkdirSync(patchDir, { recursive: true });
      writeProjectFiles(repoDir, "", {
        "package.json": JSON.stringify({
          name: "r2v4-pkg",
          version: "1.0.0",
          private: true,
          type: "module",
          scripts: { test: "node --test tests/smoke.test.mjs" },
        }),
        ...files,
        "tests/smoke.test.mjs": 'import { test } from "node:test";\ntest("smoke", () => {});\n',
      });
      initRepo(repoDir);
      const app = createApplication({
        storageMode: "file",
        stateRoot: path.join(outer, "state"),
        sandboxOptions: { managedTempRoot: path.join(outer, "sandbox") },
      });
      return { repoDir, patchDir, app, initialSha: runGit(repoDir, ["rev-parse", "HEAD"]) };
    };

    const runReplaceAndAssertRollback = async (
      files: Readonly<Record<string, string>>,
      relPath: string,
      newContent: string,
      patchName: string,
    ): Promise<void> => {
      const fixture = createR2v4Fixture(files);
      try {
        const existing = fs.readFileSync(path.join(fixture.repoDir, relPath), "utf8");
        const patchFile = path.join(fixture.patchDir, `${patchName}.json`);
        fs.writeFileSync(
          patchFile,
          JSON.stringify({
            mode: "refactor",
            intent: "general_refactor",
            operations: [
              {
                kind: "replace_full",
                path: relPath,
                expectedBeforeFingerprint: computeContentFingerprint(existing),
                content: newContent,
              },
            ],
          }),
          "utf8",
        );
        const run = await runCliCapture(fixture.app, [
          "refactor", "patch", fixture.repoDir,
          "--patch-file", patchFile,
          "--allow-exec",
          "--json",
        ]);
        expect(run.exitCode, `${patchName}:\n${run.stderr}\n${run.stdout}`).toBe(1);
        const outcome = JSON.parse(run.stdout) as OutcomeShape;
        expect(outcome.status, patchName).toBe("rolled_back");
        expect(publicApiGate(outcome).reasonCode, patchName).toBe("BREAKING_PUBLIC_API_CHANGE");
        expectRepoUntouched(fixture);
      } finally {
        await fixture.app.dispose();
      }
    };

    // (a) R2v4-01: changing `export * from "./mod.ts"` -> `export type * from "./mod.ts"` MUST roll back.
    await runReplaceAndAssertRollback(
      {
        "src/mod.ts": [
          "export class MyClass { value = 1; }",
          "export function compute(x: number): number { return x * 2; }",
          "",
        ].join("\n"),
        "src/index.ts": 'export * from "./mod.ts";\n',
      },
      "src/index.ts",
      'export type * from "./mod.ts";\n',
      "star-to-type-star",
    );

    // (b) R2v4-02: mutating pure-value signatures behind `export type { compute, VERSION }` / `import type; export` MUST roll back.
    await runReplaceAndAssertRollback(
      {
        "src/mod.ts": [
          "export function compute(x: number): number { return x * 2; }",
          "export const VERSION = 1 as const;",
          "",
        ].join("\n"),
        "src/index.ts": [
          'export type { compute, VERSION } from "./mod.ts";',
          'import type { compute as c2, VERSION as v2 } from "./mod.ts";',
          "export { c2, v2 };",
          "",
        ].join("\n"),
      },
      "src/mod.ts",
      [
        "export function compute(x: string): boolean { return x.length > 0; }",
        'export const VERSION = "two" as const;',
        "",
      ].join("\n"),
      "type-only-pure-value-mutation",
    );
  }, 180_000);
});