---
name: monolith-refactor
description: Safe, incremental TypeScript monolith analysis and rollback-safe micro-refactoring workflow using refact-mcp MCP tools. Use when untangling TypeScript modules, inspecting dependency cycles/hotspots/unknowns, extracting surgical refactor slices, locking behavior with characterization tests, or applying verified patches and atomic moveSymbol/renameSymbol steps under four-gate verification.
---

# Monolith Refactor Skill (`refact-mcp`)

This skill defines the mandatory **Control Plane SOP** for using `refact-mcp` against real-world TypeScript monoliths.

## Available MCP Tools (Exact Schema Reference — 12 Tools)

All 12 tools registered by `refact-mcp serve` / `refact-mcp-server`:

| Tool | Mode | Key Parameters |
|---|---|---|
| `open_workspace` | Read-only | `workspacePath` (required), `tsconfigPath?` |
| `get_dependency_summary` | Read-only | `workspacePath` (required), `tsconfigPath?`, `topHotspotsLimit?` (`1..100`), `includeEdges?` (`boolean`) |
| `list_symbols` | Read-only | `workspacePath` (required), `tsconfigPath?`, `file?`, `kind?` (`function\|class\|interface\|type\|variable`), `exportedOnly?`, `offset?`, `limit?` (`1..500`) |
| `find_references` | Read-only | `workspacePath` (required), `symbolId` (required), `tsconfigPath?`, `includeDeclaration?` |
| `list_unknowns` | Read-only | `workspacePath` (required), `tsconfigPath?`, `severity?` (`blocking\|warning\|info`), `file?`, `offset?`, `limit?` (`1..500`) |
| `generate_refactor_plan` | Read-only | `workspacePath` (required), `tsconfigPath?` — returns bottom-up steps + ordered executable `workOrders` (auto-prepending `lock_behavior` orders for untested hotspots/cycles) |
| `get_refactor_slice` | Read-only | `workspacePath` (required), `file` (required, workspace-relative POSIX path), `symbolId?`, `maxConsumers?` (`1..200`, default `50`), `tsconfigPath?` |
| `apply_verified_patch` | **Write** (`dryRun: true` preview) | `workspacePath` (required), `mode?` (`"refactor" \| "lock_behavior"`), `intent?` (`extract_function\|split_module\|decouple_class\|decouple_state\|break_cycle\|add_characterization_tests\|general_refactor`), `operations` (`[{ kind: create\|replace_full\|edit_hunks\|delete, path, content?, expectedBeforeFingerprint?, hunks? }]`), `policy?`, `dryRun?`, `expectedRevision?`, `commitMessage?`, `allowProjectTestExecution?`, `testExecutionReason?`, `dependencyStrategy?`, `approvedUnknowns?` |
| `apply_safe_refactor_step` | **Write** (`dryRun: true` preview) | `workspacePath` (required), `operation` (`"moveSymbol" \| "renameSymbol"`), `symbolId`, `targetFile?`, `preserveReExport?`, `newName?`, `dryRun?`, `expectedRevision?`, `commitMessage?`, `allowProjectTestExecution?`, `testExecutionReason?`, `dependencyStrategy?`, `approvedUnknowns?` |
| `get_evidence` | Read-only | `evidenceId?`, `offset?`, `limit?` (`1..100`) — reads cross-restart persisted sanitized evidence |
| `sandbox_maintenance` | Read-only / **Write** (`apply: true`) | `workspacePath` (required), `action` (`"status" \| "recover"`), `apply?` (default `false` dry-run), `tsconfigPath?` |
| `rollback_evidence` | **Write** (`apply: false` preview) | `workspacePath` (required), `evidenceId` (required), `apply?` (default `false` dry-run), `tsconfigPath?`, `authorName?`, `authorEmail?` — non-destructive `git revert --no-edit` |

---

## Mandatory Control Plane SOP (6-Step Closed Loop)

### Step 1: Fetch Ordered Work Orders (`generate_refactor_plan`)
1. Call `open_workspace` to verify workspace health, `tsconfigPath`, Git cleanliness, and capture `revision.value` (`expectedRevision`).
2. Call `generate_refactor_plan` to retrieve ordered `plan.workOrders` alongside `cycleBreakSteps`, `safeSteps`, and `blockedFiles`.
3. Follow `workOrders` in ascending `priority`:
   - Respect every `prerequisites` entry (e.g., execute `wo-lock-*` before its dependent refactor/cycle-break work order).
   - If `requiresHumanApproval: true`, stop and present exact `blockingUnknownIds` to the human before modifying that file.

