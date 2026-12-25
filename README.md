# `fasc` — Fixing Any Shit Code

> **Transactional Git worktree & deterministic verification control plane for AI coding agents (TypeScript, Python, Go + read-only JS graph)**

[English](./README.md) · [简体中文](./README.zh-CN.md) · [Runnable Examples](./examples/README.md) · [Architecture](./ARCHITECTURE.md) · [Security & Limitations](./docs/security-and-limitations.md)

AI agents write code fast, but silently break public APIs, pass tests against stale servers, or corrupt multi-file refactors. `fasc` enforces isolated worktree transactions, semantic cross-language verification, and clean rollback via CLI & MCP.

![fasc catching a false-green refactor](docs/assets/fasc-demo.gif)

### 30-Second Zero-Risk Read-Only Check (Zero Target Execution)

```bash
npx fasc doctor --explain-gates .   # Inspect projects, capabilities & Tier 0 gate plan (0 spawns)
npx fasc assess .                   # Git churn/co-change, module topology & tech-debt report
```

### 3-Line MCP Setup (Preview Safely with `--dry-run`, Zero Writes)

```bash
npx fasc setup --client claude --dry-run   # Claude Desktop JSON
npx fasc setup --client cursor --dry-run   # Cursor JSON
npx fasc setup --client codex --dry-run    # Codex TOML (comment-preserving)
```

> **Status & package note:** Current package version is `0.1.0` (source-level preview). Until published on npm, run from a local build (`git clone ... && npm ci && npm run build`, then replace `npx fasc` with `node dist/composition/cliEntry.js`).

---

## Catch-in-the-Act Runnable Examples

Three self-contained demos run the real `fasc` CLI against isolated temporary Git repositories (never mutating your checkout or host state):

| Example | What `fasc` catches | Run command |
|---|---|---|
| [`examples/01-false-green-service/`](./examples/01-false-green-service/) | Stale `main` server returns `200 OK` while candidate returns `500` — loopback witness proxy catches both real `500` failures (`TEST_EXIT_NON_ZERO`) and smoke tests that ignore `BASE` and exit `0` against the stale server (`TEST_TARGET_UNVERIFIED`), rolling back `main`. | `node examples/01-false-green-service/demo.mjs` |
| [`examples/02-silent-api-break/`](./examples/02-silent-api-break/) | Narrowing an exported TS class property (`public` → `private`) and replacing `export *` with `export type *` both compile with **0 `tsc` errors** — semantic `ts.Type`-graph `PublicApiGate` catches `BREAKING_PUBLIC_API_CHANGE` and rolls back. | `node examples/02-silent-api-break/demo.mjs` |
| [`examples/03-god-file-safe-patch/`](./examples/03-god-file-safe-patch/) | On an exact 3,000-line TS file, surgical `edit_hunks` touching 2 distant lines counts exact Myers `changedLines = 4` and commits cleanly, while a full 3,000-line same-length `replace_full` rewrite is blocked (`BLAST_RADIUS_EXCEEDED`, 6,000 diff lines). | `node examples/03-god-file-safe-patch/demo.mjs` |

See [`examples/README.md`](./examples/README.md) for expected outputs and walkthroughs.

---

## Exact 12-Capability Cross-Language Matrix

100% synchronized with `TYPESCRIPT_CAPABILITY_MATRIX`, `PYTHON_CAPABILITY_MATRIX`, `GO_CAPABILITY_MATRIX`, and `JAVASCRIPT_CAPABILITY_MATRIX` in source code. Unsupported capabilities fail closed (`CAPABILITY_UNSUPPORTED`) rather than degrading silently.

