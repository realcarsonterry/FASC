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
    <strong>面向 AI 编程 Agent 的事务型 Git Worktree 与确定性验证控制平面</strong><br />
    <sub>拦住悄悄破坏公共 API、对着旧服务跑出“假绿”测试、或改到一半把仓库弄乱的 AI 重构。</sub>
  </p>

  <p>
    <a href="./README.md">English</a> ·
    <a href="./README.zh-CN.md">简体中文</a> ·
    <a href="#-实跑-demo-与抓现行示例">实跑 Demo</a> ·
    <a href="#️-工作原理与架构铁律">架构原理</a> ·
    <a href="#-精确-12-项跨语言能力矩阵">能力矩阵</a> ·
    <a href="./docs/security-and-limitations.md">安全边界与局限</a>
  </p>
</div>

---

## 🎯 为什么需要 `fasc`？

AI 编程 Agent 写代码非常快，但常常在最隐蔽的地方悄悄翻车。`fasc` 通过 **CLI** 与 **16 个 MCP 工具**，把每一次写入都关进**隔离的 Git Worktree 事务**里，经由 **5 道跨语言确定性门禁**验证通过才原子提交，否则**零字节回滚**。

| 真实翻车场景 | ❌ 没有 `fasc`（裸 AI Agent） | ✅ 接入 `fasc` 控制平面 |
|---|---|---|
| **旧服务“假绿”测试** | 冒烟测试忽略候选端口、直接打到未重启的旧 `200 OK` 服务并退出 `0` → 坏代码直接提交。 | `127.0.0.1` 回环见证代理核验测试流量是否真实命中候选实例；0 命中即判 `TEST_TARGET_UNVERIFIED` 并**零字节回滚**。 |
| **隐蔽破坏公共 API** | 把 `public` 收窄成 `private` 或把 `export *` 改成 `export type *`，包内 `tsc` 报 **0 错** → 下游调用方崩溃。 | 基于 `ts.Type` 语义图的 `PublicApiGate` v3.0 精准拦截 `BREAKING_PUBLIC_API_CHANGE` 并自动回滚。 |
| **多文件重构改一半崩了** | 5 步改到第 3 步失败，留下满地半截脏文件和断掉的 import。 | 单一受锁 Worktree 执行 `compositeChangeset`，每步复核 AST 语法，全部门禁通过才产出 1 次原子提交。 |
| **假降复杂度 / 糊弄检查** | 把 400 行函数原样搬到另一个文件，或偷加 `// @ts-ignore` / `as any` 掩盖报错。 | `ArchitectureFitnessGate` 严禁净新增逃生舱、新增循环依赖与纯搬迁伪降复杂度（`STRUCTURAL_GOAL_UNMET`）。 |
| **未经授权乱跑目标代码** | 仅做只读分析就暗中执行 `npm test`、`npm install` 或目标仓 `.js` 配置文件。 | 默认严格 **Tier 0 零执行**；所有 Tier 1 执行均按用途独立授权，未授权一律 **0 子进程启动**。 |

---

## 🎬 实跑 Demo 与“抓现行”示例

<div align="center">
  <img src="./docs/assets/fasc-demo.gif" alt="fasc 实跑终端演示：拦截旧服务假绿测试与静默 Public API 破坏" width="100%" />
  <br />
  <sub><em>100% 逐字无删改的本机实跑输出录屏，来自 <code>node examples/01-false-green-service/demo.mjs</code> 与 <code>node examples/02-silent-api-break/demo.mjs</code>。</em></sub>
</div>

<br />

3 个零额外依赖的独立示例全部调用真实 `fasc` CLI，并在隔离 OS 临时 Git 仓库中运行（绝不修改你的工作树或宿主机配置）：

| 示例目录 | `fasc` 当场拦截的问题 | 一键运行命令 |
|---|---|---|
| 🧪 **[`01-false-green-service`](./examples/01-false-green-service/)** | `main` 旧服务返回 `200 OK`、候选改成 `500`：回环见证代理同时抓出候选真实 `500`（`TEST_EXIT_NON_ZERO`）和忽略 `BASE` 打向旧服务退出 `0` 的假绿测试（`TEST_TARGET_UNVERIFIED`），并干净回滚。 | `node examples/01-false-green-service/demo.mjs` |
| 🛡️ **[`02-silent-api-break`](./examples/02-silent-api-break/)** | 将导出类属性 `public apiToken` 改为 `private`，以及 `export *` 改为 `export type *`——包内 `tsc` 均报 **0 错**，语义 `PublicApiGate` 准确拦截（`BREAKING_PUBLIC_API_CHANGE`）并回滚。 | `node examples/02-silent-api-break/demo.mjs` |
| 🔪 **[`03-god-file-safe-patch`](./examples/03-god-file-safe-patch/)** | 在精确 3,000 行大文件中，`edit_hunks` 改首尾 2 行经 Myers 行级算法精准计为 `changedLines = 4` 并提交；3,000 行等长全量 `replace_full` 重写（6,000 差异行）零写入阻断（`BLAST_RADIUS_EXCEEDED`）。 | `node examples/03-god-file-safe-patch/demo.mjs` |

