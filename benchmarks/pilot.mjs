#!/usr/bin/env node
// Read-only pilot. Sources must already be checked out at the locked commits.
import { spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, relative, isAbsolute, sep } from "node:path";
import { createHash } from "node:crypto";

const [root, executable, output, revision, reference] = process.argv.slice(2);
if (!root || !executable || !output || !revision) {
  throw new Error("Usage: node benchmarks/pilot.mjs <checkout-root> <cliEntry.js> <new-report.json> <build-id> [baseline.json]");
}
const samples = JSON.parse(readFileSync(new URL("./pilot.lock.json", import.meta.url), "utf8"));
const cli = realpathSync(executable);
const tempRoot = realpathSync(tmpdir());
const options = { encoding: "utf8", timeout: 120_000, maxBuffer: 32 * 1024 * 1024,
  windowsHide: true, shell: false };
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(PATH|SystemRoot|PATHEXT|TEMP|TMP|HOME|USERPROFILE|WINDIR|COMSPEC)$/i.test(key)));
env.GIT_OPTIONAL_LOCKS = "0";
env.GIT_TERMINAL_PROMPT = "0";

function check(dir, sha) {
  function git(args) {
    const r = spawnSync("git", ["-c", "core.fsmonitor=false", ...args], { ...options, env, cwd: dir });
    return r.status === 0 ? r.stdout.trim() : null;
  }
  return git(["rev-parse", "--show-prefix"]) === "" && git(["rev-parse", "HEAD"]) === sha &&
    git(["status", "--porcelain", "-uall"]) === "";
}

function probe(sample, command, state) {
  const dir = resolve(root, sample.repo);
  const key = sample.owner + "/" + sample.repo;
  const row = { key, sha: sample.commitSha, command };
  if (!check(dir, sample.commitSha)) return { ...row, status: "UNAVAILABLE_OR_DIRTY" };
  const t0 = performance.now();
  const r = spawnSync(process.execPath, [cli, command, dir, "--json"], {
    ...options, cwd: state, env: { ...env, FASC_STATE_DIR: join(state, sample.repo, command) },
  });
  const ms = Math.round(performance.now() - t0);
  const facts = { ...row, ms, exit: r.status };
  if (!check(dir, sample.commitSha)) return { ...facts, status: "WORKSPACE_DRIFT" };
  if (r.status !== 0) return { ...facts, status: r.error?.code ?? "CLI_ERROR",
    reason: r.stderr?.match(/\[([A-Z_]+)\]/)?.[1] ?? null };
  let data;
  try { data = JSON.parse(r.stdout); } catch { return { ...facts, status: "INVALID_JSON" }; }
  const projects = data?.workspace?.projects ?? data?.projects;
  const graph = data?.dependencyGraph?.summary;
  const languageFound = Array.isArray(projects) && projects.some(p => p.language === sample.language);
  const analyzed = Number.isInteger(graph?.fileCount) && graph.fileCount > 0 &&
    Number.isInteger(graph.edgeCount) && graph.edgeCount >= 0;
  const usable = command === "discover" ? languageFound : analyzed;
  return { ...facts, status: usable ? "OBSERVED" : "NO_EXPECTED_FACTS",
    projects: projects?.length ?? null, files: graph?.fileCount ?? null, edges: graph?.edgeCount ?? null,
    limitations: data?.limitations?.length ?? null };
}
function compare(rows, baseline) {
  const fields = ["status", "projects", "files", "edges", "limitations"];
  if (baseline.schema !== 1 || !Array.isArray(baseline.rows) || baseline.rows.length !== rows.length) {
    throw new Error("Expected a schema 1 report with the same sample size");
  }
  return rows.flatMap(row => {
    const matches = baseline.rows.filter(b => b.key === row.key && b.sha === row.sha && b.command === row.command);
    if (matches.length !== 1 || matches[0].status !== "OBSERVED") {
      throw new Error("Missing, duplicate or unsuccessful baseline for " + row.key + " " + row.command);
    }
    const before = matches[0];
    return fields.filter(k => row[k] !== before[k]).map(k => ({
      key: row.key, command: row.command, field: k, baseline: before[k], candidate: row[k],
    }));
  });
}

const baseline = reference ? JSON.parse(readFileSync(reference, "utf8")) : undefined;
const dest = join(realpathSync(dirname(resolve(output))), basename(output));
for (const row of samples) {
  if (!/^[a-z0-9-]+$/i.test(row.repo)) throw new Error("Invalid project directory");
  const rel = relative(realpathSync(resolve(root, row.repo)), dest);
  if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep)) {
    throw new Error("Keep reports outside checkouts");
  }
}
const state = mkdtempSync(join(tempRoot, "fasc-pilot-"));
let rows;
try {
  rows = samples.flatMap(s => ["discover", "analyze"].map(op => probe(s, op, state)));
} finally {
  if (!/^fasc-pilot-[a-zA-Z0-9]+$/.test(relative(tempRoot, realpathSync(state)))) throw new Error("Unexpected state path");
  rmSync(state, { recursive: true, force: true, maxRetries: 5 });
}
const report = { schema: 1, revision, node: process.version, platform: process.platform, arch: process.arch,
  cliSha256: createHash("sha256").update(readFileSync(cli)).digest("hex"), rows,
  ...(baseline ? { baselineRevision: baseline.revision, differences: compare(rows, baseline) } : {}) };
writeFileSync(dest, JSON.stringify(report, null, 2) + "\n", {flag: "wx"});
console.table(rows);
if (rows.some(r => r.status !== "OBSERVED")) process.exitCode = 1;
else if (report.differences?.length) {
  console.table(report.differences);
  process.exitCode = 2;
}