| Capability (`CapabilityId`) | TypeScript | Python | Go | JavaScript (Read-Only) | Execution Tier & Notes |
|---|---|---|---|---|---|
| `dependency_graph` | `supported` (`file`) | `supported` (`file`) | `supported` (`package`) | `partial` (`file`) | `tier0_static` — Go models internal packages (0 false intra-package cycles); JS supports `.js`/`.mjs`/`.cjs` only (`.jsx` & dynamic specifiers unsupported) |
| `symbols_and_references` | `supported` | `partial` | `partial` | `unsupported` | `tier0_static` — Python & Go are AST/import/package-scoped without runtime execution |
| `refactor_slice` | `supported` | `supported` | `supported` | `unsupported` | `tier0_static` — file/declaration clusters, bottlenecks, consumers, related tests |
| `verified_patch` | `supported` | `supported` | `supported` | `unsupported` | `tier0_static` — bounded Myers diff, post-write AST syntax (+ Python indentation) & local reverse rollback |
| `native_move_symbol` | `supported` | `partial` | `partial` | `unsupported` | `tier0_static` — TS full (opt-in exclusive private closure & plain class); Py same-project / Go same-package standalone top-level functions (fallback: `verified_patch`) |
| `native_rename_symbol` | `supported` | `partial` | `partial` | `unsupported` | `tier0_static` — TS full; Py/Go conservative static bindings (dynamic/reflection/decorators/implicit interfaces/cgo fail closed) |
| `gate_typecheck` | `supported` (`builtin_session`) | `requires_toolchain` (`pyright`, `mypy`) | `requires_toolchain` (`go`) | `unsupported` (`none`) | TS `tier0_static` (opt-in local `tsc` via `--allow-local-toolchain --typecheck-engine local`); Py & Go `tier1_exec` |
| `gate_public_api` | `supported` | `supported` | `supported` | `unsupported` | `tier0_static` — v3.0 logical identity `(projectId, scopeId, qualifiedName)`, 5 scope modes; TS `ts.Type` canonicalization; Py/Go AST-normalized signatures (limitations disclosed) |
| `gate_architecture_fitness` | `supported` | `supported` | `supported` | `unsupported` | `tier0_static` — anti-cheat escape hatches, cycles, complexity & baseline-anchored `StructuralGoal` |
| `gate_project_tests` | `requires_toolchain` (`node`, `npm`) | `requires_toolchain` (`pytest`, `python`) | `requires_toolchain` (`go`) | `unsupported` | `tier1_exec` — blocked unless explicitly authorized (`--allow-exec` / `allowProjectTestExecution: true`); supports `managed-service` loopback witness proxy |
| `gate_external_checks` | `requires_toolchain` (`oxlint`, `biome`, `eslint`, `opengrep`, `depcruise`) | `requires_toolchain` (`ruff`, `opengrep`) | `requires_toolchain` (`golangci-lint`, `opengrep`) | `unsupported` | `tier1_exec` — net-new delta gate; executable configs require explicit `executable_config_execution` authorization (0 spawns otherwise) |
| `dead_code_analysis` | `requires_toolchain` (`knip`) | `unsupported` | `requires_toolchain` (`deadcode`) | `unsupported` | `tier1_exec` — opt-in (`--include-dead-code` / `includeDeadCode: true`); 0 subprocesses by default |

Other languages present in a repository are honestly reported as `inventory_only` in `discover` and fail closed on write operations.

---

## What `fasc` explicitly does NOT claim

- **Not an OS-level security sandbox:** Git worktrees, canonical `git-common-dir` cross-process write locks, and allowlisted child-process environments provide **working-tree rollback isolation**, not security confinement against malicious target code. Once you explicitly authorize Tier 1 execution (`--allow-exec`, `--allow-local-toolchain`, `--allow-managed-service`, `--allow-build`, etc.), child processes run with your current OS user's permissions. Run untrusted repositories inside an external container or VM.
- **Not a mathematical proof of zero runtime behavior change:** Passing `TypeCheckGate`, `PublicApiGate`, `ArchitectureFitnessGate`, `ExternalChecksGate`, and finite `ProjectTestGate` yields structured multi-evidence confidence — never a formal proof. Every gate reports one of 5 explicit states (`passed`, `failed`, `skipped`, `needs_approval`, `inconclusive`); `fasc` never upgrades `skipped`, `needs_approval`, or `inconclusive` to `passed`.
- **Never executes target tests, package installs, local compilers, or executable configs without explicit authorization:** Default read-only analysis (`discover`, `doctor`, `analyze`, `assess`, `plan`, `slice`) is strictly Tier 0 with zero target code execution. `fasc` never implicitly runs `npm test`, `pytest`, `unittest`, `go test`, `npm install`, `pip install`, lifecycle scripts, local `node_modules/typescript/bin/tsc`, or executable repo configs (`eslint.config.*`, `.eslintrc.*`, `.dependency-cruiser.{cjs,js,mjs}`, `knip.{ts,js,mjs,cjs}`), and never runs `git push` or `git reset --hard`.
- **No fabricated coverage or unmeasured benchmark superiority claims:** Narrow Public API scopes explicitly name `uncoveredExports` instead of fabricating percentages. In-repo regression, contract, and fault-injection suites verify control-plane mechanics, but `fasc` does **not** yet claim statistically proven net win rates over bare AI coding agents or large external open-source monorepo generalization (tracked in a separate benchmark repo; see below).
- **No hidden language promises:** JavaScript is strictly `readonly_graph` (zero write/patch/verification claims); Python and Go native `moveSymbol`/`renameSymbol` are conservative `partial` subsets that fail closed on dynamic semantics and direct callers to `verified_patch`.