> 📖 详细步骤与预期输出见 [`examples/README.md`](./examples/README.md)

---

## ⚡ 30 秒上手与 3 行 MCP 接入

> **版本说明：** 当前包版本为 `0.1.0`（源码预览版）。在发布到 npm 之前，请先本地构建（`git clone https://github.com/realcarsonterry/fasc.git && cd fasc && npm ci && npm run build`），并将命令中的 `npx fasc` 替换为 `node dist/composition/cliEntry.js`。

### 1. 零风险只读体检（Tier 0 — 0 目标代码执行）

```bash
npx fasc doctor --explain-gates .   # 发现 TS/Py/Go/JS 单元、能力矩阵与 Tier 0 门禁预检计划
npx fasc assess .                   # Git 演化 churn/co-change、模块拓扑与技术债报告
npx fasc slice . --file src/app.ts  # 单文件聚类、私有闭包候选、瓶颈与消费者切片
```

### 2. 3 行 MCP 客户端安全接入（`--dry-run` 零写入预览）

```bash
npx fasc setup --client claude --dry-run   # Claude Desktop JSON
npx fasc setup --client cursor --dry-run   # Cursor JSON
npx fasc setup --client codex --dry-run    # Codex TOML（保留原注释与无关节）
```

---

## 🏗️ 工作原理与架构铁律

<div align="center">
  <img src="./docs/assets/fasc-architecture.svg" alt="fasc 事务型控制平面架构流程" width="100%" />
</div>

- **7 个全语言无关核心业务模块零直接耦合：** `workspace`、`contracts`、`sarif`、`analysis`、`patching`、`sandbox`、`verification` 彼此零直接导入（`no-unregistered-cross-module-import`）。
- **编译器依赖封口：** `ts-morph`/`typescript` 严密封口在 `src/languages/typescript/` 内；Python 与 Go 采用纯 JS/WASM `web-tree-sitter` 解析。
- **自验证工程铁律（`npm run check && npm run test:coverage`）：**
  - 🔗 **520** 生产模块 · **3,504** 条依赖边 · **0** 循环依赖 · **0** 架构违规（`dependency-cruiser`）
  - 📏 **ESLint 硬上限：** 单文件 ≤ **350** 有效行 · 单函数 ≤ **70** 行 · 圈复杂度 ≤ **15** · 零 `any` / `@ts-ignore` / 空 `catch`
  - 🧪 **V8 覆盖率（140 测试文件，703 通过，1 项缺可选外部 linter 诚实跳过）：** **86.49% 行** · **84.25% 语句** · **72.43% 分支** · **92.83% 函数**（10 核心目录门槛全绿）

---

## 🧩 精确 12 项跨语言能力矩阵

与源码中的 `TYPESCRIPT_CAPABILITY_MATRIX`、`PYTHON_CAPABILITY_MATRIX`、`GO_CAPABILITY_MATRIX`、`JAVASCRIPT_CAPABILITY_MATRIX` 100% 一致；未支持能力一律 fail-closed 返回 `CAPABILITY_UNSUPPORTED`。

> 图例：🟢 `supported` · 🟡 `partial` · 🔧 `requires_toolchain`（Tier 1）· ⛔ `unsupported`

