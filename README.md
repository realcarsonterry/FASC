# FASC : Fixing Any Shit Code

Read-only architecture analysis and conservative, rollback-safe micro-refactoring control plane for **TypeScript**, **Python**, and **Go** repositories (including polyglot multi-project workspaces), with thin **CLI** and **MCP** interfaces.

## Positioning & Explicit Non-Goals (v2.2)

**What `fasc` does:**
- **Zero-execution L1 static analysis (Tier 0)** for **TypeScript** (in-process `ts-morph`), **Python** (pure JS/WASM `web-tree-sitter`, zero `node-gyp`), and **Go** (pure JS/WASM `web-tree-sitter`, package/file dual granularity):
  - Full-repo stack & contract discovery (`discover_workspace` / `fasc discover`): language ratios, framework fingerprints, `full_control_plane` vs `inventory_only` honesty, and deterministic OpenAPI / Protobuf / SQL DDL contract impact links.
  - Evidence-driven architecture assessment (`assess_architecture` / `fasc assess`): bounded read-only Git evolution (`churn` & temporal `co-change`), module-level dependency rollup (`Ca`/`Ce`/`instability` & cross-module cycles), 6 core tech-debt categories plus optional **SARIF 2.1 external findings** (`--sarif` / `sarifPaths`, zero subprocesses) and opt-in **dead-code bloat** (`--include-dead-code` / `includeDeadCode: true` via `knip` / `deadcode`).
  - Dependency graphs (`file` granularity for TS/Python, `package` granularity for Go with zero false intra-package file cycles), Tarjan SCC cycles, hotspots, surgical single-file slices (`get_refactor_slice`), line-independent `SymbolId` index (`Owner.method`), Public API snapshots, static blind spots (`ResidualUnknown`), and evolution-calibrated bottom-up refactor plans with executable `workOrders` (including SARIF-fused `wo-lock-ext-*` / `wo-ext-*` orders).
- **Rollback-safe control plane**: Applies bounded multi-file verified patches (`apply_verified_patch` with `refactor` and `lock_behavior` modes for **TypeScript**, **Python**, and **Go**) and conservative native AST transforms (`moveSymbol`, `renameSymbol` for **TypeScript**) inside an isolated temporary Git worktree protected by a cross-process file lock, verified by hard gates (`TypeCheckGate`, `PublicApiGate`, anti-cheat `ArchitectureFitnessGate`, unified net-new L2 `ExternalChecksGate`, and opt-in `ProjectTestGate`) before fast-forward merging back to the main branch—or rolling back cleanly on failure.
- **Persistent read-only snapshot cache & audit ops**: Caches serializable single-`ProjectUnit` snapshots strictly under OS state directory `<stateRoot>/cache/<repoHash>/` (never inside customer target repos), auto-bypassing dirty Git worktrees, invalidating immediately on write commits/rollbacks, and self-healing corrupt/unknown-schema files. Audit evidence (`<stateRoot>/evidence/<repoHash>/`) and crash recovery (`sandbox status` / `sandbox recover`) + non-destructive `git revert` rollback (`rollback` / `rollback_evidence`) persist cleanly across restarts.

**Explicit non-goals & honest boundaries:**
- **Declared control-plane languages only (TypeScript + Python + Go)**: Other languages are honestly marked `inventory_only` in `discover_workspace` and fail closed on write operations; Python and Go native `moveSymbol`/`renameSymbol` return `CAPABILITY_UNSUPPORTED` (use `apply_verified_patch` instead).
- **Not an OS security sandbox**: Git worktrees and sanitized child processes provide working-tree rollback isolation, not OS-level confinement against malicious target code.
- **No mathematical proof of zero behavior change**: Passing typechecking, Public API comparison, architecture fitness, external checks, and finite project tests provides multi-evidence confidence, not a formal proof.
- **No implicit execution or destructive Git operations**: Never runs `npm test`, `pytest`, `unittest`, `go test`, `npm install`, `pip install`, lifecycle scripts, executable external configs (`.dependency-cruiser.{cjs,js,mjs}`, `knip.{ts,js,mjs,cjs}`), `git push`, or `git reset --hard` without explicit authorization.

---

## Three-Language Capability Matrix (12 Capabilities — Exact Code Contract)

