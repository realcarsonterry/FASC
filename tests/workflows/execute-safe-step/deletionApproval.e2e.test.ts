import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../../src/adapters/cli/runCli.js";
import { createMcpServerInstance } from "../../../src/adapters/mcp/index.js";
import { createApplication } from "../../../src/composition/createApplication.js";
import { createTypeScriptPatchSupport } from "../../../src/languages/typescript/public.js";
import { applyVerifiedPatch, planVerifiedPatch } from "../../../src/modules/patching/public.js";
import { computeContentFingerprint } from "../../../src/platform/fs/atomicWrite.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { SafeRefactorBlockedOutcome, SafeRefactorOutcome } from "../../../src/workflows/execute-safe-step/index.js";

const tempDirs: string[] = [];

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function wp(raw: string) {
  const res = createWorkspacePath(raw);
  if (!res.ok) throw new Error(`Invalid workspace path: ${raw}`);
  return res.value;
}

function createTempDeleteGitRepo(extraFiles: Readonly<Record<string, string>>) {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-del-approval-e2e-"));
  tempDirs.push(outer);
  const repoDir = path.join(outer, "repo");
  const sandboxDir = path.join(outer, "sandbox");
  const stateDir = path.join(outer, "state");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(sandboxDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  const files: Record<string, string> = {
    "package.json": JSON.stringify(
      {
        name: "delete-approval-fixture",
        version: "1.0.0",
        type: "module",
        scripts: { test: "node --test tests/smoke.test.mjs" },
      },
      null,
      2,
    ),
    "tests/smoke.test.mjs": [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'test("active feature smoke", () => {',
      "  assert.equal(40 + 2, 42);",
      "});",
      "",
    ].join("\n"),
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
        include: ["src/**/*.ts", "plugins/**/*.ts"],
      },
      null,
      2,
    ),
    "src/index.ts": "export function activeFeature(): number {\n  return 42;\n}\n",
    ...extraFiles,
  };

  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(repoDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
  }

  runGit(repoDir, ["init", "-b", "main"]);
  runGit(repoDir, ["config", "core.autocrlf", "false"]);
  runGit(repoDir, ["config", "user.name", "Fasc Deletion Approval E2E"]);
  runGit(repoDir, ["config", "user.email", "deletion-e2e@fasc.local"]);
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-m", "chore: initial fixture"]);

  const headSha = runGit(repoDir, ["rev-parse", "HEAD"]);
  const app = createApplication({
    storageMode: "file",
    stateRoot: stateDir,
    sandboxOptions: { managedTempRoot: sandboxDir },
  });
  return { outer, repoDir, headSha, app };
}

async function runCliJson(app: ReturnType<typeof createApplication>, argv: readonly string[]) {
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
  return { exitCode, stdout, stderr };
}

