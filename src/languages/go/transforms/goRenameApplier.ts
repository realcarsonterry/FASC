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
  MoveSymbolTransformPlan,
  MoveSymbolTransformReceipt,
  PlannedRenameEdit,
  RefactoringError,
  RefactoringFileWriter,
  RenameSymbolTransformPlan,
  RenameSymbolTransformReceipt,
  TransformReceipt,
} from "../../contracts/public.js";
import type { GoBuildConditionsInput } from "../runtime/buildConstraints.js";
import { computeGoMovePlanAndRewrites } from "./goMovePlanner.js";
import { computeGoMovePlanFingerprint } from "./goMoveValidation.js";
import {
  rollbackGoWrittenFiles,
  verifyWrittenGoSyntax,
  writeGoFilesSafely,
} from "./goRenameFileIo.js";
import type { GoRewrittenFile } from "./goRenameFileIo.js";
import { computeGoRenamePlanFingerprint } from "./goRenameValidation.js";

function verifyDiskFingerprints(
  boundary: WorkspaceBoundary,
  plan: Pick<RenameSymbolTransformPlan | MoveSymbolTransformPlan, "symbolId" | "expectedFileFingerprints">,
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

function buildAppliedFileSummaries(
  fileChanges: readonly (RenameSymbolTransformPlan | MoveSymbolTransformPlan)["fileChanges"][number][],
  rewritten: readonly GoRewrittenFile[],
  readBack: ReadonlyMap<WorkspacePath, string>,
): readonly AppliedFileSummary[] {
  const originalByPath = new Map(rewritten.map((f) => [f.workspacePath, f.originalContent]));
  return fileChanges.map((change) => {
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
}

function buildGoRenameReceipt(
  plan: RenameSymbolTransformPlan,
  rewritten: readonly GoRewrittenFile[],
  readBack: ReadonlyMap<WorkspacePath, string>,
): RenameSymbolTransformReceipt {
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
    appliedFiles: buildAppliedFileSummaries(plan.fileChanges, rewritten, readBack),
    untouchedFilesCount: 0,
    syntaxVerified: true,
  };
}

function buildGoMoveReceipt(
  plan: MoveSymbolTransformPlan,
  rewritten: readonly GoRewrittenFile[],
  readBack: ReadonlyMap<WorkspacePath, string>,
): MoveSymbolTransformReceipt {
  return {
    schemaVersion: "1.0",
    operation: "moveSymbol",
    planFingerprint: plan.planFingerprint,
    symbolId: plan.symbolId,
    sourceFile: plan.sourceFile,
    targetFile: plan.targetFile,
    preserveReExport: plan.preserveReExport,
    appliedFiles: buildAppliedFileSummaries(plan.fileChanges, rewritten, readBack),
    untouchedFilesCount: 0,
    syntaxVerified: true,
  };
}

async function writeAndVerifyGoRewrites(params: {
  readonly runtime: TreeSitterRuntime;
  readonly boundary: WorkspaceBoundary;
  readonly plan: RenameSymbolTransformPlan | MoveSymbolTransformPlan;
  readonly rewritten: readonly GoRewrittenFile[];
  readonly customWriter?: RefactoringFileWriter;
}): Promise<Result<ReadonlyMap<WorkspacePath, string>, RefactoringError>> {
  const { runtime, boundary, plan, rewritten, customWriter } = params;
  const originals = new Map<WorkspacePath, string | null>(
    rewritten.map((item) => [item.workspacePath, item.originalContent]),
  );
  const writer: RefactoringFileWriter =
    customWriter ?? {
      writeFile: (workspacePath, content) =>
        defaultWorkspaceFileWriter.writeFile(boundary, workspacePath, content),
    };

  const writeRes = writeGoFilesSafely(boundary, plan, rewritten, originals, writer);
  if (!writeRes.ok) return writeRes;

  const verifiedRes = await verifyWrittenGoSyntax(
    runtime,
    boundary,
    rewritten,
    customWriter !== undefined,
  );
  if (!verifiedRes.ok) {
    const writtenPaths = rewritten.map((item) => item.workspacePath);
    const warnings = rollbackGoWrittenFiles(boundary, writtenPaths, originals, writer);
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

  return ok(verifiedRes.value);
}

async function applyGoMovePlan(
  runtime: TreeSitterRuntime,
  boundary: WorkspaceBoundary,
  plan: MoveSymbolTransformPlan,
  customWriter: RefactoringFileWriter | undefined,
  buildConditions: GoBuildConditionsInput | undefined,
): Promise<Result<MoveSymbolTransformReceipt, RefactoringError>> {
  if (computeGoMovePlanFingerprint(plan) !== plan.planFingerprint) {
    return err({
      code: "STALE_PLAN_FINGERPRINT",
      message: "TransformPlan fingerprint does not match its payload.",
      evidence: { symbolId: plan.symbolId, file: plan.sourceFile },
    });
  }
  const diskErr = verifyDiskFingerprints(boundary, plan);
  if (diskErr !== null) return err(diskErr);

  const computed = await computeGoMovePlanAndRewrites(
    runtime,
    {
      workspaceRoot: boundary.canonicalRoot,
      tsconfigPath: plan.tsconfigPath,
      ...(plan.projectConfigPath !== undefined ? { projectConfigPath: plan.projectConfigPath } : {}),
      symbolId: plan.symbolId,
      targetPath: plan.targetFile,
      preserveReExport: plan.preserveReExport,
      expectedSourceFingerprint: plan.sourceFingerprint,
    },
    buildConditions,
  );
  if (!computed.ok) return computed;
  if (computed.value.plan.planFingerprint !== plan.planFingerprint) {
    return err({
      code: "STALE_PLAN_FINGERPRINT",
      message: "Recomputed Go moveSymbol plan fingerprint differs from the planned fingerprint.",
      evidence: { symbolId: plan.symbolId, file: plan.sourceFile },
    });
  }

  const verifiedRes = await writeAndVerifyGoRewrites({
    runtime,
    boundary,
    plan,
    rewritten: computed.value.rewrites,
    ...(customWriter !== undefined ? { customWriter } : {}),
  });
  if (!verifiedRes.ok) return verifiedRes;
  return ok(buildGoMoveReceipt(plan, computed.value.rewrites, verifiedRes.value));
}

export async function applyGoTransformPlan(
  runtime: TreeSitterRuntime,
  input: ApplyTransformPlanInput,
  buildConditions?: GoBuildConditionsInput,
): Promise<Result<TransformReceipt, RefactoringError>> {
  const { plan } = input;
  if (plan.operation !== "renameSymbol" && plan.operation !== "moveSymbol") {
    return err({
      code: "TRANSFORM_UNSUPPORTED",
      message: `Go native transform does not support '${plan.operation}'; only 'renameSymbol' and 'moveSymbol' are supported.`,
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

  if (plan.operation === "moveSymbol") {
    return applyGoMovePlan(runtime, boundary, plan, input.fileWriter, buildConditions);
  }

  if (computeGoRenamePlanFingerprint(plan) !== plan.planFingerprint) {
    return err({
      code: "STALE_PLAN_FINGERPRINT",
      message: "TransformPlan fingerprint does not match its payload.",
      evidence: { symbolId: plan.symbolId, file: plan.sourceFile },
    });
  }
  const diskErr = verifyDiskFingerprints(boundary, plan);
  if (diskErr !== null) return err(diskErr);

  const rewrittenRes = computeGoRewritesInMemory(boundary, plan);
  if (!rewrittenRes.ok) return rewrittenRes;

  const verifiedRes = await writeAndVerifyGoRewrites({
    runtime,
    boundary,
    plan,
    rewritten: rewrittenRes.value,
    ...(input.fileWriter !== undefined ? { customWriter: input.fileWriter } : {}),
  });
  if (!verifiedRes.ok) return verifiedRes;

  return ok(buildGoRenameReceipt(plan, rewrittenRes.value, verifiedRes.value));
}