| Capability (`CapabilityId`) | TypeScript | Python | Go | Tier & Notes |
|---|---|---|---|---|
| `dependency_graph` | `supported` (`file`) | `supported` (`file`) | `supported` (`package`) | Tier 0 static (Go models internal packages; same-package `.go` files never form false cycles) |
| `symbols_and_references` | `supported` | `partial` | `partial` | Tier 0 static (Python & Go are AST/package-scoped) |
| `refactor_slice` | `supported` | `supported` | `supported` | Tier 0 static (file/declaration-level clusters, bottlenecks, consumers) |
| `verified_patch` | `supported` | `supported` | `supported` | Tier 0 post-write syntax (+ Python AST indentation check) & local reverse rollback |
| `native_move_symbol` / `native_rename_symbol` | `supported` | `unsupported` | `unsupported` | TS atomic AST; Python & Go use `apply_verified_patch` |
| `gate_typecheck` | `supported` (`builtin_session`) | `requires_toolchain` (`pyright`, `mypy`) | `requires_toolchain` (`go vet`) | Missing L2 tool degrades honestly to `skipped (TOOL_NOT_AVAILABLE)` unless `requireFullToolchain: true` |
| `gate_public_api` | `supported` | `supported` | `supported` | Tier 0 AST-normalized signatures (whitespace/comment-insensitive; Go tracks uppercase-exported declarations) |
| `gate_architecture_fitness` | `supported` | `supported` | `supported` | Tier 0 anti-cheat (escape hatches, cycles, complexity) |
| `gate_project_tests` | `requires_toolchain` (`node`, `npm`) | `requires_toolchain` (`pytest`, `python` `unittest`) | `requires_toolchain` (`go test`) | Tier 1 explicit authorization (`--allow-exec` / `allowProjectTestExecution: true`) |
| `gate_external_checks` | `requires_toolchain` (`oxlint`/`biome`/`depcruise`/`opengrep`) | `requires_toolchain` (`ruff`/`tach`/`opengrep`) | `requires_toolchain` (`golangci-lint`/`opengrep`) | Tier 1 net-new delta gate (executable configs require explicit authorization; missing tools degrade honestly to `TOOL_NOT_AVAILABLE`) |
| `dead_code_analysis` | `requires_toolchain` (`knip`) | `unsupported` | `requires_toolchain` (`deadcode`) | Tier 1 opt-in (`--include-dead-code` / `includeDeadCode: true`); 0 subprocesses by default |

---

## Requirements & Installation

- **Node.js `>= 22.0.0`**
- **Git** (required for write refactoring worktree transactions & Git evolution evidence; read-only static analysis also works without Git)
- **Optional L2 toolchains**:
  - Python: `pyright` or `mypy` (L2 typecheck); `pytest` or Python 3 `unittest` (authorized tests)
  - Go: `go` binary on `PATH` for L2 `go vet ./...` and authorized `go test ./...` (inherits read-only `GOMODCACHE`/`GOPATH`/`GOCACHE`/`GOROOT` without polluting target repos)

```bash
git clone https://github.com/realcarsonterry/fasc.git
cd fasc
npm ci
npm run build
node dist/composition/cliEntry.js --help
```

---

## Quick Start

### 1. CLI Examples (TypeScript, Python, Go & Polyglot)

```bash
# 1. Full-repo stack, multi-project & contract discovery (read-only)
fasc discover ./fixtures/polyglot-ecommerce-sample --json
fasc discover ./fixtures/messy-go-monolith --json

# 2. Evidence-driven architecture & tech-debt assessment (Git evolution + module topology)
fasc assess ./fixtures/messy-go-monolith --json
fasc assess ./fixtures/polyglot-ecommerce-sample --module-depth 2 --json

# 3. Dependency graph, Tarjan cycles, hotspots & unknowns (supports --project <id>)
fasc analyze ./fixtures/messy-monolith --json
fasc analyze ./fixtures/messy-python-monolith --json
fasc analyze ./fixtures/messy-go-monolith --json

# 4. Evolution-calibrated bottom-up refactor plan with ordered workOrders
fasc plan ./fixtures/messy-go-monolith

# 5. Surgical single-file refactor slice
fasc slice ./fixtures/messy-monolith --file src/godService.ts --json
fasc slice ./fixtures/messy-python-monolith --file src/messy_app/billing.py --json
fasc slice ./fixtures/messy-go-monolith --file internal/billing/engine.go --json

# 6. Verification gates (test execution blocked unless --allow-exec is explicitly passed)
fasc verify ./fixtures/messy-go-monolith --allow-exec

# 7. Safely preview or register fasc in a verified MCP client config
fasc setup --client cursor --dry-run
```

### 2. MCP Server Configuration

