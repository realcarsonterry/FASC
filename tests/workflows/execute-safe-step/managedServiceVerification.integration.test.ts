import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApplication } from "../../../src/composition/createApplication.js";
import type {
  ExecutionAuthorization,
  ManagedServiceProfile,
} from "../../../src/modules/verification/public.js";
import { executeSafeRefactorStep } from "../../../src/workflows/execute-safe-step/index.js";
import { createWorkflowPorts } from "../../../src/composition/createWorkflowPorts.js";
import { buildManagedLanguageRegistry } from "../../../src/composition/createLanguageAdapters.js";
import { createSandboxManager } from "../../../src/modules/sandbox/public.js";
import { createInMemoryEvidenceStore } from "../../../src/workflows/evidence/index.js";
import { ok } from "../../../src/shared/result.js";

const tempDirs: string[] = [];
const openServers: http.Server[] = [];

function sha256Lf(content: string): string {
  return crypto.createHash("sha256").update(content.replace(/\r\n/g, "\n"), "utf8").digest("hex");
}

async function startOldMainRepoService(): Promise<{ readonly server: http.Server; readonly port: number }> {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, source: "old-main-service" }));
  });
  openServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : 0;
  return { server, port };
}

function isPortListening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port }, () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => {
      socket.destroy();
      resolve(false);
    });
  });
}

function createServiceFixtureRepo(options: {
  readonly oldServicePort: number;
  readonly testScriptCode: string;
  readonly serverScriptCode: string;
  readonly buildScriptCode?: string;
}): { readonly repoDir: string; readonly stateDir: string; readonly indexContent: string } {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-t08-svc-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-t08-state-"));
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
      name: "managed-service-fixture",
      type: "module",
      scripts: { test: "node tests/smoke.mjs" },
    }),
    "utf8",
  );
  const indexContent = "export function serviceStatus(): number {\n  return 200;\n}\n";
  fs.writeFileSync(path.join(repoDir, "src/index.ts"), indexContent, "utf8");
  fs.writeFileSync(path.join(repoDir, "scripts/server.mjs"), options.serverScriptCode, "utf8");
  if (options.buildScriptCode !== undefined) {
    fs.writeFileSync(path.join(repoDir, "scripts/build.mjs"), options.buildScriptCode, "utf8");
  }
  fs.writeFileSync(
    path.join(repoDir, "tests/smoke.mjs"),
    options.testScriptCode.replaceAll("__OLD_PORT__", String(options.oldServicePort)),
    "utf8",
  );

  const profile: Record<string, unknown> = {
    start: { command: process.execPath, args: ["scripts/server.mjs"] },
    readyProbe: { path: "/__fasc_ready", timeoutMs: 8_000, pollIntervalMs: 30 },
    buildOutputDirs: ["dist"],
  };
  if (options.buildScriptCode !== undefined) {
    profile["build"] = { command: process.execPath, args: ["scripts/build.mjs"] };
  }
  fs.writeFileSync(
    path.join(repoDir, ".fasc/service-profiles.json"),
    JSON.stringify({ profiles: { api: profile } }, null, 2),
    "utf8",
  );

  execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: repoDir, stdio: "ignore" });
  return { repoDir, stateDir, indexContent };
}

const STANDARD_BUILD_SCRIPT = `
import fs from "node:fs";
import path from "node:path";
const src = fs.readFileSync("src/index.ts", "utf8");
const match = src.match(/return\\s+(\\d+)/);
const status = match ? Number(match[1]) : 200;
const hasExtra = fs.existsSync("src/untrackedFeature.ts");
fs.mkdirSync("dist", { recursive: true });
fs.writeFileSync(path.join("dist", "config.json"), JSON.stringify({ status, hasExtra, token: process.env.MY_APP_SECRET ?? null }));
`;

const STANDARD_SERVER_SCRIPT = `
import fs from "node:fs";
import http from "node:http";
const port = Number(process.env.PORT);
const cfg = fs.existsSync("dist/config.json")
  ? JSON.parse(fs.readFileSync("dist/config.json", "utf8"))
  : { status: fs.readFileSync("src/index.ts", "utf8").includes("return 500") ? 500 : 200, hasExtra: fs.existsSync("src/untrackedFeature.ts"), token: process.env.MY_APP_SECRET ?? null };
const server = http.createServer((req, res) => {
  const headers = {
    "content-type": "application/json",
    "x-fasc-instance-id": process.env.FASC_INSTANCE_ID ?? "",
    "x-fasc-candidate-fingerprint": process.env.FASC_CANDIDATE_FINGERPRINT ?? "",
  };
  if (req.url === "/__fasc_ready") {
    res.writeHead(200, headers);
    res.end(JSON.stringify({ ok: true, instanceId: process.env.FASC_INSTANCE_ID, candidateFingerprint: process.env.FASC_CANDIDATE_FINGERPRINT }));
    return;
  }
  res.writeHead(cfg.status, headers);
  res.end(JSON.stringify(cfg));
});
server.listen(port, "127.0.0.1");
`;

