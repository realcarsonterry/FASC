import { runProcess } from "../../../platform/process/runProcess.js";
import type {
  ProcessExecutionError,
  ProcessExecutionOutput,
  RunProcessOptions,
} from "../../../platform/process/types.js";
import type { Result } from "../../../shared/result.js";

export type GoProcessRunner = (
  request: RunProcessOptions,
) => Promise<Result<ProcessExecutionOutput, ProcessExecutionError>>;

export const DEFAULT_GO_PROCESS_RUNNER: GoProcessRunner = (request) => runProcess(request);

export const GO_ALLOWED_ENV_KEYS: readonly string[] = [
  "GOMODCACHE",
  "GOPATH",
  "GOCACHE",
  "GOROOT",
];

const PROBE_TIMEOUT_MS = 8_000;

export interface ProbedGoBinary {
  readonly command: string;
  readonly version: string | null;
  readonly display: string;
}

function parseGoVersionOutput(output: string): string | null {
  const match = /\bgo(\d+\.\d+(?:\.\d+)?)\b/.exec(output);
  return match?.[1] !== undefined ? `go${match[1]}` : null;
}

export async function probeGoBinary(
  runner: GoProcessRunner,
  cwdAbs: string,
): Promise<ProbedGoBinary | null> {
  const command = "go";
  const result = await runner({
    command,
    args: ["version"],
    cwd: cwdAbs,
    timeoutMs: PROBE_TIMEOUT_MS,
    extraAllowedEnvKeys: GO_ALLOWED_ENV_KEYS,
  });

  if (!result.ok || result.value.exitCode !== 0 || result.value.timedOut) {
    return null;
  }
  const combined = `${result.value.stdout}\n${result.value.stderr}`.trim();
  if (!combined.includes("go version")) {
    return null;
  }
  const version = parseGoVersionOutput(combined);
  return {
    command,
    version,
    display: version !== null ? `go (${version})` : "go",
  };
}
