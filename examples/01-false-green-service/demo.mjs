import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const exampleDir = path.dirname(fileURLToPath(import.meta.url));
const cliEntry = path.resolve(exampleDir, "../../dist/composition/cliEntry.js");

if (!fs.existsSync(cliEntry)) {
  console.error("Missing dist/composition/cliEntry.js. Run `npm run build` from the repo root first.");
  process.exit(1);
}

function createTempRepo(smokeCode) {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-ex01-repo-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-ex01-state-"));
  for (const rel of ["package.json", "tsconfig.json", "src", "scripts", "tests", ".fasc", "patches"]) {
    fs.cpSync(path.join(exampleDir, rel), path.join(repoDir, rel), { recursive: true });
  }
  fs.writeFileSync(path.join(repoDir, "tests/smoke.mjs"), smokeCode, "utf8");
  execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "fasc-demo"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "demo@fasc.local"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: repoDir, stdio: "ignore" });
  return { repoDir, stateDir };
}

function runFascPatch(repoDir, stateDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        cliEntry,
        "refactor",
        "patch",
        repoDir,
        "--patch-file",
        path.join(repoDir, "patches/break-to-500.json"),
        "--test-target",
        "managed-service",
        "--service-profile-id",
        "api",
        "--allow-exec",
        "--allow-managed-service",
        "--json",
      ],
      {
        env: { ...process.env, FASC_STATE_DIR: stateDir, FASC_LOCK_COORDINATION_DIR: stateDir },
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (!stdout.trim()) {
        reject(new Error(`fasc returned no stdout (code=${code}): ${stderr}`));
        return;
      }
      resolve({ exitCode: code ?? 1, outcome: JSON.parse(stdout) });
    });
  });
}

const staleServer = http.createServer((_req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ status: 200, source: "stale-main-server" }));
});

await new Promise((resolve) => staleServer.listen(0, "127.0.0.1", resolve));
const address = staleServer.address();
const stalePort = typeof address === "object" && address !== null ? address.port : 0;
const tempDirs = [];

try {
  console.log(`=== Example 01: Catching False-Green Service Tests (stale 200 server on 127.0.0.1:${stalePort}) ===\n`);

  // Case A: Candidate patched to return 500 while stale main server keeps returning 200 OK.
  const caseA = createTempRepo(
    `const base = process.env.BASE || "http://127.0.0.1:${stalePort}";\n` +
      `const r = await fetch(base + "/status");\n` +
      `if (!r.ok) { console.error("HTTP " + r.status); process.exit(1); }\n`,
  );
  tempDirs.push(caseA.repoDir, caseA.stateDir);
  const runA = await runFascPatch(caseA.repoDir, caseA.stateDir);
  const gateA = runA.outcome.gateReport?.gates?.find((g) => g.gateId === "project_tests");
  const mainAfterA = fs.readFileSync(path.join(caseA.repoDir, "src/index.ts"), "utf8").trim();

  console.log("[Case A] Stale server returns 200 OK, candidate returns 500 (test uses BASE via loopback witness proxy):");
  console.log(`  outcome.status      = ${runA.outcome.status}`);
  console.log(`  project_tests.gate  = ${gateA?.status} (${gateA?.reasonCode})`);
  console.log(`  provenance.binding  = ${gateA?.details?.provenance?.targetBinding}`);
  console.log(`  gate.summary        = ${gateA?.summary}`);
  console.log(`  main src/index.ts   = ${mainAfterA.replace(/\n/g, " ")} (rolled back cleanly)\n`);

  if (
    runA.outcome.status !== "rolled_back" ||
    gateA?.reasonCode !== "TEST_EXIT_NON_ZERO" ||
    gateA?.details?.provenance?.targetBinding !== "verified" ||
    !mainAfterA.includes("return 200")
  ) {
    throw new Error("Case A assertion failed");
  }

  // Case B: Smoke test ignores BASE and hits the stale 200 OK server directly (exits 0 -> false green!).
  const caseB = createTempRepo(
    `const r = await fetch("http://127.0.0.1:${stalePort}/status", { headers: { connection: "close" } });\n` +
      `if (!r.ok) process.exit(1);\n` +
      `console.log("False-green test exited 0 against stale 200 server");\n`,
  );
  tempDirs.push(caseB.repoDir, caseB.stateDir);
  const runB = await runFascPatch(caseB.repoDir, caseB.stateDir);
  const gateB = runB.outcome.gateReport?.gates?.find((g) => g.gateId === "project_tests");
  const mainAfterB = fs.readFileSync(path.join(caseB.repoDir, "src/index.ts"), "utf8").trim();

  console.log("[Case B] Smoke test IGNORES BASE and hits stale 200 OK server (test exits 0, classic false green!):");
  console.log(`  outcome.status      = ${runB.outcome.status}`);
  console.log(`  project_tests.gate  = ${gateB?.status} (${gateB?.reasonCode})`);
  console.log(`  provenance.binding  = ${gateB?.details?.provenance?.targetBinding}`);
  console.log(`  gate.summary        = ${gateB?.summary}`);
  console.log(`  main src/index.ts   = ${mainAfterB.replace(/\n/g, " ")} (rolled back cleanly)`);

  if (
    runB.outcome.status !== "rolled_back" ||
    gateB?.reasonCode !== "TEST_TARGET_UNVERIFIED" ||
    gateB?.details?.provenance?.targetBinding !== "unverified" ||
    !mainAfterB.includes("return 200")
  ) {
    throw new Error("Case B assertion failed");
  }
} finally {
  staleServer.closeAllConnections?.();
  await new Promise((resolve) => staleServer.close(resolve));
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