function writePatchFile(outer: string, name: string, targetPath: string, fingerprint: string): string {
  const file = path.join(outer, name);
  fs.writeFileSync(
    file,
    JSON.stringify({
      mode: "refactor",
      intent: "general_refactor",
      operations: [
        {
          kind: "delete",
          path: targetPath,
          expectedBeforeFingerprint: fingerprint,
        },
      ],
    }),
    "utf8",
  );
  return file;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("fingerprint-bound deletion approval (M31 31.4 / D-11)", () => {
  it("enforces approvedDeleteFingerprints inside modules/patching before deleting risk-flagged files", async () => {
    const outer = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-patch-del-guard-"));
    tempDirs.push(outer);
    const root = path.join(outer, "ws");
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    const content = "export const dead = () => eval('1+1');\n";
    fs.writeFileSync(path.join(root, "src/dead.ts"), content, "utf8");
    const fp = computeContentFingerprint(content);
    const syntaxSupport = createTypeScriptPatchSupport();
    const ops = [{ kind: "delete" as const, path: "src/dead.ts", expectedBeforeFingerprint: fp }];

    const planRes = planVerifiedPatch({
      workspaceRoot: root,
      syntaxSupport,
      mode: "refactor",
      intent: "general_refactor",
      operations: ops,
      policy: { allowDeleteFiles: true },
    });
    expect(planRes.ok).toBe(true);
    if (!planRes.ok) return;

    const blockedApply = await applyVerifiedPatch({
      workspaceRoot: root,
      plan: planRes.value,
      operations: ops,
      syntaxSupport,
      requiredDeleteApprovalPaths: [wp("src/dead.ts")],
    });
    expect(blockedApply.ok).toBe(false);
    if (!blockedApply.ok) {
      expect(blockedApply.error.code).toBe("FILE_DELETE_FORBIDDEN");
    }
    expect(fs.existsSync(path.join(root, "src/dead.ts"))).toBe(true);
  });

  it("CLI: blocks zero-ref eval dead file even with --allow-delete, invalidates on drift/mismatch, and commits only with exact bound approval", async () => {
    const deadSource =
      "export function legacyUnusedEval(code: string): unknown {\n  return eval(code);\n}\n";
    const { outer, repoDir, headSha, app } = createTempDeleteGitRepo({
      "src/legacy/legacyOldCode.ts": deadSource,
    });

    try {
      const fpV1 = computeContentFingerprint(deadSource);
      const patchV1 = writePatchFile(outer, "delete-v1.json", "src/legacy/legacyOldCode.ts", fpV1);

      // 1) --allow-delete WITHOUT bound approval -> HUMAN_APPROVAL_REQUIRED + readable approvalRequest
      const blockedCli = await runCliJson(app, [
        "refactor",
        "patch",
        repoDir,
        "--patch-file",
        patchV1,
        "--allow-delete",
        "--json",
      ]);
      expect(blockedCli.exitCode).toBe(1);
      expect(blockedCli.stderr).toBe("");
      const blocked = JSON.parse(blockedCli.stdout) as SafeRefactorBlockedOutcome;
      expect(blocked.status).toBe("blocked");
      expect(blocked.reason.code).toBe("HUMAN_APPROVAL_REQUIRED");
      expect(blocked.approvalRequest?.autoApproved).toBe(false);
      const reqItem = blocked.approvalRequest?.items[0];
      expect(reqItem?.isZeroIncomingReferences).toBe(true);
      expect(reqItem?.consumers).toEqual([]);
      expect(reqItem?.binding).toEqual({
        unknownId: "delete_risk:src/legacy/legacyOldCode.ts",
        projectId: reqItem?.binding.projectId,
        revision: headSha,
        file: "src/legacy/legacyOldCode.ts",
        contentFingerprint: fpV1,
        operation: "delete",
        riskReasons: ["blocking_unknown_eval"],
      });
      expect(fs.existsSync(path.join(repoDir, "src/legacy/legacyOldCode.ts"))).toBe(true);

      // Also verify plain-text CLI output includes human-readable approval request summary
      const textBlocked = await runCliJson(app, [
        "refactor",
        "patch",
        repoDir,
        "--patch-file",
        patchV1,
        "--allow-delete",
      ]);
      expect(textBlocked.exitCode).toBe(1);
      expect(textBlocked.stdout).toContain("HUMAN_APPROVAL_REQUIRED");
      expect(textBlocked.stdout).toContain("Approval Request (autoApproved=false)");
      expect(textBlocked.stdout).toContain("blocking_unknown_eval");

      const validApproval = {
        unknownId: reqItem!.binding.unknownId,
        sourceFingerprint: fpV1,
        scope: {
          operation: "delete" as const,
          projectId: reqItem!.binding.projectId,
          revision: headSha,
          file: "src/legacy/legacyOldCode.ts",
          riskReasons: ["blocking_unknown_eval"],
        },
        approvedBy: "security-reviewer@team",
        reason: "Confirmed dead legacy file unreachable from runtime and tests; approved for deletion.",
      };

      // 2) Placeholder template left unmodified -> APPROVAL_METADATA_INVALID
      const placeholderCli = await runCliJson(app, [
        "refactor",
        "patch",
        repoDir,
        "--patch-file",
        patchV1,
        "--allow-delete",
        "--approve-unknown",
        JSON.stringify(reqItem!.approvalTemplate),
        "--json",
      ]);
      expect(placeholderCli.exitCode).toBe(1);
      expect((JSON.parse(placeholderCli.stdout) as SafeRefactorBlockedOutcome).reason.code).toBe(
        "APPROVAL_METADATA_INVALID",
      );

      // 3) Mismatched projectId / revision / riskReasons / wrong operation -> APPROVAL_SCOPE_MISMATCH
      const mismatchCases = [
        { ...validApproval, scope: { ...validApproval.scope, projectId: "wrong-project" } },
        { ...validApproval, scope: { ...validApproval.scope, revision: "0".repeat(40) } },
        { ...validApproval, scope: { ...validApproval.scope, riskReasons: ["dynamic_entry_role"] } },
        {
          unknownId: reqItem!.unknownIds[0]!,
          sourceFingerprint: fpV1,
          scope: { operation: "verifiedPatch", touchedFiles: ["src/legacy/legacyOldCode.ts"] },
          approvedBy: "security-reviewer@team",
          reason: "Old non-delete approval must not waive bound deletion approval.",
        },
      ];
      for (const badApproval of mismatchCases) {
        const res = await runCliJson(app, [
          "refactor",
          "patch",
          repoDir,
          "--patch-file",
          patchV1,
          "--allow-delete",
          "--approve-unknown",
          JSON.stringify(badApproval),
          "--json",
        ]);
        expect(res.exitCode).toBe(1);
        const parsed = JSON.parse(res.stdout) as SafeRefactorBlockedOutcome;
        expect(parsed.status).toBe("blocked");
        expect(parsed.reason.code).toBe("APPROVAL_SCOPE_MISMATCH");
      }
      expect(fs.existsSync(path.join(repoDir, "src/legacy/legacyOldCode.ts"))).toBe(true);

      // 4) File content changes by even a single trailing comment -> old approval immediately invalidated!
      const driftedSource = `${deadSource}// tiny comment drift\n`;
      fs.writeFileSync(path.join(repoDir, "src/legacy/legacyOldCode.ts"), driftedSource, "utf8");
      runGit(repoDir, ["add", "src/legacy/legacyOldCode.ts"]);
      runGit(repoDir, ["commit", "-m", "chore: comment drift after approval"]);
      const headV2 = runGit(repoDir, ["rev-parse", "HEAD"]);
      const fpV2 = computeContentFingerprint(driftedSource);
      const patchV2 = writePatchFile(outer, "delete-v2.json", "src/legacy/legacyOldCode.ts", fpV2);

      const driftedCli = await runCliJson(app, [
        "refactor",
        "patch",
        repoDir,
        "--patch-file",
        patchV2,
        "--allow-delete",
        "--approve-unknown",
        JSON.stringify({
          ...validApproval,
          scope: { ...validApproval.scope, revision: headV2 },
        }),
        "--json",
      ]);
      expect(driftedCli.exitCode).toBe(1);
      const driftedOutcome = JSON.parse(driftedCli.stdout) as SafeRefactorBlockedOutcome;
      expect(driftedOutcome.status).toBe("blocked");
      expect(driftedOutcome.reason.code).toBe("APPROVAL_FINGERPRINT_MISMATCH");
      expect(driftedOutcome.approvalRequest?.items[0]?.binding.contentFingerprint).toBe(fpV2);
      expect(fs.existsSync(path.join(repoDir, "src/legacy/legacyOldCode.ts"))).toBe(true);

      // 5) Exact matching bound approval for V2 + --allow-delete -> legally deletes and commits!
      const freshApproval = {
        ...validApproval,
        sourceFingerprint: fpV2,
        scope: { ...validApproval.scope, revision: headV2 },
      };
      const committedCli = await runCliJson(app, [
        "refactor",
        "patch",
        repoDir,
        "--patch-file",
        patchV2,
        "--allow-delete",
        "--allow-exec",
        "--approve-unknown",
        JSON.stringify(freshApproval),
        "--json",
      ]);
      expect(committedCli.exitCode, committedCli.stdout).toBe(0);
      const committed = JSON.parse(committedCli.stdout) as SafeRefactorOutcome;
      expect(committed.status).toBe("committed");
      expect(fs.existsSync(path.join(repoDir, "src/legacy/legacyOldCode.ts"))).toBe(false);
      expect(runGit(repoDir, ["rev-parse", "HEAD"])).not.toBe(headV2);
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("conservatively blocks deletion for reflection, dynamic entry, and unresolved dynamic import risks", async () => {
    const reflectSrc =
      "export function inspectObj(o: object, key: string): unknown {\n  return Reflect.get(o, key);\n}\n";
    const pluginSrc = "export const pluginName = 'legacy-plugin';\n";
    const loaderSrc =
      "export async function loadPlugin(name: string): Promise<unknown> {\n  return import(name);\n}\n";
    const targetSrc = "export const maybeLoaded = 1;\n";

    const { outer, repoDir, app } = createTempDeleteGitRepo({
      "src/reflector.ts": reflectSrc,
      "plugins/legacyPlugin.ts": pluginSrc,
      "src/loader.ts": loaderSrc,
      "src/maybeLoaded.ts": targetSrc,
    });

    try {
      const checks: readonly {
        readonly file: string;
        readonly content: string;
        readonly expectedRisk: string;
      }[] = [
        { file: "src/reflector.ts", content: reflectSrc, expectedRisk: "reflection_or_metaprogramming" },
        { file: "plugins/legacyPlugin.ts", content: pluginSrc, expectedRisk: "dynamic_entry_role" },
        {
          file: "src/maybeLoaded.ts",
          content: targetSrc,
          expectedRisk: "project_dynamic_import_uncertainty",
        },
      ];

      for (const item of checks) {
        const patchPath = writePatchFile(
          outer,
          `del-${path.basename(item.file)}.json`,
          item.file,
          computeContentFingerprint(item.content),
        );
        const res = await runCliJson(app, [
          "refactor",
          "patch",
          repoDir,
          "--patch-file",
          patchPath,
          "--allow-delete",
          "--json",
        ]);
        expect(res.exitCode).toBe(1);
        const parsed = JSON.parse(res.stdout) as SafeRefactorBlockedOutcome;
        expect(parsed.status).toBe("blocked");
        expect(parsed.reason.code).toBe("HUMAN_APPROVAL_REQUIRED");
        expect(parsed.approvalRequest?.items[0]?.binding.riskReasons).toContain(item.expectedRisk);
        expect(fs.existsSync(path.join(repoDir, item.file))).toBe(true);
      }
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("MCP: enforces bound deletion approval over apply_verified_patch, rejects drift, and commits with exact approval", async () => {
    const deadSource = "export function deadEval(): unknown {\n  return eval('2 + 2');\n}\n";
    const { repoDir, headSha, app } = createTempDeleteGitRepo({
      "src/legacy/deadEval.ts": deadSource,
    });
    const mcpHandle = createMcpServerInstance(app, {
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "deletion-approval-test", version: "1.0.0" });

    try {
      await mcpHandle.server.connect(serverTransport);
      await client.connect(clientTransport);

      const fpV1 = computeContentFingerprint(deadSource);

      // 1) MCP delete with allowDeleteFiles: true but NO approval -> HUMAN_APPROVAL_REQUIRED + approvalRequest
      const blockedCall = await client.callTool({
        name: "apply_verified_patch",
        arguments: {
          workspacePath: repoDir,
          mode: "refactor",
          intent: "general_refactor",
          policy: { allowDeleteFiles: true },
          operations: [
            {
              kind: "delete",
              path: "src/legacy/deadEval.ts",
              expectedBeforeFingerprint: fpV1,
            },
          ],
        },
      });
      expect(blockedCall.isError).toBe(true);
      const blockedPayload = JSON.parse(
        (blockedCall.content as readonly { readonly text: string }[])[0]!.text,
      ) as SafeRefactorBlockedOutcome;
      expect(blockedPayload.status).toBe("blocked");
      expect(blockedPayload.reason.code).toBe("HUMAN_APPROVAL_REQUIRED");
      expect(blockedPayload.approvalRequest?.autoApproved).toBe(false);
      const binding = blockedPayload.approvalRequest!.items[0]!.binding;
      expect(binding.revision).toBe(headSha);
      expect(binding.contentFingerprint).toBe(fpV1);
      expect(binding.operation).toBe("delete");
      expect(binding.riskReasons).toEqual(["blocking_unknown_eval"]);

      // 2) MCP delete with stale sourceFingerprint -> APPROVAL_FINGERPRINT_MISMATCH
      const staleCall = await client.callTool({
        name: "apply_verified_patch",
        arguments: {
          workspacePath: repoDir,
          mode: "refactor",
          intent: "general_refactor",
          policy: { allowDeleteFiles: true },
          operations: [
            {
              kind: "delete",
              path: "src/legacy/deadEval.ts",
              expectedBeforeFingerprint: fpV1,
            },
          ],
          approvedUnknowns: [
            {
              unknownId: binding.unknownId,
              sourceFingerprint: "f".repeat(64),
              scope: {
                operation: "delete",
                projectId: binding.projectId,
                revision: headSha,
                file: "src/legacy/deadEval.ts",
                riskReasons: ["blocking_unknown_eval"],
              },
              approvedBy: "mcp-reviewer@team",
              reason: "Stale fingerprint must be rejected.",
            },
          ],
        },
      });
      expect(staleCall.isError).toBe(true);
      const stalePayload = JSON.parse(
        (staleCall.content as readonly { readonly text: string }[])[0]!.text,
      ) as SafeRefactorBlockedOutcome;
      expect(stalePayload.reason.code).toBe("APPROVAL_FINGERPRINT_MISMATCH");
      expect(fs.existsSync(path.join(repoDir, "src/legacy/deadEval.ts"))).toBe(true);

      // 3) MCP delete with exact matching bound approval -> committed!
      const approvedCall = await client.callTool({
        name: "apply_verified_patch",
        arguments: {
          workspacePath: repoDir,
          mode: "refactor",
          intent: "general_refactor",
          allowProjectTestExecution: true,
          policy: { allowDeleteFiles: true },
          operations: [
            {
              kind: "delete",
              path: "src/legacy/deadEval.ts",
              expectedBeforeFingerprint: fpV1,
            },
          ],
          approvedUnknowns: [
            {
              unknownId: binding.unknownId,
              sourceFingerprint: fpV1,
              scope: {
                operation: "delete",
                projectId: binding.projectId,
                revision: headSha,
                file: "src/legacy/deadEval.ts",
                riskReasons: ["blocking_unknown_eval"],
              },
              approvedBy: "mcp-reviewer@team",
              reason: "Reviewed unreachable dead eval file and approved deletion.",
            },
          ],
        },
      });
      expect(approvedCall.isError).not.toBe(true);
      const approvedPayload = JSON.parse(
        (approvedCall.content as readonly { readonly text: string }[])[0]!.text,
      ) as SafeRefactorOutcome;
      expect(approvedPayload.status).toBe("committed");
      expect(fs.existsSync(path.join(repoDir, "src/legacy/deadEval.ts"))).toBe(false);
    } finally {
      await client.close();
      await mcpHandle.shutdown();
    }
  }, 60_000);
});
