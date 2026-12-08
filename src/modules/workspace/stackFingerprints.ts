import fs from "node:fs";
import { parse as parseToml } from "smol-toml";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import {
  GO_MODULE_RULES,
  NODE_DEPENDENCY_RULES,
  PYTHON_DEPENDENCY_RULES,
} from "./stackRules.js";
import type { DeclarativeFrameworkRule } from "./stackRules.js";
import type { StackFingerprintEntry, SupportLevel } from "./types.js";

const MAX_MANIFEST_BYTES = 512 * 1024;

function readBoundedUtf8(absPath: string): string | null {
  try {
    const stat = fs.statSync(absPath);
    if (!stat.isFile() || stat.size > MAX_MANIFEST_BYTES) return null;
    return fs.readFileSync(absPath, "utf8");
  } catch {
    return null;
  }
}

function extractPackageJsonDeps(content: string): ReadonlySet<string> {
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>;
    const deps = new Set<string>();
    for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
      const section = parsed[field];
      if (typeof section === "object" && section !== null && !Array.isArray(section)) {
        for (const key of Object.keys(section)) {
          deps.add(key.toLowerCase());
        }
      }
    }
    return deps;
  } catch {
    return new Set();
  }
}

function normalizePythonPkgName(rawSpec: string): string {
  const match = /^\s*([a-zA-Z0-9._-]+)/.exec(rawSpec);
  return match?.[1] !== undefined ? match[1].toLowerCase().replace(/_/g, "-") : "";
}

function collectStringDeps(list: unknown, deps: Set<string>): void {
  if (!Array.isArray(list)) return;
  for (const item of list) {
    if (typeof item === "string") {
      const name = normalizePythonPkgName(item);
      if (name.length > 0) deps.add(name);
    }
  }
}

function extractPyprojectDeps(content: string): ReadonlySet<string> {
  const deps = new Set<string>();
  try {
    const parsed = parseToml(content) as Record<string, unknown>;
    const project = parsed.project as Record<string, unknown> | undefined;
    collectStringDeps(project?.dependencies, deps);
    const optDeps = project?.["optional-dependencies"] as Record<string, unknown> | undefined;
    if (typeof optDeps === "object" && optDeps !== null) {
      for (const list of Object.values(optDeps)) collectStringDeps(list, deps);
    }
    const tool = parsed.tool as Record<string, unknown> | undefined;
    const poetry = tool?.poetry as Record<string, unknown> | undefined;
    const poetryDeps = poetry?.dependencies as Record<string, unknown> | undefined;
    if (typeof poetryDeps === "object" && poetryDeps !== null) {
      for (const key of Object.keys(poetryDeps)) {
        deps.add(key.toLowerCase().replace(/_/g, "-"));
      }
    }
    if (tool?.pytest !== undefined) deps.add("pytest");
    return deps;
  } catch {
    return deps;
  }
}

function extractRequirementsDeps(content: string): ReadonlySet<string> {
  const deps = new Set<string>();
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#") || trimmed.startsWith("-")) continue;
    const name = normalizePythonPkgName(trimmed);
    if (name.length > 0) deps.add(name);
  }
  return deps;
}

function matchDependencyRules(
  deps: ReadonlySet<string>,
  rules: readonly DeclarativeFrameworkRule[],
  evidenceFile: WorkspacePath,
  supportLevel: SupportLevel,
  out: StackFingerprintEntry[],
): void {
  for (const rule of rules) {
    if (rule.matchKeys.some((key) => deps.has(key))) {
      out.push({
        id: rule.id,
        name: rule.name,
        category: rule.category,
        evidenceFile,
        supportLevel,
      });
    }
  }
}

function matchStaticManifestName(
  baseName: string,
  workspacePath: WorkspacePath,
  out: StackFingerprintEntry[],
): boolean {
  const supportLevel: SupportLevel = "inventory_only";
  if (baseName === "pom.xml" || baseName === "build.gradle" || baseName === "build.gradle.kts") {
    const isMaven = baseName === "pom.xml";
    out.push({
      id: isMaven ? "maven" : "gradle",
      name: isMaven ? "Maven" : "Gradle",
      category: "build",
      evidenceFile: workspacePath,
      supportLevel,
    });
    return true;
  }
  if (baseName === "Cargo.toml") {
    out.push({ id: "cargo", name: "Cargo", category: "build", evidenceFile: workspacePath, supportLevel });
    return true;
  }
  if (baseName === "Dockerfile" || baseName.startsWith("Dockerfile.")) {
    out.push({ id: "docker", name: "Docker", category: "infra", evidenceFile: workspacePath, supportLevel });
    return true;
  }
  if (
    baseName === "docker-compose.yml" ||
    baseName === "docker-compose.yaml" ||
    baseName === "compose.yml" ||
    baseName === "compose.yaml"
  ) {
    out.push({
      id: "docker-compose",
      name: "Docker Compose",
      category: "infra",
      evidenceFile: workspacePath,
      supportLevel,
    });
    return true;
  }
  return false;
}

export function inspectManifestFingerprints(
  baseName: string,
  absPath: string,
  workspacePath: WorkspacePath,
  supportLevel: SupportLevel,
  out: StackFingerprintEntry[],
): void {
  if (matchStaticManifestName(baseName, workspacePath, out)) return;

  if (baseName === "package.json") {
    const content = readBoundedUtf8(absPath);
    if (content !== null) {
      matchDependencyRules(
        extractPackageJsonDeps(content),
        NODE_DEPENDENCY_RULES,
        workspacePath,
        supportLevel,
        out,
      );
    }
    return;
  }
  if (baseName === "pyproject.toml" || baseName === "requirements.txt") {
    const content = readBoundedUtf8(absPath);
    if (content !== null) {
      const deps =
        baseName === "pyproject.toml" ? extractPyprojectDeps(content) : extractRequirementsDeps(content);
      matchDependencyRules(deps, PYTHON_DEPENDENCY_RULES, workspacePath, supportLevel, out);
    }
    return;
  }
  if (baseName === "go.mod") {
    const content = readBoundedUtf8(absPath);
    if (content === null) return;
    for (const rule of GO_MODULE_RULES) {
      if (rule.matchKeys.some((key) => content.includes(key))) {
        out.push({
          id: rule.id,
          name: rule.name,
          category: rule.category,
          evidenceFile: workspacePath,
          supportLevel,
        });
      }
    }
  }
}
