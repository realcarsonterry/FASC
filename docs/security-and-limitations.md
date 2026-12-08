# Security Model and Limitations

This document states clearly what `fasc` v2.0 (TypeScript & Python) protects against, what it **does not** protect against, and where static analysis has blind spots.

---

## 1. Execution & Trust Boundary

### What `fasc` enforces
- **Tier 0 zero-execution read-only analysis**: Read-only operations (`doctor`, `analyze`, `plan`, `slice`, `sandbox status`, `open_workspace`, `get_dependency_summary`, `list_symbols`, `find_references`, `list_unknowns`, `generate_refactor_plan`, `get_refactor_slice`, `get_evidence`, `sandbox_maintenance(action="status")`) parse TypeScript via in-process `ts-morph` or Python via pure JS/WASM `web-tree-sitter` and inspect Git metadata only—never running target scripts, Python interpreters, or `import()` on target code.
- **Explicit capability authorization (Tier 1)**: Executing a target repository's test suite (`package.json#scripts.test` for TypeScript; `pytest` or `python -m unittest` for Python) requires explicit opt-in authorization (`--allow-exec` in CLI or `allowProjectTestExecution: true` in MCP with `scope: "project_test_execution"`). Without it, `ProjectTestGate` returns `needs_approval` (`EXECUTION_AUTHORIZATION_REQUIRED`) with zero test process execution.
- **No implicit package installs or destructive Git operations**: `fasc` never runs `npm install`, `pip install`, or lifecycle scripts without explicit authorization, never runs `git push`, and cross-session rollback strictly uses non-destructive `git revert --no-edit` (with automatic `git revert --abort` on conflict).
- **Read-only Python `.venv` & cache-free L2 execution**:
  - Temporary Git worktrees never mutate the main repository's `.venv/`. Read-only `.venv` `site-packages` are exposed via `PYTHONPATH` strictly **after** worktree `sourceRoots`, with `PYTHONDONTWRITEBYTECODE=1` to prevent `.pyc`/`__pycache__` writes.
  - External Python tools run cache-free (`pytest -p no:cacheprovider`, `mypy --no-incremental --cache-dir=<NUL|/dev/null>`) so neither the main repository nor temporary worktrees are dirtied by cache directories.
- **Isolated external state storage (`src/platform/storage/`)**:
  - Audit evidence (`<stateRoot>/evidence/<repoHash>/<epochMs>_<evidenceId>.json`) and cross-process write locks (`<stateRoot>/locks/<repoHash>.lock.json`) are stored strictly outside target repositories under OS state directories (overridable via `FASC_STATE_DIR`).
  - Evidence files are written individually and atomically (zero shared `index.json` race) containing only redacted metadata—never raw source code, secrets, or host absolute paths. Corrupt JSON files fail closed (`CORRUPT_EVIDENCE_FILE`).
  - Cross-process locks use atomic `O_CREAT|O_EXCL` (`wx`), `.unref()` heartbeats, and `EPERM`-safe PID liveness + TTL verification.
- **Controlled child process spawning (`src/platform/process/`)**:
  - Always spawns with `shell: false` and explicit argument arrays (no shell string interpolation).
  - Applies a minimal environment variable allowlist (`envSanitizer.ts`) to prevent leaking parent secrets/tokens into child processes.
  - Enforces timeouts with cross-platform process-tree termination (`taskkill /PID /T /F` with `.NET Process.Kill(true)` fallback on Windows; POSIX process-group `SIGTERM` -> `SIGKILL`) and independent stdout/stderr byte truncation caps.
- **Workspace boundary & symlink containment (`src/platform/fs/`)**:
  - Resolves canonical paths via `realpath` + `path.relative` before reading or atomically writing workspace files, blocking `..` traversal, cross-drive escapes, and symlink escapes (`SYMLINK_ESCAPE`).
  - All external reports, type diagnostics (TS/Pyright/Mypy), and evidence records emit workspace-relative POSIX paths (`/`) and redact host absolute paths, stack traces, and environment values.

