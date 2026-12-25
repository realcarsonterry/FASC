# `fasc` — Fixing Any Shit Code

> **面向 AI 编程 Agent 的事务型 Git Worktree 与确定性验证控制平面（TypeScript、Python、Go + 只读 JS 依赖图）**

[English](./README.md) · [简体中文](./README.zh-CN.md) · [可运行示例](./examples/README.md) · [架构文档](./ARCHITECTURE.md) · [安全边界与局限](./docs/security-and-limitations.md)

AI Agent 写代码很快，但常常悄悄破坏公共 API、对着未重启的旧服务跑出“假绿”测试，或在多文件重构中途把仓库改乱。`fasc` 通过 **CLI** 与 **MCP** 强制实施隔离 Git Worktree 事务、跨语言语义验证与干净回滚。

![fasc catching a false-green refactor](docs/assets/fasc-demo.gif)

### 30 秒零风险只读体验（零目标代码执行）

```bash
npx fasc doctor --explain-gates .   # 检查项目单元、能力矩阵与 Tier 0 门禁预检计划（0 子进程执行）
npx fasc assess .                   # Git 演化 churn/co-change、模块拓扑与技术债评估
```

### 3 行 MCP 客户端接入（`--dry-run` 零写入安全预览）

```bash
npx fasc setup --client claude --dry-run   # Claude Desktop JSON
npx fasc setup --client cursor --dry-run   # Cursor JSON
npx fasc setup --client codex --dry-run    # Codex TOML（保留原有注释）
```

> **版本与安装说明：** 当前包版本为 `0.1.0`（源码预览版）。在发布到 npm 前，可从本地源码构建运行（`git clone ... && npm ci && npm run build`，并将命令中的 `npx fasc` 替换为 `node dist/composition/cliEntry.js`）。

---

## 3 个开箱即用的“抓现行”可运行示例

以下 3 个独立示例均调用真实 `fasc` CLI，并在隔离的 OS 临时 Git 仓库与独立状态目录中运行（绝不修改你的工作树或宿主机配置）：

| 示例目录 | `fasc` 当场拦截的问题 | 一键运行命令 |
|---|---|---|
| [`examples/01-false-green-service/`](./examples/01-false-green-service/) | `main` 旧服务持续返回 `200 OK`，候选补丁改成 `500`：回环见证代理既能捕获候选真实 `500`（`TEST_EXIT_NON_ZERO`），也能抓出忽略 `BASE`、直接打向旧服务返回退出码 `0` 的“假绿”测试（`TEST_TARGET_UNVERIFIED`），并干净回滚。 | `node examples/01-false-green-service/demo.mjs` |
| [`examples/02-silent-api-break/`](./examples/02-silent-api-break/) | 将导出类成员从 `public` 收窄为 `private`，以及将 `export *` 改为 `export type *` 剥离运行时值导出——两者在包内 `tsc` 均报 **0 错**，语义 `ts.Type` 图 `PublicApiGate` 准确拦截（`BREAKING_PUBLIC_API_CHANGE`）并回滚。 | `node examples/02-silent-api-break/demo.mjs` |
| [`examples/03-god-file-safe-patch/`](./examples/03-god-file-safe-patch/) | 在精确 3,000 行大文件中，`edit_hunks` 改首尾 2 行经有预算 Myers 行级算法精准计为 `changedLines = 4` 并通过全门禁提交；而 3,000 行等长全量 `replace_full` 重写测出 6,000 行差异并零写入拒绝（`BLAST_RADIUS_EXCEEDED`）。 | `node examples/03-god-file-safe-patch/demo.mjs` |

每个示例的详细步骤与预期输出见 [`examples/README.md`](./examples/README.md)。

---

## 精确 12 项跨语言能力矩阵（与源码 100% 一致）

下表直接对应源码中的 `TYPESCRIPT_CAPABILITY_MATRIX`、`PYTHON_CAPABILITY_MATRIX`、`GO_CAPABILITY_MATRIX` 与 `JAVASCRIPT_CAPABILITY_MATRIX`。所有未支持能力一律 fail-closed 返回 `CAPABILITY_UNSUPPORTED`，绝不静默伪装成功。

