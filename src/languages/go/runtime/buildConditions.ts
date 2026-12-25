/**
 * Normalized Go build conditions and the tag / file-name constraint semantics that
 * depend on them.
 *
 * This module is the single owner of "which conditions are active": GOOS, GOARCH,
 * explicit build tags, cgo and the `go` directive release level. It mirrors the
 * documented `go/build` semantics (`matchTag` and `goodOSArchFile`) without ever
 * invoking the Go toolchain — Tier 0 stays zero-execution.
 */

import { combineGoBuildTagAnd } from "./buildTagExpression.js";
import type { GoBuildTagResolver, GoBuildTagValue } from "./buildTagExpression.js";

/** Bump whenever the selection semantics change; part of every cache / snapshot key. */
export const GO_BUILD_SELECTION_RULE_VERSION = "1.0.0";

/** Placeholder used when the host platform cannot be mapped to a known Go value. */
export const GO_UNKNOWN_CONDITION = "unknown";

const GO_KNOWN_OPERATING_SYSTEMS: readonly string[] = [
  "aix",
  "android",
  "darwin",
  "dragonfly",
  "freebsd",
  "hurd",
  "illumos",
  "ios",
  "js",
  "linux",
  "nacl",
  "netbsd",
  "openbsd",
  "plan9",
  "solaris",
  "wasip1",
  "windows",
  "zos",
];

const GO_KNOWN_ARCHITECTURES: readonly string[] = [
  "386",
  "amd64",
  "amd64p32",
  "arm",
  "arm64",
  "arm64be",
  "armbe",
  "loong64",
  "mips",
  "mips64",
  "mips64le",
  "mips64p32",
  "mips64p32le",
  "mipsle",
  "ppc",
  "ppc64",
  "ppc64le",
  "riscv",
  "riscv64",
  "s390",
  "s390x",
  "sparc",
  "sparc64",
  "wasm",
];

const GO_UNIX_OPERATING_SYSTEMS: readonly string[] = [
  "aix",
  "android",
  "darwin",
  "dragonfly",
  "freebsd",
  "hurd",
  "illumos",
  "ios",
  "linux",
  "netbsd",
  "openbsd",
  "solaris",
];

const GO_KNOWN_OS_SET: ReadonlySet<string> = new Set(GO_KNOWN_OPERATING_SYSTEMS);
const GO_KNOWN_ARCH_SET: ReadonlySet<string> = new Set(GO_KNOWN_ARCHITECTURES);
const GO_UNIX_OS_SET: ReadonlySet<string> = new Set(GO_UNIX_OPERATING_SYSTEMS);

const NODE_PLATFORM_TO_GOOS: Readonly<Record<string, string>> = {
  aix: "aix",
  android: "android",
  darwin: "darwin",
  freebsd: "freebsd",
  linux: "linux",
  openbsd: "openbsd",
  sunos: "solaris",
  win32: "windows",
};

const NODE_ARCH_TO_GOARCH: Readonly<Record<string, string>> = {
  arm: "arm",
  arm64: "arm64",
  ia32: "386",
  loong64: "loong64",
  mips: "mips",
  ppc64: "ppc64",
  riscv64: "riscv64",
  s390x: "s390x",
  x64: "amd64",
};

const GO_RELEASE_TAG = /^go1\.(\d+)$/;

export interface GoBuildConditions {
  readonly goos: string;
  readonly goarch: string;
  /** De-duplicated and lexicographically sorted so equal inputs produce equal keys. */
  readonly tags: readonly string[];
  readonly cgoEnabled: boolean;
}

export interface GoBuildConditionsInput {
  readonly goos?: string;
  readonly goarch?: string;
  readonly tags?: readonly string[];
  readonly cgoEnabled?: boolean;
}