| 能力 (`CapabilityId`) | TypeScript | Python | Go | JavaScript（只读） | 分级与说明 |
|---|---|---|---|---|---|
| `dependency_graph` | 🟢 `file` | 🟢 `file` | 🟢 `package` | 🟡 `file` | `tier0_static` — Go 按内部包粒度建模（零同包假环）；JS 仅支持 `.js`/`.mjs`/`.cjs` |
| `symbols_and_references` | 🟢 `supported` | 🟡 `partial` | 🟡 `partial` | ⛔ `unsupported` | `tier0_static` — Python / Go 为无运行时执行的 AST / 导入 / 包级静态引用 |
| `refactor_slice` | 🟢 `supported` | 🟢 `supported` | 🟢 `supported` | ⛔ `unsupported` | `tier0_static` — 单文件聚类、私有闭包候选、瓶颈、消费者与相关测试 |
| `verified_patch` | 🟢 `supported` | 🟢 `supported` | 🟢 `supported` | ⛔ `unsupported` | `tier0_static` — 有预算 Myers 行计量、写后 AST 语法（+ Python 缩进）校验与逆序回滚 |
| `native_move_symbol` | 🟢 `supported` | 🟡 `partial` | 🟡 `partial` | ⛔ `unsupported` | `tier0_static` — TS 完整（含 opt-in 私有闭包与普通类）；Py/Go 独立顶层函数 |
| `native_rename_symbol` | 🟢 `supported` | 🟡 `partial` | 🟡 `partial` | ⛔ `unsupported` | `tier0_static` — TS 完整；Py/Go 仅静态可绑定符号（动态/反射/装饰器/cgo fail-closed） |
| `gate_typecheck` | 🟢 `builtin` | 🔧 `pyright`/`mypy` | 🔧 `go` | ⛔ `none` | TS `tier0_static`（可选授权本地 `tsc`：`--allow-local-toolchain`）；Py/Go `tier1_exec` |
| `gate_public_api` | 🟢 `supported` | 🟢 `supported` | 🟢 `supported` | ⛔ `unsupported` | `tier0_static` — v3.0 逻辑身份 `(projectId, scopeId, qualifiedName)` 与 5 种保护模式 |
| `gate_architecture_fitness` | 🟢 `supported` | 🟢 `supported` | 🟢 `supported` | ⛔ `unsupported` | `tier0_static` — 防作弊逃生舱、循环依赖、复杂度与真实基线 `StructuralGoal` |
| `gate_project_tests` | 🔧 `node`/`npm` | 🔧 `pytest`/`py` | 🔧 `go` | ⛔ `unsupported` | `tier1_exec` — 须显式授权 `--allow-exec`；支持 `managed-service` 回环见证代理 |
| `gate_external_checks` | 🔧 `oxlint`/`biome`/`eslint`/`opengrep`/`depcruise` | 🔧 `ruff`/`opengrep` | 🔧 `golangci-lint`/`opengrep` | ⛔ `unsupported` | `tier1_exec` — 净新增门禁；含可执行配置文件须单独授权 `executable_config_execution`（未授权 0 spawn） |
| `dead_code_analysis` | 🔧 `knip` | ⛔ `unsupported` | 🔧 `deadcode` | ⛔ `unsupported` | `tier1_exec` — Opt-in（`--include-dead-code`）；默认 0 子进程 |

仓库内其他语言在 `discover` 中诚实标为 `inventory_only`，写入操作一律 fail-closed 拒绝。

---

## 🚫 `fasc` 明确**不**宣称的能力（诚实边界）

- **不是操作系统级安全沙箱：** Git Worktree、锚定规范 `git-common-dir` 的跨进程写锁与环境变量白名单提供的是**工作树回滚隔离**，不是抵御恶意代码的 OS 隔离。显式授权 Tier 1 执行后子进程以当前 OS 用户权限运行，不可信仓库请放入容器或虚拟机。
- **不宣称门禁全绿等于“数学证明 100% 零行为变化”：** 5 道门禁提供的是多证据置信度而非形式化证明；每道门禁诚实输出 5 态（`passed` / `failed` / `skipped` / `needs_approval` / `inconclusive`），绝不将未通过状态伪装成 `passed`。
- **未经显式授权绝不执行目标仓测试、安装、本地编译器或可执行配置：** 默认分析严格 Tier 0 零执行，绝不隐式运行测试、包管理器、`eslint.config.*`/`.dependency-cruiser.*`/`knip.*`，绝不自动 `git push` 或 `git reset --hard`。
- **不虚报外部对照基准收益：** 同预算纯 Agent 对照与外部开源大仓泛化归属独立基准仓 [`realcarsonterry/fasc-benchmark` *（占位链接 — 待独立发布）*](https://github.com/realcarsonterry/fasc-benchmark)，当前已审计证据账本见 [`docs/release-readiness-report.md`](./docs/release-readiness-report.md)。

---

## 🛠️ 本地构建与开源协议

- **环境要求：** Node.js `>= 22.0.0` · Git（写事务与演化分析需要；纯静态分析可无 Git 运行）
- 完整 15 条 CLI 命令表与 16 个 MCP 工具表见英文主文档 [`README.md`](./README.md) 与 Agent 技能文档 [`.agents/skills/monolith-refactor/SKILL.md`](./.agents/skills/monolith-refactor/SKILL.md)。

```bash
git clone https://github.com/realcarsonterry/fasc.git
cd fasc
npm ci
npm run clean && npm run check && npm run test:coverage
```

**License:** [MIT](./LICENSE)