### Step 2: Inspect Surgical Slice Before Reading/Editing (`get_refactor_slice`)
1. Call `get_refactor_slice` for the work order's target `file` (optionally scoped by `symbolId`).
2. Use the returned high-signal map to plan your exact change:
   - `advice.cohesiveClusters`: cohesive exports + exclusive private helpers to extract together;
   - `advice.sharedStateBottlenecks`: module-level mutable state (`mutable_module_state`) and shared private helpers (`shared_private_helper`) that must be parameterized/injected before splitting;
   - `advice.cycleBreakHints`: minimal cut edge (preferring `type-only` contract extraction) to eliminate static cycles;
   - `externalConsumers`: exact import modes (`named`, `default`, `namespace`, `type_only`, `export_star`) and referenced exports;
   - `tsconfigSummary`: follow the repo's exact `baseUrl`, `paths` aliases (e.g. `@/*`), `moduleResolution`, and `verbatimModuleSyntax` / import extension conventions;
   - `relatedTestFiles` & `unknowns`: verify test coverage and static blind spots.

### Step 3: Lock Behavior First When Untested (`mode="lock_behavior"`)
1. If the target hotspot or cycle has `relatedTestFiles.length === 0` (or the work order specifies `recommendedMode: "lock_behavior"`), **do not refactor production code yet**.
2. Ask the user for explicit authorization before setting `allowProjectTestExecution: true` (executing `package.json#scripts.test` runs target project code with current user privileges).
3. Preview with `dryRun: true`, then commit characterization tests via `apply_verified_patch`:
   - `mode: "lock_behavior"`, `intent: "add_characterization_tests"`;
   - Only test files may be created/edited (`LOCK_BEHAVIOR_NON_TEST_FILE_FORBIDDEN` enforces this fail-closed);
   - All 4 gates (`TypeCheckGate`, `PublicApiGate`, `ArchitectureFitnessGate`, `ProjectTestGate`) must pass against a real executable `package.json#scripts.test`.

### Step 4: Execute Small-Step Refactoring Under Four Hard Gates (`mode="refactor"`)
1. Use `apply_safe_refactor_step` for simple top-level `moveSymbol`/`renameSymbol`, or `apply_verified_patch` (`mode: "refactor"`, matching `intent` such as `split_module`, `extract_function`, `decouple_class`, `decouple_state`, `break_cycle`) for real monolith reshaping.
2. Always run `dryRun: true` with `expectedRevision` first to verify blast radius, file fingerprints, and approvals.
3. Execute **one** atomic transaction at a time (concurrent writes to the same workspace fail fast with `WORKSPACE_BUSY`).
4. Every patch must pass all 4 hard gates in an isolated temporary Git worktree before fast-forward commit:
   - **TypeCheckGate**: zero new TypeScript diagnostics;
   - **PublicApiGate**: zero breaking public export removals or signature regressions;
   - **ArchitectureFitnessGate**: anti-cheat check blocking net-new escape hatches (`any`, `@ts-ignore`, `@ts-nocheck`, `@ts-expect-error`, `eslint-disable`, `as unknown as`, empty `catch`), blocking cycle regressions (`intent="break_cycle"` requires strict cycle reduction), and enforcing complexity monotonicity;
   - **ProjectTestGate**: target project tests pass when authorized.

### Step 5: Targeted Fix Loop on Gate Rejection (Strict Max 3 Rounds)
1. If a transaction returns `rolled_back`, `blocked`, `failed`, or `requires_human_approval`:
   - Inspect `gateReport.actionableFeedback` (and call `get_evidence` with `evidenceId` if needed) for exact file/line/code remediation instructions.
   - Fix **only** the reported root cause (never silence errors with `any`, `@ts-ignore`, `eslint-disable`, or deleting assertions).
2. **Hard retry cap — maximum 3 rounds per work order**:
   - If the work order still fails after 3 targeted fix attempts, **STOP immediately**, report all verbatim gate results and `actionableFeedback` to the user, and hand off for human intervention.
3. **Forbidden shortcuts**:
   - Never bypass a failed gate by manually editing main workspace files;
   - Never report `skipped`, `needs_approval`, or `inconclusive` as `passed`;
   - If outcome is `committed_with_cleanup_warning`, explicitly tell the user **the commit landed on the main branch** and provide the returned `manualRecovery` commands;
   - Never run `git push`, `npm install`, or destructive Git commands unless explicitly instructed by the user.

### Step 6: Re-Inspect Work Orders & Advance
1. After each committed step (read cache auto-invalidates on commit), re-call `generate_refactor_plan` or `get_refactor_slice` to confirm metrics/cycles improved and advance to the next work order.

---

## Honest Safety & Scope Boundaries

- **Characterization test limitations**: Characterization tests lock externally observed inputs/outputs for the cases exercised; they **do not** mathematically prove 100% behavioral equivalence and cannot detect regressions in untested branches, timing, I/O side effects, or undocumented callers.
- **Not an OS sandbox**: Git worktrees + process-tree termination + environment sanitization provide workspace isolation and atomic rollback, **not** OS-level security confinement against malicious target code or test scripts.
- **TypeScript-only & fail-closed**: Unsupported syntax, missing fingerprints, stale revisions, dirty submodules, and unapproved `blocking` unknowns are intentionally rejected rather than best-effort rewritten.