function normalizeConditionToken(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeTagList(tags: readonly string[] | undefined): readonly string[] {
  const collected = new Set<string>();
  for (const raw of tags ?? []) {
    const token = normalizeConditionToken(raw);
    if (token !== null) collected.add(token);
  }
  return [...collected].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

/**
 * Normalizes explicitly supplied conditions, falling back to host-derived defaults.
 * An unmappable host yields `GO_UNKNOWN_CONDITION`, which makes every dependent
 * decision `unknown` instead of silently guessing a platform.
 */
export function normalizeGoBuildConditions(input?: GoBuildConditionsInput): GoBuildConditions {
  const goos =
    normalizeConditionToken(input?.goos) ??
    NODE_PLATFORM_TO_GOOS[process.platform] ??
    GO_UNKNOWN_CONDITION;
  const goarch =
    normalizeConditionToken(input?.goarch) ??
    NODE_ARCH_TO_GOARCH[process.arch] ??
    GO_UNKNOWN_CONDITION;
  return {
    goos,
    goarch,
    tags: normalizeTagList(input?.tags),
    cgoEnabled: input?.cgoEnabled ?? true,
  };
}

/** Stable string form used inside cache keys and analyzer config fingerprints. */
export function formatGoBuildSelectionFingerprint(conditions: GoBuildConditions): string {
  return [
    `rule=${GO_BUILD_SELECTION_RULE_VERSION}`,
    `goos=${conditions.goos}`,
    `goarch=${conditions.goarch}`,
    `cgo=${conditions.cgoEnabled ? "1" : "0"}`,
    `tags=${conditions.tags.join(",")}`,
  ].join(";");
}

/** `go 1.21` -> `21`; anything else (including a missing directive) -> `null`. */
export function parseGoVersionMinor(goVersion: string | null): number | null {
  if (goVersion === null) return null;
  const match = /^1\.(\d+)/.exec(goVersion.trim());
  if (match === null) return null;
  const minor = Number.parseInt(match[1] ?? "", 10);
  return Number.isFinite(minor) ? minor : null;
}

function resolveOperatingSystemTag(
  tag: string,
  conditions: GoBuildConditions,
): GoBuildTagValue | null {
  if (tag === conditions.goos) {
    return conditions.goos === GO_UNKNOWN_CONDITION ? "unknown" : "true";
  }
  if (!GO_KNOWN_OS_SET.has(tag)) return null;
  if (conditions.goos === GO_UNKNOWN_CONDITION) return "unknown";
  if (tag === "linux" && conditions.goos === "android") return "true";
  if (tag === "solaris" && conditions.goos === "illumos") return "true";
  if (tag === "darwin" && conditions.goos === "ios") return "true";
  return "false";
}

function resolveArchitectureTag(
  tag: string,
  conditions: GoBuildConditions,
): GoBuildTagValue | null {
  if (tag === conditions.goarch) {
    return conditions.goarch === GO_UNKNOWN_CONDITION ? "unknown" : "true";
  }
  if (!GO_KNOWN_ARCH_SET.has(tag)) return null;
  if (conditions.goarch === GO_UNKNOWN_CONDITION) return "unknown";
  return "false";
}

function resolveUnixTag(conditions: GoBuildConditions): GoBuildTagValue {
  if (conditions.goos === GO_UNKNOWN_CONDITION) return "unknown";
  return GO_UNIX_OS_SET.has(conditions.goos) ? "true" : "false";
}

function resolveReleaseTag(tag: string, goVersionMinor: number | null): GoBuildTagValue | null {
  const match = GO_RELEASE_TAG.exec(tag);
  if (match === null) return null;
  if (goVersionMinor === null) return "unknown";
  const minor = Number.parseInt(match[1] ?? "", 10);
  if (!Number.isFinite(minor)) return "unknown";
  return minor <= goVersionMinor ? "true" : "false";
}

/**
 * Builds the `go/build.matchTag` equivalent. Tags that no active condition enables
 * resolve to `false` (statically decidable); conditions we cannot know resolve to
 * `unknown`.
 */
export function createGoBuildTagResolver(
  conditions: GoBuildConditions,
  goVersionMinor: number | null,
): GoBuildTagResolver {
  const userTags = new Set(conditions.tags);
  return (tag: string): GoBuildTagValue => {
    if (tag === "cgo") return conditions.cgoEnabled ? "true" : "false";
    if (tag === "gc") return "true";
    if (tag === "gccgo") return "false";
    const osValue = resolveOperatingSystemTag(tag, conditions);
    if (osValue !== null) return osValue;
    const archValue = resolveArchitectureTag(tag, conditions);
    if (archValue !== null) return archValue;
    if (tag === "unix") return resolveUnixTag(conditions);
    if (userTags.has(tag)) return "true";
    const releaseValue = resolveReleaseTag(tag, goVersionMinor);
    if (releaseValue !== null) return releaseValue;
    return "false";
  };
}

export interface GoFileNameBuildConstraint {
  readonly os: string | null;
  readonly arch: string | null;
}

/**
 * Extracts the canonical `_GOOS`, `_GOARCH`, or `_GOOS_GOARCH` filename constraint
 * (ignoring any trailing `_test` suffix), matching `go/build.goodOSArchFile`.
 */
export function describeGoFileNameBuildConstraint(fileName: string): GoFileNameBuildConstraint {
  const stem = fileName.endsWith(".go") ? fileName.slice(0, -3) : fileName;
  const underscore = stem.indexOf("_");
  if (underscore < 0) return { os: null, arch: null };
  const segments = stem.slice(underscore + 1).split("_");
  const effective =
    segments[segments.length - 1] === "test" ? segments.slice(0, -1) : segments;
  const tail = effective[effective.length - 1];
  if (tail === undefined) return { os: null, arch: null };
  const beforeTail = effective.length >= 2 ? effective[effective.length - 2] : undefined;
  if (beforeTail !== undefined && GO_KNOWN_OS_SET.has(beforeTail) && GO_KNOWN_ARCH_SET.has(tail)) {
    return { os: beforeTail, arch: tail };
  }
  if (GO_KNOWN_OS_SET.has(tail)) return { os: tail, arch: null };
  if (GO_KNOWN_ARCH_SET.has(tail)) return { os: null, arch: tail };
  return { os: null, arch: null };
}

/**
 * `go/build.goodOSArchFile` equivalent: only a trailing `_GOOS`, `_GOARCH` or
 * `_GOOS_GOARCH` suffix (after an optional trailing `_test`) constrains a file name.
 * A file name is never excluded because of an arbitrary word in it.
 */
export function evaluateGoFileNameConstraint(
  fileName: string,
  resolve: GoBuildTagResolver,
): GoBuildTagValue {
  const { os, arch } = describeGoFileNameBuildConstraint(fileName);
  if (os !== null && arch !== null) {
    return combineGoBuildTagAnd(resolve(os), resolve(arch));
  }
  if (os !== null) return resolve(os);
  if (arch !== null) return resolve(arch);
  return "true";
}
