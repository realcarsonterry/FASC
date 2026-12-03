# Security Model and Limitations

This document states clearly what `refact-mcp` protects against, what it **does not** protect against, and where static analysis has blind spots.

---

## 1. Execution & Trust Boundary

### What `refact-mcp` enforces
- **Zero execution by default**: Read-only analysis (`doctor`, `analyze`, `plan`, `slice`, `sandbox status`, `open_workspace`, `get_dependency_summary`, `list_symbols`, `find_references`, `list_unknowns`, `generate_refactor_plan`, `get_refactor_slice`, `get_evidence`, `sandbox_maintenance(action="status")`) only parses TypeScript AST / type-checker or Git metadata and never runs target repository scripts or imports target code (`import()`).
- **Explicit capability authorization**: Executing a target repository's `package.json` `test` script requires an explicit opt-in capability (`--allow-exec` in CLI or `allowProjectTestExecution: true` in MCP). Without it, `ProjectTestGate` returns `needs_approval` with zero process execution.
- **No implicit `npm install`, `git push`, or `git reset --hard`**: `refact-mcp` never runs dependency installation lifecycle scripts without explicit authorization, never runs `git push`, and cross-session rollback strictly uses non-destructive `git revert --no-edit` (with automatic `git revert --abort` on conflict).
- **Isolated external state storage (`src/platform/storage/`)**:
  - Audit evidence (`<stateRoot>/evidence/<repoHash>/<epochMs>_<evidenceId>.json`) and cross-process write locks (`<stateRoot>/locks/<repoHash>.lock.json`) are stored strictly outside target repositories under OS state directories (overridable via `REFACT_MCP_STATE_DIR`).
  - Evidence writes are individual atomic files (zero shared `index.json` race) containing only redacted metadata—never raw source code, secrets, or host absolute paths. Corrupt JSON files fail closed (`CORRUPT_EVIDENCE_FILE`).
  - Cross-process locks use atomic `O_CREAT|O_EXCL` (`wx`), `.unref()` heartbeats, and `EPERM`-safe PID liveness + TTL verification so live processes from other sessions are never forcibly evicted.
- **Controlled child process spawning (`src/platform/process/`)**:
  - Always spawns with `shell: false` and explicit argument arrays (no shell string interpolation).
  - Applies a minimal environment variable allowlist (`envSanitizer.ts`) to avoid leaking parent secrets/tokens into child processes.
  - Enforces timeouts with cross-platform process-tree termination (`taskkill /PID /T /F` with `.NET Process.Kill(true)` fallback on Windows; POSIX process-group `SIGTERM` -> `SIGKILL`) and independent stdout/stderr byte truncation caps.
- **Workspace boundary & symlink containment (`src/platform/fs/`)**:
  - Resolves canonical paths via `realpath` + `path.relative` before reading or atomically writing workspace files, blocking `..` traversal, cross-drive escapes, and symlink escapes.
  - All external reports and evidence records emit workspace-relative POSIX paths (`/`) and redact host absolute paths, stack traces, and environment values.

### What `refact-mcp` does **NOT** provide
- **Not an OS-level security sandbox**: Git Worktrees, repository write locks, and sanitized child processes provide **rollback safety and working-tree isolation**, not security confinement. Once you authorize `--allow-exec` / `allowProjectTestExecution: true`, the target project's test code runs with your current OS user's filesystem, network, CPU, and memory permissions.
- **Untrusted repositories**: If you must run tests on untrusted third-party code, run `refact-mcp` inside an external OS container, VM, or unprivileged user environment.
- **Worktree dependency limitations**: Per [ADR-0001](./adr/ADR-0001-worktree-dependencies.md), worktrees do not symlink `node_modules/` into the temporary checkout (to prevent cache/file writes from leaking back into the main workspace). Projects relying on native ESM resolution of third-party packages inside worktrees may fail closed unless dependencies are explicitly handled.

---

## 2. Verification Honesty & Static Analysis Blind Spots

### Verification is multi-evidence confidence, not mathematical proof
Passing `TypeCheckGate` + `PublicApiGate` + `ArchitectureFitnessGate` + `ProjectTestGate` cannot mathematically prove "100% zero runtime behavior change." Test suites are finite, and TypeScript types are erased at runtime.

Every verification gate reports one of 5 explicit states:
- `passed`
- `failed`
- `skipped` (for example, `PublicApiGate` in standalone `verify` mode without a baseline)
- `needs_approval` (test execution not authorized)
- `inconclusive` (for example, `tsconfig` compiler fingerprint mismatch or unexpected runner failure)

`refact-mcp` never upgrades `skipped`, `needs_approval`, or `inconclusive` into `passed`.

### Known static analysis blind spots (`ResidualUnknown`)
`refact-mcp` explicitly scans for and surfaces patterns that defeat static dependency/reference analysis:
- **`blocking` severity**:
  - `dynamic_import`: non-literal `import(expr)`
  - `eval_call`: direct or indirect `eval(...)`
  - `new_function`: `new Function(...)` / `Function(...)`
- **`warning` severity**:
  - `unresolved_import`: module specifiers TypeScript cannot resolve
- **`info` severity**:
  - `explicit_any`: explicit `any` type annotations reducing type-check sensitivity

Additional patterns that static AST analysis cannot fully guarantee (and which `refactoring` conservatively rejects whenever detectable):
- Runtime reflection (`Reflect.*`), `Proxy`, prototype/monkey patching, and dynamic namespace indexing (`ns[key]`);
- Build-tool virtual modules, bundler path-alias rewrites absent from `tsconfig.json`, and string-based dependency injection containers;
- Side-effectful module initialization order dependencies across files.

---

## 3. Client Setup Safety Boundaries (`refact-mcp setup`)

- Only verified JSON client configurations (`claude` Desktop and `cursor`) are supported for automatic default path resolution; on platforms without a verified default path (for example, `claude` on Linux), `--config-path <path>` or manual configuration is required.
- Files containing JSONC features (`//` comments, `/* */` comments, or trailing commas outside JSON strings) are **rejected fail-closed** (`JSONC_UNSUPPORTED`) rather than blindly parsed and overwritten.
- If `mcpServers["refact-mcp"]` already exists with a different configuration, `setup` refuses to overwrite it (`EXISTING_ENTRY_CONFLICT`) unless `--overwrite-existing` is explicitly passed.
- `--dry-run` performs zero filesystem writes, zero directory creation, and zero backup creation.
