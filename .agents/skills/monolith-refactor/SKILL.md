---
name: monolith-refactor
description: Safe, incremental TypeScript, Python, and Go monolith analysis and rollback-safe micro-refactoring workflow using fasc MCP tools. Use when discovering polyglot stacks/contracts, running evidence-driven architecture assessments, inspecting capability matrices/dependency cycles/hotspots/unknowns, extracting surgical refactor slices, locking behavior with characterization tests, or applying verified patches (and TS atomic moveSymbol/renameSymbol steps) under four-gate verification.
---

# Monolith Refactor Skill (`fasc` v2.2 — TypeScript, Python & Go + External Tooling Control Plane)

This skill defines the mandatory **8-Step Control Plane SOP** and **3-Round Stop-Loss Rule** for using `fasc` against real-world **TypeScript**, **Python**, **Go**, and **polyglot multi-project** repositories.

---

## Three-Language Capability Matrix (12 Capabilities — Exact Runtime Contract)

Always read `capabilities` from `open_workspace` / `discover_workspace` before planning writes. Never assume a capability is supported if the matrix reports `partial`, `requires_toolchain`, or `unsupported`.

| Capability (`CapabilityId`) | TypeScript | Python | Go | Execution Tier & Honest Boundary |
|---|---|---|---|---|
| `dependency_graph` | `supported` (`file`) | `supported` (`file`) | `supported` (`package`) | Tier 0 static (Go models internal packages; same-package `.go` files never produce false file cycles) |
| `symbols_and_references` | `supported` | `partial` | `partial` | Tier 0 static (Python & Go are AST/package-scoped) |
| `refactor_slice` | `supported` | `supported` | `supported` | Tier 0 static (file/declaration-level clusters, mutable state, cycle-break hints, external consumers) |
| `verified_patch` | `supported` | `supported` | `supported` | Tier 0 post-write syntax (+ Python AST indentation check) & local reverse rollback |
| `native_move_symbol` / `native_rename_symbol` | `supported` | `unsupported` | `unsupported` | TS atomic AST; Python & Go fail closed (`CAPABILITY_UNSUPPORTED`) — use `apply_verified_patch` |
| `gate_typecheck` | `supported` (`builtin_session`) | `requires_toolchain` (`pyright`, `mypy`) | `requires_toolchain` (`go vet`) | TS runs in-process; Python/Go run L2 read-only or degrade honestly to `skipped (TOOL_NOT_AVAILABLE)` unless `requireFullToolchain: true` |
| `gate_public_api` | `supported` | `supported` | `supported` | Tier 0 format-agnostic AST signatures (Python `__all__`/non-`_`; Go uppercase-exported `func`/`method`/`struct`/`interface`/`type`/`const`/`var`) |
| `gate_architecture_fitness` | `supported` | `supported` | `supported` | Tier 0 anti-cheat (escape hatches, cycles, complexity) |
| `gate_project_tests` | `requires_toolchain` (`node`, `npm`) | `requires_toolchain` (`pytest`, `python` `unittest`) | `requires_toolchain` (`go test`) | Tier 1 **explicit authorization required** (`allowProjectTestExecution: true` / `--allow-exec`) |
| `gate_external_checks` | `requires_toolchain` (`oxlint`/`biome`/`depcruise`/`opengrep`) | `requires_toolchain` (`ruff`/`tach`/`opengrep`) | `requires_toolchain` (`golangci-lint`/`opengrep`) | Tier 1 net-new delta gate; executable target configs require explicit authorization; missing tools degrade honestly to `TOOL_NOT_AVAILABLE` |
| `dead_code_analysis` | `requires_toolchain` (`knip`) | `unsupported` | `requires_toolchain` (`deadcode`) | Tier 1 opt-in (`includeDeadCode: true` / `--include-dead-code`); 0 subprocesses by default |

---

## Available MCP Tools (Exact Schema Reference — 16 Tools)

