import { execFileSync } from "node:child_process";
import fs from "node:fs";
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
 * never race on concurrent `tsc -p tsconfig.build.json` writes.
 */
export default function globalSetup(): void {
  execFileSync(process.execPath, [resolveTscBin(), "-p", "tsconfig.build.json"], {
    cwd: REPO_ROOT,
    stdio: "pipe",
  });
}
