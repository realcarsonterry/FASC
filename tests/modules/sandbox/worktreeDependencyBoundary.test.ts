import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectUnitDescriptor } from "../../../src/languages/contracts/public.js";
import { createGoWorktreeDependencyProvider, GO_LANGUAGE_ID } from "../../../src/languages/go/public.js";
import { createPythonWorktreeDependencyProvider, PYTHON_LANGUAGE_ID } from "../../../src/languages/python/public.js";
import { createReadonlyDependencyFsHost } from "../../../src/languages/typescript/runtime/readonlyDependencyFsHost.js";
import {
  createTypeScriptWorktreeDependencyProvider,
  TYPESCRIPT_LANGUAGE_ID,
} from "../../../src/languages/typescript/public.js";
import {
  createSandboxManager,
  resolveWorktreeDependencyContext,
  validateDependencyStrategy,
} from "../../../src/modules/sandbox/public.js";
import { runProcess } from "../../../src/platform/process/runProcess.js";
import { createProjectRootPath, formatProjectUnitId } from "../../../src/shared/languageId.js";
import type { ProjectRootPath } from "../../../src/shared/languageId.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function mustRoot(raw: string): ProjectRootPath {
  const res = createProjectRootPath(raw);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function makeProjectUnit(
  language: ProjectUnitDescriptor["language"],
  ecosystem: ProjectUnitDescriptor["ecosystem"],
  rootPath: ProjectRootPath,
): ProjectUnitDescriptor {
  const idRes = formatProjectUnitId({ languageId: language, rootPath });
  if (!idRes.ok) throw new Error(idRes.error.message);
  return {
    projectId: idRes.value,
    displayName: `${language}:${rootPath}`,
    language,
    ecosystem,
    rootPath,
    manifestPath: null,
    configFiles: [],
    sourceRoots: [rootPath],
    graphGranularity: language === "go" ? "package" : "file",
  };
}

function mustResolveContext(
  strategy: Parameters<typeof validateDependencyStrategy>[0],
  repoDir: string,
  projectRootPath?: ProjectRootPath,
) {
  const plan = validateDependencyStrategy(
    strategy,
    projectRootPath !== undefined ? { ecosystem: "node", projectRootPath } : undefined,
  );
  expect(plan.ok).toBe(true);
  if (!plan.ok) throw new Error(plan.error.message);
  const ctx = resolveWorktreeDependencyContext(plan.value, repoDir);
  expect(ctx.ok).toBe(true);
  if (!ctx.ok) throw new Error(ctx.error.message);
  return ctx.value;
}

function stubVirtualJunctions(mappings: ReadonlyArray<readonly [string, string]>): void {
  const originalRealpath = fs.realpathSync.native;
  const originalLstat = fs.lstatSync;
  const normalizedPairs: Array<readonly [string, string]> = [];
  const seenKeys = new Set<string>();
  for (const [linkAbs, targetAbs] of mappings) {
    const targetReal = originalRealpath(targetAbs);
    const linkForms = [path.resolve(linkAbs)];
    try {
      linkForms.push(originalRealpath(linkAbs));
    } catch {
      // Keep raw resolved path only if linkAbs does not yet exist on disk.
    }
    for (const form of linkForms) {
      const lower = form.toLowerCase();
      if (!seenKeys.has(lower)) {
        seenKeys.add(lower);
        normalizedPairs.push([lower, targetReal] as const);
      }
    }
  }

  vi.spyOn(fs.realpathSync, "native").mockImplementation((rawPath) => {
    const resolved = path.resolve(String(rawPath));
    const lower = resolved.toLowerCase();
    for (const [linkLower, targetReal] of normalizedPairs) {
      if (lower === linkLower) {
        return targetReal;
      }
      if (lower.startsWith(`${linkLower}${path.sep}`)) {
        return path.join(targetReal, resolved.slice(linkLower.length + 1));
      }
    }
    return originalRealpath(rawPath);
  });

  vi.spyOn(fs, "lstatSync").mockImplementation(((rawPath: fs.PathLike, options?: unknown) => {
    const resolvedLower = path.resolve(String(rawPath)).toLowerCase();
    const realStats = originalLstat(rawPath, options as Parameters<typeof fs.lstatSync>[1]);
    if (normalizedPairs.some(([linkLower]) => resolvedLower === linkLower)) {
      return Object.assign(Object.create(Object.getPrototypeOf(realStats) as object), realStats, {
        isSymbolicLink: () => true,
      });
    }
    return realStats;
  }) as typeof fs.lstatSync);
}

