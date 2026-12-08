import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectUnitDescriptor } from "../../../src/languages/contracts/public.js";
import { inspectWorkspaceStackInventory } from "../../../src/modules/workspace/public.js";
import type { LanguageId, ProjectRootPath, ProjectUnitId } from "../../../src/shared/languageId.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFiles(rootDir: string, files: Record<string, string>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(rootDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("workspace stack inventory (Tier 0 static)", () => {
  it("computes language distribution, declarative stack fingerprints, supportLevel, unmanagedPaths, and skips ignored dirs", () => {
    const rootDir = createTempDir("fasc-stack-inv-");
    writeFiles(rootDir, {
      "frontend/package.json": JSON.stringify({
        name: "web",
        dependencies: { react: "^19.0.0", prisma: "^6.0.0" },
        devDependencies: { vitest: "^3.0.0" },
      }),
      "frontend/src/App.tsx": "export const App = () => null;\n",
      "backend/pyproject.toml": '[project]\nname = "api"\ndependencies = ["fastapi>=0.115", "sqlalchemy>=2.0"]\n',
      "backend/app/main.py": "def health(): return {'ok': True}\n",
      "services/go-worker/go.mod": "module example.com/worker\nrequire github.com/gin-gonic/gin v1.10.0\n",
      "services/go-worker/main.go": "package main\nfunc main() {}\n",
      "legacy/OrderService.java": "public class OrderService {}\n",
      "legacy/pom.xml": "<project></project>\n",
      "rust-tool/Cargo.toml": '[package]\nname = "tool"\n',
      "rust-tool/src/main.rs": "fn main() {}\n",
      "deploy/Dockerfile": "FROM node:22-alpine\n",
      "deploy/docker-compose.yml": "services:\n  api:\n    build: .\n",
      // Ignored directories must not pollute counts
      "node_modules/fake/index.ts": "export const ignored = 1;\n",
      ".venv/lib/site.py": "x = 1\n",
      "dist/bundle.js": "console.log(1);\n",
      "target/out.rs": "fn x() {}\n",
    });

    const projects: readonly ProjectUnitDescriptor[] = [
      {
        projectId: "typescript:frontend" as ProjectUnitId,
        language: "typescript" as LanguageId,
        ecosystem: "node",
        displayName: "TypeScript (frontend)",
        rootPath: "frontend" as ProjectRootPath,
        configFiles: ["frontend/tsconfig.json" as WorkspacePath],
        sourceRoots: ["frontend" as ProjectRootPath],
        manifestPath: "frontend/package.json" as WorkspacePath,
        graphGranularity: "file",
      },
      {
        projectId: "python:backend" as ProjectUnitId,
        language: "python" as LanguageId,
        ecosystem: "python",
        displayName: "Python (backend)",
        rootPath: "backend" as ProjectRootPath,
        configFiles: ["backend/pyproject.toml" as WorkspacePath],
        sourceRoots: ["backend" as ProjectRootPath],
        manifestPath: "backend/pyproject.toml" as WorkspacePath,
        graphGranularity: "file",
      },
    ];

    const result = inspectWorkspaceStackInventory(rootDir, projects);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const inv = result.value;
    expect(inv.totalFiles).toBe(12);
    expect(inv.truncated).toBe(false);

    const byLang = new Map(inv.languages.map((entry) => [entry.language, entry]));
    expect(byLang.get("typescript")?.fileCount).toBe(1);
    expect(byLang.get("typescript")?.supportLevel).toBe("full_control_plane");
    expect(byLang.get("python")?.fileCount).toBe(1);
    expect(byLang.get("python")?.supportLevel).toBe("full_control_plane");
    expect(byLang.get("java")?.fileCount).toBe(1);
    expect(byLang.get("java")?.supportLevel).toBe("inventory_only");
    expect(byLang.get("go")?.supportLevel).toBe("inventory_only");
    expect(byLang.get("rust")?.supportLevel).toBe("inventory_only");
    expect(byLang.get("javascript")).toBeUndefined();

    const fwIds = new Set(inv.frameworks.map((f) => f.id));
    expect(fwIds.has("react")).toBe(true);
    expect(fwIds.has("prisma")).toBe(true);
    expect(fwIds.has("fastapi")).toBe(true);
    expect(fwIds.has("sqlalchemy")).toBe(true);
    expect(fwIds.has("gin")).toBe(true);
    expect(fwIds.has("maven")).toBe(true);
    expect(fwIds.has("cargo")).toBe(true);
    expect(fwIds.has("docker")).toBe(true);
    expect(fwIds.has("docker-compose")).toBe(true);

    const dockerEntry = inv.frameworks.find((f) => f.id === "docker");
    expect(dockerEntry?.evidenceFile).toBe("deploy/Dockerfile");
    expect(dockerEntry?.supportLevel).toBe("inventory_only");

    expect(inv.unmanagedPaths).toContain("deploy");
    expect(inv.unmanagedPaths).toContain("legacy");
    expect(inv.unmanagedPaths).not.toContain("frontend");
    expect(inv.unmanagedPaths).not.toContain("backend");
  });

  it("keeps static infra/build manifests as inventory_only even when a root project '.' covers the workspace", () => {
    const rootDir = createTempDir("fasc-stack-root-");
    writeFiles(rootDir, {
      "tsconfig.json": '{"compilerOptions":{"strict":true}}',
      "src/index.ts": "export const ok = true;\n",
      "deploy/Dockerfile": "FROM node:22-alpine\n",
      "legacy/pom.xml": "<project></project>\n",
      "rust-tool/Cargo.toml": '[package]\nname = "tool"\n',
    });
    const rootProjects: readonly ProjectUnitDescriptor[] = [
      {
        projectId: "typescript:." as ProjectUnitId,
        language: "typescript" as LanguageId,
        ecosystem: "node",
        displayName: "TypeScript (.)",
        rootPath: "." as ProjectRootPath,
        configFiles: ["tsconfig.json" as WorkspacePath],
        sourceRoots: ["." as ProjectRootPath],
        manifestPath: "package.json" as WorkspacePath,
        graphGranularity: "file",
      },
    ];
    const underRoot = inspectWorkspaceStackInventory(rootDir, rootProjects);
    expect(underRoot.ok).toBe(true);
    if (!underRoot.ok) return;
    expect(underRoot.value.frameworks.find((f) => f.id === "docker")?.supportLevel).toBe("inventory_only");
    expect(underRoot.value.frameworks.find((f) => f.id === "maven")?.supportLevel).toBe("inventory_only");
    expect(underRoot.value.frameworks.find((f) => f.id === "cargo")?.supportLevel).toBe("inventory_only");
  });

  it("fails closed on symlink escaping outside workspace", () => {
    const outsideDir = createTempDir("fasc-stack-outside-");
    const rootDir = createTempDir("fasc-stack-symlink-");
    fs.writeFileSync(path.join(outsideDir, "secret.py"), "x = 1\n", "utf8");
    const linkPath = path.join(rootDir, "escaped.py");

    let createdSymlink = false;
    try {
      fs.symlinkSync(path.join(outsideDir, "secret.py"), linkPath);
      createdSymlink = true;
    } catch {
      // Windows without symlink privilege: skip symlink creation check gracefully
    }
    if (!createdSymlink) return;

    const result = inspectWorkspaceStackInventory(rootDir, []);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("SYMLINK_ESCAPE");
    }
  });
});
