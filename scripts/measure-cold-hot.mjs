#!/usr/bin/env node
/**
 * Cold / hot measurement for the Tier 0 read-only analyze path.
 *
 * - cold: first `fasc analyze` run against a brand-new state root (no persisted
 *   analysis snapshot cache entry).
 * - hot:  the immediately following run against the same state root and an
 *   unchanged workspace revision (persisted snapshot cache entry present).
 *
 * The measurement never executes target-repository code, never installs
 * dependencies and never touches a network resource. It only runs the built
 * `fasc` CLI against an in-repo synthetic fixture copied into an isolated
 * temporary Git repository.
 *
 * Usage:
 *   npm run build
 *   node scripts/measure-cold-hot.mjs --pairs 3 --write tests/regression/baseline/cold-hot-initial.json
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = path.join(REPO_ROOT, "dist", "composition", "cliEntry.js");
const DEFAULT_FIXTURE = "fixtures/polyglot-ecommerce-sample";
const DEFAULT_PAIRS = 3;
const SCHEMA_VERSION = "1.0";

function parseArgs(argv) {
  const options = { fixture: DEFAULT_FIXTURE, pairs: DEFAULT_PAIRS, write: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = argv[index + 1];
    if (arg === "--fixture" && next !== undefined) {
      options.fixture = next;
      index += 1;
    } else if (arg === "--pairs" && next !== undefined) {
      const parsed = Number.parseInt(next, 10);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error("--pairs must be a positive integer.");
      }
      options.pairs = parsed;
      index += 1;
    } else if (arg === "--write" && next !== undefined) {
      options.write = next;
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[middle];
  }
  return Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

function countCacheFiles(stateRoot) {
  const cacheRoot = path.join(stateRoot, "cache");
  if (!fs.existsSync(cacheRoot)) {
    return 0;
  }
  let total = 0;
  for (const repoHash of fs.readdirSync(cacheRoot)) {
    const repoDir = path.join(cacheRoot, repoHash);
    if (!fs.statSync(repoDir).isDirectory()) continue;
    total += fs.readdirSync(repoDir).filter((name) => name.endsWith(".json")).length;
  }
  return total;
}

function prepareIsolatedRepo(fixtureDir) {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-cold-hot-"));
  const repoDir = path.join(outer, "repo");
  fs.cpSync(path.join(REPO_ROOT, fixtureDir), repoDir, { recursive: true });
  const git = (args) => execFileSync("git", args, { cwd: repoDir, stdio: "ignore" });
  git(["init", "-b", "main"]);
  git(["config", "core.autocrlf", "false"]);
  git(["config", "user.name", "Fasc Cold Hot Measurement"]);
  git(["config", "user.email", "measure@fasc.local"]);
  git(["add", "."]);
  git(["commit", "-m", "chore: cold-hot measurement fixture"]);
  return { outer, repoDir };
}

function runAnalyze(repoDir, stateRoot) {
  const startedAt = process.hrtime.bigint();
  const result = spawnSync(process.execPath, [CLI_ENTRY, "analyze", repoDir, "--json"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: { ...process.env, FASC_STATE_DIR: stateRoot },
  });
  const durationMs = Number((process.hrtime.bigint() - startedAt) / 1_000_000n);
  if (result.status !== 0) {
    throw new Error(
      `fasc analyze exited with ${String(result.status)}: ${(result.stderr ?? "").slice(0, 500)}`,
    );
  }
  const parsed = JSON.parse(result.stdout);
  return { durationMs, parsed, stdoutBytes: Buffer.byteLength(result.stdout, "utf8") };
}

function measure(fixtureDir, pairs) {
  const { outer, repoDir } = prepareIsolatedRepo(fixtureDir);
  const coldMs = [];
  const hotMs = [];
  const cacheCounts = [];
  let outputsIdentical = true;
  try {
    for (let pair = 0; pair < pairs; pair += 1) {
      const stateRoot = path.join(outer, `state-${String(pair)}`);
      const cold = runAnalyze(repoDir, stateRoot);
      const cacheAfterCold = countCacheFiles(stateRoot);
      const hot = runAnalyze(repoDir, stateRoot);
      const cacheAfterHot = countCacheFiles(stateRoot);
      coldMs.push(cold.durationMs);
      hotMs.push(hot.durationMs);
      cacheCounts.push({ cacheAfterCold, cacheAfterHot });
      if (JSON.stringify(cold.parsed) !== JSON.stringify(hot.parsed)) {
        outputsIdentical = false;
      }
    }
  } finally {
    fs.rmSync(outer, { recursive: true, force: true });
  }
  return { coldMs, hotMs, cacheCounts, outputsIdentical };
}

function readBaselineCommit() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

function buildReport(options) {
  const measured = measure(options.fixture, options.pairs);
  const coldMedianMs = median(measured.coldMs);
  const hotMedianMs = median(measured.hotMs);
  return {
    schemaVersion: SCHEMA_VERSION,
    measurement: "analyze-cli-cold-hot",
    baselineCommit: readBaselineCommit(),
    entryPoint: "fasc analyze <fixture> --json",
    tier: "Tier 0 read-only analysis (no target-repository code execution)",
    fixture: options.fixture,
    parameters: {
      pairs: options.pairs,
      coldStateRoot: "fresh per pair",
      hotStateRoot: "same state root as the paired cold run",
      workspaceRevision: "unchanged between cold and hot",
    },
    samples: {
      coldMs: measured.coldMs,
      hotMs: measured.hotMs,
      cacheFileCounts: measured.cacheCounts,
    },
    summary: {
      coldMedianMs,
      hotMedianMs,
      speedupRatio: hotMedianMs === 0 ? null : Number((coldMedianMs / hotMedianMs).toFixed(2)),
      coldHotOutputIdentical: measured.outputsIdentical,
    },
    notes: [
      "Durations are wall-clock milliseconds of a full CLI subprocess and are machine dependent.",
      "No absolute paths, host names or environment values are recorded; only the repository-relative fixture id.",
      "Cold and hot runs read the same isolated temporary Git repository and never execute target-repository code.",
    ],
  };
}

function main() {
  if (!fs.existsSync(CLI_ENTRY)) {
    process.stderr.write("Error [BUILD_REQUIRED]: run `npm run build` before measuring.\n");
    process.exitCode = 1;
    return;
  }
  const options = parseArgs(process.argv.slice(2));
  const report = buildReport(options);
  const serialized = `${JSON.stringify(report, null, 2)}\n`;
  if (options.write !== null) {
    const target = path.resolve(REPO_ROOT, options.write);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, serialized, "utf8");
    process.stdout.write(`Wrote ${options.write}\n`);
    return;
  }
  process.stdout.write(serialized);
}

main();
