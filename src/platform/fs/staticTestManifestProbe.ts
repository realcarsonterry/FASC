import fs from "node:fs";
import path from "node:path";
import type { ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import { resolveProjectRoot } from "./projectRootResolver.js";
import { createWorkspaceBoundary } from "./workspaceBoundary.js";

const DEFAULT_NPM_TEST_PLACEHOLDER = /^echo\s+["']Error:\s*no test specified["']\s*&&\s*exit\s+1$/i;

export type StaticTestClassificationStatus =
  | "none"
  | "requires_selection"
  | "static_manifest_invalid";

export interface StaticTestManifestInspection {
  readonly status: StaticTestClassificationStatus;
  readonly runnerHint: string | null;
  readonly note: string;
}

function inspectNodePackageTestScript(projectRootAbs: string): StaticTestManifestInspection {
  const pkgPath = path.join(projectRootAbs, "package.json");
  if (!fs.existsSync(pkgPath)) {
    return {
      status: "none",
      runnerHint: null,
      note: "No package.json found in project root; project_tests gate has no runnable script.",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  } catch {
    return {
      status: "static_manifest_invalid",
      runnerHint: null,
      note: "package.json could not be parsed as valid JSON.",
    };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      status: "static_manifest_invalid",
      runnerHint: null,
      note: "package.json root value must be a JSON object.",
    };
  }
  const scripts = (parsed as { scripts?: unknown }).scripts;
  if (typeof scripts !== "object" || scripts === null || Array.isArray(scripts)) {
    return {
      status: "none",
      runnerHint: null,
      note: "package.json defines no scripts.test entry.",
    };
  }
  const rawTest = (scripts as { test?: unknown }).test;
  if (typeof rawTest !== "string" || rawTest.trim().length === 0) {
    return {
      status: "none",
      runnerHint: null,
      note: "package.json scripts.test is missing or empty.",
    };
  }
  const trimmed = rawTest.trim().slice(0, 200);
  if (DEFAULT_NPM_TEST_PLACEHOLDER.test(trimmed)) {
    return {
      status: "none",
      runnerHint: null,
      note: "package.json contains only the default npm placeholder test script.",
    };
  }
  return {
    status: "requires_selection",
    runnerHint: `npm run test (${trimmed})`,
    note:
      "Found package.json#scripts.test, but static Tier 0 inspection cannot determine whether it is self-contained or requires an external/managed service or network; explicitly confirm test target mode and authorize execution.",
  };
}

function hasAnyMatchingFile(dirAbs: string, predicate: (name: string) => boolean, depth = 0): boolean {
  if (depth > 3) {
    return false;
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirAbs, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".venv") {
      continue;
    }
    if (entry.isFile() && predicate(entry.name)) {
      return true;
    }
    if (entry.isDirectory() && hasAnyMatchingFile(path.join(dirAbs, entry.name), predicate, depth + 1)) {
      return true;
    }
  }
  return false;
}

function inspectPythonStaticTests(projectRootAbs: string): StaticTestManifestInspection {
  const hasTestsDir = fs.existsSync(path.join(projectRootAbs, "tests"));
  const hasTestFiles =
    hasTestsDir ||
    hasAnyMatchingFile(
      projectRootAbs,
      (name) => name.endsWith(".py") && (name.startsWith("test_") || name.endsWith("_test.py")),
    );
  if (!hasTestFiles) {
    return {
      status: "none",
      runnerHint: null,
      note: "No tests/ directory or Python test files detected statically.",
    };
  }
  return {
    status: "requires_selection",
    runnerHint: "pytest / python -m unittest",
    note:
      "Python test files detected, but static Tier 0 inspection cannot verify whether tests depend on external services or network; confirm test target mode and authorize execution.",
  };
}

function inspectGoStaticTests(projectRootAbs: string): StaticTestManifestInspection {
  const hasGoTests = hasAnyMatchingFile(projectRootAbs, (name) => name.endsWith("_test.go"));
  if (!hasGoTests) {
    return {
      status: "none",
      runnerHint: null,
      note: "No *_test.go files detected statically in Go module.",
    };
  }
  return {
    status: "requires_selection",
    runnerHint: "go test -count=1 ./...",
    note:
      "Go *_test.go files detected, but static Tier 0 inspection cannot verify whether tests depend on external services or network; confirm test target mode and authorize execution.",
  };
}

export function inspectStaticTestManifest(
  workspaceRootAbs: string,
  projectUnit: ProjectUnitDescriptor,
): StaticTestManifestInspection {
  const boundaryRes = createWorkspaceBoundary(workspaceRootAbs);
  if (!boundaryRes.ok) {
    return {
      status: "static_manifest_invalid",
      runnerHint: null,
      note: `Workspace boundary validation failed: ${boundaryRes.error.message}`,
    };
  }
  const projectRootRes = resolveProjectRoot(boundaryRes.value.canonicalRoot, projectUnit.rootPath);
  if (!projectRootRes.ok) {
    return {
      status: "static_manifest_invalid",
      runnerHint: null,
      note: `Project root resolution failed: ${projectRootRes.error.message}`,
    };
  }
  if (projectUnit.ecosystem === "node") {
    return inspectNodePackageTestScript(projectRootRes.value);
  }
  if (projectUnit.ecosystem === "python") {
    return inspectPythonStaticTests(projectRootRes.value);
  }
  if (projectUnit.ecosystem === "go") {
    return inspectGoStaticTests(projectRootRes.value);
  }
  return {
    status: "none",
    runnerHint: null,
    note: `Static test manifest inspection is not implemented for ecosystem '${projectUnit.ecosystem}'.`,
  };
}
