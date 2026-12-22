import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  managedServiceProfileSchema,
  parsePassEnvCliArgs,
  parseTestTargetCliArgs,
  validateAlternativeVerificationCombination,
} from "../../../src/adapters/contracts/public.js";
import {
  DEFAULT_REFACTOR_VERIFICATION_POLICY,
  aggregateVerificationDecision,
  collectManagedServiceReservedKeys,
  isCandidateBuildAuthorized,
  isDependencyInstallAuthorized,
  isExecutableConfigAuthorized,
  isLocalToolchainAuthorized,
  isManagedServiceAuthorized,
  isValidExecutionAuthorization,
  validatePassEnvKeys,
} from "../../../src/modules/verification/public.js";
import { createWorktreeCandidateDriftTracker } from "../../../src/composition/candidateFingerprintBindings.js";
import { evaluateManagedServicePostTestProof } from "../../../src/modules/verification/gates/projectTestProvenance.js";
import {
  allocateLoopbackPort,
  startLoopbackWitnessProxy,
} from "../../../src/platform/process/loopbackWitnessProxy.js";
import type {
  ExecutionAuthorization,
  VerificationGateReport,
  VerificationPolicy,
  VerificationReport,
} from "../../../src/modules/verification/public.js";
import {
  captureWorktreeContentSnapshot,
  compareWorktreeContentSnapshots,
} from "../../../src/platform/fs/candidateFingerprint.js";
import { buildSanitizedProcessEnv } from "../../../src/platform/process/envSanitizer.js";
import { spawnManagedProcess } from "../../../src/platform/process/managedProcess.js";
import { sanitizeVerificationReport } from "../../../src/workflows/evidence/index.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Task 08 unit: fine-grained authorization, env pass-through, managed process, and provenance", () => {
  it("keeps project_test_execution strictly isolated from build, managed-service, local-toolchain, install, and config scopes", () => {
    const testOnlyAuth: ExecutionAuthorization = {
      granted: true,
      scope: "project_test_execution",
      grantedBy: "cli:--allow-exec",
    };

    expect(isValidExecutionAuthorization(testOnlyAuth)).toBe(true);
    expect(isCandidateBuildAuthorized(testOnlyAuth)).toBe(false);
    expect(isManagedServiceAuthorized(testOnlyAuth)).toBe(false);
    expect(isLocalToolchainAuthorized(testOnlyAuth)).toBe(false);
    expect(isDependencyInstallAuthorized(testOnlyAuth)).toBe(false);
    expect(isExecutableConfigAuthorized(testOnlyAuth, "depcruise")).toBe(false);

    const scopedAuth: ExecutionAuthorization = {
      granted: true,
      scope: "project_test_execution",
      additionalScopes: ["candidate_build_execution", "managed_service_execution"],
      grantedBy: "cli:tests+build+managed_service",
    };
    expect(isCandidateBuildAuthorized(scopedAuth)).toBe(true);
    expect(isManagedServiceAuthorized(scopedAuth)).toBe(true);
    expect(isLocalToolchainAuthorized(scopedAuth)).toBe(false);
    expect(isDependencyInstallAuthorized(scopedAuth)).toBe(false);
  });

  it("rejects reserved managed-service env keys case-insensitively on Windows and rejects invalid/unauthorized keys", () => {
    const auth: ExecutionAuthorization = {
      granted: true,
      scope: "project_test_execution",
      grantedBy: "cli",
      allowedEnvKeys: ["PORT", "port", "base", "Base", "APP_PORT", "FASC_CUSTOM", "API_TOKEN"],
      allowedEnvTargets: ["project_tests"],
    };
    const reserved = collectManagedServiceReservedKeys({
      portEnvKey: "APP_PORT",
      baseUrlEnvKey: "APP_BASE",
      extraReservedEnvKeys: ["CUSTOM_LOCKED"],
    });

    for (const conflictingKey of ["port", "Port", "base", "Base", "app_port", "custom_locked", "fasc_custom"]) {
      const winCheck = validatePassEnvKeys({
        requestedKeys: [conflictingKey],
        targetProcess: "project_tests",
        reservedKeys: reserved,
        platform: "win32",
        authorization: auth,
      });
      expect(winCheck.ok, `expected Windows conflict for ${conflictingKey}`).toBe(false);
      if (!winCheck.ok) {
        expect(winCheck.error.code).toBe("RESERVED_ENV_KEY_CONFLICT");
      }
    }

    // Reject KEY=VALUE injection
    const injectionCheck = validatePassEnvKeys({
      requestedKeys: ["API_TOKEN=secret"],
      targetProcess: "project_tests",
      reservedKeys: reserved,
      platform: "win32",
      authorization: auth,
    });
    expect(injectionCheck.ok).toBe(false);
    if (!injectionCheck.ok) {
      expect(injectionCheck.error.code).toBe("INVALID_ENV_KEY");
    }

    // Reject unauthorized target process
    const wrongTarget = validatePassEnvKeys({
      requestedKeys: ["API_TOKEN"],
      targetProcess: "managed_service",
      reservedKeys: reserved,
      platform: "win32",
      authorization: auth,
    });
    expect(wrongTarget.ok).toBe(false);
    if (!wrongTarget.ok) {
      expect(wrongTarget.error.code).toBe("ENV_PASSTHROUGH_UNAUTHORIZED");
    }

    // Allow explicitly authorized non-reserved key
    const allowed = validatePassEnvKeys({
      requestedKeys: ["API_TOKEN"],
      targetProcess: "project_tests",
      reservedKeys: reserved,
      platform: "win32",
      authorization: auth,
    });
    expect(allowed).toEqual({ ok: true, value: ["API_TOKEN"] });
  });

  it("enforces strict extraAllowedKeys validation and no full host inheritance in envSanitizer", () => {
    const invalid = buildSanitizedProcessEnv({
      sourceEnv: { SECRET_A: "val-a", NORMAL: "ok" },
      extraAllowedKeys: ["NORMAL=injected"],
    });
    expect(invalid.ok).toBe(false);

    const sanitized = buildSanitizedProcessEnv({
      sourceEnv: { PATH: "/usr/bin", SECRET_A: "must-not-leak", ALLOWED_B: "visible" },
      extraAllowedKeys: ["ALLOWED_B"],
      platform: "linux",
    });
    expect(sanitized.ok).toBe(true);
    if (sanitized.ok) {
      expect(sanitized.value["ALLOWED_B"]).toBe("visible");
      expect(sanitized.value["SECRET_A"]).toBeUndefined();
    }
  });

  it("validates shared CLI/MCP test execution contracts and rejects shell strings in service profiles", () => {
    expect(parsePassEnvCliArgs(["FOO,BAR", "BAZ"])).toEqual({ ok: true, value: ["FOO", "BAR", "BAZ"] });
    expect(parsePassEnvCliArgs(["FOO=bar"]).ok).toBe(false);
    expect(parsePassEnvCliArgs(["$(whoami)"]).ok).toBe(false);

    expect(parseTestTargetCliArgs({ testTarget: "managed-service", serviceProfileId: "api" })).toEqual({
      ok: true,
      value: { kind: "managed-service", profileId: "api" },
    });
    expect(parseTestTargetCliArgs({ testTarget: "managed-service" }).ok).toBe(false);
    expect(parseTestTargetCliArgs({ serviceProfileId: "api" }).ok).toBe(false);

    expect(validateAlternativeVerificationCombination("auto", "project_tests")).not.toBeNull();
    expect(validateAlternativeVerificationCombination("application", "project_tests")).toBeNull();

    // Reject shell command string with spaces or metacharacters
    const shellCmd = managedServiceProfileSchema.safeParse({
      profileId: "bad",
      start: { command: "node server.js && whoami", args: [] },
      readyProbe: { path: "/health" },
    });
    expect(shellCmd.success).toBe(false);

    const escapeCwd = managedServiceProfileSchema.safeParse({
      profileId: "bad-cwd",
      start: { command: "node", args: ["server.js"], cwdRelative: "../outside" },
      readyProbe: { path: "/health" },
    });
    expect(escapeCwd.success).toBe(false);
  });

  it("evaluates application-mode alternative verification honestly without changing public_api skipped status", () => {
    const appPolicy: VerificationPolicy = {
      ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
      publicApi: {
        failOnAddedExports: false,
        allowApplicationAlternativeVerification: true,
        applicationAlternativeVerification: "project_tests",
      },
    };

    const makePassGate = (gateId: "typecheck" | "architecture_fitness"): VerificationGateReport => ({
      gateId,
      status: "passed",
      reasonCode: "PASSED",
      summary: "ok",
      durationMs: 1,
      warnings: [],
      details:
        gateId === "typecheck"
          ? {
              kind: "typecheck",
              mode: "diff",
              baselineErrorCount: 0,
              candidateErrorCount: 0,
              preExistingErrorCount: 0,
              newErrorCount: 0,
              resolvedErrorCount: 0,
              newErrors: [],
              baselineDisclosed: false,
            }
          : {
              kind: "architecture_fitness",
              mode: "diff",
              baselineCycleCount: 0,
              candidateCycleCount: 0,
              cycleDelta: 0,
              netEscapeHatchDeltas: {
                explicit_any: 0,
                ts_ignore: 0,
                ts_nocheck: 0,
                ts_expect_error: 0,
                eslint_disable: 0,
                double_cast_unknown: 0,
                empty_catch: 0,
              },
              violations: [],
            },
    });

    const skippedPublicApi: VerificationGateReport = {
      gateId: "public_api",
      status: "skipped",
      reasonCode: "PUBLIC_API_APPLICATION_MODE",
      summary: "Public API skipped in application mode.",
      durationMs: 1,
      warnings: [],
      details: {
        kind: "public_api",
        mode: "diff",
        candidateExportCount: null,
        scopeMode: "application",
        coverage: null,
        uncoveredExports: [],
        added: [],
        removed: [],
        changed: [],
        compilerMismatch: null,
        incomparableReason: null,
        incomparableDetail: null,
      },
    };

    const makeProjectTests = (
      status: "passed" | "failed",
      targetBinding: "local" | "verified" | "unverified",
    ): VerificationGateReport => ({
      gateId: "project_tests",
      status,
      reasonCode: status === "passed" ? "PASSED" : "TEST_TARGET_UNVERIFIED",
      summary: "tests",
      durationMs: 1,
      warnings: [],
      details: {
        kind: "project_tests",
        scriptPresent: true,
        testScript: "npm run test",
        authorized: true,
        commandDisplay: "npm run test",
        exitCode: status === "passed" ? 0 : 1,
        signal: null,
        terminationReason: "completed",
        timedOut: false,
        durationMs: 1,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutSummary: "",
        stderrSummary: "",
        environmentFingerprint: null,
        provenance: {
          candidateFingerprint: "abc",
          toolchainFingerprint: "node",
          policyFingerprint: "pol",
          targetBinding,
          limitations: [],
        },
      },
    });

    // Verified or local passing project_tests satisfies application alternative verification
    const verifiedDecision = aggregateVerificationDecision(appPolicy, [
      makePassGate("typecheck"),
      skippedPublicApi,
      makePassGate("architecture_fitness"),
      makeProjectTests("passed", "verified"),
    ]);
    expect(verifiedDecision.decision).toBe("safe_to_commit");
    expect(verifiedDecision.optionalCaveats.some((c) => c.includes("PUBLIC_API_APPLICATION_MODE"))).toBe(true);

    // Unverified targetBinding MUST NOT satisfy application alternative verification even if status were passed
    const unverifiedDecision = aggregateVerificationDecision(appPolicy, [
      makePassGate("typecheck"),
      skippedPublicApi,
      makePassGate("architecture_fitness"),
      makeProjectTests("passed", "unverified"),
    ]);
    expect(unverifiedDecision.decision).toBe("inconclusive");
    expect(unverifiedDecision.inconclusiveOrMissingGates).toContain("public_api");

    // Without alternative verification configured in policy, application mode stays inconclusive
    const defaultDecision = aggregateVerificationDecision(DEFAULT_REFACTOR_VERIFICATION_POLICY, [
      makePassGate("typecheck"),
      skippedPublicApi,
      makePassGate("architecture_fitness"),
      makeProjectTests("passed", "verified"),
    ]);
    expect(defaultDecision.decision).toBe("inconclusive");
  });

  it("includes untracked candidate files in content fingerprint and detects protected source drift", () => {
    const dir = createTempDir("fasc-fp-");
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src/app.ts"), "export const v = 1;\n", "utf8");

    const snap1 = captureWorktreeContentSnapshot(dir, { excludeRelativeDirs: ["dist"] });
    expect(snap1.ok).toBe(true);
    if (!snap1.ok) return;

    // Adding an untracked file in src/ changes candidateFingerprint
    fs.writeFileSync(path.join(dir, "src/untracked.ts"), "export const extra = 2;\n", "utf8");
    const snap2 = captureWorktreeContentSnapshot(dir, { excludeRelativeDirs: ["dist"] });
    expect(snap2.ok).toBe(true);
    if (!snap2.ok) return;
    expect(snap2.value.fingerprint).not.toBe(snap1.value.fingerprint);

    const drift = compareWorktreeContentSnapshots(snap1.value, snap2.value);
    expect(drift.drifted).toBe(true);
    expect(drift.addedFiles).toEqual(["src/untracked.ts"]);

    // Writing into excluded buildOutputDir 'dist' does NOT trigger source drift
    fs.writeFileSync(path.join(dir, "dist/bundle.js"), "console.log(1);\n", "utf8");
    const snap3 = captureWorktreeContentSnapshot(dir, { excludeRelativeDirs: ["dist"] });
    expect(snap3.ok).toBe(true);
    if (!snap3.ok) return;
    expect(compareWorktreeContentSnapshots(snap2.value, snap3.value).drifted).toBe(false);
  });

  it("supports start, waitUntil, AbortSignal cancellation, and idempotent stop in managedProcess", async () => {
    const controller = new AbortController();
    const spawned = spawnManagedProcess({
      command: process.execPath,
      args: ["-e", "console.log('BOOT_OK'); setInterval(() => {}, 1000);"],
      signal: controller.signal,
    });
    expect(spawned.ok).toBe(true);
    if (!spawned.ok) return;

    const handle = spawned.value;
    const waited = await handle.waitUntil(
      () => handle.getOutputSnapshot().stdout.includes("BOOT_OK"),
      { timeoutMs: 5_000, pollIntervalMs: 25 },
    );
    expect(waited.ok).toBe(true);
    expect(handle.isRunning()).toBe(true);

    controller.abort();
    const [exit1, exit2] = await Promise.all([handle.stop(), handle.stop()]);
    expect(handle.isRunning()).toBe(false);
    expect(exit1.aborted).toBe(true);
    expect(exit2.stopped).toBe(true);
  });

  it("redacts passed env values and preserves provenance/keys in verificationSanitizer", () => {
    const report: VerificationReport = {
      schemaVersion: "1.0",
      decision: "safe_to_commit",
      decisionReason: "All passed with SUPER_SECRET_VALUE_999",
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY,
      gates: [
        {
          gateId: "project_tests",
          status: "passed",
          reasonCode: "PASSED",
          summary: "Ran with SUPER_SECRET_VALUE_999",
          durationMs: 10,
          warnings: [],
          details: {
            kind: "project_tests",
            scriptPresent: true,
            testScript: "npm run test",
            authorized: true,
            commandDisplay: "npm run test",
            exitCode: 0,
            signal: null,
            terminationReason: "completed",
            timedOut: false,
            durationMs: 10,
            stdoutTruncated: false,
            stderrTruncated: false,
            stdoutSummary: "token=SUPER_SECRET_VALUE_999",
            stderrSummary: "",
            environmentFingerprint: {
              platform: process.platform,
              nodeVersion: process.version,
              allowedEnvKeys: ["PATH", "MY_TOKEN"],
              overrideEnvKeys: ["CI"],
              passedEnvKeys: ["MY_TOKEN"],
            },
            testTarget: { kind: "managed-service", profileId: "api" },
            provenance: {
              candidateFingerprint: "fp-123",
              toolchainFingerprint: "node",
              policyFingerprint: "pol-123",
              targetBinding: "verified",
              limitations: ["No secret SUPER_SECRET_VALUE_999 allowed"],
            },
          },
        },
      ],
      summary: { totalGates: 1, passed: 1, failed: 0, skipped: 0, needsApproval: 0, inconclusive: 0 },
      actionableFeedback: [],
      limitations: ["limit SUPER_SECRET_VALUE_999"],
      provenance: {
        candidateFingerprint: "fp-123",
        toolchainFingerprint: "node",
        policyFingerprint: "pol-123",
        targetBinding: "verified",
        limitations: [],
      },
    };

    const sanitized = sanitizeVerificationReport(report, {
      redactedValues: ["SUPER_SECRET_VALUE_999"],
    });
    const serialized = JSON.stringify(sanitized);
    expect(serialized).not.toContain("SUPER_SECRET_VALUE_999");
    expect(serialized).toContain("MY_TOKEN");
    expect(sanitized.provenance?.targetBinding).toBe("verified");
  });

  it("does not count proxy 502 errors as observed hits and blocks serviceExitedEarly (R3-01)", async () => {
    const unusedPortRes = await allocateLoopbackPort();
    expect(unusedPortRes.ok).toBe(true);
    if (!unusedPortRes.ok) return;

    const proxyRes = await startLoopbackWitnessProxy({
      backendPort: unusedPortRes.value,
      expectedInstanceId: "svc_dead",
      expectedFingerprint: "fp_dead",
    });
    expect(proxyRes.ok).toBe(true);
    if (!proxyRes.ok) return;

    try {
      const response = await fetch(`${proxyRes.value.baseUrl}/status`);
      expect(response.status).toBe(502);
      expect(proxyRes.value.getStats().observedRequestCount).toBe(0);
    } finally {
      await proxyRes.value.stop();
    }

    const earlyExitProof = evaluateManagedServicePostTestProof({
      managedOutcome: {
        status: "ready",
        instanceId: "svc_crashed",
        candidateFingerprint: "fp_ok",
        serviceBaseUrl: "http://127.0.0.1:9999",
        testEnvOverrides: {},
        reservedEnvKeys: [],
        getHitEvidence: () => ({
          instanceId: "svc_crashed",
          candidateFingerprint: "fp_ok",
          readyProbeVerified: true,
          observedRequestCount: 1,
          identityMismatchDetail: null,
          serviceExitedEarly: true,
        }),
      },
      expectedCandidateFingerprint: "fp_ok",
      baseOutcome: {
        status: "passed",
        reasonCode: "PASSED",
        summary: "Project tests passed (exit code 0 in 10ms).",
      },
    });
    expect(earlyExitProof.status).toBe("failed");
    expect(earlyExitProof.reasonCode).toBe("TEST_TARGET_UNVERIFIED");
    expect(earlyExitProof.targetBinding).toBe("unverified");
  });

  it("fails closed when candidate drift snapshot capture fails before or after tests (R3-02)", async () => {
    const dir = createTempDir("fasc-drift-failclosed-");
    fs.writeFileSync(path.join(dir, "index.ts"), "export const x = 1;\n", "utf8");

    // 1) checkAfterTests without captureBeforeTests -> fail-closed (drifted: true)
    const uncapturedTracker = createWorktreeCandidateDriftTracker(dir);
    const uncaptured = await uncapturedTracker.checkAfterTests();
    expect(uncaptured.drifted).toBe(true);
    expect(uncaptured.captureFailureDetail).toBeTruthy();

    // 2) captureBeforeTests succeeds, then directory disappears before checkAfterTests -> fail-closed
    const disappearingDir = createTempDir("fasc-drift-vanish-");
    fs.writeFileSync(path.join(disappearingDir, "index.ts"), "export const x = 1;\n", "utf8");
    const vanishTracker = createWorktreeCandidateDriftTracker(disappearingDir);
    await vanishTracker.captureBeforeTests();
    fs.rmSync(disappearingDir, { recursive: true, force: true });
    const afterMissing = await vanishTracker.checkAfterTests();
    expect(afterMissing.drifted).toBe(true);
    expect(afterMissing.captureFailureDetail).toBeTruthy();
  });
});
