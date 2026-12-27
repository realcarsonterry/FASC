import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/adapters/cli/runCli.js";
import { createMcpServerInstance } from "../../src/adapters/mcp/index.js";
import { createApplication } from "../../src/composition/createApplication.js";

const tempDirs: string[] = [];

function sha256Lf(content: string): string {
  return crypto.createHash("sha256").update(content.replace(/\r\n/g, "\n"), "utf8").digest("hex");
}

function createApplicationFixtureRepo(): {
  readonly repoDir: string;
  readonly stateDir: string;
  readonly handlerContent: string;
} {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-t08-app-e2e-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-t08-app-state-"));
  tempDirs.push(repoDir, stateDir);

  fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
  fs.mkdirSync(path.join(repoDir, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(repoDir, "tests"), { recursive: true });
  fs.mkdirSync(path.join(repoDir, ".fasc"), { recursive: true });

  fs.writeFileSync(
    path.join(repoDir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        noEmit: true,
      },
      include: ["src/**/*"],
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(repoDir, "package.json"),
    JSON.stringify({
      name: "app-service-no-public-api",
      type: "module",
      scripts: { test: "node --test tests/app.test.mjs" },
    }),
    "utf8",
  );
  // Deliberately NO src/index.ts and NO package.json#exports (pure application project)
  const handlerContent = "export function computeGreeting(): string {\n  return 'hello-v1';\n}\n";
  fs.writeFileSync(path.join(repoDir, "src/handler.ts"), handlerContent, "utf8");
  fs.writeFileSync(
    path.join(repoDir, "scripts/server.mjs"),
    `
import fs from "node:fs";
import http from "node:http";
const src = fs.readFileSync("src/handler.ts", "utf8");
const broken = src.includes("BROKEN_APP");
const server = http.createServer((req, res) => {
  const headers = {
    "content-type": "application/json",
    "x-fasc-instance-id": process.env.FASC_INSTANCE_ID ?? "",
    "x-fasc-candidate-fingerprint": process.env.FASC_CANDIDATE_FINGERPRINT ?? "",
  };
  if (req.url === "/__fasc_ready") {
    res.writeHead(200, headers);
    res.end(JSON.stringify({ instanceId: process.env.FASC_INSTANCE_ID, candidateFingerprint: process.env.FASC_CANDIDATE_FINGERPRINT }));
    return;
  }
  res.writeHead(broken ? 500 : 200, headers);
  res.end(JSON.stringify({ ok: !broken, feature: process.env.APP_FEATURE_TOKEN ?? null }));
});
server.listen(Number(process.env.PORT), "127.0.0.1");
`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(repoDir, "tests/app.test.mjs"),
    `
const base = process.env.BASE;
if (!base) {
  const fs = await import("node:fs");
  const src = fs.readFileSync("src/handler.ts", "utf8");
  if (src.includes("BROKEN_APP")) process.exit(1);
  process.exit(0);
}
const res = await fetch(base + "/app");
const body = await res.json();
if (!res.ok || body.ok !== true) process.exit(1);
console.log("APP_TOKEN=" + (process.env.APP_FEATURE_TOKEN ?? ""));
`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(repoDir, ".fasc/service-profiles.json"),
    JSON.stringify({
      profiles: {
        app: {
          start: { command: process.execPath, args: ["scripts/server.mjs"] },
          readyProbe: { path: "/__fasc_ready", timeoutMs: 8_000, pollIntervalMs: 30 },
        },
      },
    }),
    "utf8",
  );

  execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init app"], { cwd: repoDir, stdio: "ignore" });
  return { repoDir, stateDir, handlerContent };
}

async function runCliJson(app: ReturnType<typeof createApplication>, argv: string[]) {
  let stdout = "";
  let stderr = "";
  const exitCode = await runCli(["node", "fasc", ...argv], app, {
    writeStdout: (chunk) => {
      stdout += chunk;
    },
    writeStderr: (chunk) => {
      stderr += chunk;
    },
  });
  return { exitCode, stdout, stderr, json: stdout.trim().length > 0 ? JSON.parse(stdout) : null };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Task 08 E2E (29.5): application-mode alternative verification via real CLI and MCP", () => {
  it("verifies CLI standalone verify, preflight blocks, passing commit (public_api stays skipped), and failing rollback", async () => {
    const fx = createApplicationFixtureRepo();
    const secretVal = "CLI_APP_SECRET_VAL_7731";
    process.env["APP_FEATURE_TOKEN"] = secretVal;
    const app = createApplication({ storageMode: "file", stateRoot: fx.stateDir, lockCoordinationRoot: fx.stateDir });

    const validPatchPath = path.join(fx.stateDir, "valid-patch.json");
    fs.writeFileSync(
      validPatchPath,
      JSON.stringify([
        {
          kind: "replace_full",
          path: "src/handler.ts",
          expectedBeforeFingerprint: sha256Lf(fx.handlerContent),
          content: "export function computeGreeting(): string {\n  return 'hello-v2';\n}\n",
        },
      ]),
      "utf8",
    );

    try {
      // 1. Standalone verify: public_api remains skipped (PUBLIC_API_APPLICATION_MODE)
      const verifyRes = await runCliJson(app, [
        "verify",
        fx.repoDir,
        "--public-api-mode",
        "application",
        "--allow-exec",
        "--json",
      ]);
      expect(verifyRes.exitCode).toBe(0);
      const verifyPublicApi = verifyRes.json.verification.gates.find((g: { gateId: string }) => g.gateId === "public_api");
      expect(verifyPublicApi.status).toBe("skipped");
      expect(verifyPublicApi.reasonCode).toBe("PUBLIC_API_APPLICATION_MODE");

      // 2. Write transaction WITHOUT --alternative-verification -> blocked at preflight
      const noAltRes = await runCliJson(app, [
        "refactor",
        "patch",
        fx.repoDir,
        "--patch-file",
        validPatchPath,
        "--public-api-mode",
        "application",
        "--allow-exec",
        "--json",
      ]);
      expect(noAltRes.exitCode).toBe(1);
      expect(noAltRes.json.status).toBe("blocked");
      expect(noAltRes.json.reason.code).toBe("PUBLIC_API_APPLICATION_MODE");

      // 3. Write transaction WITH --alternative-verification project_tests WITHOUT --allow-exec -> blocked (0 spawn)
      const unauthRes = await runCliJson(app, [
        "refactor",
        "patch",
        fx.repoDir,
        "--patch-file",
        validPatchPath,
        "--public-api-mode",
        "application",
        "--alternative-verification",
        "project_tests",
        "--json",
      ]);
      expect(unauthRes.exitCode).toBe(1);
      expect(unauthRes.json.status).toBe("blocked");
      expect(unauthRes.json.reason.code).toBe("EXECUTION_AUTHORIZATION_REQUIRED");

      // 4. Write transaction WITH external-service (unverified) -> blocked, never merged
      const extRes = await runCliJson(app, [
        "refactor",
        "patch",
        fx.repoDir,
        "--patch-file",
        validPatchPath,
        "--public-api-mode",
        "application",
        "--alternative-verification",
        "project_tests",
        "--allow-exec",
        "--test-target",
        "external-service",
        "--json",
      ]);
      expect(extRes.exitCode).toBe(1);
      expect(extRes.json.status).toBe("blocked");
      expect(extRes.json.reason.code).toBe("TEST_TARGET_UNVERIFIED");

      // 5. Write transaction WITH authorized managed-service alternative verification -> COMMITTED while public_api stays skipped!
      const commitRes = await runCliJson(app, [
        "refactor",
        "patch",
        fx.repoDir,
        "--patch-file",
        validPatchPath,
        "--public-api-mode",
        "application",
        "--alternative-verification",
        "project_tests",
        "--allow-exec",
        "--allow-managed-service",
        "--test-target",
        "managed-service",
        "--service-profile-id",
        "app",
        "--pass-env",
        "APP_FEATURE_TOKEN",
        "--json",
      ]);
      expect(commitRes.exitCode).toBe(0);
      expect(commitRes.json.status).toBe("committed");
      const pubGate = commitRes.json.gateReport.gates.find((g: { gateId: string }) => g.gateId === "public_api");
      expect(pubGate.status).toBe("skipped");
      expect(pubGate.reasonCode).toBe("PUBLIC_API_APPLICATION_MODE");
      const testGate = commitRes.json.gateReport.gates.find((g: { gateId: string }) => g.gateId === "project_tests");
      expect(testGate.status).toBe("passed");
      expect(testGate.details.executionEvidence.executedTests).toBeGreaterThan(0);
      expect(testGate.details.provenance.targetBinding).toBe("verified");
      expect(commitRes.stdout).not.toContain(secretVal);

      // 6. Failing candidate test under application mode -> ROLLED BACK (never merged)
      const brokenPatchPath = path.join(fx.stateDir, "broken-patch.json");
      const v2Content = "export function computeGreeting(): string {\n  return 'hello-v2';\n}\n";
      fs.writeFileSync(
        brokenPatchPath,
        JSON.stringify([
          {
            kind: "replace_full",
            path: "src/handler.ts",
            expectedBeforeFingerprint: sha256Lf(v2Content),
            content: "export function computeGreeting(): string {\n  return 'BROKEN_APP';\n}\n",
          },
        ]),
        "utf8",
      );
      const failRes = await runCliJson(app, [
        "refactor",
        "patch",
        fx.repoDir,
        "--patch-file",
        brokenPatchPath,
        "--public-api-mode",
        "application",
        "--alternative-verification",
        "project_tests",
        "--allow-exec",
        "--allow-managed-service",
        "--test-target",
        "managed-service",
        "--service-profile-id",
        "app",
        "--json",
      ]);
      expect(failRes.exitCode).toBe(1);
      expect(failRes.json.status).toBe("rolled_back");
      expect(fs.readFileSync(path.join(fx.repoDir, "src/handler.ts"), "utf8")).toContain("hello-v2");
    } finally {
      delete process.env["APP_FEATURE_TOKEN"];
      await app.dispose();
    }
  }, 60_000);

  it("verifies MCP apply_verified_patch with application-mode alternative verification (committed vs blocked/rolled_back)", async () => {
    const fx = createApplicationFixtureRepo();
    const secretVal = "MCP_APP_SECRET_VAL_4429";
    process.env["APP_FEATURE_TOKEN"] = secretVal;

    const app = createApplication({ storageMode: "file", stateRoot: fx.stateDir, lockCoordinationRoot: fx.stateDir });
    const mcp = createMcpServerInstance(app);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t08-mcp-test", version: "1.0.0" });
    await Promise.all([mcp.connect(serverTransport), client.connect(clientTransport)]);

    const callPatch = async (args: Record<string, unknown>) => {
      const res = await client.callTool({ name: "apply_verified_patch", arguments: args });
      const textContent = (res.content as { type: string; text?: string }[])[0]?.text ?? "{}";
      return { isError: Boolean(res.isError), payload: JSON.parse(textContent), rawText: textContent };
    };

    try {
      // MCP tool count stays 16
      const tools = await client.listTools();
      expect(tools.tools).toHaveLength(16);

      // 1. Missing alternativeVerification -> blocked
      const blockedRes = await callPatch({
        workspacePath: fx.repoDir,
        publicApiMode: "application",
        allowProjectTestExecution: true,
        operations: [
          {
            kind: "replace_full",
            path: "src/handler.ts",
            expectedBeforeFingerprint: sha256Lf(fx.handlerContent),
            content: "export function computeGreeting(): string {\n  return 'hello-mcp';\n}\n",
          },
        ],
      });
      expect(blockedRes.isError).toBe(true);
      expect(blockedRes.payload.status).toBe("blocked");
      expect(blockedRes.payload.reason.code).toBe("PUBLIC_API_APPLICATION_MODE");

      // 2. Unverified external-service -> blocked
      const unverifiedRes = await callPatch({
        workspacePath: fx.repoDir,
        publicApiMode: "application",
        alternativeVerification: "project_tests",
        allowProjectTestExecution: true,
        testTarget: { kind: "external-service" },
        operations: [
          {
            kind: "replace_full",
            path: "src/handler.ts",
            expectedBeforeFingerprint: sha256Lf(fx.handlerContent),
            content: "export function computeGreeting(): string {\n  return 'hello-mcp';\n}\n",
          },
        ],
      });
      expect(unverifiedRes.isError).toBe(true);
      expect(unverifiedRes.payload.status).toBe("blocked");
      expect(unverifiedRes.payload.reason.code).toBe("TEST_TARGET_UNVERIFIED");

      // 3. Verified managed-service + alternativeVerification -> committed while public_api stays skipped!
      const committedRes = await callPatch({
        workspacePath: fx.repoDir,
        publicApiMode: "application",
        alternativeVerification: "project_tests",
        allowProjectTestExecution: true,
        allowManagedServiceExecution: true,
        testTarget: { kind: "managed-service", profileId: "app" },
        passEnv: ["APP_FEATURE_TOKEN"],
        operations: [
          {
            kind: "replace_full",
            path: "src/handler.ts",
            expectedBeforeFingerprint: sha256Lf(fx.handlerContent),
            content: "export function computeGreeting(): string {\n  return 'hello-mcp';\n}\n",
          },
        ],
      });
      expect(committedRes.isError).toBe(false);
      expect(committedRes.payload.status).toBe("committed");
      const pubGate = committedRes.payload.gateReport.gates.find((g: { gateId: string }) => g.gateId === "public_api");
      expect(pubGate.status).toBe("skipped");
      expect(pubGate.reasonCode).toBe("PUBLIC_API_APPLICATION_MODE");
      expect(committedRes.payload.gateReport.provenance.targetBinding).toBe("verified");
      expect(committedRes.rawText).not.toContain(secretVal);

      // 4. Failing candidate test via MCP -> rolled_back, main branch intact
      const v2 = "export function computeGreeting(): string {\n  return 'hello-mcp';\n}\n";
      const rolledBackRes = await callPatch({
        workspacePath: fx.repoDir,
        publicApiMode: "application",
        alternativeVerification: "project_tests",
        allowProjectTestExecution: true,
        allowManagedServiceExecution: true,
        testTarget: { kind: "managed-service", profileId: "app" },
        operations: [
          {
            kind: "replace_full",
            path: "src/handler.ts",
            expectedBeforeFingerprint: sha256Lf(v2),
            content: "export function computeGreeting(): string {\n  return 'BROKEN_APP';\n}\n",
          },
        ],
      });
      expect(rolledBackRes.isError).toBe(true);
      expect(rolledBackRes.payload.status).toBe("rolled_back");
      expect(fs.readFileSync(path.join(fx.repoDir, "src/handler.ts"), "utf8")).toContain("hello-mcp");
    } finally {
      delete process.env["APP_FEATURE_TOKEN"];
      await client.close();
      await mcp.shutdown();
      await app.dispose();
    }
  }, 60_000);
});
