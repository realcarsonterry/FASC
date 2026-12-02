# Worktree & Transaction Recovery Guide

`refact-mcp` executes every write refactoring inside an isolated temporary Git worktree (`refact-mcp/<tx-id>`) and only fast-forward merges back to your main branch after all required verification gates pass.

Under normal failure (gate failure, cancellation, or runtime error), `refact-mcp` automatically removes the temporary worktree and branch. Manual recovery is only needed if:
1. The process was forcefully killed (`SIGKILL` / power loss) mid-transaction; or
2. A transaction returned `committed_with_cleanup_warning` (the fast-forward merge **succeeded**, but removing the temporary worktree or branch failed—for example, due to a Windows file lock held by an antivirus scanner or IDE watcher).

---

## 1. Handling `committed_with_cleanup_warning`

> **Important:** `committed_with_cleanup_warning` means **your refactored commit HAS landed on the main branch**. Do **not** assume it rolled back, and do **not** run `git reset --hard` unless you intentionally want to discard the landed commit.

1. Confirm the commit landed on your main branch:
   ```bash
   git log -1 --stat
   git status
   ```
2. Inspect the `manualRecovery` fields in the CLI output, MCP JSON response, or `get_evidence` record. It provides the exact cleanup branch name and recovery steps.
3. Close any editor/watcher or background process holding locks inside the temporary worktree directory, then remove the leftover worktree and branch:
   ```bash
   git worktree list
   git worktree remove --force "<stale-worktree-path>"
   git worktree prune
   git branch -d "refact-mcp/<tx-id>"
   ```
   *(If Git reports the temporary branch is not recognized as merged because of a custom state, verify `git log -1` first and only then use `git branch -D "refact-mcp/<tx-id>"`.)*

---

## 2. Cleaning Stale Worktrees After a Crash (`SIGKILL` / Power Loss)

1. List all Git worktrees and identify any managed `refact-mcp` entries under your OS temp directory:
   ```bash
   git worktree list --porcelain
   ```
2. List any leftover transaction branches:
   ```bash
   git branch --list "refact-mcp/*"
   ```
3. Verify your main workspace is clean and on the expected commit:
   ```bash
   git status
   git log -3 --oneline
   ```
4. Remove stale worktrees and prune metadata:
   ```bash
   git worktree remove --force "<stale-worktree-path>"
   git worktree prune
   ```
5. Delete unmerged or leftover temporary transaction branches:
   ```bash
   git branch -D "refact-mcp/<tx-id>"
   ```

---

## 3. What `refact-mcp` Never Does Automatically

- Never runs `git worktree prune` or deletes arbitrary branches outside its own active transaction handle.
- Never runs `git reset --hard`, `git clean -fd`, or `git push`.
- Never masks a cleanup failure as a rollback when a commit has already been merged.