| Tool | Mode | Key Parameters |
|---|---|---|
| `discover_workspace` | Read-only | `workspacePath` — full-repo `stackInventory` (`full_control_plane` vs `inventory_only`), `projects[]`, `unmanagedPaths`, and OpenAPI/Protobuf/SQL `contracts` |
| `assess_architecture` | Read-only (opt-in L2 dead code) | `workspacePath`, `projectId?`, `sinceDays?` (default `90`), `moduleDepth?` (default `2`), `sarifPaths?` (Tier 0 SARIF 2.1 files), `includeDeadCode?` (opt-in L2 `knip`/`deadcode`), `tsconfigPath?` — Git evolution churn/co-change + module dependency rollup + 6+2 category prioritized tech-debt findings |
| `open_workspace` | Read-only | `workspacePath`, `tsconfigPath?` — workspace health, `projects[]`, capability matrices, Git cleanliness, and `revision.value` |
| `get_dependency_summary` | Read-only | `workspacePath`, `projectId?`, `tsconfigPath?`, `topHotspotsLimit?` (`1..100`), `includeEdges?` (`boolean`) |
| `list_symbols` | Read-only | `workspacePath`, `projectId?`, `tsconfigPath?`, `file?`, `kind?`, `exportedOnly?`, `offset?`, `limit?` (`1..500`) |
| `find_references` | Read-only | `workspacePath`, `symbolId`, `projectId?`, `tsconfigPath?`, `includeDeclaration?` |
| `list_unknowns` | Read-only | `workspacePath`, `projectId?`, `tsconfigPath?`, `severity?` (`blocking\|warning\|info`), `file?`, `offset?`, `limit?` (`1..500`) |
| `generate_refactor_plan` | Read-only | `workspacePath`, `projectId?`, `sarifPaths?`, `tsconfigPath?` — evolution-calibrated bottom-up steps + ordered `workOrders` (including SARIF-fused `wo-lock-ext-*`/`wo-ext-*`) |
| `get_refactor_slice` | Read-only | `workspacePath`, `file`, `projectId?`, `symbolId?`, `maxConsumers?` (`1..200`, default `50`), `tsconfigPath?` |
| `apply_verified_patch` | **Write** (`dryRun: true` preview) | `workspacePath`, `projectId?`, `mode?` (`"refactor" \| "lock_behavior"`), `intent?`, `operations` (exact per-branch `oneOf` union; extra fields rejected), `policy?`, `dryRun?`, `expectedRevision?`, `commitMessage?`, `allowProjectTestExecution?`, `testExecutionReason?`, `dependencyStrategy?`, `approvedUnknowns?` — error surface (declared limit): `operations` violations are rejected by the MCP SDK **before** the handler runs (JSON-RPC `-32602`, dot-separated paths, no issue code); only arguments that pass the advertised wire schema but fail the stricter internal schema (e.g. an empty `workspacePath`) return `issues[{ pointer, code, message }]` with exact RFC 6901 JSON Pointers. Validate a candidate patch with `describe_patch_contract` (or the CLI `--patch-file` entry) for structured pointer errors |
| `describe_patch_contract` | Read-only | `candidateOperations?` — returns the exact JSON Schema, ready-to-edit example, derived help and structured JSON-Pointer validation issues; never reads source and never writes |
| `get_patch_fingerprint` | Read-only | `workspacePath`, `filePath` — SHA-256 content fingerprint (UTF-8, CRLF→LF only) to pass as `expectedBeforeFingerprint`; `exists: false` + `null` fingerprint for absent files |
| `apply_safe_refactor_step` | **Write** (`dryRun: true` preview) | `workspacePath`, `operation` (`"moveSymbol" \| "renameSymbol"`, **TypeScript only**), `symbolId`, `targetFile?`, `preserveReExport?`, `newName?`, `dryRun?`, `expectedRevision?`, `commitMessage?`, `allowProjectTestExecution?`, `testExecutionReason?`, `dependencyStrategy?`, `approvedUnknowns?` |
| `get_evidence` | Read-only | `evidenceId?`, `offset?`, `limit?` (`1..100`) — reads cross-restart persisted sanitized evidence & limitations |
| `sandbox_maintenance` | Read-only / **Write** (`apply: true`) | `workspacePath`, `action` (`"status" \| "recover"`), `apply?` (default `false`), `tsconfigPath?` |
| `rollback_evidence` | **Write** (`apply: false` preview) | `workspacePath`, `evidenceId`, `apply?` (default `false`), `tsconfigPath?`, `authorName?`, `authorEmail?` |