`fasc` exposes an MCP stdio server via `fasc serve` (or `fasc-server`). `stdout` is 100% reserved for JSON-RPC frames; all logs go to `stderr`.

```json
{
  "mcpServers": {
    "fasc": {
      "command": "npx",
      "args": ["-y", "fasc", "serve"]
    }
  }
}
```

---

## CLI Commands & MCP Tools

### CLI Commands

| Command | Mode | Description |
|---|---|---|
| `discover <workspace> [--json]` | Read-only | Full-repo stack inventory (`full_control_plane` vs `inventory_only`), multi-project discovery, and OpenAPI/Protobuf/SQL contract impact links |
| `assess <workspace> [--project <id>] [--since-days <n>] [--module-depth <n>] [--sarif <path...>] [--include-dead-code] [--json]` | Read-only (opt-in L2 dead code) | Evidence-driven 6+2 category architecture & tech-debt assessment with Git churn/co-change, module rollup, optional Tier 0 SARIF 2.1 fusion, and opt-in dead-code bloat |
| `doctor <workspace> [--tsconfig <path>] [--json]` | Read-only | Inspect workspace boundary, discovered TS/Python/Go projects, capability matrices, Git cleanliness, and revision fingerprint |
| `analyze <workspace> [--project <id>] [--tsconfig <path>] [--json]` | Read-only | Compute dependency graph (`file`/`package`), Tarjan SCC cycles, hotspots, and static unknowns (single or polyglot aggregate) |
| `plan <workspace> [--project <id>] [--tsconfig <path>] [--sarif <path...>] [--json]` | Read-only | Generate evolution-calibrated bottom-up refactor plan with ordered `workOrders` (including SARIF-fused `wo-lock-ext-*` / `wo-ext-*`) |
| `slice <workspace> --file <path> [--project <id>] [--symbol <id>] [--max-consumers <n>] [--json]` | Read-only | Extract surgical single-file refactor slice (clusters, bottlenecks, cycle-break hints, consumers, related tests) |
| `verify <workspace> [--project <id>] [--allow-exec] [--json]` | Read-only (opt-in test exec) | Run multi-evidence verification gates (`project_tests` requires `--allow-exec`) |
| `refactor patch <workspace> --patch-file <json> [--project <id>] [...]` | Write (supports `--dry-run`) | Controlled multi-file patch for TS, Python & Go (`--mode refactor\|lock_behavior`, `--intent`, `--entry-files <path>` (repeatable, scopes the PublicApiGate baseline), `--allow-exec`, `--json`); rejections name exact RFC 6901 JSON Pointers |
| `schema patch [--example] [--describe]` | Read-only | Print the single shared CLI/MCP patch contract derived from the real parser (JSON Schema by default, ready-to-edit example with `--example`, derived help with `--describe`) |
| `patch fingerprint <workspace> <file> [--json]` | Read-only | Print the SHA-256 content fingerprint (UTF-8, CRLF→LF only) that patch operations must pass as `expectedBeforeFingerprint` |
| `refactor move / rename <workspace> --symbol <id> [...]` | Write (TS only, `--dry-run`) | Rollback-safe Git worktree `moveSymbol` / `renameSymbol` |
| `sandbox status / recover <workspace> [--apply] [--json]` | Read / Write | Inspect or recover crash-orphaned worktrees, `fasc/tx/*` branches, and dead-PID locks |
| `rollback <workspace> --evidence <id> [--apply] [--json]` | Write (default dry-run) | Non-destructive `git revert --no-edit` by persisted `evidenceId` |
| `setup --client <name> [--dry-run] [--config-path <path>] [--overwrite-existing] [--json]` | Config write | Safely register `fasc` in verified MCP client configs (`claude`, `cursor`, `codex`) |
| `serve` | MCP stdio | Start MCP stdio server |

### MCP Tools (16 Tools)

