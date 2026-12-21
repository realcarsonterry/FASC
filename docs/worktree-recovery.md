# Worktree, Lock Recovery & Non-Destructive Rollback Guide

`fasc` executes every write refactoring inside an isolated temporary Git worktree (`fasc/t_<id>` on branch `fasc/tx/t_<id>`) protected by a cross-process file write lock outside your target repository. **Note:** temporary Git worktrees, write locks, and sanitized child processes provide working-tree and version-control rollback isolation only—they are **not** an OS-level security sandbox.

- **Session state root (audit evidence & persistent read-only cache)**:
  - **Linux**: `$XDG_STATE_HOME/fasc` (default `~/.local/state/fasc`)
  - **macOS**: `~/Library/Application Support/fasc`
  - **Windows**: `%LOCALAPPDATA%/fasc`
  - **Override**: `FASC_STATE_DIR` (partitions `<stateRoot>/evidence/<repoHash>/` and `<stateRoot>/cache/<repoHash>/`)
- **Write lock coordination root (per-user, canonical Git repository identity)**:
  - Anchors to the OS user-level coordination directory (`<lockCoordinationRoot>/locks/<gitCommonDirHash>.lock.json`), **intentionally separated from `FASC_STATE_DIR`**.
  - Keyed by the canonical `git rev-parse --git-common-dir` path (resolved via `realpath`), so concurrent invocations using different `FASC_STATE_DIR` values, path aliases (relative/case/symlink), or linked Git worktrees (`git worktree add`) contend on the **same** write lock and fail closed with `WORKSPACE_BUSY`, while independent repositories proceed in parallel.
  - If the coordination root is unavailable (read-only, permission denied, or blocked by a non-directory entry), writes fail closed with `LOCK_COORDINATION_UNAVAILABLE`.
  - **Upgrade / migration limitation:** Older `fasc` releases stored locks under `<stateRoot>/locks/<topLevelHash>.lock.json`. Running old and new `fasc` versions concurrently against the same repository cannot guarantee cross-version mutual exclusion—stop all active write transactions before upgrading.
  - *(Isolated test harnesses may override the coordination root explicitly via `FASC_LOCK_COORDINATION_DIR`.)*

---

## 1. Self-Healing Crash Recovery (`sandbox status` & `sandbox recover`)

If a process was forcefully killed (`SIGKILL` / power loss) mid-transaction or returned `committed_with_cleanup_warning`:

1. Inspect read-only lock status (`unlocked` / `active` / `stale_dead_pid` / `unknown_owner`), managed worktrees, and orphan `fasc/tx/*` branches:
   ```bash
   fasc sandbox status <workspace>
   ```
2. Preview the exact cleanup plan with zero filesystem/Git writes (`dry-run` is the default):
   ```bash
   fasc sandbox recover <workspace>
   ```
3. Apply triple-verified cleanup when ready:
   ```bash
   fasc sandbox recover <workspace> --apply
   ```
   *(In MCP, call `sandbox_maintenance` with `action: "status"` or `action: "recover"`, passing `apply: true` only after reviewing the dry-run plan.)*

### Triple-Verification Safety Guarantee
`sandbox recover --apply` **only** removes resources that satisfy all three conditions:
1. Worktree directory is strictly inside the managed temporary root (`fasc/t_*`);
2. Branch name starts with `fasc/tx/`;
3. Cross-process write lock is confirmed **not active and not unknown-owner** (`unlocked` or `stale_dead_pid`; PID liveness treats both normal `kill(pid, 0)` and `EPERM` as alive, with heartbeat TTL protection against PID reuse, and per-handle `lockToken` verification so a displaced process can never renew or release a newer owner's lock). Lock files with unrecognized or unreadable format are classified as `unknown_owner` and are **never** automatically deleted; inspect them manually before clearing.

User-owned branches and unmanaged worktrees are **never** touched.

---

## 2. Cross-Session Non-Destructive Rollback (`rollback` / `rollback_evidence`)

Committed refactors persist sanitized audit evidence (`<epochMs>_<evidenceId>.json`, zero source code, zero host absolute paths) across restarts. To undo a landed refactor safely:

1. Preview rollback eligibility (verifies clean working tree, attached branch, matching workspace, and commit ancestry):
   ```bash
   fasc rollback <workspace> --evidence <evidence-id>
   ```
2. Apply non-destructive `git revert --no-edit <mergedCommitSha>`:
   ```bash
   fasc rollback <workspace> --evidence <evidence-id> --apply
   ```
   *(In MCP, call `rollback_evidence` with `apply: false` for preview and `apply: true` to revert and invalidate read cache.)*

- On success, Git creates a new inverse commit (preserving full history) and records a new sanitized `operation: "rollback"` evidence entry.
- On merge conflict, `fasc` automatically executes `git revert --abort` so your working tree stays clean and returns `REVERT_CONFLICT`.

---

## 3. Handling `committed_with_cleanup_warning` & Manual Recovery

> **Important:** `committed_with_cleanup_warning` means **your refactored commit HAS landed on the main branch**. Do **not** assume it rolled back, and do **not** run `git reset --hard`.

You can run `fasc sandbox recover <workspace> --apply` after closing any file lock holder (antivirus / IDE watcher), or clean up manually:

```bash
git worktree list --porcelain
git worktree remove --force "<managed-worktree-path>"
git worktree prune
git branch -d "fasc/tx/<tx-id>"
```

---

## 4. What `fasc` Never Does Automatically

- Never writes state files or locks inside your target Git repository.
- Never automatically deletes a lock file with an unknown or unreadable owner (`unknown_owner`).
- Never runs `git reset --hard`, `git clean -fd`, or `git push`.
- Never deletes user-owned branches or unmanaged worktrees.
- Never masks a cleanup failure as a rollback when a commit has already landed.
- Never claims temporary Git worktrees or child processes provide OS-level security sandboxing.
