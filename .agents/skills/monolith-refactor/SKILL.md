---
name: monolith-refactor
description: Safe, incremental TypeScript monolith analysis and rollback-safe micro-refactoring workflow using refact-mcp MCP tools. Use when untangling TypeScript modules, inspecting dependency cycles/hotspots/unknowns, or applying atomic moveSymbol/renameSymbol steps with multi-evidence verification.
---

# Monolith Refactor Skill (`refact-mcp`)

This skill defines the mandatory, conservative workflow for using `refact-mcp` against TypeScript repositories.

## Available MCP Tools (Exact Schema Reference)

All 8 tools registered by `refact-mcp serve` / `refact-mcp-server`:

| Tool | Mode | Parameters |
|---|---|---|
| `open_workspace` | Read-only | `workspacePath` (required), `tsconfigPath?` |
| `get_dependency_summary` | Read-only | `workspacePath` (required), `tsconfigPath?`, `topHotspotsLimit?` (`1..100`), `includeEdges?` (`boolean`) |
| `list_symbols` | Read-only | `workspacePath` (required), `tsconfigPath?`, `file?`, `kind?` (`function\|class\|interface\|type\|variable`), `exportedOnly?` (`boolean`), `offset?`, `limit?` (`1..500`) |
| `find_references` | Read-only | `workspacePath` (required), `symbolId` (required), `tsconfigPath?`, `includeDeclaration?` (`boolean`) |
| `list_unknowns` | Read-only | `workspacePath` (required), `tsconfigPath?`, `severity?` (`blocking\|warning\|info`), `file?`, `offset?`, `limit?` (`1..500`) |
| `generate_refactor_plan` | Read-only | `workspacePath` (required), `tsconfigPath?` |
| `apply_safe_refactor_step` | **Write** (supports `dryRun: true`) | `workspacePath` (required), `tsconfigPath?`, `operation` (`"moveSymbol" \| "renameSymbol"`, required), `symbolId` (required), `targetFile?` (required for `moveSymbol`), `preserveReExport?` (`moveSymbol` only, default `true`), `newName?` (required for `renameSymbol`), `dryRun?` (`boolean`), `expectedRevision?`, `commitMessage?`, `allowProjectTestExecution?` (`boolean`), `testExecutionReason?`, `approvedUnknowns?` (`[{ unknownId, sourceFingerprint, scope, approvedBy, reason, approvedAt? }]`) |
| `get_evidence` | Read-only | `evidenceId?`, `offset?`, `limit?` (`1..100`) |

---

## Mandatory Step-by-Step Workflow

### Step 1: Read-Only Discovery (Always First)
1. Call `open_workspace` to verify workspace health, `tsconfigPath`, Git cleanliness, and capture the current revision fingerprint (`revision.fingerprint` / `revision.commitSha`).
2. Call `get_dependency_summary` and `list_unknowns` to inspect dependency cycles (Tarjan SCC), top hotspot files, and static blind spots (`dynamic_import`, `eval_call`, `new_function`, `unresolved_import`, `explicit_any`).
3. Call `generate_refactor_plan` to get the bottom-up candidate sequence that isolates cycles and `blocking` unknowns.

### Step 2: Select the Smallest Safe Candidate
1. Pick **one** low-risk step from the plan (preferring leaf or low-coupling modules outside cycles).
2. Call `list_symbols` on the source file to confirm the exact line-independent `symbolId` (`sym:v1|<path>|<kind>|<name>[|<disambiguator>]`).
3. Call `find_references` for that `symbolId` to confirm consumers and verify:
   - No unapproved `blocking` unknowns (`dynamic_import`, `eval_call`, `new_function`) affect the source or consumer files;
   - For `moveSymbol`, the symbol does not depend on unexported private helpers or module-level mutable state, and is a supported top-level `function`, `interface`, `type`, or pure single-identifier `const`.
   - For `renameSymbol`, the symbol is a supported top-level `function`, `class`, `interface`, `type`, or single-identifier variable, and renaming does not break public API exports unintentionally.

### Step 3: Dry-Run Preview Before Any Write
1. Always call `apply_safe_refactor_step` with `dryRun: true` and `expectedRevision` first.
2. Review the returned plan summary, affected files, and any blocking unknowns or fail-closed rejection codes.
3. Never invent `approvedUnknowns` without explicit human review of the exact `unknownId`, `sourceFingerprint`, and `scope`.

### Step 4: Execute Exactly 1 Atomic Step
1. Ask the user for explicit authorization before setting `allowProjectTestExecution: true` (executing the target repository's `package.json` `test` script runs target project code with current user privileges).
2. Execute **one** atomic `apply_safe_refactor_step` call with `dryRun: false` and `expectedRevision`.
3. Wait for the transaction to finish before planning the next step; never issue concurrent write calls to the same workspace (rejected with `WORKSPACE_BUSY`).

### Step 5: Honest Reporting & Failure Handling
1. Report every gate status and outcome **verbatim**:
   - Never present `skipped`, `needs_approval`, or `inconclusive` as `passed`.
   - If the outcome is `committed_with_cleanup_warning`, inform the user clearly that **the commit landed on the main branch** (do NOT claim it rolled back) and provide the returned `manualRecovery` cleanup commands.
2. If a step is `blocked`, `rolled_back`, `failed`, or `requires_human_approval`:
   - Call `get_evidence` with the returned `evidenceId` to inspect the sanitized gate diagnostics and failure reason.
   - **Never** bypass a failed or unapproved gate by manually editing files in the main workspace to force the change through.
   - **Never** run `git push`, `npm install`, or destructive Git cleanup commands on the user's repository.

---

## Honest Safety & Scope Boundaries

- **Not an OS sandbox**: Git worktrees + process-tree termination + environment sanitization provide workspace/branch isolation and rollback safety, **not** OS-level security confinement against malicious target code or tests.
- **No mathematical proof of zero behavior change**: Passing TypeScript typechecking, Public API snapshot diffing, and finite project tests provides conservative multi-evidence confidence—not a mathematical proof that runtime behavior is 100% unchanged.
- **TypeScript-only & fail-closed**: Unsupported syntax (e.g., overloaded functions, declaration merging, decorators, dynamic reflection, private dependencies) is intentionally rejected rather than best-effort rewritten.
- **Client setup paths are verified-only**: `refact-mcp setup` only writes verified client formats (`claude`, `cursor`) or an explicit `--config-path`, refuses JSONC files with comments/trailing commas, and never silently overwrites differing existing `refact-mcp` entries without `--overwrite-existing`.
