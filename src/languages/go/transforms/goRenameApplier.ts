import fs from "node:fs";
import {
  computeContentFingerprint,
  defaultWorkspaceFileWriter,
  preserveLineEndings,
  readFileFingerprintInsideBoundary,
} from "../../../platform/fs/atomicWrite.js";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { TreeSitterRuntime } from "../../../platform/treesitter/index.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { createWorkspacePath } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  AppliedFileSummary,
  ApplyTransformPlanInput,
  PlannedRenameEdit,
  RefactoringError,
  RefactoringFileWriter,
  RenameSymbolTransformPlan,
  RenameSymbolTransformReceipt,
  TransformReceipt,
} from "../../contracts/public.js";
import {
  rollbackGoWrittenFiles,
  verifyWrittenGoSyntax,
  writeGoFilesSafely,
} from "./goRenameFileIo.js";
import type { GoRewrittenFile } from "./goRenameFileIo.js";
import { computeGoRenamePlanFingerprint } from "./goRenameValidation.js";

function verifyDiskFingerprints(
  boundary: WorkspaceBoundary,
  plan: RenameSymbolTransformPlan,
): RefactoringError | null {
  for (const [rawPath, expectedFp] of Object.entries(plan.expectedFileFingerprints)) {
    const parsedPath = createWorkspacePath(rawPath);
    if (!parsedPath.ok) {
      return {
        code: "STALE_PLAN_FINGERPRINT",
        message: `Plan references invalid workspace path '${rawPath}'.`,
        evidence: { symbolId: plan.symbolId },
      };
    }
    const diskFp = readFileFingerprintInsideBoundary(boundary, parsedPath.value);
    if (!diskFp.ok) {
      return {
        code: "STALE_PLAN_FINGERPRINT",
        message: diskFp.error.message,
        evidence: { symbolId: plan.symbolId, file: parsedPath.value },
      };
    }
    if (diskFp.value !== expectedFp) {
      return {
        code: "STALE_PLAN_FINGERPRINT",
        message: `File '${parsedPath.value}' changed on disk since TransformPlan was generated.`,
        evidence: { symbolId: plan.symbolId, file: parsedPath.value },
      };
    }
  }
  return null;
}

function applySpansToContent(
  filePath: WorkspacePath,
  symbolId: string,
  originalText: string,
  fileEdits: readonly PlannedRenameEdit[],
): Result<string, RefactoringError> {
  const normalized = originalText.replace(/\r\n/g, "\n");
  const ascending = [...fileEdits].sort((a, b) => a.start - b.start);

  for (let i = 0; i < ascending.length; i += 1) {
    const edit = ascending[i]!;
    if (edit.start < 0 || edit.end > normalized.length || edit.start > edit.end) {
      return err({
        code: "STALE_PLAN_FINGERPRINT",
        message: `Rename span out of bounds in '${filePath}'.`,
        evidence: { symbolId, file: filePath },
      });
    }
    const prev = ascending[i - 1];
    if (prev !== undefined && prev.end > edit.start) {
      return err({
        code: "UNSAFE_REFERENCE_PATTERN",
        message: `Overlapping rename spans detected in '${filePath}' during plan apply.`,
        evidence: { symbolId, file: filePath },
      });
    }
    if (normalized.slice(edit.start, edit.end) !== edit.oldText) {
      return err({
        code: "STALE_PLAN_FINGERPRINT",
        message: `Expected token '${edit.oldText}' changed in '${filePath}' before rename apply.`,
        evidence: { symbolId, file: filePath },
      });
    }
  }

  let updated = normalized;
  for (let i = ascending.length - 1; i >= 0; i -= 1) {
    const edit = ascending[i]!;
    updated = updated.slice(0, edit.start) + edit.replacementText + updated.slice(edit.end);
  }
  return ok(preserveLineEndings(updated, originalText));
}

function computeGoRewritesInMemory(
  boundary: WorkspaceBoundary,
  plan: RenameSymbolTransformPlan,
): Result<readonly GoRewrittenFile[], RefactoringError> {
  const editsByFile = new Map<WorkspacePath, PlannedRenameEdit[]>();
  for (const edit of plan.edits) {
    const list = editsByFile.get(edit.file) ?? [];
    list.push(edit);
    editsByFile.set(edit.file, list);
  }

  const outputs: GoRewrittenFile[] = [];
  for (const change of plan.fileChanges) {
    const absRes = boundary.toAbsolutePath(change.file);
    if (!absRes.ok || !fs.existsSync(absRes.value)) {
      return err({
        code: "STALE_PLAN_FINGERPRINT",
        message: `Planned Go file '${change.file}' is missing on disk.`,
        evidence: { symbolId: plan.symbolId, file: change.file },
      });
    }
    let originalContent: string;
    try {
      originalContent = fs.readFileSync(absRes.value, "utf8");
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      return err({
        code: "FS_WRITE_FAILED",
        message: `Failed to read '${change.file}': ${detail}`,
        evidence: { symbolId: plan.symbolId, file: change.file },
      });
    }
    const updatedRes = applySpansToContent(
      change.file,
      plan.symbolId,
      originalContent,
      editsByFile.get(change.file) ?? [],
    );
    if (!updatedRes.ok) return updatedRes;
    outputs.push({
      workspacePath: change.file,
      originalContent,
      updatedContent: updatedRes.value,
    });
  }
  return ok(outputs);
}

