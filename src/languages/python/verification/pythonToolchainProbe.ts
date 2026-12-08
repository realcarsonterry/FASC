import fs from "node:fs";
import path from "node:path";
import { resolveProjectRoot } from "../../../platform/fs/projectRootResolver.js";
import { runProcess } from "../../../platform/process/runProcess.js";
import type {
  ProcessExecutionError,
  ProcessExecutionOutput,
  RunProcessOptions,
} from "../../../platform/process/types.js";
import type { ProjectRootPath } from "../../../shared/languageId.js";
import type { Result } from "../../../shared/result.js";

export type PythonProcessRunner = (
  options: RunProcessOptions,
) => Promise<Result<ProcessExecutionOutput, ProcessExecutionError>>;

export interface PythonVenvInfo {
  readonly venvDir: string;
  readonly binDir: string;
  readonly pythonExe: string | null;
  readonly sitePackagesDirs: readonly string[];
}

export interface ProbedToolSpec {
  readonly toolName: string;
  readonly command: string;
  readonly baseArgs: readonly string[];
  readonly version: string | null;
  readonly display: string;
}

export const READONLY_VENV_ENV_KEY = "FASC_PYTHON_READONLY_VENV";
const PROBE_TIMEOUT_MS = 5_000;
const PROBE_MAX_OUTPUT_BYTES = 16 * 1024;
const VENV_CANDIDATE_NAMES = [".venv", "venv"] as const;

export const DEFAULT_PYTHON_PROCESS_RUNNER: PythonProcessRunner = (options) => runProcess(options);