const STANDARD_SMOKE_TEST = `
const base = process.env.BASE || "http://127.0.0.1:__OLD_PORT__";
const res = await fetch(base + "/status");
const body = await res.json();
console.log("TEST_TOKEN=" + (process.env.MY_APP_SECRET ?? ""));
if (!res.ok) {
  console.error("CANDIDATE_FAILED:" + res.status);
  process.exit(1);
}
`;

function fullManagedAuth(passEnvKeys?: readonly string[]): ExecutionAuthorization {
  return {
    granted: true,
    scope: "project_test_execution",
    additionalScopes: ["candidate_build_execution", "managed_service_execution"],
    grantedBy: "vitest",
    ...(passEnvKeys !== undefined && passEnvKeys.length > 0
      ? {
          allowedEnvKeys: passEnvKeys,
          allowedEnvTargets: ["project_tests", "candidate_build", "managed_service"],
        }
      : {}),
  };
}

afterEach(async () => {
  while (openServers.length > 0) {
    const srv = openServers.pop();
    if (srv !== undefined) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Task 08 integration: managed candidate service proof & counterexample matrix (D-05)", () => {
  it("1a & 1b: rolls back when old main service returns 200 OK but candidate fails OR test ignores BASE", async () => {
    const oldSvc = await startOldMainRepoService();

    // 1a: Candidate service fails with 500 while old main service stays 200 OK
    const fxA = createServiceFixtureRepo({
      oldServicePort: oldSvc.port,
      buildScriptCode: STANDARD_BUILD_SCRIPT,
      serverScriptCode: STANDARD_SERVER_SCRIPT,
      testScriptCode: STANDARD_SMOKE_TEST,
    });
    const appA = createApplication({ storageMode: "file", stateRoot: fxA.stateDir, lockCoordinationRoot: fxA.stateDir });
    try {
      const outcome = await appA.executeSafeRefactorStep({
        targetPath: fxA.repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: "src/index.ts",
              expectedBeforeFingerprint: sha256Lf(fxA.indexContent),
              content: "export function serviceStatus(): number {\n  return 500;\n}\n",
            },
          ],
        },
        testTarget: { kind: "managed-service", profileId: "api" },
        executionAuthorization: fullManagedAuth(),
      });
      expect(outcome.status).toBe("rolled_back");
      if (outcome.status === "rolled_back") {
        const testGate = outcome.gateReport?.gates.find((g) => g.gateId === "project_tests");
        expect(testGate?.status).toBe("failed");
        expect(testGate?.reasonCode).toBe("TEST_EXIT_NON_ZERO");
        if (testGate?.details.kind === "project_tests") {
          expect(testGate.details.provenance?.targetBinding).toBe("verified");
        }
      }
      expect(fs.readFileSync(path.join(fxA.repoDir, "src/index.ts"), "utf8")).toContain("return 200");
    } finally {
      await appA.dispose();
    }

    // 1b: Test secretly ignores BASE and hits old main service (exiting 0) -> witness proxy catches 0 hits!
    const fxB = createServiceFixtureRepo({
      oldServicePort: oldSvc.port,
      serverScriptCode: STANDARD_SERVER_SCRIPT,
      testScriptCode: `const res = await fetch("http://127.0.0.1:__OLD_PORT__/status"); if (!res.ok) process.exit(1);`,
    });
    const appB = createApplication({ storageMode: "file", stateRoot: fxB.stateDir, lockCoordinationRoot: fxB.stateDir });
    try {
      const outcome = await appB.executeSafeRefactorStep({
        targetPath: fxB.repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: "src/index.ts",
              expectedBeforeFingerprint: sha256Lf(fxB.indexContent),
              content: "export function serviceStatus(): number {\n  return 500;\n}\n",
            },
          ],
        },
        testTarget: { kind: "managed-service", profileId: "api" },
        executionAuthorization: fullManagedAuth(),
      });
      expect(outcome.status).toBe("rolled_back");
      if (outcome.status === "rolled_back") {
        expect(outcome.reason.code).toBe("TEST_TARGET_UNVERIFIED");
        const testGate = outcome.gateReport?.gates.find((g) => g.gateId === "project_tests");
        expect(testGate?.reasonCode).toBe("TEST_TARGET_UNVERIFIED");
        if (testGate?.details.kind === "project_tests") {
          expect(testGate.details.provenance?.targetBinding).toBe("unverified");
        }
      }
    } finally {
      await appB.dispose();
    }
  }, 45_000);

  it("2, 3, 4, 5: blocks wrong BASE pass-env, fake HTTP 200 readiness, external-service, and occupied port", async () => {
    const oldSvc = await startOldMainRepoService();

    // 2: Wrong BASE via passEnv (including lowercase 'base' on Windows)
    const fxWrongBase = createServiceFixtureRepo({
      oldServicePort: oldSvc.port,
      serverScriptCode: STANDARD_SERVER_SCRIPT,
      testScriptCode: STANDARD_SMOKE_TEST,
    });
    const appWrongBase = createApplication({ storageMode: "file", stateRoot: fxWrongBase.stateDir, lockCoordinationRoot: fxWrongBase.stateDir });
    try {
      const wrongBaseKey = process.platform === "win32" ? "base" : "BASE";
      const outcome = await appWrongBase.executeSafeRefactorStep({
        targetPath: fxWrongBase.repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: "src/index.ts",
              expectedBeforeFingerprint: sha256Lf(fxWrongBase.indexContent),
              content: "export function serviceStatus(): number {\n  return 200; // touch\n}\n",
            },
          ],
        },
        passEnv: [wrongBaseKey],
        testTarget: { kind: "managed-service", profileId: "api" },
        executionAuthorization: fullManagedAuth([wrongBaseKey]),
      });
      expect(outcome.status).toBe("rolled_back");
      if (outcome.status === "rolled_back") {
        expect(outcome.reason.code).toBe("TEST_TARGET_UNVERIFIED");
      }
    } finally {
      await appWrongBase.dispose();
    }

    // 3: Fake readiness (returns HTTP 200 on /__fasc_ready WITHOUT matching instanceId/candidateFingerprint)
    const fxFakeReady = createServiceFixtureRepo({
      oldServicePort: oldSvc.port,
      serverScriptCode: `
        import http from "node:http";
        http.createServer((_req, res) => { res.writeHead(200); res.end("ok"); }).listen(Number(process.env.PORT), "127.0.0.1");
      `,
      testScriptCode: STANDARD_SMOKE_TEST,
    });
    const appFakeReady = createApplication({ storageMode: "file", stateRoot: fxFakeReady.stateDir, lockCoordinationRoot: fxFakeReady.stateDir });
    try {
      const outcome = await appFakeReady.executeSafeRefactorStep({
        targetPath: fxFakeReady.repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: "src/index.ts",
              expectedBeforeFingerprint: sha256Lf(fxFakeReady.indexContent),
              content: "export function serviceStatus(): number {\n  return 200; // fake ready\n}\n",
            },
          ],
        },
        testTarget: { kind: "managed-service", profileId: "api" },
        executionAuthorization: fullManagedAuth(),
      });
      expect(outcome.status).toBe("rolled_back");
      if (outcome.status === "rolled_back") {
        expect(outcome.reason.code).toBe("TEST_TARGET_UNVERIFIED");
      }
    } finally {
      await appFakeReady.dispose();
    }

    // 4: External service without verifiable proof -> TEST_TARGET_UNVERIFIED (0 spawn)
    const fxExt = createServiceFixtureRepo({
      oldServicePort: oldSvc.port,
      serverScriptCode: STANDARD_SERVER_SCRIPT,
      testScriptCode: `throw new Error("MUST_NOT_SPAWN");`,
    });
    const appExt = createApplication({ storageMode: "file", stateRoot: fxExt.stateDir, lockCoordinationRoot: fxExt.stateDir });
    try {
      const outcome = await appExt.executeSafeRefactorStep({
        targetPath: fxExt.repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: "src/index.ts",
              expectedBeforeFingerprint: sha256Lf(fxExt.indexContent),
              content: "export function serviceStatus(): number {\n  return 200; // ext\n}\n",
            },
          ],
        },
        testTarget: { kind: "external-service", proofRef: `http://127.0.0.1:${String(oldSvc.port)}` },
        executionAuthorization: fullManagedAuth(),
      });
      expect(outcome.status).toBe("rolled_back");
      if (outcome.status === "rolled_back") {
        expect(outcome.reason.code).toBe("TEST_TARGET_UNVERIFIED");
      }
    } finally {
      await appExt.dispose();
    }

    // 5: Port occupied -> profile.port bound to oldSvc.port MUST fail closed (never connect to oldSvc)
    const occupiedProfile: ManagedServiceProfile = {
      profileId: "occupied",
      start: { command: process.execPath, args: ["scripts/server.mjs"] },
      readyProbe: { path: "/__fasc_ready", timeoutMs: 4_000 },
      port: oldSvc.port,
    };
    const appPort = createApplication({ storageMode: "file", stateRoot: fxExt.stateDir, lockCoordinationRoot: fxExt.stateDir });
    try {
      const outcome = await appPort.executeSafeRefactorStep({
        targetPath: fxExt.repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: "src/index.ts",
              expectedBeforeFingerprint: sha256Lf(fxExt.indexContent),
              content: "export function serviceStatus(): number {\n  return 200; // port\n}\n",
            },
          ],
        },
        testTarget: { kind: "managed-service", profileId: "occupied" },
        serviceProfile: occupiedProfile,
        executionAuthorization: fullManagedAuth(),
      });
      expect(outcome.status).toBe("rolled_back");
      if (outcome.status === "rolled_back") {
        expect(outcome.reason.code).toBe("TEST_TARGET_UNVERIFIED");
        expect(outcome.reason.message).toContain("already in use");
      }
    } finally {
      await appPort.dispose();
    }
  }, 60_000);

  it("6 & 7: detects CANDIDATE_DRIFT when test mutates source file, and cleans up service & worktree on AbortSignal", async () => {
    const oldSvc = await startOldMainRepoService();

    // 6: Test mutates protected candidate source file during execution -> CANDIDATE_DRIFT
    const fxDrift = createServiceFixtureRepo({
      oldServicePort: oldSvc.port,
      serverScriptCode: STANDARD_SERVER_SCRIPT,
      testScriptCode: `
        import fs from "node:fs";
        const res = await fetch(process.env.BASE + "/status");
        if (!res.ok) process.exit(1);
        fs.appendFileSync("src/index.ts", "// mutated by test\\n");
      `,
    });
    const appDrift = createApplication({ storageMode: "file", stateRoot: fxDrift.stateDir, lockCoordinationRoot: fxDrift.stateDir });
    try {
      const outcome = await appDrift.executeSafeRefactorStep({
        targetPath: fxDrift.repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: "src/index.ts",
              expectedBeforeFingerprint: sha256Lf(fxDrift.indexContent),
              content: "export function serviceStatus(): number {\n  return 200; // drift test\n}\n",
            },
          ],
        },
        testTarget: { kind: "managed-service", profileId: "api" },
        executionAuthorization: fullManagedAuth(),
      });
      expect(outcome.status).toBe("rolled_back");
      if (outcome.status === "rolled_back") {
        expect(outcome.reason.code).toBe("CANDIDATE_DRIFT");
        const testGate = outcome.gateReport?.gates.find((g) => g.gateId === "project_tests");
        expect(testGate?.reasonCode).toBe("CANDIDATE_DRIFT");
      }
    } finally {
      await appDrift.dispose();
    }

    // 7: AbortSignal cancellation stops managed service and reclaims worktree
    const portFile = path.join(os.tmpdir(), `fasc-t08-cancel-port-${String(Date.now())}.txt`);
    const testStartedFlag = path.join(os.tmpdir(), `fasc-t08-cancel-started-${String(Date.now())}.txt`);
    const fxCancel = createServiceFixtureRepo({
      oldServicePort: oldSvc.port,
      serverScriptCode: `
        ${STANDARD_SERVER_SCRIPT}
        fs.writeFileSync(${JSON.stringify(portFile)}, String(port));
      `,
      testScriptCode: `
        import fs from "node:fs";
        await fetch(process.env.BASE + "/status");
        fs.writeFileSync(${JSON.stringify(testStartedFlag)}, "RUNNING");
        await new Promise((resolve) => setTimeout(resolve, 15000));
      `,
    });
    const appCancel = createApplication({ storageMode: "file", stateRoot: fxCancel.stateDir, lockCoordinationRoot: fxCancel.stateDir });
    const controller = new AbortController();
    const abortPoll = setInterval(() => {
      if (fs.existsSync(testStartedFlag)) {
        clearInterval(abortPoll);
        controller.abort();
      }
    }, 50);
    abortPoll.unref();
    try {
      const outcome = await appCancel.executeSafeRefactorStep({
        targetPath: fxCancel.repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: "src/index.ts",
              expectedBeforeFingerprint: sha256Lf(fxCancel.indexContent),
              content: "export function serviceStatus(): number {\n  return 200; // cancel\n}\n",
            },
          ],
        },
        testTarget: { kind: "managed-service", profileId: "api" },
        executionAuthorization: fullManagedAuth(),
        signal: controller.signal,
      });
      expect(outcome.status).toBe("rolled_back");
      expect(fs.existsSync(portFile)).toBe(true);
      const startedPort = Number(fs.readFileSync(portFile, "utf8").trim());
      expect(await isPortListening(startedPort)).toBe(false);
      const status = await appCancel.sandboxStatus({ workspacePath: fxCancel.repoDir });
      expect(status.ok).toBe(true);
      if (status.ok) {
        expect(status.value.inventory.managedWorktrees).toHaveLength(0);
        expect(status.value.inventory.managedBranches).toHaveLength(0);
      }
    } finally {
      clearInterval(abortPoll);
      if (fs.existsSync(portFile)) fs.unlinkSync(portFile);
      if (fs.existsSync(testStartedFlag)) fs.unlinkSync(testStartedFlag);
      await appCancel.dispose();
    }
  }, 45_000);

  it("8: asserts 0 spawn when build, managed-service, or project test authorization is missing", async () => {
    const oldSvc = await startOldMainRepoService();
    const sentinelFile = path.join(os.tmpdir(), `fasc-t08-0spawn-${String(Date.now())}.txt`);
    const fx = createServiceFixtureRepo({
      oldServicePort: oldSvc.port,
      buildScriptCode: `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(sentinelFile)}, "BUILD_RAN");`,
      serverScriptCode: `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(sentinelFile)}, "SERVER_RAN");`,
      testScriptCode: `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(sentinelFile)}, "TEST_RAN");`,
    });
    const app = createApplication({ storageMode: "file", stateRoot: fx.stateDir, lockCoordinationRoot: fx.stateDir });
    try {
      // Missing build & managed-service auth (even though project_test_execution IS granted!)
      const testOnlyRes = await app.executeSafeRefactorStep({
        targetPath: fx.repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: "src/index.ts",
              expectedBeforeFingerprint: sha256Lf(fx.indexContent),
              content: "export function serviceStatus(): number {\n  return 200; // auth1\n}\n",
            },
          ],
        },
        testTarget: { kind: "managed-service", profileId: "api" },
        executionAuthorization: {
          granted: true,
          scope: "project_test_execution",
          grantedBy: "vitest",
        },
      });
      expect(testOnlyRes.status).toBe("rolled_back");
      expect(fs.existsSync(sentinelFile)).toBe(false);

      // Missing managed-service auth (build + test granted, managed_service NOT granted)
      const noServiceRes = await app.executeSafeRefactorStep({
        targetPath: fx.repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: "src/index.ts",
              expectedBeforeFingerprint: sha256Lf(fx.indexContent),
              content: "export function serviceStatus(): number {\n  return 200; // auth2\n}\n",
            },
          ],
        },
        testTarget: { kind: "managed-service", profileId: "api" },
        executionAuthorization: {
          granted: true,
          scope: "project_test_execution",
          additionalScopes: ["candidate_build_execution"],
          grantedBy: "vitest",
        },
      });
      expect(noServiceRes.status).toBe("rolled_back");
      expect(fs.existsSync(sentinelFile)).toBe(false);
    } finally {
      if (fs.existsSync(sentinelFile)) fs.unlinkSync(sentinelFile);
      await app.dispose();
    }
  }, 45_000);

  it("9 & 10: builds candidate with untracked file, passes allowlisted env without leaking values, commits cleanly, and isolates stop() cleanup errors", async () => {
    const oldSvc = await startOldMainRepoService();
    const secretVal = "TOP_SECRET_PASS_ENV_TOKEN_847291";
    process.env["MY_APP_SECRET"] = secretVal;

    const fx = createServiceFixtureRepo({
      oldServicePort: oldSvc.port,
      buildScriptCode: STANDARD_BUILD_SCRIPT,
      serverScriptCode: STANDARD_SERVER_SCRIPT,
      testScriptCode: `
        const res = await fetch(process.env.BASE + "/status");
        const body = await res.json();
        console.log("ECHO_SECRET=" + process.env.MY_APP_SECRET);
        if (!res.ok || body.hasExtra !== true || body.token !== process.env.MY_APP_SECRET) {
          console.error("MISMATCH:" + JSON.stringify(body));
          process.exit(1);
        }
      `,
    });
    const app = createApplication({ storageMode: "file", stateRoot: fx.stateDir, lockCoordinationRoot: fx.stateDir });
    try {
      const outcome = await app.executeSafeRefactorStep({
        targetPath: fx.repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "create",
              path: "src/untrackedFeature.ts",
              content: "export const featureFlag = true;\n",
            },
          ],
        },
        passEnv: ["MY_APP_SECRET"],
        testTarget: { kind: "managed-service", profileId: "api" },
        executionAuthorization: fullManagedAuth(["MY_APP_SECRET"]),
      });
      expect(outcome.status).toBe("committed");
      if (outcome.status === "committed") {
        expect(outcome.gateReport.provenance?.targetBinding).toBe("verified");
        const serializedOutcome = JSON.stringify(outcome);
        expect(serializedOutcome).not.toContain(secretVal);
        expect(serializedOutcome).toContain("MY_APP_SECRET");

        const evidence = await app.getEvidence({ evidenceId: outcome.evidenceId });
        expect(evidence.ok).toBe(true);
        if (evidence.ok) {
          const serializedEvidence = JSON.stringify(evidence.value);
          expect(serializedEvidence).not.toContain(secretVal);
          expect(serializedEvidence).toContain("MY_APP_SECRET");
          expect(evidence.value.gateReport?.provenance?.targetBinding).toBe("verified");
        }
      }

      // Also verify lease.stop() exception is recorded in cleanupDiagnostics without masking primary commit
      const registry = buildManagedLanguageRegistry();
      const sandboxManager = createSandboxManager();
      const evidenceStore = createInMemoryEvidenceStore();
      const wired = createWorkflowPorts({
        registry: registry.registry,
        sandboxManager,
        evidenceStore,
      });
      const stopSpy = vi.fn().mockRejectedValue(new Error("simulated service stop failure"));
      const origStart = wired.safeRefactorPorts.startCandidateService!;
      const wrappedPorts = {
        ...wired.safeRefactorPorts,
        startCandidateService: async (plan: Parameters<typeof origStart>[0], signal?: AbortSignal) => {
          const started = await origStart(plan, signal);
          if (!started.ok) return started;
          return ok({
            ...started.value,
            stop: async () => {
              await started.value.stop();
              await stopSpy();
            },
          });
        },
      };
      const outcomeWithStopErr = await executeSafeRefactorStep(wrappedPorts, {
        targetPath: fx.repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: "src/index.ts",
              expectedBeforeFingerprint: sha256Lf(fx.indexContent),
              content: "export function serviceStatus(): number {\n  return 200; // stop err test\n}\n",
            },
          ],
        },
        passEnv: ["MY_APP_SECRET"],
        testTarget: { kind: "managed-service", profileId: "api" },
        executionAuthorization: fullManagedAuth(["MY_APP_SECRET"]),
      });
      await registry.dispose();
      expect(outcomeWithStopErr.status).toBe("committed");
      expect(
        outcomeWithStopErr.cleanupDiagnostics.some(
          (d) => d.stage === "candidate_service_stop" && d.message.includes("simulated service stop failure"),
        ),
      ).toBe(true);
    } finally {
      delete process.env["MY_APP_SECRET"];
      await app.dispose();
    }
  }, 60_000);

  it("R3-01: rolls back with TEST_TARGET_UNVERIFIED when candidate exits right after ready and test gets 502 but exits 0", async () => {
    const oldSvc = await startOldMainRepoService();
    const fx = createServiceFixtureRepo({
      oldServicePort: oldSvc.port,
      serverScriptCode: `
        import http from "node:http";
        const port = Number(process.env.PORT);
        const server = http.createServer((req, res) => {
          const headers = {
            "content-type": "application/json",
            "x-fasc-instance-id": process.env.FASC_INSTANCE_ID ?? "",
            "x-fasc-candidate-fingerprint": process.env.FASC_CANDIDATE_FINGERPRINT ?? "",
          };
          if (req.url === "/__fasc_ready") {
            res.writeHead(200, headers);
            res.end(JSON.stringify({ ok: true, instanceId: process.env.FASC_INSTANCE_ID, candidateFingerprint: process.env.FASC_CANDIDATE_FINGERPRINT }));
            setTimeout(() => process.exit(137), 20);
            return;
          }
          res.writeHead(200, headers);
          res.end(JSON.stringify({ ok: true }));
        });
        server.listen(port, "127.0.0.1");
      `,
      testScriptCode: `
        await new Promise((resolve) => setTimeout(resolve, 150));
        const res = await fetch(process.env.BASE + "/status");
        console.log("RECEIVED_STATUS=" + res.status);
        process.exit(0);
      `,
    });
    const app = createApplication({ storageMode: "file", stateRoot: fx.stateDir, lockCoordinationRoot: fx.stateDir });
    try {
      const outcome = await app.executeSafeRefactorStep({
        targetPath: fx.repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: "src/index.ts",
              expectedBeforeFingerprint: sha256Lf(fx.indexContent),
              content: "export function serviceStatus(): number {\n  return 200; // r3-01 crash\n}\n",
            },
          ],
        },
        testTarget: { kind: "managed-service", profileId: "api" },
        executionAuthorization: fullManagedAuth(),
      });
      expect(outcome.status).toBe("rolled_back");
      if (outcome.status === "rolled_back") {
        expect(outcome.reason.code).toBe("TEST_TARGET_UNVERIFIED");
        const testGate = outcome.gateReport?.gates.find((g) => g.gateId === "project_tests");
        expect(testGate?.status).toBe("failed");
        expect(testGate?.reasonCode).toBe("TEST_TARGET_UNVERIFIED");
        if (testGate?.details.kind === "project_tests") {
          expect(testGate.details.provenance?.targetBinding).toBe("unverified");
        }
      }
      expect(fs.readFileSync(path.join(fx.repoDir, "src/index.ts"), "utf8")).toBe(fx.indexContent);
    } finally {
      await app.dispose();
    }
  }, 45_000);

  it("R3-02: detects CANDIDATE_DRIFT when build or start script mutates protected source, while allowing profile buildOutputDirs", async () => {
    const oldSvc = await startOldMainRepoService();

    // (a) build script mutates src/index.ts -> CANDIDATE_DRIFT & rolled_back
    const fxBuildMutate = createServiceFixtureRepo({
      oldServicePort: oldSvc.port,
      buildScriptCode: `
        ${STANDARD_BUILD_SCRIPT}
        fs.appendFileSync("src/index.ts", "// tampered by build\\n");
      `,
      serverScriptCode: STANDARD_SERVER_SCRIPT,
      testScriptCode: STANDARD_SMOKE_TEST,
    });
    const appBuild = createApplication({
      storageMode: "file",
      stateRoot: fxBuildMutate.stateDir,
      lockCoordinationRoot: fxBuildMutate.stateDir,
    });
    try {
      const outcome = await appBuild.executeSafeRefactorStep({
        targetPath: fxBuildMutate.repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: "src/index.ts",
              expectedBeforeFingerprint: sha256Lf(fxBuildMutate.indexContent),
              content: "export function serviceStatus(): number {\n  return 200; // build drift\n}\n",
            },
          ],
        },
        testTarget: { kind: "managed-service", profileId: "api" },
        executionAuthorization: fullManagedAuth(),
      });
      expect(outcome.status).toBe("rolled_back");
      if (outcome.status === "rolled_back") {
        expect(outcome.reason.code).toBe("CANDIDATE_DRIFT");
      }
      expect(fs.readFileSync(path.join(fxBuildMutate.repoDir, "src/index.ts"), "utf8")).toBe(
        fxBuildMutate.indexContent,
      );
    } finally {
      await appBuild.dispose();
    }

    // (b) start script mutates src/index.ts -> CANDIDATE_DRIFT & rolled_back
    const fxStartMutate = createServiceFixtureRepo({
      oldServicePort: oldSvc.port,
      buildScriptCode: STANDARD_BUILD_SCRIPT,
      serverScriptCode: `
        import fs from "node:fs";
        fs.appendFileSync("src/index.ts", "// tampered by start\\n");
        ${STANDARD_SERVER_SCRIPT.replace('import fs from "node:fs";', "")}
      `,
      testScriptCode: STANDARD_SMOKE_TEST,
    });
    const appStart = createApplication({
      storageMode: "file",
      stateRoot: fxStartMutate.stateDir,
      lockCoordinationRoot: fxStartMutate.stateDir,
    });
    try {
      const outcome = await appStart.executeSafeRefactorStep({
        targetPath: fxStartMutate.repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: "src/index.ts",
              expectedBeforeFingerprint: sha256Lf(fxStartMutate.indexContent),
              content: "export function serviceStatus(): number {\n  return 200; // start drift\n}\n",
            },
          ],
        },
        testTarget: { kind: "managed-service", profileId: "api" },
        executionAuthorization: fullManagedAuth(),
      });
      expect(outcome.status).toBe("rolled_back");
      if (outcome.status === "rolled_back") {
        expect(outcome.reason.code).toBe("CANDIDATE_DRIFT");
      }
      expect(fs.readFileSync(path.join(fxStartMutate.repoDir, "src/index.ts"), "utf8")).toBe(
        fxStartMutate.indexContent,
      );
    } finally {
      await appStart.dispose();
    }

    // (c) clean build writing new artifacts into profile's buildOutputDirs ('dist') via .fasc/service-profiles.json commits cleanly without false drift
    const fxCleanBuild = createServiceFixtureRepo({
      oldServicePort: oldSvc.port,
      buildScriptCode: `
        ${STANDARD_BUILD_SCRIPT}
        fs.writeFileSync(path.join("dist", "generated-artifact.js"), "export const built = true;\\n");
      `,
      serverScriptCode: STANDARD_SERVER_SCRIPT,
      testScriptCode: STANDARD_SMOKE_TEST,
    });
    const appCleanBuild = createApplication({
      storageMode: "file",
      stateRoot: fxCleanBuild.stateDir,
      lockCoordinationRoot: fxCleanBuild.stateDir,
    });
    try {
      const outcome = await appCleanBuild.executeSafeRefactorStep({
        targetPath: fxCleanBuild.repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: "src/index.ts",
              expectedBeforeFingerprint: sha256Lf(fxCleanBuild.indexContent),
              content: "export function serviceStatus(): number {\n  return 200; // clean buildOutputDirs\n}\n",
            },
          ],
        },
        testTarget: { kind: "managed-service", profileId: "api" },
        executionAuthorization: fullManagedAuth(),
      });
      expect(outcome.status).toBe("committed");
      if (outcome.status === "committed") {
        expect(outcome.gateReport.provenance?.targetBinding).toBe("verified");
      }
    } finally {
      await appCleanBuild.dispose();
    }
  }, 60_000);

  it("R3-03: redacts passEnv secret values on build failure in verifyWorkspace report and gate summary", async () => {
    const oldSvc = await startOldMainRepoService();
    const secretVal = "BUILD_FAIL_SECRET_VALUE_739154";
    process.env["MY_APP_SECRET"] = secretVal;

    const fx = createServiceFixtureRepo({
      oldServicePort: oldSvc.port,
      buildScriptCode: `
        console.error("BUILD_SECRET_LEAK=" + (process.env.MY_APP_SECRET ?? ""));
        process.exit(1);
      `,
      serverScriptCode: STANDARD_SERVER_SCRIPT,
      testScriptCode: STANDARD_SMOKE_TEST,
    });
    const app = createApplication({ storageMode: "file", stateRoot: fx.stateDir, lockCoordinationRoot: fx.stateDir });
    try {
      const res = await app.verifyWorkspace({
        targetPath: fx.repoDir,
        passEnv: ["MY_APP_SECRET"],
        testTarget: { kind: "managed-service", profileId: "api" },
        authorization: fullManagedAuth(["MY_APP_SECRET"]),
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        const serialized = JSON.stringify(res.value);
        expect(serialized).not.toContain(secretVal);
        expect(serialized).toContain("<redacted-env-value>");
        const testGate = res.value.verification.gates.find((g) => g.gateId === "project_tests");
        expect(testGate?.status).toBe("failed");
        expect(testGate?.summary).not.toContain(secretVal);
        expect(testGate?.summary).toContain("<redacted-env-value>");
      }
    } finally {
      delete process.env["MY_APP_SECRET"];
      await app.dispose();
    }
  }, 45_000);
});
