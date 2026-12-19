import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectUnitDescriptor } from "../../../src/languages/contracts/public.js";
import { PYTHON_LANGUAGE_ID } from "../../../src/languages/python/public.js";
import { openPythonProjectContext } from "../../../src/languages/python/runtime/pythonProjectContext.js";
import { capturePythonPublicApiSnapshot } from "../../../src/languages/python/verification/pythonPublicApi.js";
import { createTreeSitterRuntime } from "../../../src/platform/treesitter/index.js";
import { createProjectRootPath, formatProjectUnitId } from "../../../src/shared/languageId.js";
import type { ProjectRootPath } from "../../../src/shared/languageId.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

/**
 * Task 04 (plan slice 29.4) acceptance evidence for the Python identity producer:
 * identity is the importable module path plus the exported alias, while the
 * physical entry file and the re-export source stay available so a re-exported
 * symbol can always be traced back to its origin.
 */

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function wp(raw: string): WorkspacePath {
  const parsed = createWorkspacePath(raw);
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.value;
}

function pr(raw: string): ProjectRootPath {
  const parsed = createProjectRootPath(raw);
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.value;
}

function makeProjectUnit(): ProjectUnitDescriptor {
  const rootPath = pr(".");
  const idRes = formatProjectUnitId({ languageId: PYTHON_LANGUAGE_ID, rootPath });
  if (!idRes.ok) throw new Error(idRes.error.message);
  return {
    projectId: idRes.value,
    language: PYTHON_LANGUAGE_ID,
    ecosystem: "python",
    displayName: "Python Identity Test Project",
    rootPath,
    configFiles: [wp("pyproject.toml")],
    sourceRoots: [pr("src")],
    manifestPath: wp("pyproject.toml"),
    graphGranularity: "file",
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Python public API logical identity (task 04 / slice 29.4)", () => {
  it("identifies exports by importable module + alias and keeps re-export provenance locatable", async () => {
    const root = makeTempDir("fasc-py-identity-");
    fs.writeFileSync(path.join(root, "pyproject.toml"), '[project]\nname = "demo"\n', "utf8");
    fs.mkdirSync(path.join(root, "src", "demo"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "src", "demo", "__init__.py"),
      [
        "from .billing import compute_tax",
        'from .billing import BillingService as Billing',
        '__all__ = ["compute_tax", "Billing"]',
        "",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(root, "src", "demo", "billing.py"),
      [
        "def compute_tax(amount: float) -> float:",
        "    return amount * 0.1",
        "",
        "class BillingService:",
        "    def charge(self, cents: int) -> int:",
        "        return cents",
        "",
      ].join("\n"),
      "utf8",
    );

    const runtime = createTreeSitterRuntime();
    const context = await openPythonProjectContext({
      workspaceRootAbs: root,
      projectUnit: makeProjectUnit(),
      runtime,
    });
    expect(context.ok, JSON.stringify(context)).toBe(true);
    if (!context.ok) return;

    try {
      const snapshot = capturePythonPublicApiSnapshot(context.value);
      expect(snapshot.ok, JSON.stringify(snapshot)).toBe(true);
      if (!snapshot.ok) return;

      expect(snapshot.value.identityVersion).toBe("py-identity-1.0");

      const byName = new Map(snapshot.value.exports.map((entry) => [entry.name, entry]));
      const computeTax = byName.get("compute_tax");
      const billing = byName.get("Billing");

      // Identity is the importable module path, never the physical file path.
      expect(computeTax?.identity.scopeId).toBe("demo");
      expect(computeTax?.identity.qualifiedName).toBe("compute_tax");
      expect(computeTax?.entryFile).toBe("src/demo/__init__.py");

      // A re-exported alias keeps its own identity and stays locatable.
      expect(billing?.identity.scopeId).toBe("demo");
      expect(billing?.identity.qualifiedName).toBe("Billing");
      expect(billing?.reExportSource?.fromFile).toBe("src/demo/billing.py");
      expect(billing?.reExportSource?.originalName).toBe("BillingService");
      expect(billing?.comparisonSignature).not.toBeNull();
    } finally {
      context.value.dispose();
    }
  });
});
