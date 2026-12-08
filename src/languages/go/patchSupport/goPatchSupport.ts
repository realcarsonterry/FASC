import { collectSyntaxErrors } from "../../../platform/treesitter/index.js";
import type { TreeSitterRuntime } from "../../../platform/treesitter/index.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  SyntaxAndPatchSupportPort,
  SyntaxCheckDiagnostic,
  SyntaxCheckFileInput,
  SyntaxCheckResult,
} from "../../contracts/public.js";
import {
  GO_IGNORED_SCAN_DIRS,
  isGoSourceFilePath,
  isGoTestFilePath,
} from "../runtime/goFileScanner.js";
import { GO_LANGUAGE_ID } from "../runtime/goModParser.js";

async function verifyGoFileSyntax(
  runtime: TreeSitterRuntime,
  fileInput: SyntaxCheckFileInput,
): Promise<readonly SyntaxCheckDiagnostic[]> {
  if (!isGoSourceFilePath(fileInput.file)) {
    return [];
  }
  const parsed = await runtime.parseSource("go", fileInput.content);
  if (!parsed.ok) {
    return [
      {
        file: fileInput.file,
        line: 1,
        column: 1,
        message: `Tree-sitter Go parser failed [${parsed.error.code}]: ${parsed.error.message}`,
      },
    ];
  }

  const tree = parsed.value;
  try {
    const errors = collectSyntaxErrors(tree.rootNode, 20);
    return errors.map((item) => ({
      file: fileInput.file,
      line: item.position.line,
      column: item.position.column,
      message: `Go syntax ${item.kind} (${item.nodeType}): ${item.snippet}`,
    }));
  } finally {
    tree.dispose();
  }
}

export function createGoPatchSupport(runtime: TreeSitterRuntime): SyntaxAndPatchSupportPort {
  return {
    languageId: GO_LANGUAGE_ID,
    executionTier: "tier0_static",

    async verifyWrittenSyntax(files: readonly SyntaxCheckFileInput[]): Promise<SyntaxCheckResult> {
      const diagnostics: SyntaxCheckDiagnostic[] = [];
      for (const fileInput of files) {
        diagnostics.push(...(await verifyGoFileSyntax(runtime, fileInput)));
      }
      return diagnostics.length === 0 ? { ok: true } : { ok: false, diagnostics };
    },

    isTestFilePath(filePath: WorkspacePath): boolean {
      return isGoTestFilePath(filePath);
    },

    isManagedSourceFile(filePath: WorkspacePath): boolean {
      return isGoSourceFilePath(filePath);
    },

    getIgnoredScanDirs(): readonly string[] {
      return GO_IGNORED_SCAN_DIRS;
    },
  };
}
