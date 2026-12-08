# FASC : Fixing Any Shit Code

Read-only architecture analysis and conservative, rollback-safe micro-refactoring control plane for **TypeScript** and **Python** repositories, with thin **CLI** and **MCP** interfaces.

## Positioning & Explicit Non-Goals (v2.0)

**What `fasc` does:**
- **Zero-execution L1 static analysis (Tier 0)** for TypeScript (in-process `ts-morph`) and Python (pure JS/WASM `web-tree-sitter`, zero native compilation): dependency graphs, Tarjan SCC cycles, hotspot metrics, surgical single-file refactor slices (`get_refactor_slice`), line-independent `SymbolId` index (`Owner.method` unified format), references, Public API snapshots, static blind spots (`ResidualUnknown`), and coverage-aware bottom-up refactor plans with executable `workOrders`.
- **Rollback-safe control plane**: Applies bounded multi-file verified patches (`apply_verified_patch` with `refactor` and `lock_behavior` modes for both **TypeScript** and **Python**) and conservative native AST transforms (`moveSymbol`, `renameSymbol` for **TypeScript**) inside an isolated temporary Git worktree protected by a cross-process file lock, verified by four hard gates (`TypeCheckGate`, `PublicApiGate`, anti-cheat `ArchitectureFitnessGate`, and opt-in `ProjectTestGate`) before fast-forward merging back to the main branch—or rolling back cleanly on failure.
- **Production ops & auditability**: Persists redacted audit evidence across restarts (per-record atomic files, zero shared `index.json`, zero writes inside target repos) and supports self-healing crash recovery (`sandbox status` / `sandbox recover`) plus cross-session non-destructive `git revert` rollback (`rollback` / `rollback_evidence`).

**Explicit non-goals & honest boundaries:**
- **Declared languages only (TypeScript + Python)**: Unsupported languages or ambiguous syntax fail closed; Python native `moveSymbol`/`renameSymbol` return `CAPABILITY_UNSUPPORTED` (use `apply_verified_patch` instead).
- **Not an OS security sandbox**: Git worktrees and sanitized child processes provide working-tree rollback isolation, not security confinement against malicious target code.
- **No mathematical proof of zero behavior change**: Passing typechecking, Public API comparison, architecture fitness, and finite project tests provides multi-evidence confidence, not a formal proof.
- **No implicit execution or destructive Git operations**: Never runs `npm test`, `pytest`, `unittest`, `npm install`, `pip install`, lifecycle scripts, `git push`, or `git reset --hard` without explicit authorization.

---

## Language Capability Matrix (Exact Code Contract)

| Capability (`CapabilityId`) | TypeScript | Python | Tier & Notes |
|---|---|---|---|
| `dependency_graph` | `supported` (`file`) | `supported` (`file`) | Tier 0 static |
| `symbols_and_references` | `supported` | `partial` | Tier 0 static (Python is AST/import-scoped) |
| `refactor_slice` | `supported` | `supported` | Tier 0 static |
| `verified_patch` | `supported` | `supported` | Tier 0 static syntax + Python AST indentation check |
| `native_move_symbol` / `native_rename_symbol` | `supported` | `unsupported` | TS atomic AST; Python uses `apply_verified_patch` |
| `gate_typecheck` | `supported` (`builtin_session`) | `requires_toolchain` (`pyright`, `mypy`) | Python degrades honestly to `skipped (TOOL_NOT_AVAILABLE)` unless `requireFullToolchain: true` |
| `gate_public_api` | `supported` | `supported` | Tier 0 static (Python AST-normalized `__all__` / top-level non-`_` signatures; format-agnostic; no runtime dynamic assignment or type-alias reduction) |
| `gate_architecture_fitness` | `supported` | `supported` | Tier 0 static anti-cheat (escape hatches, cycles, complexity) |
| `gate_project_tests` | `requires_toolchain` (`node`, `npm`) | `requires_toolchain` (`pytest`, `python` `unittest`) | Tier 1 explicit authorization (`--allow-exec` / `allowProjectTestExecution: true`) |

---