---

## Mandatory Control Plane SOP (8-Step Closed Loop)

### Step 1: Discover Full Repository Topology & Contracts (`discover_workspace`)
1. Call `discover_workspace` first on any unfamiliar or polyglot repository to map all `projects[]` (`typescript`, `python`, `go`), `stackInventory` (`full_control_plane` vs `inventory_only`), `unmanagedPaths`, and shared `contracts` (OpenAPI / Protobuf / SQL DDL).
2. In multi-project repos, always note the exact `projectId` for subsequent scoped operations (`CROSS_PROJECT_PATCH_BLOCKED` blocks edits spanning ≥ 2 projects, and `CONTRACT_IMPACT_WARNING` requires explicit approval before editing shared contracts).

### Step 2: Assess Architecture & Tech Debt With Real Evidence (`assess_architecture`)
1. Call `assess_architecture` (optionally scoped by `projectId`, `sinceDays`, `moduleDepth`, `sarifPaths`, or opt-in `includeDeadCode: true`) to obtain Git evolution churn/co-change coupling, module-level topology (`Ca`/`Ce`/`instability` and cross-module cycles), 6 core tech-debt categories (`cyclic_architecture`, `complexity_hotspot`, `evolution_churn_coupling`, `untested_risk`, `escape_hatch_erosion`, `shared_contract_risk`), plus optional `external_finding` (from SARIF 2.1) and `dead_code_bloat` (opt-in L2 `knip`/`deadcode`).
2. Use the ranked findings and `whyPrioritize` evidence to choose the highest-leverage subsystem before diving into file-level work.

### Step 3: Analyze Dependency Graph & Static Blind Spots (`get_dependency_summary` / `list_unknowns`)
1. Call `open_workspace` + `get_dependency_summary` (CLI: `fasc analyze`) and `list_unknowns` to inspect exact `graphGranularity` (`file` for TS/Python, `package` for Go), Tarjan SCC cycles, hotspots, capability matrices, Git cleanliness, and `revision.value` (`expectedRevision`).
2. Remember: persistent read-only snapshots are cached strictly under `<stateRoot>/cache/<repoHash>/` (never in the target repo) and automatically bypassed on dirty Git worktrees; passing `sarifPaths` bypasses MCP read cache and `includeDeadCode` is strictly isolated in cache keys.

### Step 4: Generate Evolution-Calibrated Work Orders (`generate_refactor_plan`)
1. Call `generate_refactor_plan` (optionally passing `sarifPaths`) to fetch ordered `plan.workOrders`, `cycleBreakSteps`, `safeSteps`, and `blockedFiles`.
2. Execute `workOrders` strictly in ascending `priority`, honoring `prerequisites` (`wo-lock-*` and `wo-lock-ext-*` before refactor/cycle-break/`wo-ext-*` orders) and pausing for human approval whenever `requiresHumanApproval: true` (e.g., `eval`, `exec`, `importlib`, `import "C"`, `reflect.MethodByName`, dynamic `import()`).

