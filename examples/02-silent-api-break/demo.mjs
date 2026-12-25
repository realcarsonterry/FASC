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
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-ex02-repo-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-ex02-state-"));
  for (const rel of ["package.json", "tsconfig.json", "src", "patches"]) {
    fs.cpSync(path.join(exampleDir, rel), path.join(repoDir, rel), { recursive: true });
  }
  execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "fasc-demo"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "demo@fasc.local"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: repoDir, stdio: "ignore" });
  return { repoDir, stateDir };
}

function runPatch(repoDir, stateDir, patchRelPath) {
  const res = spawnSync(
    process.execPath,
    [cliEntry, "refactor", "patch", repoDir, "--patch-file", path.join(repoDir, patchRelPath), "--json"],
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

const { repoDir, stateDir } = createTempRepo();
try {
  console.log("=== Example 02: Catching Silent TypeScript Public API Breaks ===\n");

  const runA = runPatch(repoDir, stateDir, "patches/narrow-visibility.json");
  const typeA = runA.gateReport?.gates?.find((g) => g.gateId === "typecheck");
  const apiA = runA.gateReport?.gates?.find((g) => g.gateId === "public_api");
  const changedA = (apiA?.details?.changed ?? []).map((e) => e.name);

  console.log("[Case A] Narrow exported class member `public apiToken` -> `private apiToken`:");
  console.log(`  typecheck gate   = ${typeA?.status} (tsc sees 0 errors inside the package!)`);
  console.log(`  public_api gate  = ${apiA?.status} (${apiA?.reasonCode})`);
  console.log(`  changed exports  = [${changedA.join(", ")}]`);
  console.log(`  outcome.status   = ${runA.status}`);
  console.log(
    `  main billing.ts  = ${fs.readFileSync(path.join(repoDir, "src/billing.ts"), "utf8").includes("public apiToken") ? "public apiToken preserved" : "MODIFIED"}\n`,
  );

  if (runA.status !== "rolled_back" || typeA?.status !== "passed" || apiA?.reasonCode !== "BREAKING_PUBLIC_API_CHANGE" || !changedA.includes("BillingClient")) {
    throw new Error("Case A assertion failed");
  }

  const runB = runPatch(repoDir, stateDir, "patches/strip-runtime-values.json");
  const typeB = runB.gateReport?.gates?.find((g) => g.gateId === "typecheck");
  const apiB = runB.gateReport?.gates?.find((g) => g.gateId === "public_api");
  const changedB = (apiB?.details?.changed ?? []).map((e) => e.name).sort();

  console.log("[Case B] Replace `export * from \"./billing.js\"` -> `export type * from \"./billing.js\"`:");
  console.log(`  typecheck gate   = ${typeB?.status} (tsc sees 0 errors!)`);
  console.log(`  public_api gate  = ${apiB?.status} (${apiB?.reasonCode})`);
  console.log(`  changed exports  = [${changedB.join(", ")}]`);
  console.log(`  outcome.status   = ${runB.status}`);
  console.log(
    `  main index.ts    = ${fs.readFileSync(path.join(repoDir, "src/index.ts"), "utf8").trim()} (rolled back cleanly)`,
  );

  if (
    runB.status !== "rolled_back" ||
    typeB?.status !== "passed" ||
    apiB?.reasonCode !== "BREAKING_PUBLIC_API_CHANGE" ||
    !changedB.includes("BillingClient") ||
    !changedB.includes("formatInvoiceId")
  ) {
    throw new Error("Case B assertion failed");
  }
} finally {
  fs.rmSync(repoDir, { recursive: true, force: true });
  fs.rmSync(stateDir, { recursive: true, force: true });
}
