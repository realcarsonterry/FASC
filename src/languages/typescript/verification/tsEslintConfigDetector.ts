import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  collectTrustedNodeBoundaryRoots,
  isAnyTrustedRoot,
} from "../../../platform/fs/trustedNodeRoots.js";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { isReadableRegularFile } from "../../../platform/process/cliProbePrimitives.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";

const FLAT_CONFIG_NAMES = [
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
  "eslint.config.mts",
  "eslint.config.cts",
] as const;

const LEGACY_EXECUTABLE_CONFIG_NAMES = [".eslintrc.js", ".eslintrc.cjs", ".eslintrc.mjs"] as const;
const LEGACY_DATA_CONFIG_NAMES = [
  ".eslintrc.yaml",
  ".eslintrc.yml",
  ".eslintrc.json",
  ".eslintrc",
] as const;

export interface DetectedEslintConfig {
  readonly format: "flat" | "legacy";
  readonly absPath: string;
  readonly workspacePath: WorkspacePath | undefined;
  readonly displayName: string;
  readonly executableConfig: boolean;
  readonly pluginExecutionRisk: boolean;
  readonly riskReasons: readonly string[];
  readonly configFingerprint: string;
  readonly hasCoexistingLegacyConfig: boolean;
}

export type LocatedLocalEslint =
  | {
      readonly kind: "found";
      readonly scriptAbs: string;
      readonly version: string | null;
      readonly sourceLabel: string;
    }
  | { readonly kind: "rejected_escape"; readonly detail: string }
  | { readonly kind: "not_found" };

type RawDetectedConfig = Omit<DetectedEslintConfig, "hasCoexistingLegacyConfig">;

function hashNormalizedContent(prefix: string, content: string): string {
  const normalized = content.replaceAll("\r\n", "\n");
  return crypto.createHash("sha256").update(`${prefix}\0${normalized}`, "utf8").digest("hex").slice(0, 16);
}

function readUtf8Safe(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function hasNonEmptyEntry(value: unknown): boolean {
  if (typeof value === "string") return value.trim().length > 0;
  return Array.isArray(value) && value.length > 0;
}

function inspectLegacyObjectRisk(obj: Record<string, unknown>, reasons: string[]): void {
  if (hasNonEmptyEntry(obj["plugins"]) || hasNonEmptyEntry(obj["extends"])) {
    reasons.push("legacy_plugins_or_extends");
  }
  if (hasNonEmptyEntry(obj["parser"]) || hasNonEmptyEntry(obj["processor"])) {
    reasons.push("legacy_custom_parser_or_processor");
  }
  const overrides = obj["overrides"];
  if (!Array.isArray(overrides)) return;
  for (const item of overrides) {
    if (typeof item === "object" && item !== null && !Array.isArray(item)) {
      inspectLegacyObjectRisk(item as Record<string, unknown>, reasons);
    }
  }
}

function analyzeLegacyJsonRisk(raw: string): readonly string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return ["unparseable_legacy_config"];
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return ["invalid_legacy_config_root"];
  }
  const obj = parsed as Record<string, unknown>;
  const reasons: string[] = [];
  inspectLegacyObjectRisk(obj, reasons);
  if (obj["root"] !== true) {
    reasons.push("cascading_ancestor_config_risk");
  }
  return [...new Set(reasons)];
}

function analyzeLegacyYamlRisk(raw: string): readonly string[] {
  const reasons: string[] = [];
  if (/^\s*(?:plugins|extends)\s*:/m.test(raw)) reasons.push("legacy_plugins_or_extends");
  if (/^\s*(?:parser|processor)\s*:/m.test(raw)) reasons.push("legacy_custom_parser_or_processor");
  if (!/^\s*root\s*:\s*true\b/m.test(raw)) reasons.push("cascading_ancestor_config_risk");
  return reasons;
}

