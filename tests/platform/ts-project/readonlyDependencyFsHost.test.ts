import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkspaceBoundary } from "../../../src/platform/fs/workspaceBoundary.js";
import { openManagedTsProject } from "../../../src/languages/typescript/runtime/managedTsProject.js";
import { sanitizeWorkspacePathsInText } from "../../../src/languages/typescript/runtime/pathSanitizer.js";
import { createReadonlyDependencyFsHost } from "../../../src/languages/typescript/runtime/readonlyDependencyFsHost.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("platform/ts-project/readonlyDependencyFsHost", () => {
  it("resolves node_modules types and tsconfig extends without worktree node_modules, detects TS2345, and never falls back for deleted source files", () => {
    const outer = createTempDir("refact-ro-deps-");
    const mainRepo = path.join(outer, "main-repo");
    const worktree = path.join(outer, "worktree-copy");

    // Setup main repo with node_modules/fake-base + node_modules/fake-pkg + src/
    fs.mkdirSync(path.join(mainRepo, "node_modules", "fake-base"), { recursive: true });
    fs.mkdirSync(path.join(mainRepo, "node_modules", "fake-pkg"), { recursive: true });
    fs.mkdirSync(path.join(mainRepo, "src"), { recursive: true });

    fs.writeFileSync(
      path.join(mainRepo, "node_modules", "fake-base", "tsconfig.base.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
        },
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(mainRepo, "node_modules", "fake-pkg", "package.json"),
      JSON.stringify({ name: "fake-pkg", version: "1.0.0", types: "index.d.ts" }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(mainRepo, "node_modules", "fake-pkg", "index.d.ts"),
      "export declare function greet(name: string): string;\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(mainRepo, "src", "deletedInWorktree.ts"),
      "export const staleMainValue = 42;\n",
      "utf8",
    );

    // Setup worktree WITHOUT node_modules and WITHOUT src/deletedInWorktree.ts
    fs.mkdirSync(path.join(worktree, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(worktree, "tsconfig.json"),
      JSON.stringify({
        extends: "fake-base/tsconfig.base.json",
        include: ["src/**/*.ts"],
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(worktree, "src", "ok.ts"),
      'import { greet } from "fake-pkg";\nexport const msg: string = greet("world");\n',
      "utf8",
    );
    fs.writeFileSync(
      path.join(worktree, "src", "badType.ts"),
      'import { greet } from "fake-pkg";\nexport const broken: string = greet(123);\n',
      "utf8",
    );
    fs.writeFileSync(
      path.join(worktree, "src", "usesDeleted.ts"),
      'import { staleMainValue } from "./deletedInWorktree.js";\nexport const x = staleMainValue;\n',
      "utf8",
    );

    const mainNodeModules = path.join(mainRepo, "node_modules");
    const boundary = createWorkspaceBoundary(worktree);
    expect(boundary.ok).toBe(true);
    if (!boundary.ok) {
      return;
    }

    const opened = openManagedTsProject({
      boundary: boundary.value,
      readonlyDependencyLookupRoots: [mainNodeModules],
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) {
      return;
    }

    try {
      const diagnostics = opened.value.getPreEmitDiagnostics();
      const codes = diagnostics.map((d) => d.getCode());
      const messages = diagnostics.map((d) => opened.value.sanitizeText(String(d.getMessageText())));

      // fake-pkg resolves cleanly (no TS2307 for fake-pkg)
      expect(messages.some((m) => m.includes("fake-pkg"))).toBe(false);
      // TS2345 for greet(123) is genuinely detected
      expect(codes).toContain(2345);
      // Deleted source file does NOT fall back to mainRepo -> TS2307 on ./deletedInWorktree.js
      expect(codes).toContain(2307);
      expect(messages.some((m) => m.includes("deletedInWorktree"))).toBe(true);

      // No diagnostic message leaks host paths
      for (const msg of messages) {
        expect(msg).not.toContain(mainRepo);
        expect(msg).not.toContain(worktree);
      }
    } finally {
      opened.value.dispose();
    }
  });

  it("blocks all write operations and protects realpathSync from leaking main repo root", async () => {
    const outer = createTempDir("refact-ro-host-guard-");
    const mainNodeModules = path.join(outer, "main", "node_modules");
    const worktreeRoot = path.join(outer, "wt");
    fs.mkdirSync(path.join(mainNodeModules, "fake-pkg"), { recursive: true });
    fs.mkdirSync(worktreeRoot, { recursive: true });
    fs.writeFileSync(path.join(mainNodeModules, "fake-pkg", "index.d.ts"), "export const a = 1;\n", "utf8");

    const host = createReadonlyDependencyFsHost([mainNodeModules]);
    const virtualFile = path.join(worktreeRoot, "node_modules", "fake-pkg", "index.d.ts");

    expect(host.fileExistsSync(virtualFile)).toBe(true);
    const resolvedReal = host.realpathSync(virtualFile);
    expect(resolvedReal.toLowerCase()).not.toContain(path.join(outer, "main").replaceAll("\\", "/").toLowerCase());
    expect(resolvedReal.toLowerCase()).toContain("node_modules/fake-pkg/index.d.ts");

    // All write methods fail closed
    expect(() => host.writeFileSync(virtualFile, "mutated")).toThrow(/prohibits filesystem write/);
    await expect(host.writeFile(virtualFile, "mutated")).rejects.toThrow(/prohibits filesystem write/);
    expect(() => host.mkdirSync(path.join(mainNodeModules, "evil"))).toThrow(/prohibits filesystem write/);
    expect(() => host.deleteSync(virtualFile)).toThrow(/prohibits filesystem write/);

    // Original file in mainRepo node_modules untouched
    expect(fs.readFileSync(path.join(mainNodeModules, "fake-pkg", "index.d.ts"), "utf8")).toBe(
      "export const a = 1;\n",
    );
  });

  it("sanitizes lookup roots across slash styles and Windows drive-letter casing", () => {
    const worktreeRoot = "C:\\Temp\\fasc\\t_123";
    const depRoot = "C:\\Users\\Dev\\MyRepo\\node_modules";
    const rawText =
      "Error at c:/users/dev/myrepo/node_modules/fake-pkg/index.d.ts and C:\\Users\\Dev\\MyRepo\\node_modules\\pkg\\a.d.ts in c:\\temp\\fasc\\t_123\\src\\a.ts";

    const sanitized = sanitizeWorkspacePathsInText(rawText, worktreeRoot, [depRoot]);
    expect(sanitized).not.toMatch(/Users[\\/]Dev[\\/]MyRepo/i);
    expect(sanitized).not.toMatch(/Temp[\\/]fasc[\\/]t_123/i);
    expect(sanitized).toContain("<readonly-deps>/node_modules/fake-pkg/index.d.ts");
    expect(sanitized).toContain("<readonly-deps>/node_modules/pkg/a.d.ts");
    expect(sanitized).toContain("src/a.ts");
  });
});
