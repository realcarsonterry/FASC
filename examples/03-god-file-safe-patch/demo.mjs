import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const exampleDir = path.dirname(fileURLToPath(import.meta.url));
const cliEntry = path.resolve(exampleDir, "../../dist/composition/cliEntry.js");

if (!fs.existsSync(cliEntry)) {
  console.error("Missing dist/composition/cliEntry.js. Run `npm run build` from the repo root first.");
  process.exit(1);
}

function createTempRepo() {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-ex03-repo-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-ex03-state-"));
  for (const rel of ["package.json", "tsconfig.json", "src", "tests", "patches"]) {
    fs.cpSync(path.join(exampleDir, rel), path.join(repoDir, rel), { recursive: true });
  }
  execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "fasc-demo"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "demo@fasc.local"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: repoDir, stdio: "ignore" });
  return { repoDir, stateDir };
}

function runPatch(repoDir, stateDir, patchFilePath) {
  const res = spawnSync(
    process.execPath,
    [cliEntry, "refactor", "patch", repoDir, "--patch-file", patchFilePath, "--allow-exec", "--json"],
    {
      encoding: "utf8",
      env: { ...process.env, FASC_STATE_DIR: stateDir, FASC_LOCK_COORDINATION_DIR: stateDir },
    },
  );
  if (!res.stdout.trim()) {
    throw new Error(`fasc returned no stdout (code=${res.status}): ${res.stderr}`);
  }
  return JSON.parse(res.stdout);
}

const tempDirs = [];
try {
  console.log("=== Example 03: 3,000-Line God File — Surgical 2-Line Patch vs Full Rewrite ===\n");

  // Case A: Surgical edit_hunks changing line 3 and line 2998 in a 3,000-line file -> exact 4 changed lines (2 removed + 2 added) -> committed!
  const caseA = createTempRepo();
  tempDirs.push(caseA.repoDir, caseA.stateDir);
  const runA = runPatch(caseA.repoDir, caseA.stateDir, path.join(caseA.repoDir, "patches/surgical-two-lines.json"));
  const changedLinesA = runA.receipt?.totalChangedLines ?? runA.plan?.blastRadiusSummary?.totalChangedLines;

  console.log("[Case A] Surgical `edit_hunks` touching 2 distant lines (line 3 & line 2998) in 3,000-line src/godFile.ts:");
  console.log(`  outcome.status    = ${runA.status}`);
  console.log(`  totalChangedLines = ${changedLinesA} (exact Myers line diff: 2 removed + 2 added, well under 600-line cap)`);
  console.log(`  mergedCommitSha   = ${runA.mergedCommitSha ?? "none"}\n`);

  if (runA.status !== "committed" || changedLinesA !== 4) {
    throw new Error(`Case A assertion failed: status=${runA.status}, changedLines=${changedLinesA}`);
  }

  // Case B: Full same-length rewrite (3,000 lines replaced with 3,000 rewritten lines -> 6,000 changed lines > 600-line default cap) -> rejected!
  const caseB = createTempRepo();
  tempDirs.push(caseB.repoDir, caseB.stateDir);
  const original = fs.readFileSync(path.join(caseB.repoDir, "src/godFile.ts"), "utf8");
  const rewrittenLines = original
    .replace(/\r\n/g, "\n")
    .trimEnd()
    .split("\n")
    .map((line) => `${line} // rewritten`);
  const rewritePatchPath = path.join(caseB.repoDir, "full-rewrite.json");
  fs.writeFileSync(
    rewritePatchPath,
    JSON.stringify(
      {
        mode: "refactor",
        intent: "general_refactor",
        operations: [
          {
            kind: "replace_full",
            path: "src/godFile.ts",
            expectedBeforeFingerprint: "313cc9a0b4122ee14ffad8529931c17c093a7c04181a970d45ac0e9ef1eebc9b",
            content: `${rewrittenLines.join("\n")}\n`,
          },
        ],
      },
      null,
      2,
    ),
    "utf8",
  );
  // Keep rewritePatchPath outside git worktree dirty check by storing it in stateDir
  const externalPatchPath = path.join(caseB.stateDir, "full-rewrite.json");
  fs.renameSync(rewritePatchPath, externalPatchPath);

  const runB = runPatch(caseB.repoDir, caseB.stateDir, externalPatchPath);
  const reasonB = runB.reason ?? runB.error;

  console.log("[Case B] Full same-length `replace_full` rewrite of all 3,000 lines (still 3,000 lines, 6,000 diff lines):");
  console.log(`  outcome.status    = ${runB.status}`);
  console.log(`  reason.code       = ${reasonB?.code}`);
  console.log(`  reason.message    = ${reasonB?.message}`);

  if (runB.status !== "failed" && runB.status !== "blocked") {
    throw new Error(`Case B expected rejection, got ${runB.status}`);
  }
  if (reasonB?.code !== "BLAST_RADIUS_EXCEEDED" && reasonB?.code !== "DIFF_BUDGET_EXCEEDED") {
    throw new Error(`Case B unexpected error code: ${reasonB?.code}`);
  }
} finally {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
