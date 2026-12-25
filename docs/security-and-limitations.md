# Security Model and Limitations

This document states clearly what `fasc` (`0.1.0` preview — TypeScript, Python & Go + Read-Only JavaScript Graph & External Tooling Control Plane) protects against, what it **does not** protect against, and where static analysis has blind spots.

---

## 1. Execution & Trust Boundary

### What `fasc` enforces
- **Tier 0 zero-execution read-only analysis**: Read-only operations (`discover`, `assess`, `doctor`, `analyze`, `plan`, `slice`, `sandbox status`, and all read-only MCP tools) parse TypeScript via in-process `ts-morph`, Python & Go via pure JS/WASM `web-tree-sitter`, OpenAPI/Protobuf/SQL via deterministic parsers, SARIF 2.1.0 reports via strict UTF-8 / `<= 16 MiB` bounded parser (dropping out-of-workspace/symlink-escaping URIs with zero host path leaks), and inspect Git history (`git log --numstat` with `GIT_OPTIONAL_LOCKS=0`, bounded to `<= 500` commits) only—never running target scripts, interpreters, compilers, or `import()` on target code.
- **Explicit capability authorization (Tier 1)**:
  - Executing a target repository's test suite (`package.json#scripts.test` for TypeScript; `pytest` or `python -m unittest` for Python; `go test -count=1 ./...` for Go) requires explicit opt-in authorization (`--allow-exec` in CLI or `allowProjectTestExecution: true` in MCP with `scope: "project_test_execution"`). Without it, `ProjectTestGate` returns `needs_approval` (`EXECUTION_AUTHORIZATION_REQUIRED`) with zero test process execution.
  - Executing any external tool that loads target-repository executable configuration files (`eslint.config.{js,mjs,cjs,ts,mts,cts}`, `.eslintrc.{js,cjs}`, `.dependency-cruiser.{cjs,js,mjs}`, `knip.{ts,js,mjs,cjs}`, `knip.config.{ts,js,mjs,cjs}`) requires explicit `ExecutionAuthorization` (`scope: "executable_config_execution"` or `"project_test_and_executable_config"` — `project_test_execution` alone never substitutes). Without it, `fasc` refuses with **0 subprocess spawns**, returns `EXECUTABLE_CONFIG_AUTH_REQUIRED`, and propagates the limitation to the top-level report.
  - Executing the target project's local compiler (`--typecheck-engine local`), candidate build step (`--allow-build`), managed loopback service (`--allow-managed-service`), or worktree dependency install (`--allow-install`) each require their own dedicated authorization scope (`local_toolchain_execution`, `candidate_build_execution`, `managed_service_execution`, `worktree_dependency_install`) and fail closed with **0 subprocess spawns** when unauthorized.
- **No implicit package installs, network calls, or destructive Git operations**: `fasc` never runs `npm install`, `pip install`, `go get`, `npx`, remote rule downloads (`opengrep`/`semgrep` run strictly offline with `--metrics=off` and local rules only), or lifecycle scripts without explicit authorization, never runs `git push`, and cross-session rollback strictly uses non-destructive `git revert --no-edit` (with automatic `git revert --abort` on conflict).
- **Zero target-repo cache pollution across L2 toolchains & external checkers**:
  - Python worktrees expose main-repo `.venv` `site-packages` read-only via `PYTHONPATH` strictly **after** worktree `sourceRoots`, with `PYTHONDONTWRITEBYTECODE=1`, and run tools cache-free (`pytest -p no:cacheprovider`, `mypy --no-incremental --cache-dir=<NUL|/dev/null>`, `ruff check --no-fix --no-cache`).
  - Go L2 execution (`go vet ./...`, authorized `go test -count=1 ./...`, `golangci-lint`, `deadcode`) runs with `cwd` bound to `resolveProjectRoot(worktreeRoot, projectUnit.rootPath)`, passes only allowlisted `GOMODCACHE`/`GOPATH`/`GOCACHE`/`GOROOT`, and directs `GOLANGCI_LINT_CACHE` to OS temp directories so worktrees never write cache artifacts into customer target repositories.
  - TypeScript `depcruise` runs with `--no-cache`; `eslint` runs with `--format json --no-cache` (never `--fix`); `oxlint`/`biome`/`opengrep`/`knip` run strictly read-only with OS temp caches where applicable and never modify target files.
