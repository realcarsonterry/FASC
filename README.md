<div align="center">
  <br />
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/fasc-logo-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/fasc-logo-light.png" />
    <img src="./docs/assets/fasc-logo-light.png" alt="FASC" width="300" />
  </picture>

  <br /><br />

  <p>
    <a href="https://github.com/realcarsonterry/fasc/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/realcarsonterry/fasc/ci.yml?branch=main&logo=githubactions&logoColor=white&label=CI" alt="CI" /></a>
    <img src="https://img.shields.io/badge/node-%E2%89%A522.0-brightgreen?logo=nodedotjs&logoColor=white" alt="Node.js >=22" />
    <img src="https://img.shields.io/badge/MCP-16%20tools-blue" alt="MCP 16 Tools" />
    <img src="https://img.shields.io/badge/languages-TS%20%7C%20Python%20%7C%20Go%20%7C%20JS%20(RO)-informational" alt="Languages" />
    <img src="https://img.shields.io/badge/circular%20deps-0%20%2F%20520%20modules-brightgreen" alt="0 Circular Deps" />
    <img src="https://img.shields.io/badge/coverage-86.5%25-brightgreen" alt="V8 Coverage 86.5%" />
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-yellow" alt="MIT License" /></a>
  </p>

  <p>
    <strong>Transactional Git worktree &amp; deterministic verification control plane for AI coding agents</strong><br />
    <sub>Stop AI refactors from silently breaking public APIs, passing tests against stale servers, or corrupting multi-file changes.</sub>
  </p>

  <p>
    <a href="./README.md">English</a> ·
    <a href="./README.zh-CN.md">简体中文</a> ·
    <a href="#-live-demo--catch-in-the-act-examples">Live Demo</a> ·
    <a href="#-how-it-works">Architecture</a> ·
    <a href="#-exact-12-capability-cross-language-matrix">Capabilities</a> ·
    <a href="./docs/security-and-limitations.md">Security &amp; Limits</a>
  </p>
</div>

---

## 🎯 Why `fasc`?

AI coding agents write code fast, but they routinely fail in silent, expensive ways. `fasc` wraps every write operation in an **isolated Git worktree transaction** guarded by **deterministic cross-language verification gates** — exposed identically via **CLI** and **16 MCP tools**.

| Real-World Failure Mode | ❌ Without `fasc` (Bare AI Agent) | ✅ With `fasc` Control Plane |
|---|---|---|
| **Stale-Server False Green** | Smoke test ignores candidate port, hits old `200 OK` server, exits `0` → broken code committed. | Loopback witness proxy (`127.0.0.1`) verifies real requests hit the candidate instance; `0` hits → `TEST_TARGET_UNVERIFIED` + **0-byte rollback**. |
| **Silent Public API Break** | Narrowing `public` → `private` or `export *` → `export type *` compiles with **0 `tsc` errors** → breaks downstream consumers. | Semantic `ts.Type`-graph `PublicApiGate` v3.0 catches `BREAKING_PUBLIC_API_CHANGE` and rolls back automatically. |
| **Half-Broken Multi-File Edit** | Agent fails on step 3 of 5, leaving dirty uncommitted files and broken imports in your working tree. | Single locked Git worktree (`compositeChangeset`), per-step AST syntax checks, 1 atomic commit only if all required gates pass. |
| **Fake Complexity Reduction** | Agent moves a 400-line function to another file or adds `// @ts-ignore` / `as any` to silence checks. | `ArchitectureFitnessGate` blocks net-new escape hatches, new cycles, and pure-relocation `StructuralGoal` fakes (`STRUCTURAL_GOAL_UNMET`). |
| **Unauthorized Target Execution** | Tool silently runs `npm test`, `npm install`, or target `.js` linter configs during inspection. | Strict **Tier 0** zero-execution analysis by default; every Tier 1 execution scope requires explicit opt-in authorization (**0 spawns** otherwise). |

---

## 🎬 Live Demo & Catch-in-the-Act Examples