## Requirements & Installation

- **Node.js `>= 22.0.0`**
- **Git** (required for write refactoring worktree transactions; read-only analysis works with or without Git)
- **Optional Python L2 toolchain** (for Python repositories): `pyright` or `mypy` for L2 type checking; `pytest` or Python 3 `unittest` for authorized test execution.

```bash
# Local development / from source
git clone https://github.com/realcarsonterry/fasc.git
cd fasc
npm ci
npm run build

# Run CLI directly from build artifacts
node dist/composition/cliEntry.js --help
```

Or run via `npx` once published:

```bash
npx -y fasc doctor .
```

---

## Quick Start

### 1. CLI Examples (TypeScript & Python)

```bash
# Workspace health, discovered projects, capability matrix & revision fingerprint (read-only)
fasc doctor ./fixtures/messy-monolith
fasc doctor ./fixtures/messy-python-monolith

# Dependency graph, Tarjan cycles, hotspots & static unknowns (read-only)
fasc analyze ./fixtures/messy-monolith --json
fasc analyze ./fixtures/messy-python-monolith --json

# Bottom-up micro-refactor plan with coverage-aware workOrders (read-only)
fasc plan ./fixtures/messy-monolith
fasc plan ./fixtures/messy-python-monolith

# Surgical single-file refactor slice (read-only)
fasc slice ./fixtures/messy-monolith --file src/godService.ts --json
fasc slice ./fixtures/messy-python-monolith --file src/messy_app/billing.py --json

# Verification gates (test execution blocked unless --allow-exec is explicitly passed)
fasc verify ./fixtures/messy-monolith
fasc verify ./fixtures/messy-python-monolith --allow-exec

# Dry-run preview of TS atomic moveSymbol or renameSymbol (zero writes)
fasc refactor move ./fixtures/messy-monolith \
  --symbol "sym:v1|src/godService.ts|function|buildCustomerNotice" \
  --to src/customerNotice.ts --dry-run

fasc refactor rename ./fixtures/messy-monolith \
  --symbol "sym:v1|src/godService.ts|function|buildCustomerNotice" \
  --new-name formatCustomerNotice --dry-run

# Safely preview or register fasc in a verified MCP client config
fasc setup --client cursor --dry-run
fasc setup --client claude --config-path /path/to/claude_desktop_config.json
```

### 2. MCP Server Configuration

`fasc` exposes an MCP stdio server via `fasc serve` (or the dedicated binary `fasc-server`). `stdout` is 100% reserved for JSON-RPC frames; all logs go to `stderr`.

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

> Use `fasc setup --client cursor --dry-run` (or `--client claude`) to preview config installation. `setup` refuses JSONC files containing comments/trailing commas, never silently overwrites a differing existing `fasc` entry without `--overwrite-existing`, and backs up existing files before atomic replacement.

---

## CLI Commands & MCP Tools

### CLI Commands