---

## Architecture Invariants & Self-Verification Data

`fasc` enforces its own engineering rules mechanically on every build (`npm run check`):

- **Zero circular dependencies & strict layering (`npm run lint:arch`):** **520** production modules and **3,504** dependency edges cruised with **0 violations** and **0 cycles** via `dependency-cruiser` + `public.ts` `ExportAllDeclaration` ban.
- **7 language-agnostic business modules with 0 direct cross-module coupling:** `workspace`, `contracts`, `sarif`, `analysis`, `patching`, `sandbox`, and `verification` have zero direct imports between one another (`no-unregistered-cross-module-import`), isolated from concrete language packages (`languages/{typescript,python,go}`), external tool integrations (`integrations/opengrep`), and shared CLI/MCP input contracts (`adapters/contracts`). `ts-morph`/`typescript` imports are sealed inside `src/languages/typescript/` (`no-ts-morph-outside-ts-language`).
- **Hard code-cohesion ceilings (`npm run lint` — ESLint `error`):** max **350** effective lines/file, max **70** effective lines/function, max cyclomatic complexity **15**, zero `any`, zero `@ts-ignore`/`@ts-nocheck`, zero empty `catch`.
- **Enforced V8 coverage floors (`npm run test:coverage`):** global floor `75% lines / 75% statements / 62% branches / 82% functions` plus stricter per-directory anti-regression floors across **10 core directories** (up to `85% lines / 92% functions` on `src/modules/patching/**`). Latest full verified run (`npm run test:coverage`): **86.49% lines / 84.25% statements / 72.43% branches / 92.83% functions** across 140 test files (703 passed, 1 skipped when optional host linters are not installed).
- **Independent benchmark repository (placeholder):** Paired same-budget AI agent evaluations and external open-source repository generalization suites are tracked separately at [`realcarsonterry/fasc-benchmark` *(placeholder — repository link pending publication)*](https://github.com/realcarsonterry/fasc-benchmark). See [`docs/release-readiness-report.md`](./docs/release-readiness-report.md) for the current audited evidence ledger.

---

## Requirements & Local Setup

- **Node.js `>= 22.0.0`**
- **Git** (required for write worktree transactions & Git evolution analysis; read-only static analysis works without Git)
- **Optional L2 toolchains:** Python (`pyright`/`mypy`, `pytest`/`unittest`, `ruff`), Go (`go`, `golangci-lint`, `deadcode`), TypeScript external checkers (`oxlint`/`biome`/`eslint`/`depcruise`/`knip`), cross-language (`opengrep`)

```bash
git clone https://github.com/realcarsonterry/fasc.git
cd fasc
npm ci
npm run build
node dist/composition/cliEntry.js --help
```

### MCP Server Registration

`fasc` serves MCP over stdio via `fasc serve` (or `fasc-server`). `stdout` is 100% reserved for JSON-RPC frames; all logs go to `stderr`.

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

Use `fasc setup --client <claude|cursor|codex> --dry-run` to preview config edits (JSON for Claude/Cursor, comment-preserving TOML for Codex) with atomic backup and fail-closed conflict detection before removing `--dry-run`.

---

## CLI Commands & 16 MCP Tools

### CLI Commands

| Command | Mode | Description |
|---|---|---|
| `doctor <workspace> [--explain-gates] [--project <id>] [--public-api-mode <m>] [--json]` | Read-only (Tier 0) | Workspace health, discovered TS/Py/Go/JS units, stack inventory, revision fingerprint, and Tier 0 verification gate plan |
| `discover <workspace> [--json]` | Read-only (Tier 0) | Full-repo stack inventory (`full_control_plane` / `readonly_graph` / `inventory_only`), multi-project discovery & OpenAPI/Protobuf/SQL contract links |
| `assess <workspace> [--project <id>] [--since-days <n>] [--module-depth <n>] [--sarif <path...>] [--include-dead-code] [--json]` | Read-only (opt-in L2 dead code) | Evidence-driven architecture & tech-debt assessment with Git churn/co-change, module rollup, Tier 0 SARIF 2.1 fusion, and opt-in dead-code bloat |
| `analyze <workspace> [--project <id>] [--view facts\|files\|runtime\|packages] [--unknowns-limit <n>] [--only-blocking] [--json]` | Read-only (Tier 0) | Dependency graph, Tarjan SCC cycles, self-loops, hotspots, and static unknowns |
| `plan <workspace> [--project <id>] [--sarif <path...>] [--json]` | Read-only (Tier 0) | Evolution-calibrated bottom-up refactor plan with ordered `workOrders` |
| `slice <workspace> --file <path> [--project <id>] [--symbol <id>] [--max-consumers <n>] [--json]` | Read-only (Tier 0) | Surgical single-file refactor slice (clusters, closure candidates, bottlenecks, consumers, related tests) |
| `verify <workspace> [--project <id>] [--allow-exec] [--test-target <kind>] [--public-api-mode <m>] [--json]` | Read-only (opt-in Tier 1) | Multi-evidence verification gates (`project_tests`, local `tsc`, and managed services require explicit authorization) |
| `refactor patch <workspace> --patch-file <json> [--mode refactor\|lock_behavior] [--dry-run] [...]` | Write (TS/Py/Go) | Bounded multi-file verified patch in an isolated Git worktree with Myers line accounting & RFC 6901 JSON Pointer validation |
| `refactor move / rename / extract / composite <workspace> [...]` | Write (`--dry-run`) | Native AST `moveSymbol` / `renameSymbol` (TS full; Py/Go conservative `partial`), TS `extractFunction` (`--verify-complexity-drop`), and single-worktree `compositeChangeset` |
| `schema patch [--example] [--describe]` | Read-only | Shared CLI/MCP patch contract derived from the real Zod parser (JSON Schema, editable example, derived help) |
| `patch fingerprint <workspace> <file> [--json]` | Read-only | SHA-256 content fingerprint (UTF-8, CRLF→LF normalized) required as `expectedBeforeFingerprint` |
| `sandbox status / recover <workspace> [--apply] [--json]` | Read / Write | Inspect or recover crash-orphaned worktrees, `fasc/tx/*` branches, and dead-PID locks |
| `rollback <workspace> --evidence <id> [--apply] [--json]` | Write (default dry-run) | Non-destructive `git revert --no-edit` by persisted `evidenceId` |
| `setup --client <claude\|cursor\|codex> [--dry-run] [--config-path <path>] [--overwrite-existing] [--json]` | Config write | Safely register `fasc` in verified MCP client configs with backup & rollback on write failure |
| `serve` | MCP stdio | Start MCP stdio server (16 tools) |

### MCP Tools (16 Tools)

| Tool | Mode | Purpose |
|---|---|---|
| `discover_workspace` | Read-only | Multi-project discovery, stack inventory, and OpenAPI/Protobuf/SQL contract impact links |
| `assess_architecture` | Read-only (opt-in L2) | Git churn/co-change, module topology, tech-debt findings, SARIF 2.1 fusion, opt-in dead code |
| `open_workspace` | Read-only | Workspace health, capability matrices, revision fingerprint, and optional `explainGates: true` Tier 0 plan |
| `get_dependency_summary` | Read-only | Dependency graph (`view`: `facts`/`files`/`runtime`/`packages`), cycles, self-loops, hotspots |
| `list_symbols` | Read-only | Line-independent `SymbolId` (`Owner.method`) index |
| `find_references` | Read-only | Static symbol references |
| `list_unknowns` | Read-only | Static blind spots (`ResidualUnknown`) with category/directory rollups and `unknownsLimit`/`onlyBlocking` |
| `generate_refactor_plan` | Read-only | Evolution-calibrated bottom-up refactor plan & `workOrders` |
| `get_refactor_slice` | Read-only | Surgical single-file slice with closure candidates, bottlenecks, consumers & related tests |
| `apply_verified_patch` | Write (`dryRun?`) | Bounded multi-file patch (`refactor` / `lock_behavior`) across TS/Python/Go with full verification gates |
| `describe_patch_contract` | Read-only | Exact shared `oneOf` JSON Schema, example, help, and RFC 6901 JSON Pointer validation for candidate operations |
| `get_patch_fingerprint` | Read-only | SHA-256 content fingerprint for `expectedBeforeFingerprint` |
| `apply_safe_refactor_step` | Write (`dryRun?`) | Atomic `moveSymbol`, `renameSymbol`, `extractFunction`, and single-worktree `compositeChangeset` |
| `get_evidence` | Read-only | Inspect persisted redacted audit evidence records |
| `sandbox_maintenance` | Read / Write (`apply?`) | Inspect or recover orphaned worktrees, branches, and stale locks |
| `rollback_evidence` | Write (`apply?`) | Non-destructive `git revert --no-edit` rollback by `evidenceId` |

An agent workflow skill covering all 16 tools and the **8-Step Control Plane SOP** is shipped at [`.agents/skills/monolith-refactor/SKILL.md`](./.agents/skills/monolith-refactor/SKILL.md).

---

## Development & Verification

```bash
npm ci
npm run clean && npm run check && npm run test:coverage
```

## License

[MIT](./LICENSE)
