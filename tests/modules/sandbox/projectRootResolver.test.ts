import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectDetectorPort } from "../../../src/languages/contracts/public.js";
import { createTypeScriptProjectDetector } from "../../../src/languages/typescript/public.js";
import { validateDependencyStrategy } from "../../../src/modules/sandbox/domain/dependencyStrategy.js";
import { resolveWorktreeDependencyContext } from "../../../src/modules/sandbox/worktreeDependencyResolver.js";
import { inspectWorkspace } from "../../../src/modules/workspace/public.js";
import { resolveProjectRoot } from "../../../src/platform/fs/projectRootResolver.js";
import {
  createLanguageId,
  createProjectRootPath,
  formatProjectUnitId,
} from "../../../src/shared/languageId.js";
import type { ProjectRootPath } from "../../../src/shared/languageId.js";
import { ok } from "../../../src/shared/result.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function asProjectRoot(raw: string): ProjectRootPath {
  const parsed = createProjectRootPath(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid project root: ${raw}`);
  }
  return parsed.value;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("platform/fs/projectRootResolver & sandbox/workspace dual-coordinate support", () => {
  it("resolves '.' and valid nested subproject directories inside worktree boundary", () => {
    const root = createTempDir("fasc-proj-root-");
    const subDir = path.join(root, "services", "api");
    fs.mkdirSync(subDir, { recursive: true });

    const rootResolved = resolveProjectRoot(root, ".");
    expect(rootResolved.ok).toBe(true);
    if (rootResolved.ok) {
      expect(rootResolved.value).toBe(fs.realpathSync.native(root));
    }

    const subResolved = resolveProjectRoot(root, asProjectRoot("services/api"));
    expect(subResolved.ok).toBe(true);
    if (subResolved.ok) {
      expect(subResolved.value).toBe(fs.realpathSync.native(subDir));
    }
  });

  it("fails closed on traversal, absolute escape, missing/non-directory paths, and symlink escapes", () => {
    const root = createTempDir("fasc-proj-escape-");
    const outside = createTempDir("fasc-proj-outside-");
    fs.writeFileSync(path.join(root, "not-a-dir.txt"), "hello", "utf8");

    const traversal = resolveProjectRoot(root, "../outside" as ProjectRootPath);
    expect(traversal.ok).toBe(false);
    if (!traversal.ok) {
      expect(traversal.error.code).toBe("PATH_OUTSIDE_WORKSPACE");
    }

    const missing = resolveProjectRoot(root, asProjectRoot("services/missing"));
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.code).toBe("WORKSPACE_ROOT_NOT_FOUND");
    }

    const notDir = resolveProjectRoot(root, asProjectRoot("not-a-dir.txt"));
    expect(notDir.ok).toBe(false);
    if (!notDir.ok) {
      expect(notDir.error.code).toBe("WORKSPACE_ROOT_NOT_DIRECTORY");
    }

    const symlinkPath = path.join(root, "escaped-link");
    let symlinkCreated = false;
    try {
      fs.symlinkSync(outside, symlinkPath, process.platform === "win32" ? "junction" : "dir");
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }

    if (symlinkCreated) {
      const escaped = resolveProjectRoot(root, asProjectRoot("escaped-link"));
      expect(escaped.ok).toBe(false);
      if (!escaped.ok) {
        expect(escaped.error.code).toBe("SYMLINK_ESCAPE");
      }
    }
  });

  it("prioritizes subproject node_modules ahead of repo root in node-path-readonly and fails closed for unsupported readonly ecosystems", () => {
    const repoRoot = createTempDir("fasc-sandbox-subproj-");
    const subRoot = path.join(repoRoot, "packages", "web");
    const subNodeModules = path.join(subRoot, "node_modules");
    const rootNodeModules = path.join(repoRoot, "node_modules");
    fs.mkdirSync(path.join(subNodeModules, "@types"), { recursive: true });
    fs.mkdirSync(rootNodeModules, { recursive: true });

    const validated = validateDependencyStrategy({
      kind: "node-path-readonly",
      ecosystem: "node",
      projectRootPath: asProjectRoot("packages/web"),
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) {
      return;
    }

    const resolved = resolveWorktreeDependencyContext(validated.value, repoRoot);
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.value.ecosystem).toBe("node");
      expect(resolved.value.projectRootPath).toBe("packages/web");
      expect(resolved.value.readonlyDependencyLookupRoots[0]).toBe(
        fs.realpathSync.native(subNodeModules),
      );
      expect(resolved.value.readonlyDependencyLookupRoots[1]).toBe(
        fs.realpathSync.native(rootNodeModules),
      );
      expect(resolved.value.tsTypeRoots).toContain(
        path.join(fs.realpathSync.native(subNodeModules), "@types"),
      );
    }

    const pyPlan = validateDependencyStrategy({
      kind: "node-path-readonly",
      ecosystem: "python",
      projectRootPath: ".",
    });
    expect(pyPlan.ok).toBe(true);
    if (pyPlan.ok) {
      const pyResolved = resolveWorktreeDependencyContext(pyPlan.value, repoRoot);
      expect(pyResolved.ok).toBe(false);
      if (!pyResolved.ok) {
        expect(pyResolved.error.code).toBe("DEPENDENCY_RESOLUTION_UNAVAILABLE");
      }
    }
  });

  it("inspectWorkspace returns projects: [] when no detectors are provided and marks non-TS projects healthy/degraded (not unhealthy)", async () => {
    const dir = createTempDir("fasc-ws-detect-");
    fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: {} }));

    const noDetectors = await inspectWorkspace({ targetPath: dir });
    expect(noDetectors.ok).toBe(true);
    if (noDetectors.ok) {
      expect(noDetectors.value.descriptor.projects).toEqual([]);
      expect(noDetectors.value.descriptor.tsconfigPath).toBeNull();
      expect(noDetectors.value.status).toBe("unhealthy");
    }

    const withTsDetector = await inspectWorkspace({
      targetPath: dir,
      projectDetectors: [createTypeScriptProjectDetector()],
    });
    expect(withTsDetector.ok).toBe(true);
    if (withTsDetector.ok) {
      expect(withTsDetector.value.descriptor.projects).toHaveLength(1);
      expect(withTsDetector.value.descriptor.projects[0]?.projectId).toBe("typescript:.");
      expect(withTsDetector.value.descriptor.tsconfigPath).toBe("tsconfig.json");
      expect(withTsDetector.value.status).toBe("degraded");
    }

    const pyLang = createLanguageId("python");
    const pyCfg = createWorkspacePath("pyproject.toml");
    if (!pyLang.ok || !pyCfg.ok) {
      throw new Error("Invalid test constants");
    }
    const pyUnitId = formatProjectUnitId({ languageId: pyLang.value, rootPath: "." });
    if (!pyUnitId.ok) {
      throw new Error("Invalid project unit id");
    }
    const fakePythonDetector: ProjectDetectorPort = {
      languageId: pyLang.value,
      executionTier: "tier0_static",
      detectProjects: async () =>
        ok([
          {
            projectId: pyUnitId.value,
            language: pyLang.value,
            ecosystem: "python",
            displayName: "Python (root)",
            rootPath: ".",
            configFiles: [pyCfg.value],
            sourceRoots: ["."],
            manifestPath: pyCfg.value,
            graphGranularity: "file",
          },
        ]),
    };

    const pyWorkspace = await inspectWorkspace({
      targetPath: dir,
      projectDetectors: [fakePythonDetector],
    });
    expect(pyWorkspace.ok).toBe(true);
    if (pyWorkspace.ok) {
      expect(pyWorkspace.value.descriptor.projects).toHaveLength(1);
      expect(pyWorkspace.value.descriptor.tsconfigPath).toBeNull();
      expect(pyWorkspace.value.status).not.toBe("unhealthy");
    }
  });
});