function isReadableDir(dirPath: string): boolean {
  try {
    if (!fs.statSync(dirPath).isDirectory()) return false;
    fs.accessSync(dirPath, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function isReadableFile(filePath: string): boolean {
  try {
    if (!fs.statSync(filePath).isFile()) return false;
    fs.accessSync(filePath, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function collectVenvSitePackages(venvDir: string, platform: NodeJS.Platform): readonly string[] {
  const dirs: string[] = [];
  const winCandidate = path.join(venvDir, "Lib", "site-packages");
  if (isReadableDir(winCandidate)) {
    dirs.push(winCandidate);
  }
  const libDir = path.join(venvDir, "lib");
  if (isReadableDir(libDir)) {
    const direct = path.join(libDir, "site-packages");
    if (isReadableDir(direct)) {
      dirs.push(direct);
    }
    try {
      const entries = fs.readdirSync(libDir, { withFileTypes: true }).sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
      );
      for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.startsWith("python")) continue;
        const sp = path.join(libDir, entry.name, "site-packages");
        if (isReadableDir(sp)) dirs.push(sp);
      }
    } catch {
      // Ignore unreadable lib directory.
    }
  }
  const seen = new Set<string>();
  return dirs.filter((dir) => {
    const key = platform === "win32" ? dir.toLowerCase() : dir;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function resolveVenvExecutable(
  venvDir: string,
  baseName: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const binDir = platform === "win32" ? path.join(venvDir, "Scripts") : path.join(venvDir, "bin");
  const candidates =
    platform === "win32"
      ? [`${baseName}.exe`, baseName]
      : [baseName];
  for (const name of candidates) {
    const full = path.join(binDir, name);
    if (isReadableFile(full)) {
      return full;
    }
  }
  return null;
}

export function inspectVenvDirectory(
  venvDir: string,
  platform: NodeJS.Platform = process.platform,
): PythonVenvInfo | null {
  if (!isReadableDir(venvDir)) return null;
  let canonicalDir: string;
  try {
    canonicalDir = fs.realpathSync.native(venvDir);
  } catch {
    return null;
  }
  const binDir =
    platform === "win32" ? path.join(canonicalDir, "Scripts") : path.join(canonicalDir, "bin");
  const pythonExe =
    resolveVenvExecutable(canonicalDir, "python", platform) ??
    resolveVenvExecutable(canonicalDir, "python3", platform);
  const sitePackagesDirs = collectVenvSitePackages(canonicalDir, platform);
  if (pythonExe === null && sitePackagesDirs.length === 0) {
    return null;
  }
  return { venvDir: canonicalDir, binDir, pythonExe, sitePackagesDirs };
}

export function discoverVenvInfo(
  searchRoots: readonly string[],
  platform: NodeJS.Platform = process.platform,
): PythonVenvInfo | null {
  for (const root of searchRoots) {
    if (root.length === 0) continue;
    const direct = inspectVenvDirectory(root, platform);
    if (direct !== null && VENV_CANDIDATE_NAMES.includes(path.basename(root) as ".venv" | "venv")) {
      return direct;
    }
    for (const name of VENV_CANDIDATE_NAMES) {
      const found = inspectVenvDirectory(path.join(root, name), platform);
      if (found !== null) return found;
    }
  }
  return null;
}

export function resolveEffectivePythonProjectRoot(
  rootAbs: string,
  projectRootPath: ProjectRootPath,
): string {
  if (projectRootPath === ".") return rootAbs;
  const resolved = resolveProjectRoot(rootAbs, projectRootPath);
  return resolved.ok ? resolved.value : rootAbs;
}

function parseVersionText(stdout: string, stderr: string): string | null {
  const combined = `${stdout}\n${stderr}`.trim();
  const firstLine = combined.split(/\r?\n/)[0]?.trim() ?? "";
  if (firstLine.length === 0) return null;
  const match = /\d+\.\d+(?:\.\d+)?/.exec(firstLine);
  return match?.[0] ?? firstLine.slice(0, 48);
}

async function probeCommandAlive(
  runner: PythonProcessRunner,
  command: string,
  args: readonly string[],
  cwd: string,
): Promise<{ readonly alive: boolean; readonly version: string | null }> {
  const res = await runner({
    command,
    args,
    cwd,
    timeoutMs: PROBE_TIMEOUT_MS,
    maxStdoutBytes: PROBE_MAX_OUTPUT_BYTES,
    maxStderrBytes: PROBE_MAX_OUTPUT_BYTES,
    envOverrides: { PYTHONDONTWRITEBYTECODE: "1" },
  });
  if (!res.ok || res.value.timedOut || res.value.aborted || res.value.exitCode !== 0) {
    return { alive: false, version: null };
  }
  return { alive: true, version: parseVersionText(res.value.stdout, res.value.stderr) };
}

export async function probePythonInterpreter(
  runner: PythonProcessRunner,
  cwd: string,
  venvDirs: readonly string[],
  platform: NodeJS.Platform = process.platform,
): Promise<ProbedToolSpec | null> {
  const candidates: string[] = [];
  for (const venvDir of venvDirs) {
    const exe =
      resolveVenvExecutable(venvDir, "python", platform) ??
      resolveVenvExecutable(venvDir, "python3", platform);
    if (exe !== null) candidates.push(exe);
  }
  // On Windows, prefer `python` before `python3` to avoid WindowsApps store stub delays.
  candidates.push(...(platform === "win32" ? ["python", "python3"] : ["python3", "python"]));

  for (const cmd of candidates) {
    const check = await probeCommandAlive(runner, cmd, ["--version"], cwd);
    if (check.alive) {
      return {
        toolName: "python",
        command: cmd,
        baseArgs: [],
        version: check.version,
        display: path.basename(cmd),
      };
    }
  }
  return null;
}

async function probeNamedTool(params: {
  readonly runner: PythonProcessRunner;
  readonly toolName: string;
  readonly cwd: string;
  readonly venvDirs: readonly string[];
  readonly python: ProbedToolSpec | null;
  readonly platform: NodeJS.Platform;
}): Promise<ProbedToolSpec | null> {
  const { runner, toolName, cwd, venvDirs, python, platform } = params;
  for (const venvDir of venvDirs) {
    const exe = resolveVenvExecutable(venvDir, toolName, platform);
    if (exe !== null) {
      const check = await probeCommandAlive(runner, exe, ["--version"], cwd);
      if (check.alive) {
        return { toolName, command: exe, baseArgs: [], version: check.version, display: toolName };
      }
    }
  }

  const pathCheck = await probeCommandAlive(runner, toolName, ["--version"], cwd);
  if (pathCheck.alive) {
    return { toolName, command: toolName, baseArgs: [], version: pathCheck.version, display: toolName };
  }

  if (python !== null) {
    const modCheck = await probeCommandAlive(
      runner,
      python.command,
      ["-m", toolName, "--version"],
      cwd,
    );
    if (modCheck.alive) {
      return {
        toolName,
        command: python.command,
        baseArgs: ["-m", toolName],
        version: modCheck.version,
        display: `python -m ${toolName}`,
      };
    }
  }
  return null;
}

export async function probePythonTypeCheckerTool(
  runner: PythonProcessRunner,
  cwd: string,
  venvDirs: readonly string[],
  platform: NodeJS.Platform = process.platform,
): Promise<ProbedToolSpec | null> {
  const python = await probePythonInterpreter(runner, cwd, venvDirs, platform);
  const pyright = await probeNamedTool({
    runner,
    toolName: "pyright",
    cwd,
    venvDirs,
    python,
    platform,
  });
  if (pyright !== null) return pyright;

  return probeNamedTool({
    runner,
    toolName: "mypy",
    cwd,
    venvDirs,
    python,
    platform,
  });
}

export async function probePythonTestRunnerTool(
  runner: PythonProcessRunner,
  cwd: string,
  venvDirs: readonly string[],
  platform: NodeJS.Platform = process.platform,
): Promise<ProbedToolSpec | null> {
  const python = await probePythonInterpreter(runner, cwd, venvDirs, platform);
  const pytest = await probeNamedTool({
    runner,
    toolName: "pytest",
    cwd,
    venvDirs,
    python,
    platform,
  });
  if (pytest !== null) return pytest;

  if (python !== null) {
    return {
      toolName: "unittest",
      command: python.command,
      baseArgs: ["-m", "unittest"],
      version: python.version,
      display: "python -m unittest",
    };
  }
  return null;
}