- **Isolated external state, separated write lock coordination & persistent snapshot cache (`src/platform/storage/`)**:
  - Audit evidence (`<stateRoot>/evidence/<repoHash>/<epochMs>_<evidenceId>.json`) and persistent read-only analysis snapshot caches (`<stateRoot>/cache/<repoHash>/<keyHash>.json`) are stored strictly outside target repositories under OS state directories (partitionable via `FASC_STATE_DIR`).
  - Cross-process write locks (`<lockCoordinationRoot>/locks/<gitCommonDirHash>.lock.json`) are intentionally **separated from `FASC_STATE_DIR`** and anchored to the OS user-level coordination root keyed by canonical `git-common-dir` (`realpath`), so different `FASC_STATE_DIR` values, path aliases, and linked Git worktrees contend on the same lock (`WORKSPACE_BUSY`) while independent repositories remain parallel. If the coordination root is unusable, writes fail closed (`LOCK_COORDINATION_UNAVAILABLE`). Cross-version mutual exclusion with older `fasc` versions using legacy lock paths is unsupported—stop writes before upgrading.
  - Analysis snapshot cache keys are strictly bound to the 5-tuple `(workspaceId, projectId, revisionFingerprint, analyzerVersion, configFingerprintHash)`:
    - Dirty Git worktrees (`revision.kind === "git" && revision.dirty === true`) automatically bypass the cache;
    - Write transaction commits, transaction rollbacks, and `safeRollback --apply` immediately invalidate `<repoHash>` cache entries;
    - Corrupt JSON or unknown schema versions fail closed, delete the broken cache file safely, and rebuild cleanly;
    - Atomic writes (`platform/fs/atomicWrite`) + deterministic bounded eviction (default 64 entries per repo);
    - `plan-refactor` only hits cache when `builtinDiagnostics !== undefined` so TypeScript diagnostics are never silently dropped after `analyze`.
  - Evidence files are written individually and atomically (zero shared `index.json` race) containing only redacted metadata—never raw source code, secrets, or host absolute paths. Corrupt JSON evidence files fail closed (`CORRUPT_EVIDENCE_FILE`).
  - Cross-process locks use atomic `O_CREAT|O_EXCL` (`wx`), unique per-handle `lockToken` ownership checks on in-place `.unref()` heartbeats and releases (so a displaced owner can never overwrite or delete a newer holder's lock), `EPERM`-safe PID liveness + TTL verification, and fail-closed `unknown_owner` classification that never automatically deletes unrecognized lock files.
- **Controlled child process spawning (`src/platform/process/`)**:
  - Always spawns with `shell: false` and explicit argument arrays (no shell string interpolation).
  - Applies a minimal environment variable allowlist (`envSanitizer.ts`) to prevent leaking parent secrets/tokens into child processes.
  - Enforces timeouts with cross-platform process-tree termination (`taskkill /PID /T /F` with Win32 `kernel32.dll` `CreateToolhelp32Snapshot` + creation-time-verified bottom-up `TerminateProcess` fallback on Windows; POSIX process-group `SIGTERM` -> `SIGKILL`) and independent stdout/stderr byte truncation caps.
- **Workspace boundary & symlink containment (`src/platform/fs/`)**:
  - Resolves canonical paths via `realpath` + `path.relative` before reading or atomically writing workspace files, blocking `..` traversal, cross-drive escapes, and symlink escapes (`SYMLINK_ESCAPE`).
  - All external reports, diagnostics (TS/Pyright/Mypy/`go vet`), and evidence records emit workspace-relative POSIX paths (`/`) and redact host absolute paths, stack traces, and environment values.

### What `fasc` does **NOT** provide
- **Not an OS-level security sandbox**: Git Worktrees, repository write locks, and sanitized child processes provide **rollback safety and working-tree isolation**, not security confinement. Once you authorize `--allow-exec` / `allowProjectTestExecution: true` (or invoke L2 Pyright/Mypy/`go vet` on untrusted projects), child processes run with your current OS user's filesystem, network, CPU, and memory permissions.
- **Untrusted repositories**: If you must analyze/test untrusted third-party code with L2 execution, run `fasc` inside an external OS container, VM, or unprivileged user environment.
- **Worktree dependency limitations**: Per [ADR-0001](./adr/ADR-0001-worktree-dependencies.md), worktrees do not symlink `node_modules/` into the temporary checkout. Projects relying on native ESM resolution of third-party Node packages inside worktrees may fail closed unless dependencies are explicitly handled.

---

## 2. Verification Honesty & Static Analysis Blind Spots

### Verification is multi-evidence confidence, not mathematical proof
Passing `TypeCheckGate` + `PublicApiGate` + `ArchitectureFitnessGate` + `ExternalChecksGate` + `ProjectTestGate` cannot mathematically prove "100% zero runtime behavior change." Test suites are finite, TypeScript types are erased at runtime, Python is dynamically typed, and Go Tier 0 AST analysis does not evaluate external module type resolution or `cgo`.

Every verification gate reports one of 5 explicit states: `passed`, `failed`, `skipped`, `needs_approval`, or `inconclusive`. `fasc` never upgrades `skipped`, `needs_approval`, or `inconclusive` into `passed`.

### Language-specific static analysis blind spots (`ResidualUnknown`)

**TypeScript:**
- **`blocking`**: `dynamic_import` (non-literal `import(expr)`), `eval_call` (`eval(...)`), `new_function` (`new Function(...)`).
- **`warning`**: `unresolved_import` (module specifiers TypeScript cannot resolve).
- **`info`**: `explicit_any`.

**Python:**
- **`blocking`**: `py_importlib_import_module`, `py_eval`, `py_exec`, `py_dunder_import`, `py_syntax_error`.
- **`warning`**: `py_dynamic_attr` (`getattr`/`setattr`/`delattr`), `py_wildcard_import`, `py_unresolved_import`.
- **L1 & Public API boundaries**: AST/import-scoped (`partial`) references; format-agnostic static AST Public API signatures without runtime dynamic assignment or type-alias reduction.

**Go:**
- **`blocking`**: `go_cgo_import` (`import "C"`), `go_reflect_by_name` (`reflect` `MethodByName`/`FieldByName`).
- **`warning`**: `go_reflect_usage` (`import "reflect"`), `go_unsafe_import` (`import "unsafe"`), `go_dot_import` (`import . "..."`), `go_unresolved_internal_package`, `go_syntax_error`.
- **Dual-granularity & Public API boundaries**:
  - Dependency graph edges are modeled at internal package directory granularity (`graphGranularity: "package"`), so intra-package `.go` files are never misreported as file cycles; complexity, escape hatches (`go_nolint`, `go_any_interface`, `go_ignored_error`, `go_unsafe_pointer`), and slices are measured per `.go` file and top-level declaration.
  - Go `PublicApiGate` extracts format-agnostic AST signatures of uppercase-exported declarations (`func`, `method`, `struct`, `interface`, `type`, `const`, `var`) across files selected by static `//go:build` / `// +build` evaluation (`buildConstraints.ts`, excluding `ignore` by default) without evaluating cross-module type aliases.

**JavaScript (Strictly `readonly_graph`):**
- Only `dependency_graph` (`partial`, Tier 0 static) is supported for `.js`/`.mjs`/`.cjs` (`.jsx` and non-literal dynamic specifiers remain unsupported/unknown). All write, patch, symbol, slice, and verification operations fail closed with `CAPABILITY_UNSUPPORTED`.

---

## 3. Client Setup Safety Boundaries (`fasc setup`)

- Verified client adapters cover JSON configs (`claude` Desktop and `cursor`) and TOML configs (`codex` via `$CODEX_HOME/config.toml` or `~/.codex/config.toml`, using strict `smol-toml` round-trip validation while preserving comments, unrelated sections, and CRLF line endings). On platforms without a verified default path, `--config-path <path>` or manual configuration is required.
- JSON files containing JSONC features (`//` comments, `/* */` comments, or trailing commas outside JSON strings) are **rejected fail-closed** (`JSONC_UNSUPPORTED`).
- If `mcpServers["fasc"]` (JSON) or `[mcp_servers.fasc]` (TOML) already exists with a different configuration, `setup` refuses to overwrite it (`EXISTING_ENTRY_CONFLICT`) unless `--overwrite-existing` is explicitly passed.
- `--dry-run` performs zero filesystem writes, zero directory creation, and zero backup creation; actual writes create an atomic backup and automatically restore from backup if the write fails.