| Tool | Mode | Key Parameters |
|---|---|---|
| `discover_workspace` | Read-only | `workspacePath` |
| `assess_architecture` | Read-only (opt-in L2 dead code) | `workspacePath`, `projectId?`, `sinceDays?`, `moduleDepth?`, `sarifPaths?`, `includeDeadCode?`, `tsconfigPath?` |
| `open_workspace` | Read-only | `workspacePath`, `tsconfigPath?` |
| `get_dependency_summary` | Read-only | `workspacePath`, `projectId?`, `tsconfigPath?`, `topHotspotsLimit?`, `includeEdges?` |
| `list_symbols` | Read-only | `workspacePath`, `projectId?`, `tsconfigPath?`, `file?`, `kind?`, `exportedOnly?`, `offset?`, `limit?` |
| `find_references` | Read-only | `workspacePath`, `symbolId`, `projectId?`, `tsconfigPath?`, `includeDeclaration?` |
| `list_unknowns` | Read-only | `workspacePath`, `projectId?`, `tsconfigPath?`, `severity?`, `file?`, `offset?`, `limit?` |
| `generate_refactor_plan` | Read-only | `workspacePath`, `projectId?`, `sarifPaths?`, `tsconfigPath?` |
| `get_refactor_slice` | Read-only | `workspacePath`, `file`, `projectId?`, `symbolId?`, `maxConsumers?`, `tsconfigPath?` |
| `apply_verified_patch` | Write (`dryRun?`) | `workspacePath`, `projectId?`, `mode?`, `intent?`, `operations` (accurate per-branch `oneOf` union), `policy?`, `dryRun?`, `expectedRevision?`, `commitMessage?`, `allowProjectTestExecution?`, `dependencyStrategy?`, `approvedUnknowns?` |
| `describe_patch_contract` | Read-only | `candidateOperations?` — returns the exact JSON Schema, example, derived help, and structured JSON-Pointer validation issues |
| `get_patch_fingerprint` | Read-only | `workspacePath`, `filePath` — read-only SHA-256 fingerprint used as `expectedBeforeFingerprint` |
| `apply_safe_refactor_step` | Write (`dryRun?`, TS only) | `workspacePath`, `operation` (`moveSymbol` \| `renameSymbol`), `symbolId`, `targetFile?`, `preserveReExport?`, `newName?`, `dryRun?`, `expectedRevision?`, `commitMessage?`, `allowProjectTestExecution?`, `dependencyStrategy?`, `approvedUnknowns?` |
| `get_evidence` | Read-only | `evidenceId?`, `offset?`, `limit?` |
| `sandbox_maintenance` | Read / Write (`apply?`) | `workspacePath`, `action` (`status` \| `recover`), `apply?`, `tsconfigPath?` |
| `rollback_evidence` | Write (`apply?`) | `workspacePath`, `evidenceId`, `apply?`, `tsconfigPath?`, `authorName?`, `authorEmail?` |

An agent workflow skill matching all 16 tools and the **8-Step Control Plane SOP** is shipped at [.agents/skills/monolith-refactor/SKILL.md](./.agents/skills/monolith-refactor/SKILL.md).

**Structured JSON Pointer error surface (declared limit).** Exact RFC 6901 JSON Pointer issues (`{ pointer, code, message }`) cover only the CLI `--patch-file` entry and the MCP `describe_patch_contract` tool. MCP `apply_verified_patch` advertises the full per-branch `oneOf` union in its `inputSchema`, so `operations` violations are rejected by the MCP SDK **before** the handler runs and surface as JSON-RPC `-32602` (dot-separated paths, no issue code). Arguments that pass the advertised wire schema but fail the stricter internal schema (for example an empty `workspacePath`) return an `isError` tool result carrying the same `issues[{ pointer, code, message }]` shape. Validate a candidate patch with `describe_patch_contract` before calling `apply_verified_patch`.

---

## Architecture & Persistent Cache Boundaries

- **7 language-agnostic business modules** (`workspace`, `contracts`, `sarif`, `analysis`, `patching`, `sandbox`, `verification`) + **3 isolated language packages** (`languages/typescript`, `languages/python`, `languages/go`) + **isolated cross-language external integrations** (`integrations/opengrep`), enforced by `dependency-cruiser` + ESLint (`npm run lint:arch && npm run lint`).
- **Persistent read-only snapshot cache**: Stored strictly at `<stateRoot>/cache/<repoHash>/<keyHash>.json` keyed by `(workspaceId, projectId, revisionFingerprint, analyzerVersion, configFingerprintHash)` with bounded eviction (default 64 entries), automatic bypass on dirty Git worktrees, immediate invalidation after commit/rollback, and fail-closed self-healing on corrupt or unknown-schema files. Never writes cache files into target repositories.

See [ARCHITECTURE.md](./ARCHITECTURE.md), [docs/security-and-limitations.md](./docs/security-and-limitations.md), [docs/supported-transformations.md](./docs/supported-transformations.md), and [docs/worktree-recovery.md](./docs/worktree-recovery.md).

---

## Development & Verification

```bash
npm ci
npm run clean && npm run check && npm run test:coverage
```

## License

[MIT](./LICENSE)
