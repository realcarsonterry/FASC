import { computeContentFingerprint } from "../../platform/fs/atomicWrite.js";
import type { GitClient, GitTreeChange } from "../../platform/git-cli/types.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { CommitTransactionInput, SandboxError } from "./domain/transactionTypes.js";

interface MeasuredTree {
  readonly gitClient: Pick<GitClient, "readStagedDelta" | "readBlobText" | "readCommitIdentity">;
  readonly worktreePath: string;
  readonly identity: { readonly baseSha: string };
}

type Files = NonNullable<CommitTransactionInput["measuredFiles"]>;

function mismatch(): Result<never, SandboxError> {
  return err({
    code: "VERIFIED_CANDIDATE_MISMATCH",
    message: "Git tree or parent differs from the verified change set. Re-plan before committing.",
  });
}

async function matchesBlob(
  tx: MeasuredTree, id: string, mode: string, fingerprint: string | null, signal?: AbortSignal,
): Promise<boolean> {
  if (fingerprint === null) return mode === "000000" && /^0+$/.test(id);
  if (mode !== "100644" && mode !== "100755") return false;
  const blob = await tx.gitClient.readBlobText(tx.worktreePath, id, signal);
  return blob.ok && !blob.value.includes("\0") && computeContentFingerprint(blob.value) === fingerprint;
}

async function matchesChange(
  tx: MeasuredTree, change: GitTreeChange, file: Files[number], signal?: AbortSignal,
): Promise<boolean> {
  if (file.beforeFingerprint === null && change.afterMode !== "100644") return false;
  if (file.beforeFingerprint !== null && file.afterFingerprint !== null &&
      change.beforeMode !== change.afterMode) return false;
  return await matchesBlob(tx, change.before, change.beforeMode, file.beforeFingerprint, signal) &&
    await matchesBlob(tx, change.after, change.afterMode, file.afterFingerprint, signal);
}

export async function checkMeasuredIndex(
  tx: MeasuredTree, input: CommitTransactionInput,
): Promise<Result<string | undefined, SandboxError>> {
  const files = input.measuredFiles;
  if (!files) return ok(undefined);
  const staged = await tx.gitClient.readStagedDelta(tx.worktreePath, tx.identity.baseSha, input.signal);
  if (!staged.ok || staged.value.changes.length !== files.length) return mismatch();
  const expected = new Map<string, Files[number]>(files.map(f => [f.path, f]));
  for (const change of staged.value.changes) {
    const file = expected.get(change.path);
    if (!file || !(await matchesChange(tx, change, file, input.signal))) return mismatch();
    expected.delete(change.path);
  }
  return expected.size === 0 ? ok(staged.value.tree) : mismatch();
}

export async function checkCommitIdentity(
  tx: MeasuredTree, sha: string, tree: string | undefined, signal?: AbortSignal,
): Promise<Result<void, SandboxError>> {
  if (tree === undefined) return ok(undefined);
  const identity = await tx.gitClient.readCommitIdentity(tx.worktreePath, sha, signal);
  return identity.ok && identity.value.tree === tree && identity.value.parent === tx.identity.baseSha
    ? ok(undefined)
    : mismatch();
}