### Step 5: Lock Behavior First When Untested (`mode="lock_behavior"`)
1. Whenever `relatedTestFiles.length === 0` or the work order specifies `recommendedMode: "lock_behavior"`, **do not refactor production code yet**.
2. Request explicit user authorization before setting `allowProjectTestExecution: true` (`npm test` / `pytest` or `unittest` / `go test ./...`).
3. Preview with `dryRun: true`, then commit characterization tests via `apply_verified_patch` (`mode: "lock_behavior"`, `intent: "add_characterization_tests"`):
   - Only test files (`*.test.*`/`tests/` for TS; `tests/`/`test_*.py`/`*_test.py`/`conftest.py` for Python; `*_test.go` for Go) may be modified (`LOCK_BEHAVIOR_NON_TEST_FILE_FORBIDDEN`).
   - `ProjectTestGate` must execute and pass against a real test runner.

### Step 6: Extract Surgical Slice Before Reading/Editing (`get_refactor_slice`)
1. Call `get_refactor_slice` for the target `file` (and optional `projectId` / `symbolId`).
2. Plan the exact micro-refactor from `advice.cohesiveClusters`, `advice.sharedStateBottlenecks` (e.g., module/package mutable `var`), `advice.cycleBreakHints`, `externalConsumers`, `projectConfigSummary`, `relatedTestFiles`, and `unknowns`.

### Step 7: Apply Verified Patch Under Four Hard Gates (`apply_verified_patch` / TS `apply_safe_refactor_step`)
1. Choose the right write tool:
   - **TypeScript**: `apply_safe_refactor_step` (`moveSymbol`/`renameSymbol`) or `apply_verified_patch`;
   - **Python & Go**: always use `apply_verified_patch` (one atomic transaction at a time; preview with `dryRun: true` + `expectedRevision` first).
2. All enabled gates run inside an isolated temporary Git worktree before fast-forward merge:
   - **TypeCheckGate**: zero new TS / Pyright / Mypy / `go vet` diagnostics (missing optional L2 tool degrades honestly to `skipped (TOOL_NOT_AVAILABLE)` unless `requireFullToolchain: true`);
   - **PublicApiGate**: zero removed exports or breaking AST signatures;
   - **ArchitectureFitnessGate**: Tier 0 anti-cheat — blocks net-new escape hatches (`any`, `typing.Any`, `interface{}`/`any`, `@ts-ignore`, `# type: ignore`, `# noqa`, `//nolint`, `eslint-disable`, `as unknown as`, `unsafe.Pointer`, empty `catch`, bare `except: pass`, empty `if err != nil {}`, `_ = call()`), blocks cycle regressions (`break_cycle` requires strict reduction), and enforces complexity monotonicity;
   - **ExternalChecksGate**: unified L2 net-new delta gate (`oxlint`/`biome`/`depcruise`/`ruff`/`tach`/`golangci-lint`/`opengrep`) — ignores shifted legacy debt and metric improvements, blocks net-new violations, refuses unauthorized executable configs (`.dependency-cruiser.{cjs,js,mjs}`) with 0 spawn, and degrades honestly to `TOOL_NOT_AVAILABLE` when tools are absent;
   - **ProjectTestGate**: authorized tests pass (read-only `.venv` for Python, read-only `GOMODCACHE`/`GOPATH`/`GOCACHE`/`GOROOT` for Go).
3. **Hard 3-round stop-loss rule**: On `rolled_back` / `blocked` / `failed`, read `gateReport.actionableFeedback` and fix only the root cause (never add escape hatches or bypass gates). After **at most 3 retry rounds** on the same work order, **STOP immediately** and report verbatim gate diagnostics and `limitations` to the human.

### Step 8: Audit Evidence, Advance, or Roll Back Safely (`get_evidence` / `rollback_evidence` / `sandbox_maintenance`)
1. Persistent analysis snapshot cache and MCP read cache automatically invalidate on commit/rollback; inspect `get_evidence` for the redacted audit trail (`limitations`, `gateReport`, `mergedCommitSha`).
2. If a committed refactor needs to be undone later, preview and apply non-destructive `rollback_evidence` (`git revert --no-edit`), or use `sandbox_maintenance` (`status` / `recover`) after interrupted sessions. Never run `git push`, `npm install`, `pip install`, or `git reset --hard` unless explicitly authorized.