<div align="center">
  <img src="./docs/assets/fasc-demo.gif" alt="fasc live terminal demo catching false-green service tests and silent Public API breaks" width="100%" />
  <br />
  <sub><em>100% verbatim, unedited output recorded live from <code>node examples/01-false-green-service/demo.mjs</code> and <code>node examples/02-silent-api-break/demo.mjs</code>.</em></sub>
</div>

<br />

Run all three self-contained demos locally — each runs the real `fasc` CLI inside an isolated OS temporary Git repo (never touching your working tree or host state):

| Demo | What `fasc` Catches | Copy & Run |
|---|---|---|
| 🧪 **[`01-false-green-service`](./examples/01-false-green-service/)** | Stale `main` server returns `200 OK` while candidate returns `500` — catches both real `500` (`TEST_EXIT_NON_ZERO`) and smoke tests ignoring `BASE` (`TEST_TARGET_UNVERIFIED`), rolling back `main`. | `node examples/01-false-green-service/demo.mjs` |
| 🛡️ **[`02-silent-api-break`](./examples/02-silent-api-break/)** | Narrowing `public apiToken` → `private` and `export *` → `export type *` pass `tsc` with **0 errors** — semantic `PublicApiGate` catches `BREAKING_PUBLIC_API_CHANGE` and rolls back. | `node examples/02-silent-api-break/demo.mjs` |
| 🔪 **[`03-god-file-safe-patch`](./examples/03-god-file-safe-patch/)** | On a 3,000-line TS file, surgical `edit_hunks` touching 2 distant lines counts exact Myers `changedLines = 4` and commits cleanly; full same-length `replace_full` (6,000 diff lines) is blocked (`BLAST_RADIUS_EXCEEDED`). | `node examples/03-god-file-safe-patch/demo.mjs` |

> 📖 Full expected outputs & walkthroughs: [`examples/README.md`](./examples/README.md)

---

## ⚡ 30-Second Quickstart & MCP Setup

> **Preview notice:** Current package version is `0.1.0` (source-level preview). Until published to npm, clone and build locally (`git clone https://github.com/realcarsonterry/fasc.git && cd fasc && npm ci && npm run build`) and replace `npx fasc` with `node dist/composition/cliEntry.js`.

### 1. Zero-Risk Read-Only Inspection (Tier 0 — 0 Target Execution)

```bash
npx fasc doctor --explain-gates .   # Discover TS/Py/Go/JS units, capabilities & Tier 0 gate plan
npx fasc assess .                   # Git churn/co-change, module topology & tech-debt report
npx fasc slice . --file src/app.ts  # Surgical clusters, private closure candidates & consumers
```

### 2. 3-Line MCP Client Setup (`--dry-run` Preview — Zero Writes)

```bash
npx fasc setup --client claude --dry-run   # Claude Desktop JSON
npx fasc setup --client cursor --dry-run   # Cursor JSON
npx fasc setup --client codex --dry-run    # Codex TOML (comment-preserving, round-trip verified)
```

<details>
<summary>📋 Manual MCP Server JSON / TOML Snippet (<code>fasc serve</code> · 16 Tools)</summary>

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

`stdout` is 100% reserved for JSON-RPC 2.0 frames; all logs go to `stderr`. An agent workflow skill covering all 16 tools and the **8-Step Control Plane SOP** is shipped at [`.agents/skills/monolith-refactor/SKILL.md`](./.agents/skills/monolith-refactor/SKILL.md).

</details>

---

## 🏗️ How It Works

<div align="center">
  <img src="./docs/assets/fasc-architecture.svg" alt="fasc transactional control-plane architecture flow" width="100%" />
</div>