function analyzeLegacyDataFileRisk(fileName: string, content: string | null): readonly string[] {
  if (content === null) return ["unreadable_legacy_config"];
  if (fileName === ".eslintrc.json") return analyzeLegacyJsonRisk(content);
  if (fileName === ".eslintrc" && content.trimStart().startsWith("{")) {
    return analyzeLegacyJsonRisk(content);
  }
  return analyzeLegacyYamlRisk(content);
}

function toWorkspacePathOrUndefined(workspaceRootAbs: string, absPath: string): WorkspacePath | undefined {
  const boundary = createWorkspaceBoundary(workspaceRootAbs);
  if (!boundary.ok) return undefined;
  const rel = boundary.value.toWorkspacePath(absPath);
  return rel.ok ? rel.value : undefined;
}

function buildExecutableConfig(
  format: "flat" | "legacy",
  workspaceRootAbs: string,
  absPath: string,
  name: string,
): RawDetectedConfig {
  const wp = toWorkspacePathOrUndefined(workspaceRootAbs, absPath);
  const displayName = wp ?? name;
  const content = readUtf8Safe(absPath) ?? "<unreadable>";
  const riskReason = format === "flat" ? "executable_flat_config" : "executable_legacy_config";
  return {
    format,
    absPath,
    workspacePath: wp,
    displayName,
    executableConfig: true,
    pluginExecutionRisk: true,
    riskReasons: [riskReason],
    configFingerprint: hashNormalizedContent(`${format}:${displayName}`, content),
  };
}

function findFlatConfig(dirs: readonly string[], workspaceRootAbs: string): RawDetectedConfig | null {
  for (const dir of dirs) {
    for (const name of FLAT_CONFIG_NAMES) {
      const absPath = path.join(dir, name);
      if (isReadableRegularFile(absPath)) {
        return buildExecutableConfig("flat", workspaceRootAbs, absPath, name);
      }
    }
  }
  return null;
}

function findLegacyPackageConfig(dir: string, workspaceRootAbs: string): RawDetectedConfig | null {
  const pkgAbs = path.join(dir, "package.json");
  if (!isReadableRegularFile(pkgAbs)) return null;
  const raw = readUtf8Safe(pkgAbs);
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const eslintConfig = (parsed as Record<string, unknown>)["eslintConfig"];
  if (eslintConfig === undefined) return null;
  const wp = toWorkspacePathOrUndefined(workspaceRootAbs, pkgAbs);
  const displayName = `${wp ?? "package.json"}#eslintConfig`;
  const serialized = JSON.stringify(eslintConfig) ?? "null";
  const riskReasons = analyzeLegacyJsonRisk(serialized);
  return {
    format: "legacy",
    absPath: pkgAbs,
    workspacePath: wp,
    displayName,
    executableConfig: false,
    pluginExecutionRisk: riskReasons.length > 0,
    riskReasons,
    configFingerprint: hashNormalizedContent(`legacy:${displayName}`, serialized),
  };
}

function findLegacyFileInDir(dir: string, workspaceRootAbs: string): RawDetectedConfig | null {
  for (const name of LEGACY_EXECUTABLE_CONFIG_NAMES) {
    const absPath = path.join(dir, name);
    if (isReadableRegularFile(absPath)) {
      return buildExecutableConfig("legacy", workspaceRootAbs, absPath, name);
    }
  }
  for (const name of LEGACY_DATA_CONFIG_NAMES) {
    const absPath = path.join(dir, name);
    if (!isReadableRegularFile(absPath)) continue;
    const wp = toWorkspacePathOrUndefined(workspaceRootAbs, absPath);
    const displayName = wp ?? name;
    const content = readUtf8Safe(absPath);
    const riskReasons = analyzeLegacyDataFileRisk(name, content);
    return {
      format: "legacy",
      absPath,
      workspacePath: wp,
      displayName,
      executableConfig: false,
      pluginExecutionRisk: riskReasons.length > 0,
      riskReasons,
      configFingerprint: hashNormalizedContent(`legacy:${displayName}`, content ?? "<unreadable>"),
    };
  }
  return findLegacyPackageConfig(dir, workspaceRootAbs);
}

