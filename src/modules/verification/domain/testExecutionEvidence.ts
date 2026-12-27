type Runner = "node" | "jest_vitest_text" | "jest_vitest" | "go" | "unittest" | "pytest" | "unknown";

export interface TestExecutionEvidence {
  readonly runner: Runner;
  readonly evidenceKind: "structured_report" | "runner_summary" | "exit_code_only" | "invalid_report";
  readonly executedTests: number | null;
  readonly passedTests: number | null;
  readonly failedTests: number | null;
  readonly skippedTests: number | null;
}

function unknown(invalid = false): TestExecutionEvidence {
  return {
    runner: "unknown", evidenceKind: invalid ? "invalid_report" : "exit_code_only",
    executedTests: null, passedTests: null, failedTests: null, skippedTests: null,
  };
}

function counts(runner: Runner, passed: number, failed: number, skipped: number, total = passed + failed + skipped)
  : TestExecutionEvidence {
  if (![passed, failed, skipped, total].every(n => Number.isSafeInteger(n) && n >= 0)
    || passed + failed + skipped !== total) return unknown(true);
  return {
    runner, evidenceKind: runner === "go" || runner === "jest_vitest" ? "structured_report" : "runner_summary",
    executedTests: passed + failed, passedTests: passed, failedTests: failed, skippedTests: skipped,
  };
}

function parseNode(text: string): TestExecutionEvidence | undefined {
  const values = new Map<string, number>();
  for (const [, key, value] of text.matchAll(/^(?:#|ℹ|i) (tests|pass|fail|skipped|todo|cancelled) (\d+)\s*$/gm)) {
    if (!key || values.has(key)) return unknown(true);
    values.set(key, Number(value));
  }
  if (!values.has("tests")) return undefined;
  return counts("node", values.get("pass") ?? NaN,
    (values.get("fail") ?? NaN) + (values.get("cancelled") ?? 0),
    (values.get("skipped") ?? 0) + (values.get("todo") ?? 0), values.get("tests"));
}

function parsePython(text: string): TestExecutionEvidence | undefined {
  const unit = /^Ran (\d+) tests? in [\d.]+s\s+OK(?: \(skipped=(\d+)\))?\s*$/m.exec(text);
  if (unit) {
    const skipped = Number(unit[2] ?? 0);
    return counts("unittest", Number(unit[1]) - skipped, 0, skipped);
  }
  const summary = /^=*\s*((?:\d+ (?:passed|failed|skipped|errors?|xfailed|xpassed|deselected|warnings?)(?:, )?)+) in [\d.]+s\s*=*$/m.exec(text);
  if (!summary?.[1]) return undefined;
  const totals = new Map<string, number>();
  for (const [, amount, key] of summary[1].matchAll(/(\d+) (\w+)/g)) {
    if (!key || totals.has(key)) return unknown(true);
    totals.set(key, Number(amount));
  }
  const sum = (...keys: string[]) => keys.reduce((n, key) => n + (totals.get(key) ?? 0), 0);
  return counts("pytest", sum("passed", "xpassed"), sum("failed", "error", "errors"), sum("skipped", "xfailed"));
}

function parseJsSummary(text: string): TestExecutionEvidence | undefined {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(line => /^Tests:?\s+\d/.test(line));
  if (lines.length === 0) return undefined;
  const summary = lines[0]?.match(/^Tests:?\s+(.+?)(?:, (\d+) total| \((\d+)\))$/);
  if (!summary?.[1] || lines.length !== 1) return unknown(true);
  const totals = new Map<string, number>();
  for (const part of summary[1].split(/, | \| /)) {
    const item = /^(\d+) (passed|failed|skipped|todo)$/.exec(part);
    if (!item?.[2] || totals.has(item[2])) return unknown(true);
    totals.set(item[2], Number(item[1]));
  }
  return counts("jest_vitest_text", totals.get("passed") ?? 0, totals.get("failed") ?? 0,
    (totals.get("skipped") ?? 0) + (totals.get("todo") ?? 0), Number(summary[2] ?? summary[3]));
}

function parseJson(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function parseJest(text: string): TestExecutionEvidence | undefined {
  if (!/"num(?:Total|Passed|Failed)Tests"\s*:/.test(text)) return undefined;
  const report = parseJson(text.slice(text.indexOf("{")));
  if (!report) return unknown(true);
  const field = (key: string) => typeof report[key] === "number" ? report[key] : NaN;
  const pending = field("numPendingTests");
  const todo = "numTodoTests" in report ? field("numTodoTests") : 0;
  const result = counts("jest_vitest", field("numPassedTests"), field("numFailedTests"),
    pending + todo, field("numTotalTests"));
  return report.success === false && result.failedTests === 0 ? unknown(true) : result;
}

function parseGo(text: string): TestExecutionEvidence | undefined {
  if (!/^\{.*"Action":/m.test(text)) return undefined;
  const finished = new Set<string>();
  const seen = new Set<string>();
  let passed = 0, failed = 0, skipped = 0;
  for (const line of text.split(/\r?\n/)) {
    const event = parseJson(line);
    if (!event || typeof event.Package !== "string" || typeof event.Action !== "string") return unknown(true);
    const pkg = event.Package;
    seen.add(pkg);
    if (finished.has(pkg)) return unknown(true);
    if (!["pass", "fail", "skip"].includes(event.Action)) continue;
    if (event.Test === undefined) {
      if (event.Action === "fail") return unknown(true);
      finished.add(pkg);
    } else if (event.Action === "pass") passed++;
    else if (event.Action === "fail") failed++;
    else skipped++;
  }
  return seen.size === finished.size ? counts("go", passed, failed, skipped) : unknown(true);
}

// Only inspect this invocation's bounded streams. Never load reports from the candidate tree.
export function readTestExecutionEvidence(output: {
  readonly stdout: string;
  readonly stderr: string;
  readonly outputTruncated: boolean;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
}): TestExecutionEvidence {
  if (output.outputTruncated || output.stdoutTruncated || output.stderrTruncated) return unknown();
  const reports: TestExecutionEvidence[] = [];
  for (const raw of [output.stdout, output.stderr]) {
    const text = raw.trim();
    if (!text) continue;
    if (/^(?:=* *no tests ran in [\d.]+s *=*|No tests? (?:files )?found\b.*|.*\[no test files\])$/im.test(text)) {
      reports.push(counts("unknown", 0, 0, 0));
      continue;
    }
    const result = parseGo(text) ?? parseJest(text) ?? parseNode(text) ?? parseJsSummary(text) ?? parsePython(text);
    if (result) reports.push(result);
  }
  return reports.length > 1 ? unknown(true) : reports[0] ?? unknown();
}