- **7 language-agnostic core modules with 0 direct cross-module coupling:** `workspace`, `contracts`, `sarif`, `analysis`, `patching`, `sandbox`, and `verification` (`no-unregistered-cross-module-import`).
- **Compiler dependency sealing:** `ts-morph`/`typescript` are strictly sealed inside `src/languages/typescript/`; Python & Go parse via pure JS/WASM `web-tree-sitter`.
- **Self-verifying codebase (`npm run check && npm run test:coverage`):**
  - 🔗 **520** production modules · **3,504** dependency edges · **0** circular dependencies · **0** architecture violations (`dependency-cruiser`)
  - 📏 **ESLint hard ceilings:** ≤ **350** effective lines/file · ≤ **70** lines/function · cyclomatic complexity ≤ **15** · zero `any` / `@ts-ignore` / empty `catch`
  - 🧪 **V8 Coverage (140 test files, 703 passed, 1 skipped when optional host linters absent):** **86.49% lines** · **84.25% statements** · **72.43% branches** · **92.83% functions** across 10 per-directory floors

---

## 🧩 Exact 12-Capability Cross-Language Matrix

100% synchronized with `TYPESCRIPT_CAPABILITY_MATRIX`, `PYTHON_CAPABILITY_MATRIX`, `GO_CAPABILITY_MATRIX`, and `JAVASCRIPT_CAPABILITY_MATRIX`. Unsupported capabilities always fail closed (`CAPABILITY_UNSUPPORTED`).

> Legend: 🟢 `supported` · 🟡 `partial` · 🔧 `requires_toolchain` (Tier 1) · ⛔ `unsupported`

| Capability (`CapabilityId`) | TypeScript | Python | Go | JavaScript (RO) | Tier & Notes |
|---|---|---|---|---|---|
| `dependency_graph` | 🟢 `file` | 🟢 `file` | 🟢 `package` | 🟡 `file` | `tier0_static` — Go models internal packages (0 intra-package false cycles); JS supports `.js`/`.mjs`/`.cjs` only |
| `symbols_and_references` | 🟢 `supported` | 🟡 `partial` | 🟡 `partial` | ⛔ `unsupported` | `tier0_static` — Python & Go are AST/import/package-scoped without runtime execution |
| `refactor_slice` | 🟢 `supported` | 🟢 `supported` | 🟢 `supported` | ⛔ `unsupported` | `tier0_static` — clusters, closure candidates, bottlenecks, consumers & related tests |
| `verified_patch` | 🟢 `supported` | 🟢 `supported` | 🟢 `supported` | ⛔ `unsupported` | `tier0_static` — bounded Myers diff, post-write AST (+ Python indent) check & reverse rollback |
| `native_move_symbol` | 🟢 `supported` | 🟡 `partial` | 🟡 `partial` | ⛔ `unsupported` | `tier0_static` — TS full (opt-in exclusive private closure & plain class); Py/Go standalone top-level fns |
| `native_rename_symbol` | 🟢 `supported` | 🟡 `partial` | 🟡 `partial` | ⛔ `unsupported` | `tier0_static` — TS full; Py/Go conservative static bindings (dynamic/reflection/decorators/cgo fail closed) |
| `gate_typecheck` | 🟢 `builtin` | 🔧 `pyright`/`mypy` | 🔧 `go` | ⛔ `none` | TS `tier0_static` (opt-in local `tsc` via `--allow-local-toolchain`); Py/Go `tier1_exec` |
| `gate_public_api` | 🟢 `supported` | 🟢 `supported` | 🟢 `supported` | ⛔ `unsupported` | `tier0_static` — v3.0 logical identity `(projectId, scopeId, qualifiedName)`, 5 scope modes |
| `gate_architecture_fitness` | 🟢 `supported` | 🟢 `supported` | 🟢 `supported` | ⛔ `unsupported` | `tier0_static` — anti-cheat escape hatches, cycles, complexity & baseline-anchored `StructuralGoal` |
| `gate_project_tests` | 🔧 `node`/`npm` | 🔧 `pytest`/`py` | 🔧 `go` | ⛔ `unsupported` | `tier1_exec` — blocked unless `--allow-exec`; supports `managed-service` loopback witness proxy |
| `gate_external_checks` | 🔧 `oxlint`/`biome`/`eslint`/`opengrep`/`depcruise` | 🔧 `ruff`/`opengrep` | 🔧 `golangci-lint`/`opengrep` | ⛔ `unsupported` | `tier1_exec` — net-new delta gate; executable configs need `executable_config_execution` (0 spawns otherwise) |
| `dead_code_analysis` | 🔧 `knip` | ⛔ `unsupported` | 🔧 `deadcode` | ⛔ `unsupported` | `tier1_exec` — opt-in (`--include-dead-code`); 0 subprocesses by default |