| 能力 (`CapabilityId`) | TypeScript | Python | Go | JavaScript（只读图） | 执行分级与说明 |
|---|---|---|---|---|---|
| `dependency_graph` | `supported` (`file`) | `supported` (`file`) | `supported` (`package`) | `partial` (`file`) | `tier0_static` — Go 按内部包粒度建模（零同包文件假环）；JS 仅支持 `.js`/`.mjs`/`.cjs`（不支持 `.jsx` 与动态路径） |
| `symbols_and_references` | `supported` | `partial` | `partial` | `unsupported` | `tier0_static` — Python / Go 为无运行时执行的 AST / 导入 / 包级静态引用 |
| `refactor_slice` | `supported` | `supported` | `supported` | `unsupported` | `tier0_static` — 单文件声明聚类、瓶颈、消费者与相关测试提取 |
| `verified_patch` | `supported` | `supported` | `supported` | `unsupported` | `tier0_static` — 有预算 Myers 行计量、写后 AST 语法（+ Python 缩进）校验与本地逆序回滚 |
| `native_move_symbol` | `supported` | `partial` | `partial` | `unsupported` | `tier0_static` — TS 完整（含 opt-in 独占私有闭包与普通类）；Py 同项目 / Go 同包独立顶层函数（其余 fail-closed 回退 `verified_patch`） |
| `native_rename_symbol` | `supported` | `partial` | `partial` | `unsupported` | `tier0_static` — TS 完整；Py/Go 仅静态可绑定符号（动态属性/反射/装饰器/隐式接口/cgo 一律 fail-closed） |
| `gate_typecheck` | `supported` (`builtin_session`) | `requires_toolchain` (`pyright`, `mypy`) | `requires_toolchain` (`go`) | `unsupported` (`none`) | TS `tier0_static`（可选授权本地 `tsc`：`--allow-local-toolchain --typecheck-engine local`）；Py / Go `tier1_exec` |
| `gate_public_api` | `supported` | `supported` | `supported` | `unsupported` | `tier0_static` — v3.0 逻辑身份 `(projectId, scopeId, qualifiedName)` 与 5 种保护范围模式；TS `ts.Type` 规范化；Py/Go AST 签名（如实披露局限） |
| `gate_architecture_fitness` | `supported` | `supported` | `supported` | `unsupported` | `tier0_static` — 防作弊逃生舱、循环依赖、复杂度与基于真实基线的 `StructuralGoal` |
| `gate_project_tests` | `requires_toolchain` (`node`, `npm`) | `requires_toolchain` (`pytest`, `python`) | `requires_toolchain` (`go`) | `unsupported` | `tier1_exec` — 须显式授权（`--allow-exec` / `allowProjectTestExecution: true`）；支持 `managed-service` 回环见证代理 |
| `gate_external_checks` | `requires_toolchain` (`oxlint`, `biome`, `eslint`, `opengrep`, `depcruise`) | `requires_toolchain` (`ruff`, `opengrep`) | `requires_toolchain` (`golangci-lint`, `opengrep`) | `unsupported` | `tier1_exec` — 净新增门禁；含可执行配置文件的工具须单独授予 `executable_config_execution`（未授权 0 spawn） |
| `dead_code_analysis` | `requires_toolchain` (`knip`) | `unsupported` | `requires_toolchain` (`deadcode`) | `unsupported` | `tier1_exec` — Opt-in（`--include-dead-code` / `includeDeadCode: true`）；默认 0 子进程调用 |

仓库中的其他语言在 `discover` 中诚实标注为 `inventory_only`，任何写入操作均 fail-closed 拒绝。

---

## `fasc` 明确**不**宣称的能力（诚实边界宣言）

