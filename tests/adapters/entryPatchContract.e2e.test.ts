import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/adapters/cli/runCli.js";
import type { PatchContractExampleDocument } from "../../src/adapters/contracts/public.js";
import { createMcpServerInstance } from "../../src/adapters/mcp/index.js";
import { createApplication } from "../../src/composition/createApplication.js";
import type { Application } from "../../src/composition/createApplication.js";
import { computeContentFingerprint } from "../../src/platform/fs/atomicWrite.js";

/* ------------------------------------------------------------------ */
/* Isolated fixture                                                     */
/* ------------------------------------------------------------------ */

const tempDirs: string[] = [];

const FIXTURE_FILES: Readonly<Record<string, string>> = {
  "package.json": JSON.stringify(
    { name: "fasc-entry-contract", version: "1.0.0", private: true, type: "module" },
    null,
    2,
  ),
  "tsconfig.json": JSON.stringify(
    {
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        allowImportingTsExtensions: true,
        strict: true,
        noEmit: true,
      },
      include: ["src/**/*.ts"],
    },
    null,
    2,
  ),
  "src/a.ts": "export const a = 1;\n",
};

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

interface Fixture {
  readonly outer: string;
  readonly repoDir: string;
  readonly patchDir: string;
  readonly app: Application;
  readonly initialSha: string;
}

function createFixture(): Fixture {
  const outer = makeTempDir("fasc-entry-contract-");
  const repoDir = path.join(outer, "repo");
  const patchDir = path.join(outer, "patches");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(patchDir, { recursive: true });
  for (const [relPath, content] of Object.entries(FIXTURE_FILES)) {
    const abs = path.join(repoDir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  runGit(repoDir, ["init", "-b", "main"]);
  runGit(repoDir, ["config", "core.autocrlf", "false"]);
  runGit(repoDir, ["config", "user.name", "Fasc Entry Contract"]);
  runGit(repoDir, ["config", "user.email", "entry-contract@fasc.local"]);
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-m", "chore: entry contract fixture"]);
  const initialSha = runGit(repoDir, ["rev-parse", "HEAD"]);

  const app = createApplication({
    storageMode: "file",
    stateRoot: path.join(outer, "state"),
    sandboxOptions: { managedTempRoot: path.join(outer, "sandbox") },
  });
  return { outer, repoDir, patchDir, app, initialSha };
}

function writePatchFile(fixture: Fixture, name: string, value: unknown): string {
  const target = path.join(fixture.patchDir, name);
  fs.writeFileSync(target, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  return target;
}

function snapshotRepo(repoDir: string): string {
  const entries: string[] = [];
  const stack = [repoDir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) {
      continue;
    }
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === ".git") {
        continue;
      }
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(abs);
        continue;
      }
      const rel = path.relative(repoDir, abs).split(path.sep).join("/");
      entries.push(`${rel}::${fs.readFileSync(abs, "utf8")}`);
    }
  }
  return entries.sort().join("\n");
}

function expectNoHostPath(text: string, repoDir: string): void {
  const canonical = fs.realpathSync.native(repoDir);
  const posix = canonical.split(path.sep).join("/");
  expect(text.toLowerCase()).not.toContain(canonical.toLowerCase());
  expect(text.toLowerCase()).not.toContain(posix.toLowerCase());
  expect(text).not.toMatch(/(?<![A-Za-z0-9_])[A-Za-z]:\\/);
}

/* ------------------------------------------------------------------ */
/* CLI / MCP drivers                                                    */
/* ------------------------------------------------------------------ */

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

function extractText(result: unknown): string {
  const content = (result as { readonly content?: unknown }).content as
    | readonly { readonly type: string; readonly text?: string }[]
    | undefined;
  return content?.[0]?.text ?? "";
}

