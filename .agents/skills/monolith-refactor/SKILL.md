---
name: monolith-refactor
description: Safe, incremental TypeScript and Python monolith analysis and rollback-safe micro-refactoring workflow using fasc MCP tools. Use when untangling TypeScript or Python modules, inspecting capability matrices/dependency cycles/hotspots/unknowns, extracting surgical refactor slices, locking behavior with characterization tests, or applying verified patches (and TS atomic moveSymbol/renameSymbol steps) under four-gate verification.
---

# Monolith Refactor Skill (`fasc` v2.0 — TypeScript & Python)

This skill defines the mandatory **7-Step Control Plane SOP** and **3-Round Stop-Loss Rule** for using `fasc` against real-world **TypeScript** and **Python** monoliths.

---

## Dual-Language Capability Matrix (Exact Runtime Contract)

Always read `capabilities` returned by `open_workspace` (`fasc doctor`) before planning writes. Never assume a capability is supported if the matrix reports `partial`, `requires_toolchain`, or `unsupported`.

| Capability (`CapabilityId`) | TypeScript | Python | Execution Tier & Honest Boundary |
|---|---|---|---|
| `dependency_graph` | `supported` (`file`) | `supported` (`file`) | Tier 0 static (TS compiler / WASM Tree-sitter) |
| `symbols_and_references` | `supported` | `partial` | Tier 0 static (Python is AST/import-scoped; no duck-typing/runtime inference) |
| `refactor_slice` | `supported` | `supported` | Tier 0 static (clusters, mutable state, cycle-break hints, consumers) |
| `verified_patch` | `supported` | `supported` | Tier 0 static post-write syntax + Python AST indentation check + local reverse rollback |
| `native_move_symbol` | `supported` | `unsupported` | TS atomic AST move; Python fails closed (`CAPABILITY_UNSUPPORTED`) — use `apply_verified_patch` |
| `native_rename_symbol` | `supported` | `unsupported` | TS semantic rename; Python fails closed (`CAPABILITY_UNSUPPORTED`) — use `apply_verified_patch` |
| `gate_typecheck` | `supported` (`builtin_session`) | `requires_toolchain` (`external_toolchain`: `pyright`, `mypy`) | TS runs in-process; Python runs Pyright/Mypy read-only or degrades honestly to `skipped (TOOL_NOT_AVAILABLE)` unless `requireFullToolchain: true` |
| `gate_public_api` | `supported` | `supported` | Tier 0 static (Python uses AST-normalized signatures on `__all__` / top-level non-`_` exports; format-agnostic; does not resolve runtime dynamic assignments or type-alias reduction) |
| `gate_architecture_fitness` | `supported` | `supported` | Tier 0 static anti-cheat (blocks net-new escape hatches, cycle regressions, complexity regressions) |
| `gate_project_tests` | `requires_toolchain` (`node`, `npm`) | `requires_toolchain` (`pytest`, `python` `unittest`) | Tier 1 **explicit authorization required** (`allowProjectTestExecution: true` / `--allow-exec`) |

---

## Available MCP Tools (Exact Schema Reference — 12 Tools)

All 12 tools registered by `fasc serve` / `fasc-server`:

| Tool | Mode | Key Parameters |
|---|---|---|
| `open_workspace` | Read-only | `workspacePath` (required), `tsconfigPath?` — discovers TS & Python `projects[]`, capability matrices, Git cleanliness, and `revision.value` |
| `get_dependency_summary` | Read-only | `workspacePath` (required), `tsconfigPath?`, `topHotspotsLimit?` (`1..100`), `includeEdges?` (`boolean`) |
| `list_symbols` | Read-only | `workspacePath` (required), `tsconfigPath?`, `file?`, `kind?`, `exportedOnly?`, `offset?`, `limit?` (`1..500`) |
| `find_references` | Read-only | `workspacePath` (required), `symbolId` (required), `tsconfigPath?`, `includeDeclaration?` |
| `list_unknowns` | Read-only | `workspacePath` (required), `tsconfigPath?`, `severity?` (`blocking\|warning\|info`), `file?`, `offset?`, `limit?` (`1..500`) |
| `generate_refactor_plan` | Read-only | `workspacePath` (required), `tsconfigPath?` — returns bottom-up steps + ordered `workOrders` (auto-prepending `lock_behavior` for untested hotspots/cycles) |
| `get_refactor_slice` | Read-only | `workspacePath` (required), `file` (required, workspace-relative POSIX path), `symbolId?`, `maxConsumers?` (`1..200`, default `50`), `tsconfigPath?` |
| `apply_verified_patch` | **Write** (`dryRun: true` preview) | `workspacePath` (required), `mode?` (`"refactor" \| "lock_behavior"`), `intent?` (`extract_function\|split_module\|decouple_class\|decouple_state\|break_cycle\|add_characterization_tests\|general_refactor`), `operations` (`[{ kind: create\|replace_full\|edit_hunks\|delete, path, content?, expectedBeforeFingerprint?, hunks? }]`), `policy?`, `dryRun?`, `expectedRevision?`, `commitMessage?`, `allowProjectTestExecution?`, `testExecutionReason?`, `dependencyStrategy?`, `approvedUnknowns?` |
| `apply_safe_refactor_step` | **Write** (`dryRun: true` preview) | `workspacePath` (required), `operation` (`"moveSymbol" \| "renameSymbol"`, **TypeScript only**), `symbolId`, `targetFile?`, `preserveReExport?`, `newName?`, `dryRun?`, `expectedRevision?`, `commitMessage?`, `allowProjectTestExecution?`, `testExecutionReason?`, `dependencyStrategy?`, `approvedUnknowns?` |
| `get_evidence` | Read-only | `evidenceId?`, `offset?`, `limit?` (`1..100`) — reads cross-restart persisted sanitized evidence & limitations |
| `sandbox_maintenance` | Read-only / **Write** (`apply: true`) | `workspacePath` (required), `action` (`"status" \| "recover"`), `apply?` (default `false` dry-run), `tsconfigPath?` |
| `rollback_evidence` | **Write** (`apply: false` preview) | `workspacePath` (required), `evidenceId` (required), `apply?` (default `false` dry-run), `tsconfigPath?`, `authorName?`, `authorEmail?` — non-destructive `git revert --no-edit` |

---

## Mandatory Control Plane SOP (7-Step Closed Loop)

### Step 1: Inspect Workspace & Capability Matrix (`open_workspace`)
1. Call `open_workspace` to verify workspace health, discovered `projects[]` (`typescript` / `python`), `capabilities`, Git cleanliness, and `revision.value` (`expectedRevision`).
2. Check whether `gate_typecheck` or `gate_project_tests` is `requires_toolchain` (Python) and note whether `native_move_symbol`/`native_rename_symbol` are `unsupported` (use `apply_verified_patch` for Python).

### Step 2: Fetch Ordered Work Orders (`generate_refactor_plan`)
1. Call `generate_refactor_plan` to retrieve ordered `plan.workOrders`, `cycleBreakSteps`, `safeSteps`, and `blockedFiles`.
2. Execute `workOrders` strictly in ascending `priority`, respecting every `prerequisites` dependency (`wo-lock-*` before its refactor/cycle-break order).
3. If `requiresHumanApproval: true`, stop and present exact `blockingUnknownIds` (e.g., `eval`, `exec`, `importlib.import_module`, dynamic `import()`) to the human before modifying that file.

### Step 3: Inspect Surgical Slice Before Reading/Editing (`get_refactor_slice`)
1. Call `get_refactor_slice` for the target `file` (and optional `symbolId`).
2. Plan the exact micro-change from the returned structural map:
   - `advice.cohesiveClusters`: cohesive exports + private helpers to extract together;
   - `advice.sharedStateBottlenecks`: module-level mutable state (`mutable_module_state`) and shared private helpers;
   - `advice.cycleBreakHints`: minimal cut edge to break circular imports;
   - `externalConsumers`: exact import modes (`named`, `default`, `namespace`, `type_only`, `module_import`, `wildcard`) and referenced exports;
   - `projectConfigSummary` (plus TS `tsconfigSummary`): respect TS path aliases / `verbatimModuleSyntax` or Python `src/` vs flat layout;
   - `relatedTestFiles` & `unknowns`: confirm coverage and blind spots.

### Step 4: Lock Behavior First When Untested (`mode="lock_behavior"`)
1. If `relatedTestFiles.length === 0` or the work order specifies `recommendedMode: "lock_behavior"`, **do not refactor production code yet**.
2. Ask the user for explicit authorization before setting `allowProjectTestExecution: true` (runs `npm test` for TS or `pytest` / `python -m unittest` for Python with current OS user privileges).
3. Preview with `dryRun: true`, then commit characterization tests via `apply_verified_patch` (`mode: "lock_behavior"`, `intent: "add_characterization_tests"`):
   - Only test files (`*.test.ts`, `tests/`, `test_*.py`, `*_test.py`, `conftest.py`) may be touched (`LOCK_BEHAVIOR_NON_TEST_FILE_FORBIDDEN` enforces fail-closed);
   - `ProjectTestGate` must execute and pass against a real test runner (never degrades in `lock_behavior` mode).

