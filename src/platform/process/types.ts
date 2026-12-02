export type ProcessTerminationReason = "completed" | "timed_out" | "aborted";

export type ProcessErrorCode =
  | "INVALID_COMMAND"
  | "INVALID_ENV_OVERRIDE"
  | "SPAWN_FAILED"
  | "ALREADY_ABORTED";

export interface ProcessExecutionError {
  readonly code: ProcessErrorCode;
  readonly message: string;
  readonly systemCode?: string;
}

export interface RunProcessOptions {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly maxStdoutBytes?: number;
  readonly maxStderrBytes?: number;
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly extraAllowedEnvKeys?: readonly string[];
}

export interface ProcessExecutionOutput {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
  readonly outputTruncated: boolean;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly terminationReason: ProcessTerminationReason;
  readonly durationMs: number;
}