| Command | Mode | Description |
|---|---|---|
| `doctor <workspace> [--tsconfig <path>] [--json]` | Read-only | Inspect workspace boundary, discovered TS/Python projects, capability matrices, Git cleanliness, and revision fingerprint |
| `analyze <workspace> [--tsconfig <path>] [--json]` | Read-only | Compute dependency graph, Tarjan SCC cycles, hotspots, and static unknowns |
| `plan <workspace> [--tsconfig <path>] [--json]` | Read-only | Generate coverage-aware bottom-up refactor plan with ordered `workOrders` |
| `slice <workspace> --file <path> [--symbol <id>] [--max-consumers <n>] [--json]` | Read-only | Extract surgical single-file refactor slice (clusters, bottlenecks, cycle-break hints, consumers, related tests) |
| `verify <workspace> [--tsconfig <path>] [--allow-exec] [--json]` | Read-only (opt-in test exec) | Run multi-evidence verification gates (`project_tests` requires `--allow-exec`) |
| `refactor patch <workspace> --patch-file <json> [...]` | Write (supports `--dry-run`) | Controlled multi-file patch for TS & Python (`--mode refactor\|lock_behavior`, `--intent`, `--allow-exec`, `--dependency-strategy`, `--json`) |
| `refactor move <workspace> --symbol <id> --to <path> [...]` | Write (TS only, `--dry-run`) | Rollback-safe Git worktree `moveSymbol` (`--no-reexport`, `--allow-exec`, `--dependency-strategy`, `--expected-revision`, `--approve-unknown`, `--commit-message`, `--json`) |
| `refactor rename <workspace> --symbol <id> --new-name <name> [...]` | Write (TS only, `--dry-run`) | Rollback-safe Git worktree `renameSymbol` (`--allow-exec`, `--dependency-strategy`, `--expected-revision`, `--approve-unknown`, `--commit-message`, `--json`) |
| `sandbox status <workspace> [--tsconfig <path>] [--json]` | Read-only | Inspect managed worktrees, orphan `fasc/tx/*` branches, and cross-process write lock status |
| `sandbox recover <workspace> [--apply] [--tsconfig <path>] [--json]` | Write (default dry-run) | Triple-verified recovery of crash-orphaned worktrees, `fasc/tx/*` branches, and dead-PID locks |
| `rollback <workspace> --evidence <id> [--apply] [--json]` | Write (default dry-run) | Non-destructive `git revert --no-edit` of a committed refactor by persisted `evidenceId` |
| `setup --client <name> [--dry-run] [--config-path <path>] [--overwrite-existing] [--json]` | Config write (`--dry-run`) | Safely register `fasc` in verified MCP client configs (`claude`, `cursor`) |
| `serve` | MCP stdio | Start MCP stdio server |

### MCP Tools (12 Tools)

| Tool | Mode | Key Parameters |
|---|---|---|
| `open_workspace` | Read-only | `workspacePath`, `tsconfigPath?` |
| `get_dependency_summary` | Read-only | `workspacePath`, `tsconfigPath?`, `topHotspotsLimit?`, `includeEdges?` |
| `list_symbols` | Read-only | `workspacePath`, `tsconfigPath?`, `file?`, `kind?`, `exportedOnly?`, `offset?`, `limit?` |
| `find_references` | Read-only | `workspacePath`, `symbolId`, `tsconfigPath?`, `includeDeclaration?` |
| `list_unknowns` | Read-only | `workspacePath`, `tsconfigPath?`, `severity?`, `file?`, `offset?`, `limit?` |
| `generate_refactor_plan` | Read-only | `workspacePath`, `tsconfigPath?` |
| `get_refactor_slice` | Read-only | `workspacePath`, `file`, `symbolId?`, `maxConsumers?`, `tsconfigPath?` |
| `apply_verified_patch` | Write (`dryRun?`) | `workspacePath`, `mode?`, `intent?`, `operations`, `policy?`, `dryRun?`, `expectedRevision?`, `commitMessage?`, `allowProjectTestExecution?`, `dependencyStrategy?`, `approvedUnknowns?` |
| `apply_safe_refactor_step` | Write (`dryRun?`, TS only) | `workspacePath`, `operation` (`moveSymbol` \| `renameSymbol`), `symbolId`, `targetFile?`, `preserveReExport?`, `newName?`, `dryRun?`, `expectedRevision?`, `commitMessage?`, `allowProjectTestExecution?`, `dependencyStrategy?`, `approvedUnknowns?` |
| `get_evidence` | Read-only | `evidenceId?`, `offset?`, `limit?` |
| `sandbox_maintenance` | Read / Write (`apply?`) | `workspacePath`, `action` (`status` \| `recover`), `apply?`, `tsconfigPath?` |
| `rollback_evidence` | Write (`apply?`) | `workspacePath`, `evidenceId`, `apply?`, `tsconfigPath?`, `authorName?`, `authorEmail?` |

An agent workflow skill matching these exact tools and dual-language SOP is shipped at [.agents/skills/monolith-refactor/SKILL.md](./.agents/skills/monolith-refactor/SKILL.md).

---

## Architecture Overview

