import type { ManagedTsProject } from "../runtime/managedTsProject.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  PlannedRenameEdit,
  RefactoringError,
  RenameSymbolTransformPlan,
} from "../../contracts/public.js";
import type { RewrittenFileOutput } from "./importRewriter.js";
import { resolveTopLevelSourceSymbol } from "./supportChecker.js";

function toLfOffset(text: string, rawOffset: number): number {
  let crCount = 0;
  for (let i = 0; i < rawOffset && i < text.length; i += 1) {
    if (text[i] === "\r" && text[i + 1] === "\n") {
      crCount += 1;
    }
  }
  return rawOffset - crCount;
}

export function normalizeEditsToLfOffsets(
  managedProject: ManagedTsProject,
  edits: readonly PlannedRenameEdit[],
): readonly PlannedRenameEdit[] {
  const fullTextCache = new Map<WorkspacePath, string>();
  return edits.map((edit) => {
    let text = fullTextCache.get(edit.file);
    if (text === undefined) {
      text = managedProject.getSourceFile(edit.file)?.getFullText() ?? "";
      fullTextCache.set(edit.file, text);
    }
    if (!text.includes("\r\n")) {
      return edit;
    }
    return {
      ...edit,
      start: toLfOffset(text, edit.start),
      end: toLfOffset(text, edit.end),
    };
  });
}

function applySpansDescending(
  filePath: WorkspacePath,
  symbolId: string,
  originalText: string,
  fileEdits: readonly PlannedRenameEdit[],
): Result<string, RefactoringError> {
  const hasBom = originalText.startsWith("\uFEFF");
  const usesCrlf = originalText.includes("\r\n");
  const normalized = usesCrlf ? originalText.replace(/\r\n/g, "\n") : originalText;
  const ascending = [...fileEdits].sort((a, b) => a.start - b.start);
  for (let i = 0; i < ascending.length; i += 1) {
    const edit = ascending[i];
    if (edit === undefined) {
      continue;
    }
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
    const edit = ascending[i];
    if (edit !== undefined) {
      updated = updated.slice(0, edit.start) + edit.replacementText + updated.slice(edit.end);
    }
  }
  const withEol = usesCrlf ? updated.replace(/\n/g, "\r\n") : updated;
  return ok(hasBom && !withEol.startsWith("\uFEFF") ? `\uFEFF${withEol}` : withEol);
}

export function computeRenameRewritesInMemory(input: {
  readonly managedProject: ManagedTsProject;
  readonly plan: RenameSymbolTransformPlan;
}): Result<readonly RewrittenFileOutput[], RefactoringError> {
  const { managedProject, plan } = input;
  const resolved = resolveTopLevelSourceSymbol({
    managedProject,
    symbolId: plan.symbolId,
    expectedSourceFingerprint: plan.sourceFingerprint,
  });
  if (!resolved.ok) {
    return resolved;
  }

  const editsByFile = new Map<WorkspacePath, PlannedRenameEdit[]>();
  for (const edit of plan.edits) {
    const list = editsByFile.get(edit.file) ?? [];
    list.push(edit);
    editsByFile.set(edit.file, list);
  }

  const outputs: RewrittenFileOutput[] = [];
  for (const change of plan.fileChanges) {
    const sf = managedProject.getSourceFile(change.file);
    if (sf === null) {
      return err({
        code: "STALE_PLAN_FINGERPRINT",
        message: `Planned file '${change.file}' is missing from TypeScript project.`,
        evidence: { symbolId: plan.symbolId, file: change.file },
      });
    }
    const fileEdits = editsByFile.get(change.file) ?? [];
    const updated = applySpansDescending(change.file, plan.symbolId, sf.getFullText(), fileEdits);
    if (!updated.ok) {
      return updated;
    }
    outputs.push({ workspacePath: change.file, content: updated.value });
  }

  return ok(outputs);
}