function buildGoRenameReceipt(
  plan: RenameSymbolTransformPlan,
  rewritten: readonly GoRewrittenFile[],
  readBack: ReadonlyMap<WorkspacePath, string>,
): RenameSymbolTransformReceipt {
  const originalByPath = new Map(rewritten.map((f) => [f.workspacePath, f.originalContent]));
  const appliedFiles: AppliedFileSummary[] = plan.fileChanges.map((change) => {
    const beforeContent = originalByPath.get(change.file) ?? "";
    const afterContent = readBack.get(change.file) ?? "";
    return {
      path: change.file,
      action: change.action,
      role: change.role,
      beforeFingerprint: change.expectedBeforeFingerprint,
      afterFingerprint: computeContentFingerprint(afterContent),
      byteDelta: Buffer.byteLength(afterContent, "utf8") - Buffer.byteLength(beforeContent, "utf8"),
    };
  });

  return {
    schemaVersion: "1.0",
    operation: "renameSymbol",
    planFingerprint: plan.planFingerprint,
    symbolId: plan.symbolId,
    newSymbolId: plan.newSymbolId,
    oldName: plan.symbolName,
    newName: plan.newName,
    sourceFile: plan.sourceFile,
    editCount: plan.edits.length,
    affectsPublicApi: plan.affectsPublicApi,
    appliedFiles,
    untouchedFilesCount: 0,
    syntaxVerified: true,
  };
}

export async function applyGoTransformPlan(
  runtime: TreeSitterRuntime,
  input: ApplyTransformPlanInput,
): Promise<Result<TransformReceipt, RefactoringError>> {
  const { plan } = input;
  if (plan.operation !== "renameSymbol") {
    return err({
      code: "TRANSFORM_UNSUPPORTED",
      message: `Go native transform does not support '${plan.operation}'; only 'renameSymbol' is supported.`,
      evidence: { symbolId: plan.symbolId, file: plan.sourceFile },
    });
  }
  if (computeGoRenamePlanFingerprint(plan) !== plan.planFingerprint) {
    return err({
      code: "STALE_PLAN_FINGERPRINT",
      message: "TransformPlan fingerprint does not match its payload.",
      evidence: { symbolId: plan.symbolId, file: plan.sourceFile },
    });
  }

  const boundaryRes = createWorkspaceBoundary(input.workspaceRoot);
  if (!boundaryRes.ok) {
    return err({
      code: "WORKSPACE_INVALID",
      message: boundaryRes.error.message,
      evidence: { symbolId: plan.symbolId },
    });
  }
  const boundary = boundaryRes.value;

  const diskErr = verifyDiskFingerprints(boundary, plan);
  if (diskErr !== null) return err(diskErr);

  const rewrittenRes = computeGoRewritesInMemory(boundary, plan);
  if (!rewrittenRes.ok) return rewrittenRes;
  const rewritten = rewrittenRes.value;

  const originals = new Map<WorkspacePath, string>(
    rewritten.map((item) => [item.workspacePath, item.originalContent]),
  );
  const writer: RefactoringFileWriter =
    input.fileWriter ?? {
      writeFile: (workspacePath, content) =>
        defaultWorkspaceFileWriter.writeFile(boundary, workspacePath, content),
    };

  const writeRes = writeGoFilesSafely(plan, rewritten, originals, writer);
  if (!writeRes.ok) return writeRes;

  const verifiedRes = await verifyWrittenGoSyntax(
    runtime,
    boundary,
    rewritten,
    input.fileWriter !== undefined,
  );
  if (!verifiedRes.ok) {
    const writtenPaths = rewritten.map((item) => item.workspacePath);
    const warnings = rollbackGoWrittenFiles(writtenPaths, originals, writer);
    return err({
      code: "POST_WRITE_PARSE_FAILED",
      message: `Post-write Go syntax verification failed with ${String(verifiedRes.error.length)} diagnostic(s).`,
      evidence: {
        symbolId: plan.symbolId,
        syntaxErrors: verifiedRes.error,
        writtenFilesBeforeFailure: writtenPaths,
        ...(warnings.length > 0 ? { localRollbackWarnings: warnings } : {}),
      },
    });
  }

  return ok(buildGoRenameReceipt(plan, rewritten, verifiedRes.value));
}
