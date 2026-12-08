import { describe, expect, it } from "vitest";
import type { ProjectUnitDescriptor } from "../../src/languages/contracts/public.js";
import { createLanguageId, formatProjectUnitId } from "../../src/shared/languageId.js";
import { createWorkspacePath } from "../../src/shared/workspacePath.js";
import { resolveProjectUnit } from "../../src/workflows/shared/projectUnitResolver.js";

function makeUnit(params: {
  readonly language: string;
  readonly rootPath: string;
  readonly configFile: string;
  readonly variant?: string;
}): ProjectUnitDescriptor {
  const lang = createLanguageId(params.language);
  if (!lang.ok) throw new Error(lang.error.message);
  const rootPath =
    params.rootPath === "."
      ? ("." as const)
      : (() => {
          const parsed = createWorkspacePath(params.rootPath);
          if (!parsed.ok) throw new Error(parsed.error.message);
          return parsed.value;
        })();
  const cfg = createWorkspacePath(params.configFile);
  if (!cfg.ok) throw new Error(cfg.error.message);
  const projectId = formatProjectUnitId({
    languageId: lang.value,
    rootPath,
    ...(params.variant !== undefined ? { variant: params.variant } : {}),
  });
  if (!projectId.ok) throw new Error(projectId.error.message);

  return {
    projectId: projectId.value,
    language: lang.value,
    ecosystem: params.language === "typescript" ? "node" : "generic",
    displayName: `${params.language} (${params.rootPath})`,
    rootPath,
    configFiles: [cfg.value],
    sourceRoots: [rootPath],
    manifestPath: null,
    graphGranularity: "file",
  };
}

describe("workflows/shared/projectUnitResolver", () => {
  it("fails closed on empty projects with NO_SUPPORTED_PROJECT_UNIT or TSCONFIG_NOT_FOUND when configured", () => {
    const generic = resolveProjectUnit([]);
    expect(generic.ok).toBe(false);
    if (!generic.ok) {
      expect(generic.error.code).toBe("NO_SUPPORTED_PROJECT_UNIT");
    }

    const legacyTsFallback = resolveProjectUnit([], {}, { fallbackEmptyToTsconfigNotFound: true });
    expect(legacyTsFallback.ok).toBe(false);
    if (!legacyTsFallback.ok) {
      expect(legacyTsFallback.error.code).toBe("TSCONFIG_NOT_FOUND");
    }

    const explicitTsconfig = resolveProjectUnit([], { tsconfigPath: "tsconfig.json" });
    expect(explicitTsconfig.ok).toBe(false);
    if (!explicitTsconfig.ok) {
      expect(explicitTsconfig.error.code).toBe("TSCONFIG_NOT_FOUND");
    }
  });

  it("auto-selects the sole project unit when no explicit selector is provided", () => {
    const toy = makeUnit({ language: "toy", rootPath: ".", configFile: "toy.config.json" });
    const resolved = resolveProjectUnit([toy]);
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.value.projectId).toBe(toy.projectId);
    }
  });

  it("disambiguates multi-project workspaces via projectId or tsconfigPath and fails closed otherwise", () => {
    const tsWeb = makeUnit({
      language: "typescript",
      rootPath: "apps/web",
      configFile: "apps/web/tsconfig.json",
    });
    const pyApi = makeUnit({
      language: "python",
      rootPath: "services/api",
      configFile: "services/api/pyproject.toml",
    });
    const all = [tsWeb, pyApi];

    const ambiguous = resolveProjectUnit(all);
    expect(ambiguous.ok).toBe(false);
    if (!ambiguous.ok) {
      expect(ambiguous.error.code).toBe("AMBIGUOUS_PROJECT_UNIT");
      expect(ambiguous.error.candidates?.map((c) => c.projectId)).toEqual([
        tsWeb.projectId,
        pyApi.projectId,
      ]);
      expect(ambiguous.error.message).toContain(tsWeb.projectId);
      expect(ambiguous.error.message).toContain(pyApi.projectId);
    }

    const byId = resolveProjectUnit(all, { projectId: pyApi.projectId });
    expect(byId.ok).toBe(true);
    if (byId.ok) {
      expect(byId.value.projectId).toBe(pyApi.projectId);
    }

    const missingId = resolveProjectUnit(all, { projectId: "go:services/worker" });
    expect(missingId.ok).toBe(false);
    if (!missingId.ok) {
      expect(missingId.error.code).toBe("PROJECT_UNIT_NOT_FOUND");
      expect(missingId.error.candidates).toHaveLength(2);
    }

    const byTsconfigAlias = resolveProjectUnit(all, { tsconfigPath: "./apps/web/tsconfig.json" });
    expect(byTsconfigAlias.ok).toBe(true);
    if (byTsconfigAlias.ok) {
      expect(byTsconfigAlias.value.projectId).toBe(tsWeb.projectId);
    }

    const missingAlias = resolveProjectUnit(all, { tsconfigPath: "missing/tsconfig.json" });
    expect(missingAlias.ok).toBe(false);
    if (!missingAlias.ok) {
      expect(missingAlias.error.code).toBe("TSCONFIG_NOT_FOUND");
    }

    const dupA = makeUnit({
      language: "typescript",
      rootPath: ".",
      configFile: "tsconfig.shared.json",
      variant: "a",
    });
    const dupB = makeUnit({
      language: "typescript",
      rootPath: ".",
      configFile: "tsconfig.shared.json",
      variant: "b",
    });
    const ambiguousAlias = resolveProjectUnit([dupA, dupB], {
      tsconfigPath: "tsconfig.shared.json",
    });
    expect(ambiguousAlias.ok).toBe(false);
    if (!ambiguousAlias.ok) {
      expect(ambiguousAlias.error.code).toBe("AMBIGUOUS_PROJECT_UNIT");
      expect(ambiguousAlias.error.candidates).toHaveLength(2);
    }
  });
});
