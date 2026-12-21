import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "..");

function resolveTscBin(): string {
  const pkgJsonPath = path.join(REPO_ROOT, "node_modules", "typescript", "package.json");
  const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8")) as {
    bin: Record<string, string>;
  };
  const relativeBin = pkgJson.bin.tsc;
  if (!relativeBin) {
    throw new Error("Could not resolve local tsc binary.");
  }
  return path.join(REPO_ROOT, "node_modules", "typescript", relativeBin);
}

/**
 * Build dist/ once before test workers start so compiled CLI/MCP E2E suites
 * never race on concurrent `tsc -p tsconfig.build.json` writes, and redirect
 * FASC_STATE_DIR to a temporary directory so tests never pollute host state.
 */
export default function globalSetup(): () => void {
  const tempStateDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-vitest-state-"));
  const tempLockDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-vitest-locks-"));
  process.env["FASC_STATE_DIR"] = tempStateDir;
  process.env["FASC_LOCK_COORDINATION_DIR"] = tempLockDir;

  execFileSync(process.execPath, [resolveTscBin(), "-p", "tsconfig.build.json"], {
    cwd: REPO_ROOT,
    stdio: "pipe",
  });
  execFileSync(process.execPath, [path.join(REPO_ROOT, "scripts", "copy-wasm-assets.mjs")], {
    cwd: REPO_ROOT,
    stdio: "pipe",
  });

  return () => {
    fs.rmSync(tempStateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    fs.rmSync(tempLockDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  };
}
