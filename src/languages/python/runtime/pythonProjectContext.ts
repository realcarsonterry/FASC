import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { ManagedSyntaxTree, TreeSitterRuntime } from "../../../platform/treesitter/index.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ProjectUnitDescriptor } from "../../contracts/public.js";
import { inspectPythonProjectConfig } from "./pythonConfigParser.js";
import type { PythonProjectConfig } from "./pythonConfigParser.js";
import { scanPythonSourceFilesWithMeta } from "./pythonFileScanner.js";

export interface ParsedPythonFile {
  readonly workspacePath: WorkspacePath;
  readonly sourceText: string;
  readonly isTestFile: boolean;
  readonly tree: ManagedSyntaxTree;
}

export interface PythonProjectContext {
  readonly boundary: WorkspaceBoundary;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly config: PythonProjectConfig;
  readonly files: readonly ParsedPythonFile[];
  readonly filesByPath: ReadonlyMap<WorkspacePath, ParsedPythonFile>;
  readonly truncated: boolean;
  readonly isDisposed: boolean;
  dispose(): void;
}

export interface OpenPythonProjectContextInput {
  readonly workspaceRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly runtime: TreeSitterRuntime;
}

export interface PythonContextError {
  readonly code:
    | "WORKSPACE_BOUNDARY_FAILED"
    | "SYMLINK_ESCAPE"
    | "INVALID_PYPROJECT_TOML"
    | "INVALID_UTF8_FILE"
    | "SCAN_FAILED"
    | "PARSE_FAILED";
  readonly causeCode?: string;
  readonly message: string;
}

function disposeTreesSafely(files: readonly ParsedPythonFile[]): void {
  for (const file of files) {
    try {
      file.tree.dispose();
    } catch {
      // Ensure all remaining WASM trees are released without masking primary errors.
    }
  }
}

async function parseAllScannedFiles(
  runtime: TreeSitterRuntime,
  scannedFiles: readonly { readonly workspacePath: WorkspacePath; readonly sourceText: string; readonly isTestFile: boolean }[],
): Promise<Result<readonly ParsedPythonFile[], PythonContextError>> {
  const parsedFiles: ParsedPythonFile[] = [];
  for (const scanned of scannedFiles) {
    const parsedTree = await runtime.parseSource("python", scanned.sourceText);
    if (!parsedTree.ok) {
      disposeTreesSafely(parsedFiles);
      return err({
        code: "PARSE_FAILED",
        message: `Failed to parse '${scanned.workspacePath}': ${parsedTree.error.message}`,
      });
    }
    parsedFiles.push({
      workspacePath: scanned.workspacePath,
      sourceText: scanned.sourceText,
      isTestFile: scanned.isTestFile,
      tree: parsedTree.value,
    });
  }
  return ok(parsedFiles);
}

export async function openPythonProjectContext(
  input: OpenPythonProjectContextInput,
): Promise<Result<PythonProjectContext, PythonContextError>> {
  const boundaryResult = createWorkspaceBoundary(input.workspaceRootAbs);
  if (!boundaryResult.ok) {
    return err({
      code: boundaryResult.error.code === "SYMLINK_ESCAPE" ? "SYMLINK_ESCAPE" : "WORKSPACE_BOUNDARY_FAILED",
      causeCode: boundaryResult.error.code,
      message: boundaryResult.error.message,
    });
  }
  const boundary = boundaryResult.value;

  const configResult = inspectPythonProjectConfig(boundary, input.projectUnit.rootPath);
  if (!configResult.ok) {
    return err({
      code:
        configResult.error.code === "SYMLINK_ESCAPE"
          ? "SYMLINK_ESCAPE"
          : configResult.error.code === "INVALID_PYPROJECT_TOML"
            ? "INVALID_PYPROJECT_TOML"
            : "SCAN_FAILED",
      ...(configResult.error.causeCode !== undefined ? { causeCode: configResult.error.causeCode } : {}),
      message: configResult.error.message,
    });
  }

  const scanResult = scanPythonSourceFilesWithMeta({
    boundary,
    projectRootPath: input.projectUnit.rootPath,
  });
  if (!scanResult.ok) {
    return err({
      code:
        scanResult.error.code === "SYMLINK_ESCAPE"
          ? "SYMLINK_ESCAPE"
          : scanResult.error.code === "INVALID_UTF8_FILE"
            ? "INVALID_UTF8_FILE"
            : "SCAN_FAILED",
      ...(scanResult.error.causeCode !== undefined ? { causeCode: scanResult.error.causeCode } : {}),
      message: scanResult.error.message,
    });
  }

  const parsedResult = await parseAllScannedFiles(input.runtime, scanResult.value.files);
  if (!parsedResult.ok) return parsedResult;

  const parsedFiles = parsedResult.value;
  const filesByPath = new Map<WorkspacePath, ParsedPythonFile>(
    parsedFiles.map((item) => [item.workspacePath, item]),
  );
  let disposed = false;

  return ok({
    boundary,
    projectUnit: input.projectUnit,
    config: configResult.value,
    files: parsedFiles,
    filesByPath,
    truncated: scanResult.value.truncated,
    get isDisposed(): boolean {
      return disposed;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      disposeTreesSafely(parsedFiles);
    },
  });
}