Other languages are reported honestly as `inventory_only` in `discover` and fail closed on write operations.

---

## 🚫 Honest Boundaries — What `fasc` Explicitly Does NOT Claim

- **Not an OS-level security sandbox:** Git worktrees, canonical `git-common-dir` cross-process locks, and allowlisted child environments provide **working-tree rollback isolation**, not OS confinement against malicious target code. Once you explicitly authorize Tier 1 execution, child processes run with your OS user permissions — run untrusted repos in a container or VM.
- **Not a mathematical proof of zero runtime behavior change:** Passing all 5 gates gives structured multi-evidence confidence, never a formal proof. Every gate outputs one of 5 explicit states (`passed`, `failed`, `skipped`, `needs_approval`, `inconclusive`); `fasc` never upgrades `skipped`/`needs_approval`/`inconclusive` to `passed`.
- **Zero implicit target execution or destructive Git operations:** Default read-only analysis runs 0 target scripts, compilers, installs, or executable configs (`eslint.config.*`, `.eslintrc.*`, `.dependency-cruiser.{cjs,js,mjs}`, `knip.*`). Never runs `git push` or `git reset --hard`.
- **No unmeasured benchmark superiority claims:** In-repo regression, contract, and fault-injection suites verify control-plane mechanics, while paired same-budget LLM agent evaluations and external open-source monorepo generalization are tracked separately at [`realcarsonterry/fasc-benchmark` *(placeholder — pending publication)*](https://github.com/realcarsonterry/fasc-benchmark). See [`docs/release-readiness-report.md`](./docs/release-readiness-report.md) for the full audited evidence ledger.

---

## 📚 CLI & 16 MCP Tools Reference

<details>
<summary>💻 <strong>15 CLI Commands</strong> (click to expand)</summary>

| Command | Mode | Description |
|---|---|---|
| `doctor <workspace> [--explain-gates] [--project <id>] [--public-api-mode <m>] [--json]` | Read-only (Tier 0) | Workspace health, discovered TS/Py/Go/JS units, stack inventory, revision fingerprint, and Tier 0 gate plan |
| `discover <workspace> [--json]` | Read-only (Tier 0) | Full-repo stack inventory (`full_control_plane` / `readonly_graph` / `inventory_only`), multi-project discovery & OpenAPI/Protobuf/SQL contract links |
| `assess <workspace> [--project <id>] [--since-days <n>] [--module-depth <n>] [--sarif <path...>] [--include-dead-code] [--json]` | Read-only (opt-in L2) | Evidence-driven architecture & tech-debt assessment with Git churn/co-change, module rollup, Tier 0 SARIF 2.1 fusion, and opt-in dead-code bloat |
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

</details>

<details>
<summary>🔌 <strong>16 MCP Tools</strong> (click to expand)</summary>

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

</details>

---

## 🛠️ Requirements & Development

- **Node.js `>= 22.0.0`** · **Git** (required for write worktrees & Git evolution; pure static analysis works without Git)
- **Optional L2 toolchains:** Python (`pyright`/`mypy`, `pytest`/`unittest`, `ruff`), Go (`go`, `golangci-lint`, `deadcode`), TypeScript external checkers (`oxlint`/`biome`/`eslint`/`depcruise`/`knip`), cross-language (`opengrep`)

```bash
git clone https://github.com/realcarsonterry/fasc.git
cd fasc
npm ci
npm run clean && npm run check && npm run test:coverage
```

## 📄 License

[MIT](./LICENSE)