function findLegacyConfig(dirs: readonly string[], workspaceRootAbs: string): RawDetectedConfig | null {
  for (const dir of dirs) {
    const found = findLegacyFileInDir(dir, workspaceRootAbs);
    if (found !== null) return found;
  }
  return null;
}

export function detectEslintConfig(workspaceRootAbs: string, effectiveRoot: string): DetectedEslintConfig | null {
  const dirs = effectiveRoot === workspaceRootAbs ? [effectiveRoot] : [effectiveRoot, workspaceRootAbs];
  const flat = findFlatConfig(dirs, workspaceRootAbs);
  const legacy = findLegacyConfig(dirs, workspaceRootAbs);
  if (flat !== null) return { ...flat, hasCoexistingLegacyConfig: legacy !== null };
  if (legacy !== null) return { ...legacy, hasCoexistingLegacyConfig: false };
  return null;
}

function readPackageVersion(pkgJsonAbs: string): string | null {
  const raw = readUtf8Safe(pkgJsonAbs);
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const version = (parsed as { version?: unknown }).version;
    return typeof version === "string" && version.trim().length > 0 ? version.trim() : null;
  } catch {
    return null;
  }
}

function tryLocateEslintInNodeModules(
  nodeModulesDir: string,
  sourceLabel: string,
  trustedRoots: readonly string[],
): LocatedLocalEslint {
  const scriptAbs = path.join(nodeModulesDir, "eslint", "bin", "eslint.js");
  if (!isReadableRegularFile(scriptAbs)) return { kind: "not_found" };
  let realScript: string;
  try {
    realScript = fs.realpathSync.native(scriptAbs);
  } catch {
    return {
      kind: "rejected_escape",
      detail: `Local ESLint entry '${sourceLabel}/eslint/bin/eslint.js' could not be canonicalized.`,
    };
  }
  if (!isAnyTrustedRoot(trustedRoots, realScript)) {
    return {
      kind: "rejected_escape",
      detail: `Local ESLint entry '${sourceLabel}/eslint/bin/eslint.js' resolves outside trusted repository roots (symlink/junction escape rejected).`,
    };
  }
  const pkgJsonAbs = path.join(nodeModulesDir, "eslint", "package.json");
  const version = isReadableRegularFile(pkgJsonAbs) ? readPackageVersion(pkgJsonAbs) : null;
  return { kind: "found", scriptAbs: realScript, version, sourceLabel: `${sourceLabel}/eslint` };
}

export function locateLocalEslintBinary(
  effectiveRoot: string,
  workspaceRootAbs: string,
  readonlyLookupRoots?: readonly string[],
): LocatedLocalEslint {
  const trustedRoots = collectTrustedNodeBoundaryRoots(workspaceRootAbs, readonlyLookupRoots ?? []);
  const candidates: Array<{ readonly dir: string; readonly label: string }> = [
    { dir: path.join(effectiveRoot, "node_modules"), label: "node_modules" },
  ];
  if (path.resolve(workspaceRootAbs) !== path.resolve(effectiveRoot)) {
    candidates.push({ dir: path.join(workspaceRootAbs, "node_modules"), label: "<repo>/node_modules" });
  }
  for (const root of readonlyLookupRoots ?? []) {
    if (root.length === 0) continue;
    candidates.push({ dir: root, label: "<readonly-deps>" });
    candidates.push({ dir: path.join(root, "node_modules"), label: "<readonly-deps>/node_modules" });
  }
  for (const cand of candidates) {
    const res = tryLocateEslintInNodeModules(cand.dir, cand.label, trustedRoots);
    if (res.kind !== "not_found") return res;
  }
  return { kind: "not_found" };
}

export function describeEslintRisk(config: DetectedEslintConfig, hasLocalBin: boolean): string {
  const factors = [...config.riskReasons, ...(hasLocalBin ? ["local_node_modules_binary"] : [])];
  return factors.length > 0 ? factors.join(", ") : "static_data_config";
}