### What `fasc` does **NOT** provide
- **Not an OS-level security sandbox**: Git Worktrees, repository write locks, and sanitized child processes provide **rollback safety and working-tree isolation**, not security confinement. Once you authorize `--allow-exec` / `allowProjectTestExecution: true` (or invoke L2 Pyright/Mypy on untrusted projects), child processes run with your current OS user's filesystem, network, CPU, and memory permissions.
- **Untrusted repositories**: If you must analyze/test untrusted third-party code with L2 execution, run `fasc` inside an external OS container, VM, or unprivileged user environment.
- **Worktree dependency limitations**: Per [ADR-0001](./adr/ADR-0001-worktree-dependencies.md), worktrees do not symlink `node_modules/` into the temporary checkout. Projects relying on native ESM resolution of third-party Node packages inside worktrees may fail closed unless dependencies are explicitly handled.

---

## 2. Verification Honesty & Static Analysis Blind Spots

### Verification is multi-evidence confidence, not mathematical proof
Passing `TypeCheckGate` + `PublicApiGate` + `ArchitectureFitnessGate` + `ProjectTestGate` cannot mathematically prove "100% zero runtime behavior change." Test suites are finite, TypeScript types are erased at runtime, and Python is dynamically typed.

Every verification gate reports one of 5 explicit states:
- `passed`
- `failed`
- `skipped` (for example, `PublicApiGate` in standalone `verify` without a baseline, or Python `TypeCheckGate` when neither `pyright` nor `mypy` is installed under default policy—always recorded as `TOOL_NOT_AVAILABLE` in `limitations`)
- `needs_approval` (test execution not authorized)
- `inconclusive` (for example, `requireFullToolchain: true` with missing Pyright/Mypy, analyzer fingerprint mismatch, or unexpected runner failure)

`fasc` never upgrades `skipped`, `needs_approval`, or `inconclusive` into `passed`.

### Language-specific static analysis blind spots (`ResidualUnknown`)

**TypeScript:**
- **`blocking`**: `dynamic_import` (non-literal `import(expr)`), `eval_call` (`eval(...)`), `new_function` (`new Function(...)`).
- **`warning`**: `unresolved_import` (module specifiers TypeScript cannot resolve).
- **`info`**: `explicit_any`.

**Python:**
- **`blocking`**: `py_importlib_import_module` (`importlib.import_module(...)`), `py_eval` (`eval(...)`), `py_exec` (`exec(...)`), `py_dunder_import` (`__import__(...)`), `py_syntax_error`.
- **`warning`**: `py_dynamic_attr` (`getattr`/`setattr`/`delattr`), `py_wildcard_import` (`from x import *`), `py_unresolved_import` (unresolved internal/relative imports).
- **L1 & Public API boundaries**:
  - Python symbol reference lookup is AST/import-scoped (`partial`) and does not resolve dynamic duck typing, metaclasses, monkey patching, or runtime descriptor injection.
  - Python `PublicApiGate` extracts format-agnostic static Tree-sitter AST signatures (`__all__` or top-level non-`_` exports + internal re-exports) and does **not** resolve runtime dynamic assignments or type-alias reduction (always disclosed in `VerificationReport.limitations` and `Evidence.limitations`).

---

## 3. Client Setup Safety Boundaries (`fasc setup`)

- Only verified JSON client configurations (`claude` Desktop and `cursor`) are supported for automatic default path resolution; on platforms without a verified default path, `--config-path <path>` or manual configuration is required.
- Files containing JSONC features (`//` comments, `/* */` comments, or trailing commas outside JSON strings) are **rejected fail-closed** (`JSONC_UNSUPPORTED`).
- If `mcpServers["fasc"]` already exists with a different configuration, `setup` refuses to overwrite it (`EXISTING_ENTRY_CONFLICT`) unless `--overwrite-existing` is explicitly passed.
- `--dry-run` performs zero filesystem writes, zero directory creation, and zero backup creation.
