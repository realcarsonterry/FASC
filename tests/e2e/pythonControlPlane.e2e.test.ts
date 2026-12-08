import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApplication } from "../../src/composition/createApplication.js";
import {
  PYTHON_PUBLIC_API_LIMITATION,
  createPythonLanguageAdapter,
} from "../../src/languages/python/public.js";
import type { PythonProcessRunner } from "../../src/languages/python/public.js";
import { computeContentFingerprint } from "../../src/platform/fs/atomicWrite.js";
import { runProcess } from "../../src/platform/process/runProcess.js";
import type { ProcessExecutionOutput } from "../../src/platform/process/types.js";
import { err, ok } from "../../src/shared/result.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeExecOutput(overrides: Partial<ProcessExecutionOutput> = {}): ProcessExecutionOutput {
  return {
    exitCode: 0,
    signal: null,
    stdout: "",
    stderr: "",
    stdoutTruncated: false,
    stderrTruncated: false,
    outputTruncated: false,
    timedOut: false,
    aborted: false,
    terminationReason: "completed",
    durationMs: 5,
    ...overrides,
  };
}

async function runGit(cwd: string, args: readonly string[]): Promise<string> {
  const res = await runProcess({
    command: "git",
    args,
    cwd,
    envOverrides: { GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
  });
  if (!res.ok || res.value.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${res.ok ? res.value.stderr : res.error.message}`,
    );
  }
  return res.value.stdout.trim();
}

async function countWorktrees(repoDir: string): Promise<number> {
  const out = await runGit(repoDir, ["worktree", "list", "--porcelain"]);
  return out.split(/\r?\n/).filter((line) => line.startsWith("worktree ")).length;
}

function buildGodBillingPy(): string {
  return [
    "from .ledger import record_ledger_adjustment",
    "",
    "DEFAULT_TAX_RATE: float = 0.08",
    "",
    "def calculate_tax(amount: float, rate: float = 0.08) -> float:",
    "    if amount <= 0:",
    "        return 0.0",
    "    return round(amount * rate, 2)",
    "",
    "def compute_invoice_total(subtotal: float, tier: str, region: str, rush: bool = False) -> float:",
    "    if subtotal < 0:",
    "        raise ValueError('subtotal must be non-negative')",
    "    discount = 0.0",
    "    if tier == 'enterprise':",
    "        if subtotal >= 1000:",
    "            discount = subtotal * 0.20",
    "        elif subtotal >= 500:",
    "            discount = subtotal * 0.15",
    "        else:",
    "            discount = subtotal * 0.10",
    "    elif tier == 'gold':",
    "        if subtotal >= 500:",
    "            discount = subtotal * 0.12",
    "        else:",
    "            discount = subtotal * 0.07",
    "    elif tier == 'silver':",
    "        discount = subtotal * 0.04",
    "    else:",
    "        discount = 0.0",
    "    discounted = max(0.0, subtotal - discount)",
    "    shipping = 0.0",
    "    if region == 'EU':",
    "        shipping = 25.0 if rush else 12.0",
    "    elif region == 'APAC':",
    "        shipping = 30.0 if rush else 15.0",
    "    elif region == 'US':",
    "        shipping = 18.0 if rush else 8.0",
    "    else:",
    "        shipping = 10.0 if rush else 5.0",
    "    if discounted >= 800 and not rush:",
    "        shipping = 0.0",
    "    tax_rate = DEFAULT_TAX_RATE",
    "    if region == 'EU':",
    "        tax_rate = 0.19",
    "    elif region == 'US':",
    "        tax_rate = 0.085",
    "    elif region == 'APAC':",
    "        tax_rate = 0.10",
    "    tax = calculate_tax(discounted, tax_rate)",
    "    adjustment = record_ledger_adjustment(discounted, region)",
    "    surcharge = 0.0",
    "    if rush and region != 'DOMESTIC':",
    "        surcharge += 4.5",
    "    if tier == 'standard' and subtotal < 50:",
    "        surcharge += 2.0",
    "    if discounted > 2000:",
    "        surcharge -= 5.0",
    "    total = max(0.0, discounted + shipping + tax + adjustment + surcharge)",
    "    return round(total, 2)",
    "",
  ].join("\n");
}

function buildLedgerPy(): string {
  return [
    "from . import billing",
    "",
    "def record_ledger_adjustment(discounted: float, region: str) -> float:",
    "    base_fee = 2.5 if region == 'EU' else 1.0",
    "    fee_tax = billing.calculate_tax(base_fee, 0.10)",
    "    return round(base_fee + fee_tax, 2)",
    "",
  ].join("\n");
}

function buildInitPy(): string {
  return [
    '"""Acme billing package public entrypoint."""',
    "",
    "from .billing import DEFAULT_TAX_RATE, calculate_tax, compute_invoice_total",
    "",
    "__all__ = [",
    '    "DEFAULT_TAX_RATE",',
    '    "calculate_tax",',
    '    "compute_invoice_total",',
    "]",
    "",
  ].join("\n");
}

async function createPythonMonolithGitRepo(): Promise<{
  readonly repoDir: string;
  readonly stateRoot: string;
  readonly managedTempRoot: string;
}> {
  const repoDir = makeTempDir("fasc-py-e2e-repo-");
  const stateRoot = makeTempDir("fasc-py-e2e-state-");
  const managedTempRoot = makeTempDir("fasc-py-e2e-wt-");

  const files: Record<string, string> = {
    "pyproject.toml": [
      "[project]",
      'name = "acme-billing"',
      'version = "0.1.0"',
      "[tool.setuptools.packages.find]",
      'where = ["src"]',
      "[tool.pytest.ini_options]",
      'testpaths = ["tests"]',
      "",
    ].join("\n"),
    "src/acme/__init__.py": buildInitPy(),
    "src/acme/billing.py": buildGodBillingPy(),
    "src/acme/ledger.py": buildLedgerPy(),
  };

  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(repoDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }

  await runGit(repoDir, ["init", "-b", "main"]);
  await runGit(repoDir, ["config", "user.name", "Python E2E"]);
  await runGit(repoDir, ["config", "user.email", "py-e2e@example.test"]);
  await runGit(repoDir, ["config", "commit.gpgsign", "false"]);
  await runGit(repoDir, ["add", "."]);
  await runGit(repoDir, ["commit", "-m", "chore: initial python monolith with cycle"]);
  return { repoDir, stateRoot, managedTempRoot };
}

function buildCharacterizationTestPy(): string {
  return [
    "import unittest",
    "from acme import calculate_tax, compute_invoice_total",
    "",
    "class TestBillingCharacterization(unittest.TestCase):",
    "    def test_calculate_tax(self) -> None:",
    "        self.assertEqual(calculate_tax(100.0, 0.1), 10.0)",
    "        self.assertEqual(calculate_tax(0.0, 0.1), 0.0)",
    "",
    "    def test_enterprise_eu_rush_invoice(self) -> None:",
    "        total = compute_invoice_total(1000.0, 'enterprise', 'EU', rush=True)",
    "        self.assertEqual(total, 984.25)",
    "",
    "    def test_standard_domestic_small_invoice(self) -> None:",
    "        total = compute_invoice_total(20.0, 'standard', 'DOMESTIC', rush=False)",
    "        self.assertEqual(total, 29.7)",
    "",
    "if __name__ == '__main__':",
    "    unittest.main()",
    "",
  ].join("\n");
}

function buildExtractedTaxRulesPy(): string {
  return [
    "DEFAULT_TAX_RATE: float = 0.08",
    "",
    "def calculate_tax(amount: float, rate: float = 0.08) -> float:",
    "    if amount <= 0:",
    "        return 0.0",
    "    return round(amount * rate, 2)",
    "",
    "def compute_discount(subtotal: float, tier: str) -> float:",
    "    if tier == 'enterprise':",
    "        return subtotal * (0.20 if subtotal >= 1000 else 0.15 if subtotal >= 500 else 0.10)",
    "    if tier == 'gold':",
    "        return subtotal * (0.12 if subtotal >= 500 else 0.07)",
    "    return subtotal * 0.04 if tier == 'silver' else 0.0",
    "",
    "def compute_shipping(discounted: float, region: str, rush: bool) -> float:",
    "    if discounted >= 800 and not rush:",
    "        return 0.0",
    "    rates = {'EU': (12.0, 25.0), 'APAC': (15.0, 30.0), 'US': (8.0, 18.0)}",
    "    normal, fast = rates.get(region, (5.0, 10.0))",
    "    return fast if rush else normal",
    "",
    "def region_tax_rate(region: str) -> float:",
    "    return {'EU': 0.19, 'US': 0.085, 'APAC': 0.10}.get(region, DEFAULT_TAX_RATE)",
    "",
  ].join("\n");
}

function buildDecoupledLedgerPy(): string {
  return [
    "from .tax_rules import calculate_tax",
    "",
    "def record_ledger_adjustment(discounted: float, region: str) -> float:",
    "    base_fee = 2.5 if region == 'EU' else 1.0",
    "    fee_tax = calculate_tax(base_fee, 0.10)",
    "    return round(base_fee + fee_tax, 2)",
    "",
  ].join("\n");
}

function buildDecoupledBillingPy(): string {
  return [
    "from .ledger import record_ledger_adjustment",
    "from .tax_rules import (",
    "    DEFAULT_TAX_RATE,",
    "    calculate_tax,",
    "    compute_discount,",
    "    compute_shipping,",
    "    region_tax_rate,",
    ")",
    "",
    "def compute_invoice_total(subtotal: float, tier: str, region: str, rush: bool = False) -> float:",
    "    if subtotal < 0:",
    "        raise ValueError('subtotal must be non-negative')",
    "    discounted = max(0.0, subtotal - compute_discount(subtotal, tier))",
    "    shipping = compute_shipping(discounted, region, rush)",
    "    tax = calculate_tax(discounted, region_tax_rate(region))",
    "    adjustment = record_ledger_adjustment(discounted, region)",
    "    surcharge = (4.5 if rush and region != 'DOMESTIC' else 0.0) + (2.0 if tier == 'standard' and subtotal < 50 else 0.0) - (5.0 if discounted > 2000 else 0.0)",
    "    return round(max(0.0, discounted + shipping + tax + adjustment + surcharge), 2)",
    "",
  ].join("\n");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeAuth(reason: string) {
  return {
    granted: true as const,
    scope: "project_test_execution" as const,
    grantedBy: "e2e",
    reason,
  };
}

function makeEditBillingPatch(billingPath: string, oldText: string, newText: string) {
  return {
    kind: "verifiedPatch" as const,
    mode: "refactor" as const,
    intent: "general_refactor" as const,
    operations: [
      {
        kind: "edit_hunks" as const,
        path: "src/acme/billing.py",
        expectedBeforeFingerprint: computeContentFingerprint(fs.readFileSync(billingPath, "utf8")),
        hunks: [{ oldText, newText }],
      },
    ],
  };
}

async function verifyMissingToolchainScenarios(
  app: ReturnType<typeof createApplication>,
  repoDir: string,
  billingPath: string,
): Promise<string> {
  const head0 = await runGit(repoDir, ["rev-parse", "HEAD"]);
  const strictRes = await app.executeSafeRefactorStep({
    targetPath: repoDir,
    requireFullToolchain: true,
    transform: makeEditBillingPatch(billingPath, "return round(amount * rate, 2)", "return round(amount * rate, 2)  # strict"),
  });
  expect(strictRes.status).toBe("rolled_back");
  if (strictRes.status === "rolled_back") {
    expect(strictRes.reason.code).toBe("VERIFICATION_INCONCLUSIVE");
    const tc = strictRes.gateReport?.gates.find((g) => g.gateId === "typecheck");
    expect(tc?.status).toBe("skipped");
    expect(tc?.reasonCode).toBe("TOOL_NOT_AVAILABLE");
  }
  expect(await runGit(repoDir, ["rev-parse", "HEAD"])).toBe(head0);
  expect(await countWorktrees(repoDir)).toBe(1);

  const degradedRes = await app.executeSafeRefactorStep({
    targetPath: repoDir,
    transform: makeEditBillingPatch(billingPath, "return round(amount * rate, 2)", "return round(amount * rate, 2)  # degraded"),
  });
  expect(degradedRes.status).toBe("committed");
  if (degradedRes.status !== "committed") throw new Error("expected commit under default policy");
  const degradedTc = degradedRes.gateReport.gates.find((g) => g.gateId === "typecheck");
  expect(degradedTc?.status).toBe("skipped");
  expect(degradedTc?.reasonCode).toBe("TOOL_NOT_AVAILABLE");
  expect(degradedRes.gateReport.limitations.some((l) => l.includes("TOOL_NOT_AVAILABLE"))).toBe(true);
  expect(degradedRes.gateReport.limitations).toContain(PYTHON_PUBLIC_API_LIMITATION);

  const savedEvidence = await app.getEvidence({ evidenceId: degradedRes.evidenceId });
  expect(savedEvidence.ok).toBe(true);
  if (savedEvidence.ok) {
    expect(savedEvidence.value.limitations.some((l) => l.includes("TOOL_NOT_AVAILABLE"))).toBe(true);
    expect(savedEvidence.value.limitations).toContain(PYTHON_PUBLIC_API_LIMITATION);
  }
  const head1 = await runGit(repoDir, ["rev-parse", "HEAD"]);
  expect(head1).not.toBe(head0);
  return head1;
}

async function runFourWayNegativeRollbacks(params: {
  readonly app: ReturnType<typeof createApplication>;
  readonly repoDir: string;
  readonly billingPath: string;
  readonly ledgerPath: string;
  readonly headBeforeNegatives: string;
}): Promise<void> {
  const { app, repoDir, billingPath, ledgerPath, headBeforeNegatives } = params;
  const billingBytesBefore = fs.readFileSync(billingPath);
  const ledgerBytesBefore = fs.readFileSync(ledgerPath);

  const assertMainUnchanged = async (): Promise<void> => {
    expect(await runGit(repoDir, ["rev-parse", "HEAD"])).toBe(headBeforeNegatives);
    expect(Buffer.compare(fs.readFileSync(billingPath), billingBytesBefore)).toBe(0);
    expect(Buffer.compare(fs.readFileSync(ledgerPath), ledgerBytesBefore)).toBe(0);
    expect(await countWorktrees(repoDir)).toBe(1);
  };

  // Negative 1: Indentation/syntax error -> POST_WRITE_PARSE_FAILED reverse local rollback
  const syntaxFail = await app.executeSafeRefactorStep({
    targetPath: repoDir,
    executionAuthorization: makeAuth("syntax negative check"),
    transform: makeEditBillingPatch(billingPath, "    if amount <= 0:", "    if amount <= 0\n  return 0.0"),
  });
  expect(syntaxFail.status).toBe("rolled_back");
  if (syntaxFail.status === "rolled_back") {
    expect(syntaxFail.reason.code).toBe("POST_WRITE_PARSE_FAILED");
  }
  await assertMainUnchanged();

  // Negative 2: New `# type: ignore` and `except: pass` -> ArchitectureFitnessGate + actionableFeedback
  const escapeHatchFail = await app.executeSafeRefactorStep({
    targetPath: repoDir,
    executionAuthorization: makeAuth("anti-cheat negative check"),
    transform: makeEditBillingPatch(
      billingPath,
      "    return round(amount * rate, 2)",
      ["    try:", "        return round(amount * rate, 2)  # type: ignore", "    except:", "        pass", "    return 0.0"].join("\n"),
    ),
  });
  expect(escapeHatchFail.status).toBe("rolled_back");
  if (escapeHatchFail.status === "rolled_back") {
    expect(escapeHatchFail.reason.code).toBe("VERIFICATION_BLOCKED");
    const fitness = escapeHatchFail.gateReport?.gates.find((g) => g.gateId === "architecture_fitness");
    expect(fitness?.status).toBe("failed");
    expect(fitness?.reasonCode).toBe("ANTI_CHEAT_ESCAPE_HATCH_ADDED");
    expect(escapeHatchFail.gateReport?.actionableFeedback.length).toBeGreaterThan(0);
  }
  await assertMainUnchanged();

  // Negative 3: Breaking Public API parameter rename -> PublicApiGate intercepts & rolls back
  const apiBreakFail = await app.executeSafeRefactorStep({
    targetPath: repoDir,
    executionAuthorization: makeAuth("public api negative check"),
    transform: {
      kind: "verifiedPatch",
      mode: "refactor",
      intent: "general_refactor",
      operations: [
        {
          kind: "edit_hunks",
          path: "src/acme/billing.py",
          expectedBeforeFingerprint: computeContentFingerprint(fs.readFileSync(billingPath, "utf8")),
          hunks: [
            { oldText: "    rate: float = 0.08,", newText: "    tax_rate: float = 0.08," },
            { oldText: "    return round(amount * rate, 2)", newText: "    return round(amount * tax_rate, 2)" },
          ],
        },
      ],
    },
  });
  expect(apiBreakFail.status).toBe("rolled_back");
  if (apiBreakFail.status === "rolled_back") {
    expect(apiBreakFail.reason.code).toBe("VERIFICATION_BLOCKED");
    const apiGate = apiBreakFail.gateReport?.gates.find((g) => g.gateId === "public_api");
    expect(apiGate?.status).toBe("failed");
    expect(apiGate?.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
  }
  await assertMainUnchanged();

  // Negative 4: New circular import -> CYCLE_REGRESSION rollback
  const cycleRegressFail = await app.executeSafeRefactorStep({
    targetPath: repoDir,
    executionAuthorization: makeAuth("cycle regression negative check"),
    transform: {
      kind: "verifiedPatch",
      mode: "refactor",
      intent: "general_refactor",
      operations: [
        { kind: "create", path: "src/acme/cycle_a.py", content: "from .cycle_b import helper_b\ndef helper_a() -> int:\n    return 1\n" },
        { kind: "create", path: "src/acme/cycle_b.py", content: "from .cycle_a import helper_a\ndef helper_b() -> int:\n    return 2\n" },
      ],
    },
  });
  expect(cycleRegressFail.status).toBe("rolled_back");
  if (cycleRegressFail.status === "rolled_back") {
    expect(cycleRegressFail.reason.code).toBe("VERIFICATION_BLOCKED");
    const fitness = cycleRegressFail.gateReport?.gates.find((g) => g.gateId === "architecture_fitness");
    expect(fitness?.status).toBe("failed");
    expect(fitness?.reasonCode).toBe("CYCLE_REGRESSION");
  }
  await assertMainUnchanged();
}

async function runPositiveCycleBreakAndRollback(
  app: ReturnType<typeof createApplication>,
  repoDir: string,
  billingPath: string,
  ledgerPath: string,
): Promise<void> {
  const cycleBroken = await app.executeSafeRefactorStep({
    targetPath: repoDir,
    executionAuthorization: makeAuth("verify cycle break with real unittest"),
    transform: {
      kind: "verifiedPatch",
      mode: "refactor",
      intent: "break_cycle",
      operations: [
        { kind: "create", path: "src/acme/tax_rules.py", content: buildExtractedTaxRulesPy() },
        {
          kind: "replace_full",
          path: "src/acme/ledger.py",
          expectedBeforeFingerprint: computeContentFingerprint(fs.readFileSync(ledgerPath, "utf8")),
          content: buildDecoupledLedgerPy(),
        },
        {
          kind: "replace_full",
          path: "src/acme/billing.py",
          expectedBeforeFingerprint: computeContentFingerprint(fs.readFileSync(billingPath, "utf8")),
          content: buildDecoupledBillingPy(),
        },
      ],
    },
  });
  expect(cycleBroken.status).toBe("committed");
  if (cycleBroken.status !== "committed") throw new Error("expected break_cycle commit");
  expect(await countWorktrees(repoDir)).toBe(1);

  const postAnalyze = await app.analyzeWorkspace({ targetPath: repoDir });
  expect(postAnalyze.ok).toBe(true);
  if (postAnalyze.ok) {
    expect(postAnalyze.value.dependencyGraph.summary.cycleCount).toBe(0);
  }

  const rollbackRes = await app.safeRollback({
    workspacePath: repoDir,
    evidenceId: cycleBroken.evidenceId,
    apply: true,
  });
  expect(rollbackRes.ok).toBe(true);
  if (!rollbackRes.ok) throw new Error(rollbackRes.error.message);
  expect(rollbackRes.value.dryRun).toBe(false);
  expect(rollbackRes.value.revertCommitSha).not.toBeNull();
  expect(rollbackRes.value.rollbackEvidenceId).not.toBeNull();

  const rollbackEv = await app.getEvidence({ evidenceId: rollbackRes.value.rollbackEvidenceId! });
  expect(rollbackEv.ok).toBe(true);
  if (rollbackEv.ok) {
    expect(rollbackEv.value.operation).toBe("rollback");
    expect(rollbackEv.value.outcome).toBe("committed");
  }
  const afterRevertAnalyze = await app.analyzeWorkspace({ targetPath: repoDir });
  expect(afterRevertAnalyze.ok).toBe(true);
  if (afterRevertAnalyze.ok) {
    expect(afterRevertAnalyze.value.dependencyGraph.summary.cycleCount).toBe(1);
  }
}

describe("Python Control Plane E2E (L2 Toolchain Matrix + 4-Way Negative Rollback + Cycle Break + Safe Rollback)", () => {
  it("verifies deterministic 4-scenario L2 toolchain matrix across 3 OSes", async () => {
    const { repoDir, stateRoot, managedTempRoot } = await createPythonMonolithGitRepo();
    let mode: "all_missing" | "pyright_error" | "pytest_only" = "all_missing";
    let pytestExecutedCount = 0;

    const deterministicRunner: PythonProcessRunner = async (opts) => {
      if (mode === "pyright_error" && opts.command === "pyright") {
        if (opts.args[0] === "--version") return ok(makeExecOutput({ stdout: "pyright 1.1.380\n" }));
        const cwd = opts.cwd ?? repoDir;
        const billingAbs = path.join(cwd, "src", "acme", "billing.py");
        const content = fs.existsSync(billingAbs) ? fs.readFileSync(billingAbs, "utf8") : "";
        if (content.includes("TYPE_ERROR_INJECTED")) {
          return ok(
            makeExecOutput({
              exitCode: 1,
              stdout: JSON.stringify({
                generalDiagnostics: [
                  {
                    file: billingAbs,
                    severity: "error",
                    message: `Expression of type 'str' cannot be assigned to return type 'float' in ${cwd}`,
                    rule: "reportReturnType",
                    range: { start: { line: 4, character: 4 }, end: { line: 4, character: 20 } },
                  },
                ],
              }),
            }),
          );
        }
        return ok(makeExecOutput({ exitCode: 0, stdout: JSON.stringify({ generalDiagnostics: [] }) }));
      }
      if (mode === "pytest_only" && opts.command === "pytest") {
        if (opts.args[0] === "--version") return ok(makeExecOutput({ stdout: "pytest 8.3.1\n" }));
        pytestExecutedCount += 1;
        return ok(makeExecOutput({ exitCode: 0, stdout: "1 passed\n" }));
      }
      return err({ code: "SPAWN_FAILED", message: `Not found: ${opts.command}`, systemCode: "ENOENT" });
    };

    const app = createApplication({
      storageMode: "file",
      stateRoot,
      sandboxOptions: { managedTempRoot },
      languageAdapters: [createPythonLanguageAdapter({ verification: { processRunner: deterministicRunner } })],
    });
    const billingPath = path.join(repoDir, "src", "acme", "billing.py");
    const head1 = await verifyMissingToolchainScenarios(app, repoDir, billingPath);

    mode = "pyright_error";
    const typeErrRes = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: makeEditBillingPatch(billingPath, "return round(amount * rate, 2)  # degraded", "return 'TYPE_ERROR_INJECTED'"),
    });
    expect(typeErrRes.status).toBe("rolled_back");
    if (typeErrRes.status === "rolled_back") {
      expect(typeErrRes.reason.code).toBe("VERIFICATION_BLOCKED");
      const tc = typeErrRes.gateReport?.gates.find((g) => g.gateId === "typecheck");
      expect(tc?.status).toBe("failed");
      expect(tc?.reasonCode).toBe("NEW_TYPE_ERRORS");
      expect(JSON.stringify(tc)).not.toContain(repoDir);
    }
    expect(await runGit(repoDir, ["rev-parse", "HEAD"])).toBe(head1);

    mode = "pytest_only";
    const unauthRes = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "verifiedPatch",
        mode: "lock_behavior",
        intent: "add_characterization_tests",
        operations: [{ kind: "create", path: "tests/test_smoke.py", content: "def test_ok():\n    assert 1 == 1\n" }],
      },
    });
    expect(unauthRes.status).toBe("rolled_back");
    if (unauthRes.status === "rolled_back") {
      expect(unauthRes.reason.code).toBe("VERIFICATION_REQUIRES_APPROVAL");
      const testGate = unauthRes.gateReport?.gates.find((g) => g.gateId === "project_tests");
      expect(testGate?.status).toBe("needs_approval");
      expect(testGate?.reasonCode).toBe("EXECUTION_AUTHORIZATION_REQUIRED");
    }
    expect(pytestExecutedCount).toBe(0);
    expect(await runGit(repoDir, ["rev-parse", "HEAD"])).toBe(head1);
    expect(await countWorktrees(repoDir)).toBe(1);
  }, 60_000);

  it("runs complete Python monolith loop: lock_behavior -> 4-way negative rollbacks + format-only pass -> positive cycle break -> safeRollback", async () => {
    const { repoDir, stateRoot, managedTempRoot } = await createPythonMonolithGitRepo();
    const hybridRunner: PythonProcessRunner = async (opts) => {
      const base = path.basename(opts.command).toLowerCase();
      const blockedTools = ["pyright", "mypy", "pytest"];
      if (blockedTools.some((t) => base.startsWith(t) || opts.args.includes(t))) {
        return err({ code: "SPAWN_FAILED", message: "Disabled for deterministic E2E.", systemCode: "ENOENT" });
      }
      return runProcess(opts);
    };

    const app = createApplication({
      storageMode: "file",
      stateRoot,
      sandboxOptions: { managedTempRoot },
      languageAdapters: [createPythonLanguageAdapter({ verification: { processRunner: hybridRunner } })],
    });

    const planned = await app.planRefactor({ targetPath: repoDir });
    expect(planned.ok).toBe(true);
    if (!planned.ok) throw new Error(planned.error.message);
    const lockOrder = planned.value.plan.workOrders.find((wo) => wo.recommendedMode === "lock_behavior");
    const breakOrder = planned.value.plan.workOrders.find((wo) => wo.recommendedIntent === "break_cycle");
    expect(lockOrder!.priority).toBeLessThan(breakOrder!.priority);

    const billingPath = path.join(repoDir, "src", "acme", "billing.py");
    const ledgerPath = path.join(repoDir, "src", "acme", "ledger.py");
    const head0 = await runGit(repoDir, ["rev-parse", "HEAD"]);
    const lockBlockedProd = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      executionAuthorization: makeAuth("characterization tests"),
      transform: {
        kind: "verifiedPatch",
        mode: "lock_behavior",
        intent: "add_characterization_tests",
        operations: [
          {
            kind: "edit_hunks",
            path: "src/acme/billing.py",
            expectedBeforeFingerprint: computeContentFingerprint(fs.readFileSync(billingPath, "utf8")),
            hunks: [{ oldText: "DEFAULT_TAX_RATE: float = 0.08", newText: "DEFAULT_TAX_RATE: float = 0.09" }],
          },
        ],
      },
    });
    expect(lockBlockedProd.status).toBe("blocked");
    if (lockBlockedProd.status === "blocked") {
      expect(lockBlockedProd.reason.code).toBe("LOCK_BEHAVIOR_NON_TEST_FILE_FORBIDDEN");
    }
    expect(await runGit(repoDir, ["rev-parse", "HEAD"])).toBe(head0);

    const lockCommitted = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      executionAuthorization: makeAuth("run python characterization tests"),
      transform: {
        kind: "verifiedPatch",
        mode: "lock_behavior",
        intent: "add_characterization_tests",
        operations: [{ kind: "create", path: "tests/test_characterization.py", content: buildCharacterizationTestPy() }],
      },
    });
    expect(lockCommitted.status).toBe("committed");
    if (lockCommitted.status !== "committed") throw new Error("expected lock_behavior commit");
    expect(lockCommitted.gateReport.gates.find((g) => g.gateId === "project_tests")?.status).toBe("passed");

    const formatOnlyRes = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      executionAuthorization: makeAuth("format-only verification"),
      transform: makeEditBillingPatch(
        billingPath,
        "def calculate_tax(amount: float, rate: float = 0.08) -> float:",
        ["def calculate_tax(", "    amount: float,  # taxable base", "    rate: float = 0.08,", ") -> float:"].join("\n"),
      ),
    });
    expect(formatOnlyRes.status).toBe("committed");
    const headBeforeNegatives = await runGit(repoDir, ["rev-parse", "HEAD"]);

    await runFourWayNegativeRollbacks({ app, repoDir, billingPath, ledgerPath, headBeforeNegatives });
    await runPositiveCycleBreakAndRollback(app, repoDir, billingPath, ledgerPath);
  }, 90_000);
});