- **不是操作系统级安全沙箱：** Git Worktree、锚定规范 `git-common-dir` 的跨进程写锁与环境变量白名单提供的是**工作树回滚隔离**，而非抵御恶意代码的 OS 安全隔离。一旦显式授权 Tier 1 执行（如 `--allow-exec`、`--allow-local-toolchain`、`--allow-managed-service`、`--allow-build`），子进程将以当前 OS 用户权限运行；处理不可信代码库请置于容器或虚拟机内。
- **不宣称门禁全绿等于“数学证明 100% 零行为变化”：** 通过类型检查、公共 API 对比、架构适应度、外部规则检查与有限测试提供的是多证据置信度，而非形式化证明。每道门禁明确输出 5 态之一（`passed` / `failed` / `skipped` / `needs_approval` / `inconclusive`），绝不将 `skipped`、`needs_approval` 或 `inconclusive` 伪装成 `passed`。
- **未经显式授权绝不执行目标仓测试、依赖安装、本地编译器或可执行配置：** 默认只读分析（`discover`、`doctor`、`analyze`、`assess`、`plan`、`slice`）严格处于 Tier 0，零目标代码执行。绝不隐式执行 `npm test`、`pytest`、`unittest`、`go test`、`npm install`、`pip install`、lifecycle scripts、本地 `tsc` 或可执行配置（`eslint.config.*`、`.eslintrc.*`、`.dependency-cruiser.{cjs,js,mjs}`、`knip.{ts,js,mjs,cjs}`），绝不自动 `git push` 或 `git reset --hard`。
- **不虚报尚未跑完的外部对照基准收益：** 本仓回归、契约与故障注入测试已全部实测通过，但同预算纯 AI Agent 对照实验与大规模外部开源仓泛化基准归属独立基准仓跟踪（见下方占位链接），当前**不**对外宣称已统计证明优于纯 Agent。
- **不虚报语言支持范围：** JavaScript 严格限定为 `readonly_graph`（仅 `dependency_graph: "partial"`，所有写/补丁/验证能力一律 `CAPABILITY_UNSUPPORTED`）；Python 与 Go 原生 `moveSymbol`/`renameSymbol` 为保守 `partial` 子集（复杂动态语义 fail-closed 并引导回退 `verified_patch`）。

---

## 架构铁律与自验证数据

`fasc` 对自身代码库执行硬性工具化门禁（`npm run check`）：

- **全局零循环依赖与严格分层（`npm run lint:arch`）：** `dependency-cruiser` 扫描 **520** 个生产模块、**3,504** 条依赖边，**0 架构违规、0 循环依赖**，并禁用 `public.ts` 中的 `export *`。
- **7 个全语言无关业务模块彼此零直接耦合：** `workspace`、`contracts`、`sarif`、`analysis`、`patching`、`sandbox`、`verification` 之间零直接互相导入（`no-unregistered-cross-module-import`），与具体语言包（`languages/{typescript,python,go}`）、跨语言外部集成（`integrations/opengrep`）及共享 CLI/MCP 契约层（`adapters/contracts`）彻底隔离；`ts-morph`/`typescript` 依赖完全封口在 `src/languages/typescript/` 内。
- **强制内聚与复杂度上限（`npm run lint` — ESLint `error` 级别）：** 单文件有效行数 ≤ **350**、单函数有效行数 ≤ **70**、圈复杂度 ≤ **15**，禁止 `any`、`@ts-ignore`/`@ts-nocheck` 与空 `catch`。
- **强制 V8 覆盖率底线（`npm run test:coverage`）：** 全局底线 `75% 行 / 75% 语句 / 62% 分支 / 82% 函数`，叠加 **10 个核心目录**防回归硬门槛（`src/modules/patching/**` 达 `85% 行 / 92% 函数`）。最近一次全量覆盖率实测（`npm run test:coverage`）：**86.49% 行 / 84.25% 语句 / 72.43% 分支 / 92.83% 函数**，覆盖 140 个测试文件（703 通过，1 项因本机未安装可选外部 Linter 诚实跳过）。
- **独立基准仓链接占位：** 同预算 AI Agent 对照评测与外部开源仓泛化数据集位于独立基准仓 [`realcarsonterry/fasc-benchmark` *（占位链接 — 待独立发布）*](https://github.com/realcarsonterry/fasc-benchmark)。当前已审计证据账本详见 [`docs/release-readiness-report.md`](./docs/release-readiness-report.md)。

---

## 本地构建与开发验证

- **环境要求：** Node.js `>= 22.0.0`、Git（写事务与演化分析需要；纯静态分析可无 Git 运行）

```bash
git clone https://github.com/realcarsonterry/fasc.git
cd fasc
npm ci
npm run build
npm run check
```

CLI 全命令、16 个 MCP 工具表及配置细节请参见英文主文档 [README.md](./README.md) 与 Agent 技能文档 [`.agents/skills/monolith-refactor/SKILL.md`](./.agents/skills/monolith-refactor/SKILL.md)。

## 开源协议

[MIT](./LICENSE)