async function runGit(cwd: string, args: readonly string[]): Promise<void> {
  const res = await runProcess({
    command: "git",
    args,
    cwd,
    envOverrides: { GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
  });
  if (!res.ok || res.value.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed`);
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("M30 30.2 worktree dependency resolution & strategy boundaries (D-06)", () => {
  it("reports three distinct capabilities for none vs node-path-readonly vs explicit-install", () => {
    const repoDir = makeTempDir("fasc-dep-caps-");
    fs.mkdirSync(path.join(repoDir, "node_modules", "@types", "demo"), { recursive: true });

    const noneCtx = mustResolveContext({ kind: "none" }, repoDir);
    expect(noneCtx.readonlyDependencyLookupRoots).toEqual([]);
    expect(noneCtx.capabilities?.staticResolution.status).toBe("unavailable");
    expect(noneCtx.capabilities?.runtimeResolution.status).toBe("unavailable");
    expect(noneCtx.capabilities?.isolatedRecovery.status).toBe("requires_authorization");

    const readonlyCtx = mustResolveContext({ kind: "node-path-readonly", includeTypeRoots: true }, repoDir);
    expect(readonlyCtx.capabilities?.staticResolution.status).toBe("available");
    expect(readonlyCtx.capabilities?.runtimeResolution.status).toBe("partial");
    expect(readonlyCtx.capabilities?.isolatedRecovery.status).toBe("requires_authorization");
    expect(readonlyCtx.lookupSources?.map((s) => s.label)).toContain("node_modules");

    const installCtx = mustResolveContext(
      {
        kind: "explicit-install",
        packageManager: "npm",
        authorization: {
          grantedBy: "test-user",
          scope: "worktree_dependency_install",
          allowOfflineInstallOnly: true,
        },
      },
      repoDir,
    );
    expect(installCtx.capabilities?.staticResolution.status).toBe("available");
    expect(installCtx.capabilities?.runtimeResolution.status).toBe("available");
    expect(installCtx.capabilities?.isolatedRecovery.status).toBe("available");
    expect(installCtx.installCommand?.args).toContain("--ignore-scripts");
    expect(installCtx.installCommand?.args).toContain("--offline");
  });

  it("supports pnpm layouts (node_modules/.pnpm) and resolves workspace symlinks across trusted roots", () => {
    const repoDir = makeTempDir("fasc-dep-pnpm-");
    const appDir = path.join(repoDir, "packages", "app");
    const pnpmPkgDir = path.join(repoDir, "node_modules", ".pnpm", "pkg-a@1.0.0", "node_modules", "pkg-a");
    const hoistedTypes = path.join(repoDir, "node_modules", ".pnpm", "node_modules", "@types", "hoisted");
    const appPkgLink = path.join(appDir, "node_modules", "pkg-a");
    fs.mkdirSync(pnpmPkgDir, { recursive: true });
    fs.mkdirSync(hoistedTypes, { recursive: true });
    fs.mkdirSync(appPkgLink, { recursive: true });
    fs.writeFileSync(path.join(pnpmPkgDir, "index.d.ts"), "export declare const answer: number;\n", "utf8");
    fs.writeFileSync(path.join(appPkgLink, "index.d.ts"), "export declare const answer: number;\n", "utf8");

    stubVirtualJunctions([[appPkgLink, pnpmPkgDir]]);

    const ctx = mustResolveContext(
      { kind: "node-path-readonly", includeTypeRoots: true },
      repoDir,
      mustRoot("packages/app"),
    );

    expect(ctx.lookupSources?.some((s) => s.kind === "pnpm_hoisted_store")).toBe(true);
    expect(ctx.limitations.some((l) => l.includes("pnpm"))).toBe(true);
    expect(ctx.tsTypeRoots.length).toBeGreaterThanOrEqual(1);

    const fsHost = createReadonlyDependencyFsHost(ctx.readonlyDependencyLookupRoots);
    const virtualPath = path.join(repoDir, "worktree", "packages", "app", "node_modules", "pkg-a", "index.d.ts");
    expect(fsHost.fileExistsSync(virtualPath)).toBe(true);
    expect(fsHost.readFileSync(virtualPath, "utf8")).toContain("answer: number");
  });

  it("allows in-repo junctions/symlinks inside trusted repo root while rejecting escaping junctions fail-closed", () => {
    const outer = makeTempDir("fasc-dep-junc-");
    const repoDir = path.join(outer, "repo");
    const outsideDeps = path.join(outer, "sibling-deps");
    const inRepoVendorDeps = path.join(repoDir, ".vendor", "deps");
    const appDir = path.join(repoDir, "packages", "app");
    const appNodeModules = path.join(appDir, "node_modules");
    const escapingRepo = path.join(outer, "escaping-repo");
    const escapingNodeModules = path.join(escapingRepo, "node_modules");

    fs.mkdirSync(path.join(inRepoVendorDeps, "safe-pkg"), { recursive: true });
    fs.writeFileSync(path.join(inRepoVendorDeps, "safe-pkg", "index.d.ts"), "export declare const ok: true;\n", "utf8");
    fs.mkdirSync(path.join(outsideDeps, "evil-pkg"), { recursive: true });
    fs.mkdirSync(appNodeModules, { recursive: true });
    fs.mkdirSync(escapingNodeModules, { recursive: true });

    stubVirtualJunctions([
      [appNodeModules, inRepoVendorDeps],
      [escapingNodeModules, outsideDeps],
    ]);

    // 1) Trusted in-repo junction: packages/app/node_modules -> repo/.vendor/deps
    const trustedCtx = mustResolveContext(
      { kind: "node-path-readonly", includeTypeRoots: true },
      repoDir,
      mustRoot("packages/app"),
    );
    expect(trustedCtx.lookupSources?.some((s) => s.viaLink === true)).toBe(true);

    const fsHost = createReadonlyDependencyFsHost(trustedCtx.readonlyDependencyLookupRoots);
    expect(
      fsHost.fileExistsSync(path.join(outer, "wt", "packages", "app", "node_modules", "safe-pkg", "index.d.ts")),
    ).toBe(true);

    // 2) Escaping junction pointing outside trusted repo root -> fail-closed DEPENDENCY_RESOLUTION_UNAVAILABLE
    const rootPlan = validateDependencyStrategy({ kind: "node-path-readonly" });
    expect(rootPlan.ok).toBe(true);
    if (!rootPlan.ok) return;

    const escapedRes = resolveWorktreeDependencyContext(rootPlan.value, escapingRepo);
    expect(escapedRes.ok).toBe(false);
    if (!escapedRes.ok) {
      expect(escapedRes.error.code).toBe("DEPENDENCY_RESOLUTION_UNAVAILABLE");
      expect(escapedRes.error.message).toMatch(/outside the trusted repository boundary/i);
    }
  });

  it("supports monorepo ancestor hoisting without searching unmarked parents or arbitrary siblings", async () => {
    const outer = makeTempDir("fasc-dep-mono-");
    const monoRoot = path.join(outer, "monorepo");
    const siblingDir = path.join(monoRoot, "packages", "sibling");
    const targetRepo = path.join(monoRoot, "packages", "target");

    fs.mkdirSync(path.join(monoRoot, "node_modules", "root-lib"), { recursive: true });
    fs.writeFileSync(path.join(monoRoot, "pnpm-workspace.yaml"), "packages:\n  - 'packages/*'\n", "utf8");
    fs.mkdirSync(path.join(siblingDir, "node_modules", "sibling-only"), { recursive: true });
    fs.mkdirSync(targetRepo, { recursive: true });

    const tsProvider = createTypeScriptWorktreeDependencyProvider();
    const res = await tsProvider.resolveDependencyContext({
      strategy: "readonly-fallback",
      canonicalRepoRootAbs: targetRepo,
      projectUnit: makeProjectUnit(TYPESCRIPT_LANGUAGE_ID, "node", mustRoot(".")),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.capabilities?.staticResolution.status).toBe("available");
    expect(res.value.capabilities?.runtimeResolution.status).toBe("partial");
    expect(res.value.readonlyLookupRoots.some((r) => r.includes("sibling"))).toBe(false);
    expect(res.value.lookupSources?.some((s) => s.kind === "ancestor_monorepo_node_modules")).toBe(true);
  });

  it("reports Go readonly cache env/paths and Python venv capabilities honestly", async () => {
    const temp = makeTempDir("fasc-dep-poly-");
    const modCache = path.join(temp, "gomodcache");
    const buildCache = path.join(temp, "gocache");
    fs.mkdirSync(modCache, { recursive: true });
    fs.mkdirSync(buildCache, { recursive: true });

    const goProvider = createGoWorktreeDependencyProvider({
      GOMODCACHE: modCache,
      GOCACHE: buildCache,
    });
    const goReadonly = await goProvider.resolveDependencyContext({
      strategy: "readonly-fallback",
      canonicalRepoRootAbs: temp,
      projectUnit: makeProjectUnit(GO_LANGUAGE_ID, "go", mustRoot(".")),
    });
    expect(goReadonly.ok).toBe(true);
    if (!goReadonly.ok) return;
    expect(goReadonly.value.envOverrides.GOMODCACHE).toBe(modCache);
    expect(goReadonly.value.envOverrides.GOCACHE).toBe(buildCache);
    expect(goReadonly.value.capabilities?.staticResolution.status).toBe("available");
    expect(goReadonly.value.capabilities?.runtimeResolution.status).toBe("available");
    expect(goReadonly.value.capabilities?.isolatedRecovery.status).toBe("unavailable");
    expect(goReadonly.value.lookupSources?.some((s) => s.kind === "go_mod_cache")).toBe(true);

    const goNone = await goProvider.resolveDependencyContext({
      strategy: "none",
      canonicalRepoRootAbs: temp,
      projectUnit: makeProjectUnit(GO_LANGUAGE_ID, "go", mustRoot(".")),
    });
    expect(goNone.ok).toBe(true);
    if (goNone.ok) {
      expect(goNone.value.envOverrides).toEqual({});
      expect(goNone.value.capabilities?.runtimeResolution.status).toBe("unavailable");
    }

    const pyProvider = createPythonWorktreeDependencyProvider();
    const pyNone = await pyProvider.resolveDependencyContext({
      strategy: "none",
      canonicalRepoRootAbs: temp,
      projectUnit: makeProjectUnit(PYTHON_LANGUAGE_ID, "python", mustRoot(".")),
    });
    expect(pyNone.ok).toBe(true);
    if (pyNone.ok) {
      expect(pyNone.value.capabilities?.staticResolution.status).toBe("unavailable");
      expect(pyNone.value.capabilities?.runtimeResolution.status).toBe("unavailable");
    }
  });

  it("blocks unauthorized explicit-install with EXECUTION_AUTHORIZATION_REQUIRED and zero spawned install processes", async () => {
    const outer = makeTempDir("fasc-dep-unauth-");
    const repoDir = path.join(outer, "repo");
    const wtRoot = path.join(outer, "wt");
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(wtRoot, { recursive: true });
    await runGit(repoDir, ["init", "-b", "main"]);
    await runGit(repoDir, ["config", "user.name", "Test"]);
    await runGit(repoDir, ["config", "user.email", "test@example.com"]);
    fs.writeFileSync(path.join(repoDir, "index.ts"), "export const x = 1;\n", "utf8");
    await runGit(repoDir, ["add", "."]);
    await runGit(repoDir, ["commit", "--no-verify", "-m", "init"]);

    const manager = createSandboxManager({ managedTempRoot: wtRoot });
    const began = await manager.begin({
      workspacePath: repoDir,
      dependencyStrategy: {
        kind: "explicit-install",
        packageManager: "npm",
      },
    });
    expect(began.ok).toBe(false);
    if (!began.ok) {
      expect(began.error.code).toBe("EXECUTION_AUTHORIZATION_REQUIRED");
    }
    expect(fs.readdirSync(wtRoot)).toEqual([]);
  });
});
