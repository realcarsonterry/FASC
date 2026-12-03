# Worktree, Lock Recovery & Non-Destructive Rollback Guide

`refact-mcp` executes every write refactoring inside an isolated temporary Git worktree (`rmcp/t_<id>` on branch `refact-mcp/tx/t_<id>`) protected by a cross-process file write lock under your OS state directory (never inside your target repository):

- **Linux**: `$XDG_STATE_HOME/refact-mcp` (default `~/.local/state/refact-mcp`)
- **macOS**: `~/Library/Application Support/refact-mcp`
- **Windows**: `%LOCALAPPDATA%/refact-mcp`
- **Override**: `REFACT_MCP_STATE_DIR`

Physical isolation separates per-repository audit evidence (`<stateRoot>/evidence/<repoHash>/`) and write locks (`<stateRoot>/locks/<repoHash>.lock.json`).

---

## 1. Self-Healing Crash Recovery (`sandbox status` & `sandbox recover`)

If a process was forcefully killed (`SIGKILL` / power loss) mid-transaction or returned `committed_with_cleanup_warning`:

1. Inspect read-only lock status (`unlocked` / `active` / `stale_dead_pid`), managed worktrees, and orphan `refact-mcp/tx/*` branches:
   ```bash
   refact-mcp sandbox status <workspace>
   ```
2. Preview the exact cleanup plan with zero filesystem/Git writes (`dry-run` is the default):
   ```bash
   refact-mcp sandbox recover <workspace>
   ```
3. Apply triple-verified cleanup when ready:
   ```bash
   refact-mcp sandbox recover <workspace> --apply
   ```
   *(In MCP, call `sandbox_maintenance` with `action: "status"` or `action: "recover"`, passing `apply: true` only after reviewing the dry-run plan.)*

### Triple-Verification Safety Guarantee
`sandbox recover --apply` **only** removes resources that satisfy all three conditions:
1. Worktree directory is strictly inside the managed temporary root (`rmcp/t_*`);
2. Branch name starts with `refact-mcp/tx/`;
3. Cross-process write lock is confirmed **not active** (`unlocked` or `stale_dead_pid`; PID liveness treats both normal `kill(pid, 0)` and `EPERM` as alive, with heartbeat TTL protection against PID reuse).

User-owned branches and unmanaged worktrees are **never** touched.

---

## 2. Cross-Session Non-Destructive Rollback (`rollback` / `rollback_evidence`)

Committed refactors persist sanitized audit evidence (`<epochMs>_<evidenceId>.json`, zero source code, zero host absolute paths) across restarts. To undo a landed refactor safely:

1. Preview rollback eligibility (verifies clean working tree, attached branch, matching workspace, and commit ancestry):
   ```bash
   refact-mcp rollback <workspace> --evidence <evidence-id>
   ```
2. Apply non-destructive `git revert --no-edit <mergedCommitSha>`:
   ```bash
   refact-mcp rollback <workspace> --evidence <evidence-id> --apply
   ```
   *(In MCP, call `rollback_evidence` with `apply: false` for preview and `apply: true` to revert and invalidate read cache.)*

- On success, Git creates a new inverse commit (preserving full history) and records a new sanitized `operation: "rollback"` evidence entry.
- On merge conflict, `refact-mcp` automatically executes `git revert --abort` so your working tree stays clean and returns `REVERT_CONFLICT`.

---

## 3. Handling `committed_with_cleanup_warning` & Manual Recovery

> **Important:** `committed_with_cleanup_warning` means **your refactored commit HAS landed on the main branch**. Do **not** assume it rolled back, and do **not** run `git reset --hard`.

You can run `refact-mcp sandbox recover <workspace> --apply` after closing any file lock holder (antivirus / IDE watcher), or clean up manually:

```bash
git worktree list --porcelain
git worktree remove --force "<managed-worktree-path>"
git worktree prune
git branch -d "refact-mcp/tx/<tx-id>"
```

---

## 4. What `refact-mcp` Never Does Automatically

- Never writes state files or locks inside your target Git repository.
- Never runs `git reset --hard`, `git clean -fd`, or `git push`.
- Never deletes user-owned branches or unmanaged worktrees.
- Never masks a cleanup failure as a rollback when a commit has already landed.