async function withMcpClient<T>(
  app: Application,
  run: (client: Client) => Promise<T>,
): Promise<T> {
  const handle = createMcpServerInstance(app, { maxCacheEntries: 8 });
  const client = new Client({ name: "entry-contract-client", version: "1.0.0" });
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

/* ------------------------------------------------------------------ */
/* Suite                                                                */
/* ------------------------------------------------------------------ */

describe("shared patch entry contract across CLI and MCP", () => {
  it("exposes the same discoverable contract through fasc schema patch and MCP describe_patch_contract", async () => {
    const fixture = createFixture();
    try {
      const schemaRun = await runCliCapture(fixture.app, ["schema", "patch"]);
      expect(schemaRun.exitCode).toBe(0);
      expect(schemaRun.stderr).toBe("");
      expectNoHostPath(schemaRun.stdout, fixture.repoDir);
      const cliSchema = JSON.parse(schemaRun.stdout) as Record<string, unknown>;
      expect(cliSchema["contract"]).toBe("fasc.patch");

      const exampleRun = await runCliCapture(fixture.app, ["schema", "patch", "--example"]);
      expect(exampleRun.exitCode).toBe(0);
      expectNoHostPath(exampleRun.stdout, fixture.repoDir);
      const cliExample = JSON.parse(exampleRun.stdout) as Record<string, unknown>;

      const describeRun = await runCliCapture(fixture.app, ["schema", "patch", "--describe"]);
      expect(describeRun.exitCode).toBe(0);
      expectNoHostPath(describeRun.stdout, fixture.repoDir);
      expect(describeRun.stdout).toContain("replace_full:");

      await withMcpClient(fixture.app, async (client) => {
        const raw = await client.callTool({ name: "describe_patch_contract", arguments: {} });
        expect(raw.isError).not.toBe(true);
        const text = extractText(raw);
        expectNoHostPath(text, fixture.repoDir);
        const payload = JSON.parse(text) as Record<string, unknown>;
        expect(payload["contract"]).toEqual(cliSchema);
        expect(payload["example"]).toEqual(cliExample);
        expect(payload["help"]).toBe(describeRun.stdout);
        expect(payload["validation"]).toBeNull();
      });
    } finally {
      await fixture.app.dispose();
    }
  }, 120_000);

  it("reports the same exact JSON Pointers from CLI and MCP for an invalid operation", async () => {
    const fixture = createFixture();
    try {
      const invalidOperations = [{ kind: "replace_full", path: "src/a.ts" }];
      const patchFile = writePatchFile(fixture, "invalid.json", {
        mode: "refactor",
        intent: "general_refactor",
        operations: invalidOperations,
      });

      const cliRun = await runCliCapture(fixture.app, [
        "refactor",
        "patch",
        fixture.repoDir,
        "--patch-file",
        patchFile,
        "--json",
      ]);
      expect(cliRun.exitCode).toBe(2);
      expect(cliRun.stdout).toBe("");
      expect(cliRun.stderr).toContain("/operations/0/content");
      expect(cliRun.stderr).toContain("/operations/0/expectedBeforeFingerprint");
      expectNoHostPath(cliRun.stderr, fixture.repoDir);

      await withMcpClient(fixture.app, async (client) => {
        const raw = await client.callTool({
          name: "describe_patch_contract",
          arguments: { candidateOperations: invalidOperations },
        });
        expect(raw.isError).not.toBe(true);
        const payload = JSON.parse(extractText(raw)) as {
          readonly validation: { readonly ok: boolean; readonly issues: readonly { pointer: string }[] };
        };
        expect(payload.validation.ok).toBe(false);
        const pointers = payload.validation.issues.map((issue) => issue.pointer).sort();
        expect(pointers).toEqual([
          "/operations/0/content",
          "/operations/0/expectedBeforeFingerprint",
        ]);
      });
    } finally {
      await fixture.app.dispose();
    }
  }, 120_000);

  it("rejects extra fields, empty operation arrays and array short-form errors with original input pointers", async () => {
    const fixture = createFixture();
    try {
      const extraField = writePatchFile(fixture, "extra.json", {
        operations: [{ kind: "create", path: "src/b.ts", content: "x", bogus: 1 }],
      });
      const extraRun = await runCliCapture(fixture.app, [
        "refactor",
        "patch",
        fixture.repoDir,
        "--patch-file",
        extraField,
        "--json",
      ]);
      expect(extraRun.exitCode).toBe(2);
      expect(extraRun.stderr).toContain("/0/bogus");

      const emptyArray = writePatchFile(fixture, "empty.json", { operations: [] });
      const emptyRun = await runCliCapture(fixture.app, [
        "refactor",
        "patch",
        fixture.repoDir,
        "--patch-file",
        emptyArray,
        "--json",
      ]);
      expect(emptyRun.exitCode).toBe(2);
      expect(emptyRun.stderr).toContain("/operations");

      const shortForm = writePatchFile(fixture, "short.json", [
        { kind: "edit_hunks", path: "src/a.ts", expectedBeforeFingerprint: "a".repeat(64) },
      ]);
      const shortRun = await runCliCapture(fixture.app, [
        "refactor",
        "patch",
        fixture.repoDir,
        "--patch-file",
        shortForm,
        "--json",
      ]);
      expect(shortRun.exitCode).toBe(2);
      expect(shortRun.stderr).toContain("/0/hunks");
      expectNoHostPath(shortRun.stderr, fixture.repoDir);
    } finally {
      await fixture.app.dispose();
    }
  }, 120_000);

  it("reads a read-only fingerprint identically over CLI and MCP and honours CRLF/trailing-newline semantics", async () => {
    const fixture = createFixture();
    try {
      const content = fs.readFileSync(path.join(fixture.repoDir, "src/a.ts"), "utf8");
      const expected = computeContentFingerprint(content);

      const cliRun = await runCliCapture(fixture.app, [
        "patch",
        "fingerprint",
        fixture.repoDir,
        "src/a.ts",
        "--json",
      ]);
      expect(cliRun.exitCode).toBe(0);
      expectNoHostPath(cliRun.stdout, fixture.repoDir);
      const cliReport = JSON.parse(cliRun.stdout) as Record<string, unknown>;
      expect(cliReport).toEqual({
        schemaVersion: "1.0",
        path: "src/a.ts",
        exists: true,
        fingerprint: expected,
      });

      await withMcpClient(fixture.app, async (client) => {
        const raw = await client.callTool({
          name: "get_patch_fingerprint",
          arguments: { workspacePath: fixture.repoDir, filePath: "src/a.ts" },
        });
        expect(raw.isError).not.toBe(true);
        const text = extractText(raw);
        expectNoHostPath(text, fixture.repoDir);
        expect(JSON.parse(text)).toEqual(cliReport);
      });

      // CRLF -> LF is the only normalization; a trailing newline is content.
      expect(computeContentFingerprint("a\r\nb")).toBe(computeContentFingerprint("a\nb"));
      expect(computeContentFingerprint("a\n")).not.toBe(computeContentFingerprint("a"));

      const absentRun = await runCliCapture(fixture.app, [
        "patch",
        "fingerprint",
        fixture.repoDir,
        "src/missing.ts",
        "--json",
      ]);
      expect(absentRun.exitCode).toBe(0);
      expect(JSON.parse(absentRun.stdout)).toEqual({
        schemaVersion: "1.0",
        path: "src/missing.ts",
        exists: false,
        fingerprint: null,
      });
    } finally {
      await fixture.app.dispose();
    }
  }, 120_000);

  it("rejects out-of-bounds fingerprint paths and stale fingerprints with zero writes", async () => {
    const fixture = createFixture();
    try {
      const before = snapshotRepo(fixture.repoDir);

      const escapeRun = await runCliCapture(fixture.app, [
        "patch",
        "fingerprint",
        fixture.repoDir,
        "../outside.ts",
        "--json",
      ]);
      expect(escapeRun.exitCode).toBe(2);
      expect(escapeRun.stdout).toBe("");
      expect(escapeRun.stderr).toContain("INVALID_FILE_PATH");
      expectNoHostPath(escapeRun.stderr, fixture.repoDir);

      const staleFile = writePatchFile(fixture, "stale.json", {
        operations: [
          {
            kind: "replace_full",
            path: "src/a.ts",
            expectedBeforeFingerprint: "0".repeat(64),
            content: "export const a = 99;\n",
          },
        ],
      });
      const staleRun = await runCliCapture(fixture.app, [
        "refactor",
        "patch",
        fixture.repoDir,
        "--patch-file",
        staleFile,
        "--json",
      ]);
      expect(staleRun.exitCode).toBe(1);
      expect(staleRun.stderr).toBe("");
      const staleOutcome = JSON.parse(staleRun.stdout) as {
        readonly status: string;
        readonly reason?: { readonly code: string };
      };
      expect(staleOutcome.status).not.toBe("dry_run_ready");
      expect(staleOutcome.status).not.toBe("committed");
      expect(staleOutcome.reason?.code).toBe("STALE_FILE_FINGERPRINT");
      expectNoHostPath(staleRun.stdout, fixture.repoDir);

      const outsideFile = writePatchFile(fixture, "outside.json", {
        operations: [{ kind: "create", path: "../escaped.ts", content: "export const e = 1;\n" }],
      });
      const outsideRun = await runCliCapture(fixture.app, [
        "refactor",
        "patch",
        fixture.repoDir,
        "--patch-file",
        outsideFile,
        "--json",
      ]);
      expect(outsideRun.exitCode).toBe(1);
      const outsideOutcome = JSON.parse(outsideRun.stdout) as {
        readonly status: string;
        readonly reason?: { readonly code: string };
      };
      expect(outsideOutcome.status).not.toBe("dry_run_ready");
      expect(outsideOutcome.status).not.toBe("committed");
      expect(outsideOutcome.reason?.code).toBe("PATCH_PATH_OUTSIDE_WORKSPACE");
      expectNoHostPath(outsideRun.stdout, fixture.repoDir);

      expect(snapshotRepo(fixture.repoDir)).toBe(before);
      expect(runGit(fixture.repoDir, ["status", "--porcelain"])).toBe("");
      expect(runGit(fixture.repoDir, ["rev-parse", "HEAD"])).toBe(fixture.initialSha);
      expect(fs.existsSync(path.join(fixture.outer, "escaped.ts"))).toBe(false);
    } finally {
      await fixture.app.dispose();
    }
  }, 180_000);

  it("walks discovery -> fingerprint -> dry-run without reading source and matches CLI/MCP results", async () => {
    const fixture = createFixture();
    try {
      const before = snapshotRepo(fixture.repoDir);
      const schemaRun = await runCliCapture(fixture.app, ["schema", "patch"]);
      const exampleRun = await runCliCapture(fixture.app, ["schema", "patch", "--example"]);
      expect(schemaRun.exitCode).toBe(0);
      expect(exampleRun.exitCode).toBe(0);

      const schema = JSON.parse(schemaRun.stdout) as {
        readonly operations: { readonly items: { readonly oneOf: readonly unknown[] } };
      };
      const example = JSON.parse(exampleRun.stdout) as PatchContractExampleDocument;
      expect(schema.operations.items.oneOf.length).toBeGreaterThan(0);

      const createTemplate = example.operations.find((op) => op["kind"] === "create");
      const replaceTemplate = example.operations.find((op) => op["kind"] === "replace_full");
      expect(createTemplate).toBeDefined();
      expect(replaceTemplate).toBeDefined();

      const fingerprintRun = await runCliCapture(fixture.app, [
        "patch",
        "fingerprint",
        fixture.repoDir,
        "src/a.ts",
        "--json",
      ]);
      const fingerprintReport = JSON.parse(fingerprintRun.stdout) as { readonly fingerprint: string };
      expect(fingerprintRun.exitCode).toBe(0);

      const patchFile = writePatchFile(fixture, "walkthrough.json", {
        mode: example["mode"],
        intent: example["intent"],
        operations: [
          createTemplate,
          {
            ...replaceTemplate,
            path: "src/a.ts",
            expectedBeforeFingerprint: fingerprintReport.fingerprint,
          },
        ],
      });

      const cliRun = await runCliCapture(fixture.app, [
        "refactor",
        "patch",
        fixture.repoDir,
        "--patch-file",
        patchFile,
        "--dry-run",
        "--json",
      ]);
      expect(cliRun.exitCode, cliRun.stderr).toBe(0);
      expectNoHostPath(cliRun.stdout, fixture.repoDir);
      const cliOutcome = JSON.parse(cliRun.stdout) as {
        readonly status: string;
        readonly plan: {
          readonly operation: string;
          readonly touchedFiles: readonly string[];
          readonly blastRadiusSummary: { readonly totalChangedLines: number; readonly fileCount: number };
        };
      };
      expect(cliOutcome.status).toBe("dry_run_ready");
      expect(cliOutcome.plan.operation).toBe("verifiedPatch");
      expect([...cliOutcome.plan.touchedFiles].sort()).toEqual([
        "src/a.ts",
        String(createTemplate?.["path"]),
      ]);

      await withMcpClient(fixture.app, async (client) => {
        const raw = await client.callTool({
          name: "apply_verified_patch",
          arguments: {
            workspacePath: fixture.repoDir,
            mode: example["mode"],
            intent: example["intent"],
            operations: [
              createTemplate,
              {
                ...replaceTemplate,
                path: "src/a.ts",
                expectedBeforeFingerprint: fingerprintReport.fingerprint,
              },
            ],
            dryRun: true,
          },
        });
        expect(raw.isError).not.toBe(true);
        const text = extractText(raw);
        expectNoHostPath(text, fixture.repoDir);
        const mcpOutcome = JSON.parse(text) as typeof cliOutcome;
        expect(mcpOutcome.status).toBe(cliOutcome.status);
        expect(mcpOutcome.plan.operation).toBe(cliOutcome.plan.operation);
        expect(mcpOutcome.plan.touchedFiles).toEqual(cliOutcome.plan.touchedFiles);
        expect(mcpOutcome.plan.blastRadiusSummary).toEqual(cliOutcome.plan.blastRadiusSummary);
      });

      expect(snapshotRepo(fixture.repoDir)).toBe(before);
      expect(runGit(fixture.repoDir, ["status", "--porcelain"])).toBe("");
      expect(runGit(fixture.repoDir, ["rev-parse", "HEAD"])).toBe(fixture.initialSha);
    } finally {
      await fixture.app.dispose();
    }
  }, 180_000);

  it("pins the apply_verified_patch argument error surface without weakening the advertised schema", async () => {
    const fixture = createFixture();
    try {
      const before = snapshotRepo(fixture.repoDir);

      await withMcpClient(fixture.app, async (client) => {
        // (1) `operations` violations never reach the handler: the advertised inputSchema keeps
        // the full per-branch oneOf union, so the MCP SDK rejects them with JSON-RPC -32602
        // before `handleApplyVerifiedPatch` runs. The SDK surfaces that as an isError tool
        // result whose text is the raw protocol message (dot-separated paths, no issue code),
        // which is why structured JSON Pointer issues are documented as covering only
        // `describe_patch_contract` and the CLI `--patch-file` entry.
        const rejected = await client.callTool({
          name: "apply_verified_patch",
          arguments: {
            workspacePath: fixture.repoDir,
            operations: [{ kind: "replace_full", path: "src/a.ts" }],
            dryRun: true,
          },
        });
        expect(rejected.isError).toBe(true);
        const rejectedText = extractText(rejected);
        expect(rejectedText).toContain("MCP error -32602");
        expect(rejectedText).toContain("operations[0].expectedBeforeFingerprint");
        expect(rejectedText).not.toContain('"issues"');
        expectNoHostPath(rejectedText, fixture.repoDir);

        // (2) Arguments the wire schema accepts but the stricter internal schema rejects must
        // return an isError tool result carrying the SAME structured issue shape as
        // describe_patch_contract (pointer + code + message).
        const raw = await client.callTool({
          name: "apply_verified_patch",
          arguments: {
            workspacePath: "",
            operations: [{ kind: "create", path: "src/b.ts", content: "export const b = 2;\n" }],
            dryRun: true,
          },
        });
        expect(raw.isError).toBe(true);
        const text = extractText(raw);
        expectNoHostPath(text, fixture.repoDir);
        const payload = JSON.parse(text) as {
          readonly ok: boolean;
          readonly error: { readonly code: string; readonly message: string };
          readonly issues: readonly {
            readonly pointer: string;
            readonly code: string;
            readonly message: string;
          }[];
        };
        expect(payload.ok).toBe(false);
        expect(payload.error.code).toBe("INVALID_ARGUMENTS");
        expect(payload.error.message).toContain("/workspacePath");
        expect(payload.issues.map((issue) => issue.pointer)).toEqual(["/workspacePath"]);
        expect(payload.issues[0]?.code).toBe("VALUE_TOO_SMALL");
        expect(payload.issues[0]?.message).toContain("workspacePath");
      });

      expect(snapshotRepo(fixture.repoDir)).toBe(before);
      expect(runGit(fixture.repoDir, ["status", "--porcelain"])).toBe("");
      expect(runGit(fixture.repoDir, ["rev-parse", "HEAD"])).toBe(fixture.initialSha);
    } finally {
      await fixture.app.dispose();
    }
  }, 180_000);

  it("pins the get_patch_fingerprint three-tier MCP error surface (R1v-03: SDK -32602 vs structured INVALID_ARGUMENTS vs business INVALID_FILE_PATH)", async () => {
    const fixture = createFixture();
    try {
      await withMcpClient(fixture.app, async (client) => {
        // (1) Wire-schema violation (missing required filePath) -> MCP SDK rejects with -32602 before handler runs
        const missingArg = await client.callTool({
          name: "get_patch_fingerprint",
          arguments: { workspacePath: fixture.repoDir },
        });
        expect(missingArg.isError).toBe(true);
        const missingText = extractText(missingArg);
        expect(missingText).toContain("MCP error -32602");
        expect(missingText).toContain("filePath");
        expectNoHostPath(missingText, fixture.repoDir);

        // (2) Wire-valid string that fails strict internal schema (whitespace-only filePath) -> structured JSON Pointer issues matching apply_verified_patch
        const blankFile = await client.callTool({
          name: "get_patch_fingerprint",
          arguments: { workspacePath: fixture.repoDir, filePath: "   " },
        });
        expect(blankFile.isError).toBe(true);
        const blankText = extractText(blankFile);
        expectNoHostPath(blankText, fixture.repoDir);
        const blankPayload = JSON.parse(blankText) as {
          readonly ok: boolean;
          readonly error: { readonly code: string; readonly message: string };
          readonly issues: readonly {
            readonly pointer: string;
            readonly code: string;
            readonly message: string;
          }[];
        };
        expect(blankPayload.ok).toBe(false);
        expect(blankPayload.error.code).toBe("INVALID_ARGUMENTS");
        expect(blankPayload.error.message).toContain("/filePath");
        expect(blankPayload.issues.map((issue) => issue.pointer)).toEqual(["/filePath"]);
        expect(blankPayload.issues[0]?.code).toBe("VALUE_TOO_SMALL");

        // (3) Business validation error (workspace boundary escape) -> structured business error matching CLI INVALID_FILE_PATH
        const escapePath = await client.callTool({
          name: "get_patch_fingerprint",
          arguments: { workspacePath: fixture.repoDir, filePath: "../outside.ts" },
        });
        expect(escapePath.isError).toBe(true);
        const escapeText = extractText(escapePath);
        expectNoHostPath(escapeText, fixture.repoDir);
        const escapePayload = JSON.parse(escapeText) as {
          readonly ok: boolean;
          readonly error: { readonly code: string; readonly message: string };
        };
        expect(escapePayload.ok).toBe(false);
        expect(escapePayload.error.code).toBe("INVALID_FILE_PATH");
      });
    } finally {
      await fixture.app.dispose();
    }
  }, 60_000);
});