`fasc` enforces unidirectional layering, zero cycles, `public.ts`-only cross-module and language-package encapsulation, `ts-morph` confinement to `src/languages/typescript/`, and function/file complexity limits via `dependency-cruiser` + ESLint (`npm run lint:arch && npm run lint`).

```mermaid
flowchart LR
  composition["composition/ (unique wiring root)"] --> cli["adapters/cli"]
  composition --> mcp["adapters/mcp"]
  composition --> workflows["workflows/ (orchestration + evidence + setup)"]
  composition --> modules["modules/*/public.ts (5 language-agnostic modules)"]
  composition --> langReg["languages/registry/public.ts"]
  composition --> tsLang["languages/typescript/public.ts"]
  composition --> pyLang["languages/python/public.ts"]
  cli --> workflows
  mcp --> workflows
  workflows -. "narrow ports" .-> modules
  modules --> contracts["languages/contracts/public.ts"]
  modules --> platform["platform/ (fs, process, git-cli, config, storage, treesitter)"]
  tsLang --> contracts
  tsLang --> platform
  pyLang --> contracts
  pyLang --> platform
  langReg --> contracts
  contracts --> shared["shared/ (zero-dep value objects)"]
  platform --> shared
```

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the complete verified module graph and dependency rules.

---

## Supported Transformations & Patches

- **`apply_verified_patch` (TypeScript & Python)**: Controlled multi-file patch engine with `refactor` and `lock_behavior` modes, blast-radius guardrails, content fingerprint checks, post-write syntax verification (TypeScript parser / Python Tree-sitter WASM + AST indentation verifier) with reverse local rollback, and 4-gate worktree verification.
- **`moveSymbol` & `renameSymbol` (TypeScript only)**: Conservative top-level AST/Language Service atomic transforms (`src/languages/typescript/transforms/`); calling them on Python returns fail-closed `CAPABILITY_UNSUPPORTED`.

Full support and fail-closed rejection matrix: [docs/supported-transformations.md](./docs/supported-transformations.md).

---

## Verification States & Decisions

Each verification gate (`typecheck`, `public_api`, `architecture_fitness`, `project_tests`) reports one of 5 honest states:

| Gate State | Meaning |
|---|---|
| `passed` | Gate executed and met all pass criteria |
| `failed` | Regression detected (new type diagnostics, Public API break, escape hatch / cycle / complexity regression, or non-zero test exit) |
| `skipped` | Gate intentionally not applicable or optional toolchain missing (`TOOL_NOT_AVAILABLE` recorded in `limitations`) |
| `needs_approval` | Requires explicit execution authorization (`--allow-exec` / `allowProjectTestExecution: true`) |
| `inconclusive` | Environment/fingerprint mismatch, `requireFullToolchain: true` missing tool, or unexpected error prevented a reliable verdict |

Aggregated verification decisions:
- `safe_to_commit`: All required gates `passed` (never masks `skipped`/`needs_approval`/`inconclusive` as `passed`).
- `blocked`: At least one gate `failed`.
- `requires_human_approval`: No gate failed, but at least one required gate is `needs_approval`.
- `inconclusive`: No gate failed, but a required gate is `inconclusive` or could not complete.

---

## Worktree Dependencies, Security Risks & Recovery

- **Worktree dependency resolution**: Worktrees never symlink `node_modules/` or mutate main-repo `.venv`. Node strategies are documented in [docs/adr/ADR-0001-worktree-dependencies.md](./docs/adr/ADR-0001-worktree-dependencies.md); Python worktrees mount main-repo `.venv` read-only via `PYTHONPATH` (worktree `sourceRoots` prioritized ahead of read-only `site-packages`) with `PYTHONDONTWRITEBYTECODE=1`.
- **Security model & static blind spots**: Read [docs/security-and-limitations.md](./docs/security-and-limitations.md) and [SECURITY.md](./SECURITY.md).
- **Manual recovery** (stale worktrees or `committed_with_cleanup_warning`): Read [docs/worktree-recovery.md](./docs/worktree-recovery.md).

---

## Development & Verification

```bash
npm ci
npm run clean && npm run check && npm run test:coverage
```

## License

[MIT](./LICENSE)