### Step 5: Execute Small-Step Refactoring Under Four Hard Gates (`mode="refactor"`)
1. Choose the right write tool:
   - **TypeScript**: `apply_safe_refactor_step` for simple top-level `moveSymbol`/`renameSymbol`, or `apply_verified_patch` for multi-file reshaping;
   - **Python**: always use `apply_verified_patch` (`intent`: `extract_function`, `split_module`, `decouple_class`, `decouple_state`, `break_cycle`, `general_refactor`).
2. Always preview with `dryRun: true` + `expectedRevision` first; execute **one** atomic transaction at a time (`WORKSPACE_BUSY` rejects concurrent writes).
3. Every commit is verified inside an isolated temporary Git worktree by four hard gates before fast-forward merge:
   - **TypeCheckGate**: zero new TS or Pyright/Mypy diagnostics (if Pyright/Mypy are absent on PATH/`.venv`, default policy records honest `skipped (TOOL_NOT_AVAILABLE)` in `Evidence.limitations`; pass `requireFullToolchain: true` to fail closed);
   - **PublicApiGate**: zero removed exports or breaking signature changes (Python AST normalization ignores whitespace/newline/comment reformatting);
   - **ArchitectureFitnessGate**: anti-cheat gate blocking net-new escape hatches (`any`, `typing.Any`, `@ts-ignore`, `# type: ignore`, `# noqa`, `# pylint: disable`, `eslint-disable`, `as unknown as`, empty `catch`, bare `except: pass`), blocking cycle regressions (`intent="break_cycle"` requires strict cycle reduction), and enforcing complexity monotonicity;
   - **ProjectTestGate**: authorized project tests pass (in Python worktrees, worktree `sourceRoots` take priority ahead of read-only main-repo `.venv` `site-packages` via `PYTHONPATH` with `PYTHONDONTWRITEBYTECODE=1`).

### Step 6: Targeted Fix Loop on Gate Rejection (Strict Max 3 Rounds Stop-Loss)
1. When a transaction returns `rolled_back`, `blocked`, `failed`, or `requires_human_approval`:
   - Inspect `gateReport.actionableFeedback` (and `get_evidence` with `evidenceId`) for exact `file:line:column` and code-level remediation guidance.
   - Fix **only** the root cause — never silence checks with `# type: ignore`, `# noqa`, `Any`, `any`, `@ts-ignore`, `except: pass`, or deleted assertions.
2. **Hard 3-round stop-loss rule**:
   - After **at most 3 targeted retry rounds** on the same work order, if any gate still fails, **STOP immediately**, present all verbatim gate results, `actionableFeedback`, and `limitations` to the human, and request manual intervention.
3. **Forbidden shortcuts**:
   - Never bypass a failed gate by editing main workspace files directly outside `fasc`;
   - Never report `skipped`, `needs_approval`, or `inconclusive` as `passed`;
   - If outcome is `committed_with_cleanup_warning`, inform the user that **the commit landed on the main branch** and surface `manualRecovery` commands;
   - Never run `git push`, `npm install`, `pip install`, or destructive Git resets unless explicitly authorized.

### Step 7: Re-Inspect, Advance, or Roll Back Safely
1. After each committed step (read cache auto-invalidates on commit), re-call `generate_refactor_plan` or `get_refactor_slice` to confirm cycles/hotspots improved and advance to the next work order.
2. If a landed refactor needs to be undone later, preview and apply non-destructive `rollback_evidence` (`git revert --no-edit`), or use `sandbox_maintenance` (`status` / `recover`) after interrupted sessions.

---

## Honest Safety & Scope Boundaries

- **Characterization tests are not formal proofs**: Passing 4 gates provides multi-evidence confidence, not mathematical proof of 100% behavioral equivalence.
- **Not an OS security sandbox**: Git worktrees, write locks, and sanitized child processes (`shell: false`, env allowlist, process-tree kill) provide rollback safety, **not** OS-level confinement against malicious repository code or test scripts.
- **Python static boundaries**: Python L1 symbol references are AST/import-scoped (`partial`), and Public API snapshots are based on static AST signatures (no runtime dynamic assignment or type-alias reduction).
