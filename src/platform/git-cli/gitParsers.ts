import type { GitStatusEntry, GitWorktreeRecord } from "./types.js";

function normalizePosixSeparators(rawPath: string): string {
  return rawPath.replaceAll("\\", "/");
}

function isRenameOrCopyStatus(indexStatus: string, workTreeStatus: string): boolean {
  return (
    indexStatus === "R" ||
    indexStatus === "C" ||
    workTreeStatus === "R" ||
    workTreeStatus === "C"
  );
}

export function parseStatusPorcelainZ(stdout: string): readonly GitStatusEntry[] {
  if (stdout.length === 0) {
    return [];
  }

  const tokens = stdout.split("\0");
  const entries: GitStatusEntry[] = [];

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined || token.length < 4) {
      continue;
    }

    const indexStatus = token[0] ?? " ";
    const workTreeStatus = token[1] ?? " ";
    const filePath = normalizePosixSeparators(token.slice(3));
    const untracked = indexStatus === "?" && workTreeStatus === "?";

    if (isRenameOrCopyStatus(indexStatus, workTreeStatus)) {
      const originalRaw = tokens[index + 1];
      index += 1;
      entries.push({
        indexStatus,
        workTreeStatus,
        path: filePath,
        ...(originalRaw !== undefined && originalRaw.length > 0
          ? { originalPath: normalizePosixSeparators(originalRaw) }
          : {}),
        untracked,
      });
      continue;
    }

    entries.push({
      indexStatus,
      workTreeStatus,
      path: filePath,
      untracked,
    });
  }

  return entries;
}

function parseSingleWorktreeStanza(lines: readonly string[]): GitWorktreeRecord | null {
  let worktreePath: string | null = null;
  let headSha: string | null = null;
  let branch: string | null = null;
  let detached = false;
  let bare = false;
  let prunable = false;

  for (const line of lines) {
    if (line.startsWith("worktree ")) {
      worktreePath = line.slice("worktree ".length).trim();
    } else if (line.startsWith("HEAD ")) {
      headSha = line.slice("HEAD ".length).trim();
    } else if (line.startsWith("branch ")) {
      const rawRef = line.slice("branch ".length).trim();
      branch = rawRef.startsWith("refs/heads/") ? rawRef.slice("refs/heads/".length) : rawRef;
    } else if (line === "detached") {
      detached = true;
    } else if (line === "bare") {
      bare = true;
    } else if (line === "prunable" || line.startsWith("prunable ")) {
      prunable = true;
    }
  }

  if (worktreePath === null || worktreePath.length === 0) {
    return null;
  }

  return {
    path: worktreePath,
    headSha,
    branch,
    detached,
    bare,
    prunable,
  };
}

export function parseWorktreeListPorcelain(stdout: string): readonly GitWorktreeRecord[] {
  const normalized = stdout.replaceAll("\r\n", "\n");
  const blocks = normalized.split("\n\n");
  const records: GitWorktreeRecord[] = [];

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((line) => line.trimEnd())
      .filter((line) => line.length > 0);
    if (lines.length === 0) {
      continue;
    }
    const parsed = parseSingleWorktreeStanza(lines);
    if (parsed !== null) {
      records.push(parsed);
    }
  }

  return records;
}
