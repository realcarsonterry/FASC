import type {
  GitStatusEntry,
  GitSubmoduleRecord,
  GitSubmoduleState,
  GitWorktreeRecord,
} from "./types.js";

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
      worktreePath = line.slice("worktree ".length);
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

export function parseWorktreeListPorcelainZ(stdout: string): readonly GitWorktreeRecord[] {
  if (stdout.length === 0) {
    return [];
  }
  const tokens = stdout.split("\0");
  const records: GitWorktreeRecord[] = [];
  let stanza: string[] = [];

  for (const token of tokens) {
    if (token.length === 0) {
      if (stanza.length > 0) {
        const parsed = parseSingleWorktreeStanza(stanza);
        if (parsed !== null) {
          records.push(parsed);
        }
        stanza = [];
      }
      continue;
    }
    stanza.push(token);
  }

  if (stanza.length > 0) {
    const parsed = parseSingleWorktreeStanza(stanza);
    if (parsed !== null) {
      records.push(parsed);
    }
  }
  return records;
}

function mapSubmoduleStatusPrefix(prefix: string): GitSubmoduleState | null {
  switch (prefix) {
    case " ":
      return "clean";
    case "+":
      return "modified";
    case "-":
      return "uninitialized";
    case "U":
      return "conflict";
    default:
      return null;
  }
}

export function parseSubmoduleStatus(stdout: string): readonly GitSubmoduleRecord[] {
  if (stdout.trim().length === 0) {
    return [];
  }
  const lines = stdout.replaceAll("\r\n", "\n").split("\n");
  const records: GitSubmoduleRecord[] = [];

  for (const rawLine of lines) {
    if (rawLine.length === 0) {
      continue;
    }
    const state = mapSubmoduleStatusPrefix(rawLine[0] ?? "");
    if (state === null) {
      continue;
    }
    const match = /^[ +-U][0-9a-f]{7,}\s+(.+)$/i.exec(rawLine);
    if (match === null || match[1] === undefined) {
      continue;
    }
    const stripped = match[1].replace(/\s+\([^()]*\)$/, "").trimEnd();
    if (stripped.length > 0) {
      records.push({ path: normalizePosixSeparators(stripped), state });
    }
  }

  return records;
}
