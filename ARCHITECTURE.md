# ARCHITECTURE.md — `fasc` 活架构文档

> 本文档与 [AGENTS.md](./AGENTS.md) 保持一致，记录 `fasc` v2.2（TypeScript + Python + Go 多语言控制平面与外部工具编排）的模块拓扑、单向依赖规则、公开 API 契约与诚实边界。若文档与代码发生冲突，以代码为准并同步修正文档。

---

## 1. 模块拓扑

```text
src/
├── shared/                 # 极小值对象（WorkspacePath, SymbolId, LanguageId, ProjectUnitId, Result），零外部依赖
├── platform/               # 纯技术底座（无业务规则，可被多模块 adapter 复用）
│   ├── fs/                 # 路径边界校验、防穿越/防符号链接逃逸、双路径坐标系、原子写入、候选工作树内容指纹与漂移比对
│   ├── process/            # 受控 spawn（shell:false、超时杀进程树、输出截断、env白名单、CLI 探活、长生命周期托管进程与回环见证代理原语）
│   ├── git-cli/            # 纯 git 命令封装（含只读有界 git log 演化采样；不含事务状态机与业务策略）
│   ├── config/             # 客户端配置文件读写与备份
│   ├── storage/            # OS 状态根目录、无共享索引原子持久化、持久化分析快照缓存（<stateRoot>/cache/<repoHash>/）与跨进程文件写锁
│   └── treesitter/         # 纯 JS/WASM Tree-sitter 运行时（Python + Go 预构建 WASM、显式工厂缓存、幂等 dispose）与只读 AST 原语
├── languages/              # 多语言契约真相源、显式注册表与语言包（跨包仅允许经由 public.ts 访问）
│   ├── contracts/          # 唯一跨语言只读 DTO、12 项能力矩阵、原始事实、外部工具/变换契约与 5+1 异步窄端口（仅依赖 shared/）
│   ├── registry/           # 零全局状态语言注册表工厂与能力查询校验（仅依赖 shared/ 与 contracts/public.ts）
│   ├── typescript/         # TypeScript 完整语言包（runtime/ + detector/ + analysis/ + patchSupport/ + verification/ + transforms/）
│   ├── python/             # Python 完整控制平面语言包（runtime/ + detector/ + analysis/ + patchSupport/ + verification/ + transforms/）
│   └── go/                 # Go 双粒度控制平面语言包（runtime/ + detector/ + analysis/ + patchSupport/ + verification/ + transforms/）
├── integrations/           # 跨语言只读外部工具集成子包（仅经 <pkg>/public.ts 由 composition/ 装配）
│   └── opengrep/           # Opengrep / Semgrep 本地安全规则只读检查器（零联网、零目标仓缓存污染）
├── modules/                # 7 个高内聚业务模块（跨模块仅允许经由 public.ts 访问；全语言无关）
│   ├── workspace/          # 工作区身份、多语言项目发现聚合、全仓语言/技术栈指纹盘点（StackInventory）、健康检查、revision 指纹
│   ├── contracts/          # Tier 0 确定性跨语言契约解析（OpenAPI / Protobuf / SQL DDL）与影响链接扫描（与其他 modules/* 零直接耦合）
│   ├── sarif/              # Tier 0 通用 SARIF 2.1.0 报告消费与工作区路径脱敏（与其他 modules/* 零直接耦合）
│   ├── analysis/           # 语言无关异步分析引擎（file/package 双粒度 Tarjan SCC、指标/热点、演化 Churn/Co-change、模块级拓扑聚合、6+2 类技术债体检、规划/演化校准与外部发现工单、切片聚类建议）
│   ├── patching/           # 语言无关受控多文件补丁引擎（refactor / lock_behavior 双模式、爆炸半径与异步语法校验）
│   ├── sandbox/            # Git Worktree 事务状态机、仓库写锁、提交/回滚/盘点
│   └── verification/       # 能力感知验证策略、Typecheck / Public API / Fitness / External Checks / Project Test 门禁与报告
├── workflows/              # 跨模块用例编排 + 轻量 Evidence 记录（拥有窄端口）
│   └── patch-fingerprint/  # 只读补丁指纹用例（`runReadPatchFingerprint` + `PatchFingerprintPort`，零写入）
├── adapters/
│   ├── contracts/          # CLI 与 MCP 共享的唯一入口契约真相源（patch 操作联合、结构化 JSON Pointer 错误、派生 Schema/示例/帮助）
│   ├── cli/                # 薄 CLI 入口（参数校验、调用 workflows、格式化、退出码）
│   └── mcp/                # 薄 MCP 入口（Zod 校验、调用 workflows、协议输出、stderr 日志）
└── composition/            # 唯一组合根（装配所有具体实现，不含业务逻辑）
```

> **目录演进原则**：按里程碑按需创建子目录，不提前建立空壳目录或空透传文件；仅在模块存在纯算法/状态机时创建 `domain/`。

---

## 2. 单向依赖规则表（由 `.dependency-cruiser.cjs` 强制）

| 源层 / 模块 | 允许依赖 | 明确禁止 |
|---|---|---|
| 全局（`src/**`） | 单向无环依赖 | 任何循环依赖（含经由 `public.ts` 形成的隐式环） |
| `src/shared/` | 仅限 `src/shared/` 内部 | `platform/`、`modules/`、`workflows/`、`adapters/`、`composition/`、所有 Node 内置模块与第三方 npm 包 |
| `src/platform/` | `src/shared/`、`src/platform/`、Node 与基础设施依赖 | `src/modules/`、`src/workflows/`、`src/adapters/`、`src/composition/`、具体语言包 `src/languages/<lang>/` |
| `src/languages/contracts/` | `src/shared/`、`src/languages/contracts/` | Node 内置模块、第三方包、`platform/`、`modules/`、`workflows/`、`adapters/`、`composition/` 及其他语言目录 |
| `src/languages/registry/` | `src/shared/`、`src/languages/contracts/public.ts`、`src/languages/registry/` | 具体语言包、`contracts/` deep import、`platform/`、`modules/`、`workflows/`、`adapters/`、`composition/` |
| `src/languages/<lang>/` | `runtime/` 仅限自身/`shared/`/`platform/`/`contracts/public.ts`；非 `runtime/` 子域仅限同子域/`runtime/`/`shared/`/`platform/`/`contracts/public.ts` | `modules/`、`workflows/`、`adapters/`、`composition/`、跨语言包互导、同语言跨子域网状互导、`runtime/` 反向导入子域 |
| `src/modules/*/domain/` | `src/shared/`、同模块 `domain/` 纯逻辑、`src/languages/contracts/public.ts`（仅 `type-only`） | `node:fs`、`node:child_process`、`ts-morph`、`typescript`、`zod`、`commander`、`@modelcontextprotocol/sdk`、`src/platform/`、`src/adapters/`、`src/composition/`、对 `contracts/public.ts` 的非 `type-only` 运行期导入 |
| `src/modules/<A>/` | 同模块内部文件、`src/shared/`、`src/platform/`、`src/languages/contracts/public.ts`、登记的单向 `src/modules/<B>/public.ts` | 任何跨模块或 `languages/` deep import、具体语言包 `src/languages/<lang>/`、`ts-morph`/`typescript`、`src/workflows/`、`src/adapters/`、`src/composition/` |
| `src/workflows/` | `src/shared/`、`src/languages/contracts/public.ts`、`src/modules/*/public.ts`（对写模块仅允许 `type-only` 导入） | `src/modules/*/<internal>`、`src/languages/<lang>/`、`ts-morph`/`typescript`、`src/adapters/`、`src/composition/`、对 `modules/patching/` 与 `languages/*/transforms/` 的非 `type-only` 运行期导入 |
| `src/adapters/cli/` | `src/shared/`、`src/workflows/`（及组合根注入的应用接口；对写模块仅允许 `type-only` 导入） | `src/adapters/mcp/`、`src/modules/*/<internal>`、`src/languages/<lang>/`、`src/composition/`、对 `modules/patching/` 与 `languages/*/transforms/` 的非 `type-only` 运行期导入 |
| `src/adapters/mcp/` | `src/shared/`、`src/workflows/`（及组合根注入的应用接口；对写模块仅允许 `type-only` 导入） | `src/adapters/cli/`、`src/modules/*/<internal>`、`src/languages/<lang>/`、`src/composition/`、对 `modules/patching/` 与 `languages/*/transforms/` 的非 `type-only` 运行期导入 |
| `src/integrations/<pkg>/` | 同子包 `src/integrations/<pkg>/`、`src/shared/`、`src/platform/`、`src/languages/contracts/public.ts` | `src/modules/`、`src/workflows/`、`src/adapters/`、`src/composition/`、具体语言包 `src/languages/<lang>/`、跨子包互导、顶层散落文件依赖业务层 |
| `src/adapters/contracts/` | 自身、`src/shared/`、对 `src/languages/contracts/public.ts` 与 `src/modules/patching/public.ts` 的 `type-only` 导入、第三方校验库（`zod`） | 任何非 `type-only` 的 `modules/patching/public.ts` 导入、`src/modules/*/<internal>`、`src/languages/<lang>/`、`src/platform/`、`src/workflows/`、`src/composition/`、任何入口反向依赖 |
| `src/composition/` | 各层具体实现、`public.ts` 与 `src/integrations/<pkg>/public.ts`（唯一装配根） | 禁止循环依赖、禁止跨模块 / `languages/` / `integrations/` deep import、禁止直接导入 `ts-morph`/`typescript` |

### 已登记的跨模块单向依赖

- 当前里程碑（v2.2 / M27）：**无**（`modules/workspace`、`modules/contracts`、`modules/sarif`、`modules/analysis`、`modules/patching`、`modules/sandbox` 与 `modules/verification` **7 个业务模块**彼此零直接耦合，严格满足 `no-unregistered-cross-module-import`；`modules/sarif` 与 `modules/analysis` 通过 `workflows/shared/sarifIngestionPort.ts` 窄端口和格式无关 `ExternalEvidenceFinding` DTO 彻底解耦；跨语言安全集成 `src/integrations/opengrep/public.ts` 仅由 `composition/createWorkflowPorts.ts` 装配，不向核心层或具体语言包泄漏；全仓除 `src/languages/typescript/` 外零 `ts-morph`/`typescript` 导入，由 `no-ts-morph-outside-ts-language` 永久锁死；`adapters/cli` 与 `adapters/mcp` 彼此零导入）。若后续某业务模块确需直接依赖 `workspace/public.ts`，必须在此处登记单向箭头。

### 当前真实模块依赖图（v2.2 / M27，与 `depcruise` 实测边 100% 同步）

```mermaid
flowchart LR
  cliEntry["composition/cliEntry"] --> createApp["composition/createApplication"]
  cliEntry --> cli["adapters/cli"]
  cliEntry --> mcp["adapters/mcp"]
  mcpEntry["composition/mcpEntry"] --> createApp
  mcpEntry --> mcp
  createApp --> langAdapters["composition/createLanguageAdapters"]
  createApp --> wfPorts["composition/createWorkflowPorts"]
  createApp --> storageBackends["composition/createStorageBackends"]
  langAdapters --> langReg["languages/registry/public.ts"]
  langAdapters --> tsLang["languages/typescript/public.ts"]
  langAdapters --> pyLang["languages/python/public.ts"]
  langAdapters --> goLang["languages/go/public.ts"]
  langAdapters --> platTs["platform/treesitter"]
  wfPorts --> opengrep["integrations/opengrep/public.ts"]
  wfPorts --> wsPub["modules/workspace/public.ts"]
  wfPorts --> ctPub["modules/contracts/public.ts"]
  wfPorts --> srPub["modules/sarif/public.ts"]
  wfPorts --> anPub["modules/analysis/public.ts"]
  wfPorts --> ptPub["modules/patching/public.ts"]
  wfPorts --> vfPub["modules/verification/public.ts"]
  wfPorts --> sbPub["modules/sandbox/public.ts"]
  wfPorts --> platGit["platform/git-cli"]
  wfPorts --> platProc["platform/process"]
  createApp --> sbPub
  createApp --> platCfg["platform/config"]
  createApp --> platStore["platform/storage"]
  storageBackends --> sbPub
  storageBackends --> platStore
  createApp --> wfAnalyze["workflows/analyze-workspace"]
  createApp --> wfAssess["workflows/assess-architecture"]
  createApp --> wfSymbols["workflows/inspect-symbols"]
  createApp --> wfPlan["workflows/plan-refactor"]
  createApp --> wfVerify["workflows/verify-workspace"]
  createApp --> wfEvidence["workflows/evidence"]
  createApp --> wfSafeStep["workflows/execute-safe-step"]
  createApp --> wfMaint["workflows/sandbox-maintenance"]
  createApp --> wfSetup["workflows/setup"]
  wfAnalyze --> wfShared["workflows/shared"]
  wfAssess --> wfShared
  wfAssess --> anPub
  wfAssess --> srPub
  wfSymbols --> wfShared
  wfPlan --> wfShared
  wfPlan --> anPub
  wfPlan --> srPub
  wfVerify --> wfShared
  wfVerify --> vfPub
  wfSafeStep --> wfShared
  wfSafeStep --> wfEvidence
  wfSafeStep --> vfPub
  wfMaint --> wfShared
  wfMaint --> wfEvidence
  wfShared --> srPub
  opengrep --> contracts["languages/contracts/public.ts"]
  opengrep --> platFs["platform/fs"]
  opengrep --> platProc
  wsPub --> platFs
  wsPub --> platGit
  ctPub --> ctDomain["modules/contracts/domain"]
  ctPub --> platFs
  srPub --> srDomain["modules/sarif/domain"]
  srPub --> platFs
  anPub --> anDomain["modules/analysis/domain"]
  ptPub --> ptDomain["modules/patching/domain"]
  ptPub --> platFs
  sbPub --> sbDomain["modules/sandbox/domain"]
  sbPub --> platFs
  sbPub --> platGit
  vfPub --> vfDomain["modules/verification/domain"]
  vfPub --> platFs
  vfPub --> platProc
  tsLang --> tsRuntime["languages/typescript/runtime"]
  tsLang --> platFs
  tsLang --> platProc
  tsRuntime --> platFs
  pyLang --> pyRuntime["languages/python/runtime"]
  pyLang --> platFs
  pyLang --> platProc
  pyLang --> platTs["platform/treesitter"]
  pyRuntime --> platFs
  pyRuntime --> platTs
  goLang --> goRuntime["languages/go/runtime"]
  goLang --> platFs
  goLang --> platProc
  goLang --> platTs
  goRuntime --> platFs
  goRuntime --> platTs
  langReg --> contracts
  contracts --> shared["shared"]
```

### 三语言能力矩阵真相（12 项能力，与 `TYPESCRIPT_CAPABILITY_MATRIX` / `PYTHON_CAPABILITY_MATRIX` / `GO_CAPABILITY_MATRIX` 100% 一致）

| `CapabilityId` | TypeScript | Python | Go | 执行分级 |
|---|---|---|---|---|
| `dependency_graph` | `supported` (`file`) | `supported` (`file`) | `supported` (`package`) | `tier0_static` |
| `symbols_and_references` | `supported` | `partial` | `partial` | `tier0_static` |
| `refactor_slice` | `supported` | `supported` | `supported` | `tier0_static` |
| `verified_patch` | `supported` | `supported` | `supported` | `tier0_static` |
| `native_move_symbol` | `supported` | `partial`（Tier 0 静态同项目独立顶层函数搬迁，保持导入顺序/缩进/BOM/CRLF 与归属明确注释并自动更新显式消费者相对/绝对导入、别名、包再导出与静态 `__all__`；模块级可变状态/私有依赖/装饰器/循环导入/星号导入/动态属性与反射/非顶层函数/无法证明消费者 fail-closed 提示回退 `verified_patch`） | `partial`（Tier 0 静态同包独立顶层函数搬迁，自动增删 import 并保留 `//go:build` 与注释；跨包/构建标签不兼容/未决构建标签/同名或别名冲突/`init()` 与变量初始化顺序风险/方法接收者/反射/cgo/dot-import fail-closed） | `tier0_static` |
| `native_rename_symbol` | `supported` | `partial`（Tier 0 静态可绑定保守语义重命名；星号导入/动态属性/反射/装饰器/未解析或非顶层导入/作用域冲突 fail-closed） | `partial`（Tier 0 静态保守语义重命名；未决接收者/接口隐式实现/反射/cgo/dot-import/未决构建标签 fail-closed） | `tier0_static` |
| `gate_typecheck` | `supported` (`builtin_session`) | `requires_toolchain` (`pyright`/`mypy`) | `requires_toolchain` (`go vet`) | TS `tier0_static` / Py & Go `tier1_exec` |
| `gate_public_api` | `supported` | `supported`（AST 签名局限写入 `limitations`） | `supported`（大写导出 AST 规范化签名） | `tier0_static` |
| `gate_architecture_fitness` | `supported` | `supported` | `supported` | `tier0_static` |
| `gate_project_tests` | `requires_toolchain` (`node`/`npm`) | `requires_toolchain` (`pytest`/`python` `unittest`) | `requires_toolchain` (`go test`) | `tier1_exec`（须显式授权） |
| `gate_external_checks` | `requires_toolchain` (`oxlint`/`biome`/`eslint`/`opengrep`/`depcruise`) | `requires_toolchain` (`ruff`/`opengrep`) | `requires_toolchain` (`golangci-lint`/`opengrep`) | `tier1_exec`（含可执行配置须显式授权） |
| `dead_code_analysis` | `requires_toolchain` (`knip`) | `unsupported` | `requires_toolchain` (`deadcode`) | `tier1_exec` |

- **已落地模块与算法说明**：
  - `src/shared/`：`Result<T, E>`、品牌值对象 `WorkspacePath`、`LanguageId` / `ProjectUnitId` / `ProjectRootPath`、`ExecutionTier` / `GraphGranularity`、纯 POSIX 路径辅助及兼容 `sym:v1` 的跨语言 `SymbolId`（`Owner.method`，零行号、零外部依赖）。
  - `src/languages/`：
    - `contracts/` + `registry/`：全仓唯一跨语言只读 DTO、能力矩阵、5+1 异步窄端口与零全局状态注册表工厂；
    - `typescript/`：完整 5 端口语言包（`runtime/`、`detector/`、`analysis/`、`patchSupport/`、`verification/`、`transforms/`，严守 `no-ts-morph-outside-ts-language`）；
    - `python/`（M19B / P5 完整控制平面闭环，严守 `no-language-subdomain-mesh`）：
      - `runtime/`：`pythonConfigParser.ts`（`smol-toml` 解析 `pyproject.toml` 与 `src/`/扁平布局）、`pythonFileScanner.ts`（防符号链接逃逸、严格 UTF-8 解码与相对 `projectRootPath` 测试路径判定含 `tests/`/`test_*.py`/`*_test.py`/`conftest.py`）、`pythonModuleResolver.ts`（跨子域共享模块解析）、`pythonProjectContext.ts`（集中幂等释放 `ManagedSyntaxTree`）；
      - `detector/`：`pythonProjectDetector.ts`（`pyproject.toml` > `setup.cfg` > `setup.py` > `requirements.txt`）；
      - `analysis/`：Tier 0 依赖/复杂性/5 类逃生舱（零 docstring 误报）/7 类 `ResidualUnknown`/符号/L1 引用/切片与相关测试采集；
      - `patchSupport/`：`pythonPatchSupport.ts`（Tree-sitter `ERROR`/`MISSING` 扫描 + AST 块级缩进/Tab 混用校验，精确定位 `file:line:column` 触发 `POST_WRITE_PARSE_FAILED` 与本地逆序回滚）；
      - `verification/`：`pythonSignatureNormalizer.ts` + `pythonPublicApi.ts`（格式无关 AST Public API 快照与跨模块重导出追踪）、`pythonToolchainProbe.ts`（3-OS `.venv` 优先与 `--version` 活体探测过滤 WindowsApps stub）、`pythonTypeChecker.ts`（L2 `pyright --outputjson` / `mypy` 无缓存污染执行与路径脱敏）、`pythonTestRunner.ts`（L2 `.venv` pytest → `pytest` → `python -m pytest` → `python -m unittest` 及只读主仓 `.venv` `WorktreeDependencyProviderPort`）、`pythonVerificationSupport.ts`；
      - `transforms/`（M33 任务 16A / 16B）：Tier 0 纯 Tree-sitter + `pythonModuleResolver` 保守式原生变换：`renameSymbol`（顶层符号定义/调用、相对/绝对导入、别名保留、`__init__.py` 再导出、静态 `__all__`、LEGB 遮蔽与 `publicExportPolicy`/`PublicApiGate` 保护）与 `moveSymbol`（同项目独立顶层函数搬迁至已有/新建 `.py` 模块，保持导入顺序/缩进/BOM/CRLF 与归属明确注释、自动更新显式消费者相对/绝对导入、别名、包再导出与静态 `__all__` 及写后 Tree-sitter+缩进复核）；星号导入/动态属性与反射/装饰器/模块可变状态/私有依赖/循环导入/非顶层或未解析消费者一律 fail-closed 零写入并提示回退 `verified_patch`。
  - `src/platform/`：`fs/`（边界防穿越、`resolveProjectRoot`、原子写入）、`process/`（`shell:false`、进程树强杀、输出截断、env 白名单）、`git-cli/`、`config/`、`storage/`（无共享索引原子持久化 + 跨进程文件写锁）、`treesitter/`（纯 JS/WASM 运行时与迭代 `TreeCursor` 原语）。
  - `src/modules/`（7 个全语言无关业务模块）：`workspace/`（含 Tier 0 `stackInventory`）、`contracts/`（Tier 0 OpenAPI/Protobuf/SQL 确定性契约与引用置信度扫描）、`sarif/`（Tier 0 通用 SARIF 2.1.0 解析、单文件 16 MiB 上限、严格 UTF-8 与越界 URI 零路径泄漏脱敏）、`analysis/`（含纯领域 Git 演化 Churn/Co-change、模块级拓扑聚合与 `Ca`/`Ce`/`instability`、6+1 类证据驱动架构质量与技术债体检、格式无关外部发现融合排序与 `wo-ext-*`/`wo-lock-ext-*` 工单生成）、`patching/`、`sandbox/`、`verification/`（`capabilityPolicy.ts` 透传诚实 `limitations`、`projectTestGate.ts` 按 `worktree sourceRoots` 优先 + 主仓只读 `site-packages` 顺序拼接 `PYTHONPATH`）。
  - `src/workflows/`、`src/adapters/{cli,mcp}/`、`src/composition/`：全异步编排、多子项目容错聚合与跨子项目写边界防线（`CROSS_PROJECT_PATCH_BLOCKED` / `CONTRACT_IMPACT_WARNING`）、只读 `assess-architecture` 工作流、16 MCP 工具（含 `discover_workspace`、`assess_architecture`、`describe_patch_contract` 与 `get_patch_fingerprint` + `readCache`）+ 薄 CLI（含 `discover`、`assess` 与 `--project`）、统一 `createWorkflowPorts.ts` 装配。

---

## 3. 公开 API 规则（`public.ts` 契约）

1. **唯一跨模块入口**：任意业务模块 `src/modules/<x>` 与语言包 `src/languages/<x>` 对外只暴露 `public.ts`。
2. **严格禁止 `export *`**：任何 `**/public.ts` 禁止出现 `export *`（`ExportAllDeclaration`），由 ESLint 与 `npm run lint:arch` 双重强制。
3. **禁止泄漏底层类型**：严禁在 `public.ts` 中导出 `ts-morph`、`node:fs`、Git CLI 或 MCP SDK 类型；对外路径统一使用工作区相对 POSIX 路径（`/`）。
4. **可预期失败显式建模**：所有预期业务失败必须返回判别联合结果或带稳定 `code` 的领域错误。

### 3.1 新增 Patch 操作必改清单（R1-03 登记）

`PatchFileOperationInput["kind"]`（`create` / `replace_full` / `edit_hunks` / `delete`）是跨 CLI 与 MCP 的唯一操作联合。**新增或重命名一个 kind 必须同步下列全部位置**；标 **【编译期】** 的位置在漏改时会让 `npm run typecheck` 直接失败，标 **【约定】** 的位置不会报错、只能靠本清单与评审发现。

| # | 位置 | 强制方式 |
|---|---|---|
| 1 | `src/adapters/contracts/patchOperations.ts` `patchOperationSchema` 新增 `z.strictObject` 分支 | 【约定】入口形状真相源，漏改即运行期 `UNKNOWN_OPERATION_KIND` |
| 2 | `src/adapters/contracts/patchOperations.ts` `PATCH_OPERATION_KINDS` | **【约定】+ 测试断言**（`tests/adapters/contracts/patchContract.unit.test.ts` 的 `expect(oneOf.length).toBe(PATCH_OPERATION_KINDS.length)` 与 `expect(kinds).toEqual([...PATCH_OPERATION_KINDS].sort())` 覆盖）。注意 `as const satisfies readonly PatchFileOperationInput["kind"][]` **只保证可靠性**（列出的 kind 都存在于联合中），**不保证完备性**（新增 kind 不会让 `typecheck` 失败）；且 `patchOperationSchema` 运行期并不读取 `PATCH_OPERATION_KINDS`，故漏改**不会**触发运行期 `UNKNOWN_OPERATION_KIND`，仅会导致上述单测完备性断言失败及导出常量陈旧 |
| 3 | `src/modules/patching/domain/patchTypes.ts` `PatchFileOperation` 联合 | 【编译期】下游穷尽 switch 依赖它 |
| 4 | `src/modules/patching/domain/patchTypes.ts` `PatchFileOperationInput` 联合 | 【编译期】同上 |
| 5 | `src/modules/patching/patchPathResolver.ts` `bindCanonicalOperationPath` | 【编译期】穷尽 `switch`（无 `default`） |
| 6 | `src/modules/patching/domain/patchPolicy.ts` `normalizeOperationForFingerprint` | 【编译期】穷尽 `switch`（无 `default`） |
| 7 | `src/modules/patching/patchComputation.ts` `computeSinglePatchOperation` | **【编译期】** 末尾 `const unsupportedOperation: never = op` |
| 8 | `src/modules/patching/domain/patchPolicy.ts` `isDeleteOperation` | **【编译期】** `default: { const unsupportedOperation: never = op }` |
| 9 | `src/workflows/execute-safe-step/projectBoundaryGuard.ts` `readExpectedBeforeFingerprint` | **【编译期】** `default: { const unsupportedOperation: never = op }` |
| 10 | `src/adapters/contracts/patchContractDocument.ts` `PATCH_FIELD_SAMPLES` | 【约定】按**字段名**索引（非 `(kind, field)`），新分支引入新必填字段时必须补样本，否则 `getPatchContractExample()` 抛错（由 `describe_patch_contract` 的 `UNEXPECTED_TOOL_ERROR` 兜底暴露） |
| 11 | `src/modules/patching/patchPlanner.ts` `assembleVerifiedPatchPlan` 的 `hunkCount` | 【约定】当前仅 `edit_hunks` 产出 `hunkCount` |
| 12 | `src/modules/patching/domain/patchTypes.ts` `AppliedPatchFileRecord.action` / `PatchBlastRadiusSummary` 三分类 | 【约定】第三套 `create` / `modify` / `delete` 分类，无穷尽守卫 |
| 13 | `src/adapters/mcp/tools/patchTool.ts` 工具 description 中列出的四种操作 | 【约定】纯文案 |
| 14 | `src/adapters/contracts/patchContractDocument.ts` 的示例 / 帮助派生逻辑 | 【约定】自动派生，但需人工复核 |
| 15 | 测试：`tests/adapters/contracts/patchContract.unit.test.ts`（`CROSS_VALIDATION_PROBES`、`PATCH_OPERATION_KINDS` 覆盖断言）、`tests/adapters/entryPatchContract.e2e.test.ts` | 【约定】 |
| 16 | 文档：`README.md` MCP 工具表、`PROGRESS.md`、`.agents/skills/monolith-refactor/SKILL.md` | 【约定】 |

**不变式**：新增 kind 时，`npm run typecheck` 必须因第 3 / 4 / 5 / 6 / 7 / 8 / 9 项之一失败；若 typecheck 仍然为 0，说明本清单已过期，必须先更新本清单。第 2 项（`PATCH_OPERATION_KINDS` 完备性）不参与该编译期不变式，由 `tests/adapters/contracts/patchContract.unit.test.ts` 的断言兜底。

### 3.2 Go 有效构建文件集合的唯一真相源（M28 任务 03）

- **唯一判定点**：`src/languages/go/runtime/buildConstraints.ts` 的 `selectGoBuildFiles()` 是「该 Go 文件是否参与构建」的唯一判定实现（`buildConditions.ts` 持有规范化条件与 `go/build` 等价的标签 / 文件名语义，`buildTagExpression.ts` 持有现代 `//go:build` 与旧式 `// +build` 语法及三值逻辑）。`goFileScanner.ts` 保持纯扫描，不含任何构建过滤；`openGoProjectContext()` 消费一次选择结果，包索引 / 依赖图 / 符号 / 引用 / Public API 快照全部读同一份 `GoBuildSelection`，禁止任何调用点二次推导。
- **Tier 0 零执行**：判定只做静态解析，不调用 `go list` / `go env` / 任何子进程。
- **新增端口字段**：`languages/contracts/languagePorts.ts` 的 `StaticAnalysisProviderPort.factContextFingerprint?: string`（可选）声明「语言侧会改变事实产出的全部输入」的稳定指纹；Go 适配器填入 `formatGoBuildSelectionFingerprint(conditions)`（含 `GO_BUILD_SELECTION_RULE_VERSION` + 规范化 GOOS / GOARCH / cgo / 标签）。消费方必须把它折进读缓存与快照缓存键：`composition/createWorkflowPorts.ts` 派生注册表级摘要 `analysisContextFingerprintDigest` → MCP `readCache` 键与 `buildProjectSnapshotCacheKey(..., extraConfigTag)`；Public API 快照的 `configFingerprint.options.buildSelection` 记录同一指纹。
- **未决即阻断**：静态无法确认参与的文件保留在只读分析中并记入 `unresolvedPaths` / `unresolvedConditions`，同时 `captureGoPublicApiSnapshot()` 返回 `BUILD_CONTEXT_UNRESOLVED`（Public API 证据不可用 → 写事务必需门禁不得通过）。

### 3.3 Public API 逻辑身份与比较表示（M28 任务 04）

- **契约字段**：`src/languages/contracts/publicApiIdentity.ts` 冻结 `PublicExportIdentity { projectId, scopeId, qualifiedName }` 与 `UnifiedPublicApiIdentityVersion`；`unifiedModelTypes.ts` 的 `UnifiedPublicApiSnapshot` 升到 `schemaVersion: "2.0"`（任务 04）并新增 `identityVersion` + `scopeFingerprint`，任务 05 再升到 `"3.0"`（新增 `scope` + `coverage`，见 §3.4）；`UnifiedPublicApiExportEntry` 新增 `comparisonSignature: string | null`、`comparisonIndeterminateReason: string | null` 与 `identity`。**定位信息（`entryFile` / `reExportSource`）永远不参与身份**，`signature` 只用于展示、绝不用于判等。
- **语言侧唯一所有权**：`scopeId` 是可导入的逻辑作用域（TS 真实 `package.json` `exports` 键保留原值 `.`/`./...`，文件推导子路径带 `module:` 命名空间前缀以与真实包键严格不相交；Go 模块导入路径；Python 可导入模块路径），`qualifiedName` 携带全部区分符（Go 保留接收者指针标记 `(*Box[T]).Unwrap`、Python/TS 保留导出别名）。语言差异只允许出现在各自语言包的生产者中。TS 身份版本为 `ts-identity-1.6` 并作为 `StaticAnalysisProviderPort.factContextFingerprint` 注入缓存键，版本升级时旧快照由 `IDENTITY_VERSION_MISMATCH` 拒比、旧分析缓存自动失效。
- **比较器语言无关**：`src/modules/verification/domain/publicApiDiff.ts` 只读上述契约字段，**禁止按 `languageId` 分支**。索引前先做 fail-closed 校验：重复身份（`IDENTITY_COLLISION`）、比较签名不确定（`SIGNATURE_INCONCLUSIVE`）、schema / `identityVersion` / `scopeFingerprint` 不一致（`SNAPSHOT_SCHEMA_MISMATCH` / `IDENTITY_VERSION_MISMATCH` / `SCOPE_INCOMPARABLE`）与分析器或配置指纹不一致（`TOOLCHAIN_MISMATCH`）一律拒绝比较，绝不静默降级为「已变更」。
- **TS 规范化**：`src/languages/typescript/analysis/{tsTypeCanonicalizer,tsTypeMemberCanonicalizer,tsTypeModifiers,tsNamespaceCanonicalizer,tsExportTypeOnly}.ts` 从 `ts.Type` 图推导比较值（**禁止对打印文本做分隔符切分或排序**）：联合成员逐个规范化后按规范值排序；交叉、元组（编码 `readonly` 与 `ElementFlags` 区分必需 / 可选 `?` / rest `...` / variadic，未知标志 fail-closed 返回不确定原因）、`readonly` 数组（`readonly (T)[]` 与可变 `(T)[]` 区分）、类型实参、重载与参数列表保序；工作区非泛型/泛型 `class`、泛型 `interface` 与泛型类型别名完整结构展开（含类型参数约束/默认、类成员及类构造函数 `private`/`protected` 可见性与显式/隐式 `public` 等价、类/成员/构造签名 `abstract` 修饰符与 `<cycle:...>` 防环，外部/标准库引用保持紧凑具名引用）；对象属性按名排序并结合 `typeToTypeNode` 与继承基类语义识别 `Readonly<T>`、映射 `readonly`/`-readonly`、`as const` 与只读 getter；`export * as ns` 命名空间导出联合序列化值空间与类型空间、`export type * as ns` 标记 `category: "type"` 并以 `type-namespace` 序列化类型空间且对值成员保留 `type-only-value` 契约（保护下游 `typeof ns.<value>` 且与全覆盖声明一致），顶层入口与命名空间内统一经 `tsExportTypeOnly.ts` 的 `isModuleExportTypeOnly` 沿别名链与有界防环星号重导出可达图判定 `export type *` / `export *` barrel / `import type; export` 并剥离运行时值空间，顶层纯值符号的 type-only 导出统一输出 `type-only-value` 规范签名（无值无类型或未解析别名一律 fail-closed，绝不坍缩为 `"any"`），且全部以无宿主路径的 `module("<workspacePath>")` 标识（跨主仓/Worktree 逐字节一致）；字符串/数字/布尔字面量保留原文；节点与深度预算耗尽时返回显式不确定原因。
- **门禁原因码**：`gates/publicApiGate.ts` 新增 `API_IDENTITY_COLLISION` / `API_SIGNATURE_INCONCLUSIVE` / `API_SCOPE_INCOMPARABLE` / `BUILD_CONTEXT_UNRESOLVED`（均为 `inconclusive`，绝不伪装成 `passed`）。

### 3.4 Public API 保护范围与应用型项目预检（M28 任务 05 / M29）

- **范围契约唯一真相源**：`src/languages/contracts/apiScopeTypes.ts`（经 `languages/contracts/public.ts` 导出）冻结五模式 `ApiScopeMode`（`auto` / `package-exports` / `explicit-entries` / `all-exports` / `application`）、客户端请求 `ApiScopeRequest`、基线生成的**冻结逻辑范围** `ResolvedApiScope`（`logicalEntries` 为逻辑入口，`entryFiles` 仅定位信息；客户端禁止直接提供 `frozenScope`）、覆盖披露 `ApiCoverage`（按实际导出绑定精确计数与点名 `uncoveredExports`，多逻辑键共享同一文件时不虚增 `protectedCount`，**未知总数绝不换算成百分比**）、`normalizeApiScopeSelection()`（`entryFiles` 与 `scope` 互斥、冻结范围与客户端参数互斥）与 `API_SCOPE_CALLABLE_HINT` / `API_SCOPE_EXPLICIT_ENTRIES_HINT`（错误信息中提议的每个参数都必须真实可调用）。
- **入口解析唯一所有权（TS）**：`src/languages/typescript/runtime/{entryResolution,tsLogicalScope,packageExportsResolver}.ts` 是 TS Public API 入口解析与逻辑命名空间（真实 `package.json` `exports` 键 `.`/`./...` vs 文件推导 `module:` 前缀）的唯一实现，供 `analysis/tsPublicApiCollector.ts` 与 `transforms/renamePublicApiCheck.ts` 共用：四个 index 候选（含 `.tsx` / `.mts` / `.cts`）、显式入口、可静态确认的 `package.json` 包子路径；`all-exports` 同时保护所有非测试源模块与基线声明的可判定公开键；不可确定的条件（含缺 `default`、`null` 排除、多分支回退数组、多文件目标）/ 通配符（含 subpath 键通配符 `*` 与目标值通配符 `*`）/ dist 映射 / 不可读或非法 `package.json` 在 `auto` / `package-exports` / `all-exports` 下均输出 `PUBLIC_API_SCOPE_INDETERMINATE` 并要求显式入口。Go / Python 的范围生产者分别为 `languages/go/verification/goApiScope.ts` 与 `languages/python/verification/pythonApiScope.ts`。
- **快照 3.0**：`UnifiedPublicApiSnapshot` 新增 `scope: ResolvedApiScope` 与 `coverage: ApiCoverage`；候选捕获必须在基线冻结逻辑范围内重解析——删除基线入口 / 缩小范围（含 `all-exports` 删除基线声明的包键、或删除 Python 最后一个基线模块）返回 `PUBLIC_API_SCOPE_ENTRY_REMOVED`（门禁判 `BREAKING_PUBLIC_API_CHANGE` 失败），包内新增源文件保持可比较。`all-exports` 的深层源模块删除以 diff 中的 removed 导出呈现并阻断。
- **入口契约共享**：`src/adapters/contracts/publicApiScopeArgs.ts`（经 `adapters/contracts/public.ts` 导出 `PUBLIC_API_SCOPE_MODES` / `parsePublicApiScopeArgs` / `validatePublicApiScopeCombination` 等）是 CLI `--public-api-mode` / `--entry-files` 与 MCP `publicApiMode` / `entryFiles`（`adapters/mcp/schemas/common.ts` 直接复用，零双轨硬编码）的唯一参数真相源；空数组、越界、跨项目、模式冲突在入口即拒绝（零写入）。
- **预检阻断与披露**：必需 Public API 门禁而保护范围不可解析时，`workflows/execute-safe-step/{preflightCheck,baselineCapture}.ts` 在**任何工作树写入之前**返回 `blocked`（`PUBLIC_API_ENTRY_NOT_FOUND` / `BUILD_CONTEXT_UNRESOLVED` / `PUBLIC_API_APPLICATION_MODE` 等）；独立 `verify` 则诚实 `skipped` 并点名缺口、可用参数与写事务影响。`application` 模式在写事务中**仅在策略允许且显式绑定并授权替代验证（`--alternative-verification project_tests` / `alternativeVerification: "project_tests"`）**时才可进入事务，且仅在 `project_tests` 通过且 `provenance.targetBinding` 为 `"local"` 或 `"verified"` 时才允许提交（`public_api` 门禁自身始终保持 `skipped` + `PUBLIC_API_APPLICATION_MODE`，绝不改成 `passed`；详见 §3.7）。`modules/verification/gates/publicApiScopeDisclosure.ts` 是纯披露计算（模块内部文件，无新增跨模块依赖箭头）：默认 `auto` 对入口外导出按名披露 `uncoveredExports`，绝不把窄范围放行伪装成全覆盖。

### 3.5 统一只读预检、依赖边界与授权本地编译器（M30 任务 06 / 切片 30.1～30.3）

- **唯一只读验证计划真相源（30.1）**：`src/workflows/shared/{verificationPreflightTypes,verificationPreflightGates,verificationPreflightProbes,verificationPreflightPlan}.ts` 是 CLI `fasc doctor --explain-gates`、MCP `open_workspace(explainGates: true)`（保持 16 个 MCP 工具总数不变，未传 `explainGates` 时旧 JSON 键集 100% 向后兼容）与 `workflows/execute-safe-step/preflightCheck.ts` 共享的唯一只读 Tier 0 预检与验证计划生成器（`evaluateWorkspaceWriteBlockers`、`inspectDependencyPreflight`、`buildWorkspaceVerificationPreflightPlan`）。预检严格执行 Tier 0：零服务启动、零本地编译器执行、零依赖安装、零测试进程；通过纯 FS 探针 `src/platform/fs/staticTestManifestProbe.ts` 检查测试清单，遇到可执行测试脚本时标为 `requires_selection`（绝不猜测 npm script 的网络或服务行为）。
- **Worktree 依赖三项能力与受信查找边界（30.2 / D-06）**：`src/platform/fs/nodeDependencyLookup.ts` 是 `modules/sandbox/worktreeDependencyResolver.ts` 与 `languages/typescript/verification/tsWorktreeDependency.ts` 共用的纯 FS 依赖查找底座。`WorktreeDependencyContext` 与 `WorktreeDependencyContextSummary`（TS / Python / Go）分别报告三项能力：`staticResolution`、`runtimeResolution`、`isolatedRecovery` 以及脱敏的 `lookupSources` 与 `limitations`。支持项目根/仓根/带标记祖先 monorepo 提升、pnpm `.pnpm` 布局与受信仓根内 Windows Junction/symlink（经 `realpath` 校验）；越界出受信根的 Junction/symlink 一律 fail-closed 返回 `DEPENDENCY_RESOLUTION_UNAVAILABLE`，禁止搜索任意兄弟目录或共享可写 `node_modules`；未授权 `explicit-install` 0 spawn 拦截。
- **内置静态检查 + 独立授权本地编译器 + 可比性与诊断透明化（30.3 / D-07）**：
  - `ExecutionAuthorizationScope` 新增独立 `"local_toolchain_execution"`（配合可选 `additionalScopes` 与纯守卫 `isLocalToolchainAuthorized`），与 `project_test_execution`、`executable_config_execution` 严格隔离——原 `project_test_execution`（`--allow-exec`）绝不隐含本地编译器执行权限。
  - TS 默认走内置 Tier 0 静态检查（0 spawn）；仅在获 `local_toolchain_execution` 授权后经 `src/languages/typescript/verification/{tsLocalCompiler,tsLocalDiagnosticsParser}.ts` 通过受控 `platform/process/runProcess` 执行目标本地 `node_modules/typescript/bin/tsc`，且由 `workflows/shared/typecheckSourceSelector.ts` 保证写事务基线与候选严格同源。
  - `UnifiedDiagnosticsSnapshot` 新增 `comparability?: DiagnosticsComparabilityContext`（`toolchainSource` / `analyzerName` / `analyzerVersion` / `configFingerprintHash` / `dependencyContextHash`）；`typeCheckGate.ts` 在比较基线与候选前先调用 `checkTypeCheckComparability()`，任意项失配 fail-closed 返回 `inconclusive` + `TOOLCHAIN_INCOMPARABLE`。
  - 绝不静默忽略 `TS5107`：写事务同版本存量 `TS5107` 走既有存量 diff（`BASELINE_ERRORS_DISCLOSED`）；配置级无文件位置诊断显式指向相对 `tsconfig.json`（`position: null`，绝不伪造行号）；CLI `verify`/`refactor` 文本（`adapters/cli/typecheckFormatHelper.ts`）与 MCP / 脱敏证据统一展示 `toolchainSource`、`analyzerName@version`、诊断码与位置。

### 3.6 跨进程写协调锁根分离、故障恢复与单所有权释放（M30 任务 07 / 切片 30.6、34.5、B5、R2-02）

- **写锁协调根与会话状态根分离（30.6 / D-21）**：`src/platform/storage/stateDirectory.ts` 新增 `resolveLockCoordinationRoot()` 与专用测试覆盖键 `FASC_LOCK_COORDINATION_DIR`，严格忽略 `FASC_STATE_DIR`——同一 OS 用户的写锁默认落入 OS 用户级协调根（`<lockCoordinationRoot>/locks/<gitCommonDirHash>.lock.json`），而审计证据与只读快照缓存仍可按 `FASC_STATE_DIR` 分区。`src/composition/createStorageBackends.ts` 将两者分别注入。
- **规范 Git 仓身份（`git-common-dir`）**：`src/modules/sandbox/repoPreflight.ts` 的 `resolveCanonicalRepoIdentity()` 保留 `git rev-parse --show-toplevel`（供工作树 Git 操作）与 `git rev-parse --git-common-dir`（经 `realpathSync.native` 规范化后供所有写锁操作），确保同一仓在不同 `FASC_STATE_DIR`、路径别名（相对/大小写/symlink）或关联 Git Worktree（`git worktree add`）下竞争同一把写锁（`modules/sandbox` 与 `executeSafeRefactorStep` 保持 `REPO_WRITE_LOCKED`，MCP 写入工具统一对外映射为 `WORKSPACE_BUSY`），不同仓库仍并行不互斥。
- **所有权令牌、防误删与 fail-closed**：`src/platform/storage/{lockFileIo,fileRepoWriteLock,lockRecordClassifier}.ts` 为每条新锁写入唯一 `lockToken`；心跳续期改用无 `O_CREAT` 的 `open("r+")` 校验 `(txId, pid, lockToken)` 后原地更新，失去所有权即刻停表，杜绝被合法接管后的旧进程覆盖或释放新持有者锁；损坏/未识别锁分类为 `unknown_owner` 且**绝不自动删除**；协调根不可用时通过 `LOCK_COORDINATION_UNAVAILABLE` fail-closed 拒写。与旧版本并存时无法跨版本互斥，须停写升级；所有文档与提示明确隔离目录与子进程**不构成 OS 级安全沙箱**。
- **单所有权适配器与 Tree-sitter 释放（R2-02）**：`src/platform/treesitter/wasmRuntime.ts` 追踪活跃 `ManagedSyntaxTree` 并提供幂等 `dispose()`（释放后操作 fail-closed 返回 `RUNTIME_DISPOSED`，绝不重复释放已释放树）；`LanguageAdapter` 新增可选 `dispose?()`，裸 Python/Go 适配器仅释放自有 runtime、不触碰外部注入 runtime；`composition/createLanguageAdapters.ts` 的 `buildManagedLanguageRegistry()` 为默认 Python/Go 适配器共享单一 `TreeSitterRuntime` 并接入 `Application.dispose()` 统一幂等释放。
- **子进程树与 MCP stdio 退出确定性（B5）**：`src/platform/process/runProcess.ts` 在超时/取消路径等待在途 `killProcessTree` 完成后再 resolve，避免 Windows 孙进程尚未释放临时目录句柄即触发 `EPERM`；`src/adapters/mcp/server.ts` 监听 `process.stdin` 的 `end`/`close` 触发优雅 `shutdown()` 与 `Application.dispose()`；`src/composition/cliEntry.ts` 按需加载 `adapters/mcp` 以降低非 MCP 命令启动开销。

### 3.7 候选服务命中证明、按用途授权、环境白名单与 `application` 替代验证（M30 任务 08 / 切片 30.4、30.5、29.5，D-05）

- **按用途细分授权与环境白名单透传（30.4）**：
  - `ExecutionAuthorizationScope` 新增独立 `"candidate_build_execution"`、`"managed_service_execution"` 与 `"worktree_dependency_install"`，由纯守卫 `isCandidateBuildAuthorized` / `isManagedServiceAuthorized` / `isDependencyInstallAuthorized` 强制隔离；原 `"project_test_execution"` 不隐含任何新增权限，未授权路径 0 spawn 拦截。
  - `src/platform/process/envSanitizer.ts` 保持纯技术过滤并严格校验 `extraAllowedKeys` 键名语法（拒绝 `KEY=VALUE` / 空白 / shell 元字符），禁止全量继承宿主环境。
  - `src/modules/verification/domain/testTargetPolicy.ts` 拥有唯一保留键与透传策略：`validatePassEnvKeys` 在 Windows 上经大小写归一拦截 `PORT`/`HOST`/`BASE`/`BASE_URL`/`FASC_*` 及 profile 声明的自定义端口/地址键冲突；`src/adapters/contracts/testExecutionArgs.ts` 作为 CLI（`--pass-env`、`--test-target`、`--service-profile-id`/`--service-profile-file`、`--allow-build`/`--allow-managed-service`、`--alternative-verification`）与 MCP（`passEnv`、`testTarget`、`serviceProfile`、`allowCandidateBuildExecution`、`allowManagedServiceExecution`、`alternativeVerification`，保持 16 工具不变）的唯一入口契约真相源，严禁接受任意 shell 字符串。
  - 环境变量**值**绝不写入报告或 Evidence：`ProjectTestEnvironmentFingerprint.passedEnvKeys` 仅记录键名，`projectTestProvenance.ts` 与 `workflows/evidence/{pathRedactor,verificationSanitizer}.ts` 对透传宿主环境值做定向脱敏（`<redacted-env-value>`）。
- **长生命周期托管进程、回环见证代理与候选命中真证明（30.5 / D-05）**：
  - `src/platform/process/managedProcess.ts` 提供纯技术长生命周期原语（`shell: false`、有界输出、`AbortSignal`、`waitUntil` 与等待 `killProcessTree` 完成的幂等 `stop()`）；`src/platform/process/loopbackWitnessProxy.ts` 提供 `127.0.0.1` 回环端口分配（指定端口被占用时 fail-closed `PORT_IN_USE`，绝不误连旧服务）、回环 HTTP 探测与回环见证反向代理；`src/platform/fs/candidateFingerprint.ts` 计算包含未跟踪候选文件的确定性工作树内容指纹与测试前后受保护源码漂移比对。
  - `src/modules/verification/public.ts` 公开 `TestTarget`、`VerificationProvenance`、`ManagedServiceProfile` 及错误码 `TEST_TARGET_UNVERIFIED` / `CANDIDATE_DRIFT`，报告与 Evidence 增量携带脱敏 `provenance`。
  - 工作流 `workflows/shared/candidateServiceCoordinator.ts` + `workflows/execute-safe-step/candidateRunner.ts` 持有 `CandidateServiceLease { instanceId, stop() }`（由 `composition/createCandidateServicePort.ts` 装配 `startCandidateService`）：按序完成候选构建 → 独立回环端口启动并注入 `FASC_INSTANCE_ID`/`FASC_CANDIDATE_FINGERPRINT` → 就绪探测严格核验返回实例身份（拒绝普通 HTTP 200 伪就绪）→ 回环见证代理核验测试进程真实向候选实例发出了请求（拒绝测试忽略 `BASE` 退出 0 的假通过）→ 测试前后受保护源码漂移检查（触发即 `CANDIDATE_DRIFT` 回滚）→ `finally` 幂等停止服务与代理（早于 `tx.commit()`/`tx.rollback()`，且停止异常记入 `cleanupDiagnostics` 阶段 `"candidate_service_stop"` 不覆盖原始错误或真实事务结果）。`external-service` 无可信候选证明时一律 fail-closed 返回 `TEST_TARGET_UNVERIFIED`，绝不回退到任意现有服务。
- **`application` 模式替代验证证据绑定（29.5）**：
  - `workflows/execute-safe-step/applicationVerificationPolicy.ts` 与 `modules/verification/domain/testTargetPolicy.ts`（`evaluateApplicationAlternativeVerification`）共同强制：独立 `verify` 中 `public_api` 保持 `skipped`（`PUBLIC_API_APPLICATION_MODE`）；写事务中仅在策略允许且显式绑定并授权 `alternativeVerification: "project_tests"` 时才允许进入事务，且仅在 `project_tests` 通过且 `provenance.targetBinding` 为 `"local"` 或 `"verified"` 时才允许提交，同时 `public_api` 门禁自身始终保持 `skipped` + `PUBLIC_API_APPLICATION_MODE` 绝不改成 `passed`；未指定、未授权、目标 `unverified` 或测试失败一律预检阻断或回滚。

### 3.8 有预算行级 Diff 计量与可复核指纹绑定删除审批（M31 任务 09 / 切片 31.3、31.4，D-10 / D-11）

- **有预算行级 Diff 计量（31.3 / D-10）**：
  - `src/modules/patching/domain/changedLineDiff.ts` 实现纯领域有界行级编辑脚本计量 `measureChangedLines(before, after, budget)`：按 `maxBytes`（默认 2 MiB）、`maxLines`（默认 20,000 行）与 `maxSteps`（默认 2,000,000 步，可选 `maxEditDistance`）约束，先裁剪公共前后缀与无交集行再执行有界 Myers 算法，超预算 fail-closed 返回 `DIFF_BUDGET_EXCEEDED`。
  - 职责彻底分离：`hunkApplier.ts` 仅负责 hunk 定位、冲突（空/缺失/重复/重叠）与替换，不再计数；`patchComputation.ts` 对 `create` / `delete` / `replace_full` / `edit_hunks` 统一以最终前后文本调用 `measureChangedLines` 并按 `added + removed` 计费（相同修改走 `replace_full` 与 `edit_hunks` 严格同值，禁止按净长度差 `|new - old|` 计费）；`patchPlanner.ts` 汇总单文件与跨文件累计 `changedLines`、`addedLines`/`removedLines` 并继续强制既有默认 600 / 绝对上限 2000 行与文件数策略。
- **三层解耦的指纹绑定删除审批（31.4 / D-11）**：
  - **`modules/analysis`**：新增纯领域 `src/modules/analysis/domain/deletionRiskProfile.ts`（经 `modules/analysis/public.ts` 导出 `assessFileDeletionRisks`），输出每个待删文件的 `consumers`、`isZeroIncomingReferences`、`entryRole`（`standard` / `public_entry` / `dynamic_entry` / `config_or_plugin`）、`unknownIds`、`risks`、`riskReasons` 与 `requiresHumanApproval`；TS `tsUnknownScanner.ts` 补充检测动态 `require(nonLiteral)`、`Reflect.*` 与 `new Proxy()`。零入边与 `--allow-delete` 均绝不消除 `eval`/反射/动态入口/配置与插件角色/跨文件不可解析动态导入或图覆盖缺失风险。
  - **`workflows/execute-safe-step`**：`sessionApprovalCheck.ts`、`deletionApprovalRequest.ts` 与 `approvalVerifier.ts` 对带风险的 `delete` 操作要求 `scope.operation === "delete"` 人工审批，严格校验 **项目（`projectId`）、版本（`revision`）、文件路径（`file`）、当前内容指纹（`sourceFingerprint`/`contentFingerprint`）、操作类型（`"delete"`）与风险原因集（`riskReasons`）** 及非占位审签元数据；缺失审批阻断为 `HUMAN_APPROVAL_REQUIRED` 并随 `SafeRefactorBlockedOutcome.approvalRequest`（`autoApproved: false`）产出包含精确绑定字段、消费者/入口角色、风险摘要与审批模板的可读申请材料，指纹漂移或任一绑定失配即 `APPROVAL_FINGERPRINT_MISMATCH` / `APPROVAL_SCOPE_MISMATCH` 零写入失效。
  - **`modules/patching`**：零依赖 `modules/analysis`，仅通过 `patchPolicy.ts` `validateApprovedDeleteScope` 与 `ApplyVerifiedPatchInput.{approvedDeleteFingerprints, requiredDeleteApprovalPaths}` 在落盘前再次强制已批准删除范围与 `allowDeleteFiles` / 文件指纹策略。
  - **入口唯一真相源**：`src/adapters/contracts/approvalArgs.ts`（经 `adapters/contracts/public.ts` 导出）统一定义 `deleteApprovalScopeWireSchema` / `deleteApprovalScopeStrictSchema`，供 CLI `--approve-unknown`（`adapters/cli/{schemas,refactorArgs,refactorFormatter}.ts`）与 MCP `apply_verified_patch.approvedUnknowns`（`adapters/mcp/{schemas/patchSchemas,tools/patchTool}.ts`，保持 16 工具不变）共享。

### 3.9 多语言依赖事实、四图视图、告警截断安全与缓存一致（M32 任务 10 / 切片 32.1、32.2、32.4～32.6，D-11 / D-13 / D-14 / D-19）

- **可选导入细节与一等包边（32.1）**：`src/languages/contracts/rawAnalysisFacts.ts`（经 `languages/contracts/public.ts` 导出）增量定义 `ImportDetail { form, sideEffectOnly, relativeDepth?, position }`、`RawPackageDependencyFact { fromPackage, toPackage, sourceFile, detail? }` 与 `GraphView = "facts" | "files" | "runtime" | "packages"`；`RawFileDependencyFact.detail?` 与 `RawProjectAnalysisFacts.packageDependencies?` 向后兼容增量提供。
- **三语言事实修正（32.2 / 32.4 / 32.5）**：
  - **TypeScript**：`tsModuleSpecifierResolver.ts` + `tsDependencyFactExtractor.ts` + `tsImportUnknownScanner.ts` 完整覆盖 NodeNext `.js`→`.ts` 全局脚本副作用导入（`ts-side-effect-1/3`）、路径别名、字面量动态 `import()`（`form: "dynamic"`）与混合 value+type 原始多重边；禁止盲目字符串拼边，未解析内部依赖产出 `unresolved_import`；
  - **Go**：`goImportFactExtractor.ts` 严格复用任务 03 `GoBuildSelection` 产出一等包边 `packageDependencies`（`file -> package` / `package -> package`），彻底废弃把 `representativeFileByPackageDir` 冒充精确文件级引用的行为并显式标注 `fileLevelImpactIncomplete: true`；`goAnalysisSession.ts` 在隐式默认条件下披露 `cgoEnabled` 与宿主默认限制；
  - **Python**：`pythonImportFactExtractor.ts` 为每条导入补充 `relativeDepth`（相对导入层级 / 绝对导入 `0`）与动态导入/属性位置。
- **四视图分离与 `unknowns` 截断安全（32.4 / 32.5）**：
  - `src/modules/analysis/domain/graphViews.ts`（`projectDependencyGraphView`）严格分离 `facts`（原始多重边 + `detail`）、`files`（按端点去重并保留 `edgeKinds`）、`runtime`（去除纯 `type-only` 边）与 `packages`（一等包图），并单列 `selfLoops`（含 `nestedInCycleId`）与多节点 SCC；缺失请求粒度时 fail-closed 返回 `GRAPH_VIEW_UNAVAILABLE`（绝不静默替代），未传 `view` 时保持旧默认 JSON 键集向后兼容。
  - `src/modules/analysis/domain/unknowns.ts` 新增 `projectUnknownScanReport` 与 `summarizeUnknownsByCategoryAndDirectory`（仅用于 CLI `--unknowns-limit` / `--only-blocking` 与 MCP `get_dependency_summary` / `list_unknowns` 展示投影）；审批、删除风险画像与适应度门禁永远读取全量未截断 unknowns。
  - `src/adapters/contracts/graphViewArgs.ts` 为 CLI 与 MCP 的 `view` / `unknownsLimit` 共享真相源（MCP 保持 16 工具不变）。
- **持久化与 MCP 缓存一致性（32.6）**：`ANALYSIS_SNAPSHOT_ANALYZER_VERSION` 升至 `"2.2.0"` 以使旧缓存自动失效；`CachedProjectAnalysisSnapshot` 增量存储 `rawFacts`，各视图与 unknowns 展示投影均在缓存命中**之后**派生，避免写入截断数据或跨视图串读；MCP `readCache` 作用域经 `buildCanonicalCacheScope` 显式纳入 `view`/`unknownsLimit`/`onlyBlocking` 与 `analysisContextFingerprintDigest`。

### 3.10 受限 JavaScript 只读依赖图能力与混合仓去重（M32 任务 11 / 切片 32.3、32.6 JS，D-12）

- **编译器封口与独立装配**：受限 JS 工厂（`detector/jsProjectDetector.ts`、`runtime/managedJsProject.ts`、`analysis/{jsModuleResolver,jsDependencyFactExtractor,jsAnalysisSession}.ts`、`verification/jsUnsupportedPorts.ts`）驻留于 `src/languages/typescript/` 内部并保持 `runtime/` 垫底单向分层，经 `src/languages/typescript/public.ts` 导出 `JAVASCRIPT_CAPABILITY_MATRIX` 与 `createJavaScriptLanguageAdapter()`，由 `src/composition/createLanguageAdapters.ts` 注册为独立 `javascript` 适配器；`no-ts-morph-outside-ts-language` 与语言包隔离规则零放宽。
- **诚实能力矩阵与 `CAPABILITY_UNSUPPORTED` 强拒绝**：12 项能力矩阵中仅 `dependency_graph` 为 `"partial"`（`tier0_static`），其余 11 项全部为 `"unsupported"`（`typecheckSource: "none"`）；`modules/workspace` 将 JS 标为 `SupportLevel = "readonly_graph"`（绝不标为 `"full_control_plane"`）。`modules/analysis/analysisEngine.ts`、`workflows/execute-safe-step/changeAdapter.ts`、`workflows/verify-workspace/verifyWorkspace.ts` 及 JS 各未实现端口均显式返回 `CAPABILITY_UNSUPPORTED`，禁止空图冒充或静默降级。
- **解析语义与混合仓规范去重**：按 `.mjs`（ESM）、`.cjs`（CommonJS）与最近 `package.json#type` 决定模块模式，支持 ESM `import`/`export ... from`、静态字面量动态 `import()`、CJS 默认扩展名/目录索引/`package.json#main` 与词法作用域感知（局部遮蔽 `require` 不产出边或 `dynamic_require` 告警）；不可解动态表达式与缺失内部目标保留 `Unknown`；`workflows/analyze-workspace/graphDeduplicator.ts` 在混合 TS/JS 聚合时按规范 `WorkspacePath` 去重文件、边、自环与环（避免 `allowJs: true` 重复计数），`factContextFingerprint: "js-graph-1.0"` 纳入持久化与 MCP 缓存身份。

### 3.11 TypeScript 改写保真、只读切片私有闭包证据与显式闭包/普通类迁移（M33 任务 12 / 切片 31.5、33.1、33.2，D-09 / D-11 / D-17）

- **局部样式与注释归属保真（31.5 / D-17）**：
  - `src/languages/typescript/transforms/styleAndCommentFidelity.ts` 统一检测并保留源/目标/消费者文件的 UTF-8 BOM、CRLF/LF 换行、单双引号、分号、缩进、尾随换行、文件头与 JSDoc；禁止用全仓格式化掩盖 Diff；对紧贴声明无空行分隔的文件头/指令、归属不明的语句间注释或行尾内联指令一律 fail-closed 拒绝为 `COMMENT_OWNERSHIP_UNCLEAR`。
  - `src/platform/fs/atomicWrite.ts`（`preserveLineEndings` 与 `computeContentFingerprint`）与 `planExecutionHelpers.ts` 对齐 UTF-8 BOM 规范化指纹并在写回时对 `moveSymbol` 与 `renameSymbol` 均保留原文件 BOM 与行尾。
- **只读切片私有闭包与风险证据（33.1）**：
  - `src/modules/analysis/domain/sliceClosureCandidateBuilder.ts`（经 `refactorSliceAdvisor.ts` 与 `modules/analysis/public.ts` 增量导出 `SliceClosureCandidate` / `SliceClosureRiskSignal`）在零文件写入前提下，为 `getRefactorSlice` 报告增量提供 `advice.closureCandidates`（每个导出符号的内部引用者、独占私有依赖闭包、共享私有依赖、模块可变状态依赖、环 ID、预估提取行数、风险信号与精确证据位置）。
- **显式有界私有闭包与普通类迁移（33.2 / D-09）**：
  - `src/languages/contracts/transformTypes.ts` 增量扩展 `MoveClosureOptions`、`PlanMoveSymbolInput.{closure?, allowPlainClass?}`、`MoveSymbolPlanPayload.{movedPrivateSymbols?, closure?, allowPlainClass?}` 与错误码 `COMMENT_OWNERSHIP_UNCLEAR` / `SHARED_PRIVATE_DEPENDENCY` / `CLOSURE_LIMIT_EXCEEDED` / `CIRCULAR_INITIALIZATION_BLOCKED`；默认保守行为保持不变（未显式开启时私有依赖仍报 `PRIVATE_DEPENDENCY_BLOCKED`，类仍报 `UNSUPPORTED_SYMBOL_KIND`）。
  - `src/languages/typescript/transforms/privateClosureAnalyzer.ts` 与 `supportChecker.ts` / `semanticGuards.ts` / `importRewriter.ts` / `consumerImportRewriter.ts` 仅迁移可证明归属唯一、未超 `maxSymbols` 且初始化顺序可保持的私有依赖，共享私有依赖、循环/前向初始化、可变状态、装饰器、抽象类、`static {}` 块及非纯静态字段初始化一律显式拒绝；CLI（`--include-private-closure` / `--closure-max-symbols` / `--allow-plain-class`）与 MCP（`apply_safe_refactor_step.{closure, allowPlainClass}`，保持 16 工具不变）透传至同一工作流事务与回滚防线。

### 3.12 可回滚组合变更与基线驱动的结构目标验证（M33 任务 13 / 切片 33.5、33.6，D-18 / U-02）

- **单项目单意图组合变更计划与单 Worktree 原子执行（33.5）**：
  - `src/workflows/execute-safe-step/{compositeChangeTypes,compositeChangeMerge,compositeChangePlan,compositeSubStepRunner,compositeChangeExecutor}.ts` 复用既有多文件 `verifiedPatch` 与原生变换，在组合根经 `readFileFingerprint` 窄端口注入（保持 `workflows-layer-isolation` 零违规）下冻结原始文件指纹、步骤 DAG 依赖（拒绝自环/循环依赖）、每步读写集与累计变更预算（`maxTotalFiles` / `maxTotalChangedLines`）；兼容的无重叠且基线指纹一致的同文件 `edit_hunks` 合并为唯一最终操作，冲突并发写、指纹冲突与任何形式混批 `lock_behavior` / 测试文件编辑（`mode: "lock_behavior"` / `intent: "add_characterization_tests"` / `allowTestFileEdits` / `isTestFilePath`）一律 fail-closed 返回 `CHANGESET_CONFLICT`。
  - 执行期先校验冻结基线指纹，再在**单一受锁 Git Worktree** 内按拓扑顺序逐步复核前置与语法（并校验步间中间指纹防绕过）、步间与末步后检查 `AbortSignal` 取消、末尾统一运行全套必需验证门禁并产生**单次原子提交**（合并收据中的所有真实变更路径进入暂存集）；第 N 步失败、终验失败、步间取消、跨项目或状态漂移均完整回滚且零半提交、零孤儿 Worktree。
  - **当前触达面**：`compositeChangeset` 与 `structuralGoal` 当前经公开应用层接口 `Application.executeSafeRefactorStep` 及 `workflows/execute-safe-step`（`planCompositeChangeset` / `executeSafeRefactorStep`）触达，CLI `refactorFormatter.ts` 已同步支持组合计划文本格式化；既有 CLI 子命令与 MCP 16 工具对外 Wire Schema 保持不变。
- **基线驱动防作弊 `StructuralGoal` 验证（33.6）**：
  - `src/modules/verification/domain/{structuralGoalEvaluator,structuralGraphGoalEvaluator}.ts` 与 `architectureFitnessDiff.ts` / `architectureFitnessGate.ts` 新增 `StructuralGoal`（`intent: "extract_function" | "split_module" | "decouple_class"`，`metric: "max_complexity" | "cycle_count" | "cross_boundary_edges"`，`baseline` 严格由真实基线快照计算并审计忽略调用方自报值）与违规码 `STRUCTURAL_GOAL_UNMET`。
  - `modules/analysis` 增量在 `ArchitectureFitnessSnapshot` 提供 `dependencyEdges`，工作流 `symbolMetricsCapture.ts` 复用既有 `extractRefactorSlice` 为基线与候选采集目标符号、拆出函数与受影响文件符号级复杂度；纯搬文件未降复杂度、把复杂度转嫁给既有辅助符号、删除目标或受影响生产代码行数骤降（<25%）、改统计范围导致未触碰基线文件从候选快照消失或基线/候选度量不可比一律 `STRUCTURAL_GOAL_UNMET` 阻断并如实报告原因；`workflows/evidence/verificationSanitizer.ts` 完整保留并脱敏 `structuralGoalEvaluation`。

### 3.13 受限结构拆分闭环：`extract_function`、`split_module` 与 `decouple_class`（M33 任务 14 / 切片 33.3、33.6，D-09 / D-18）

- **受限原生 `extractFunction` 可选窄端口（14A）**：`src/languages/contracts/extractTransformTypes.ts`（经 `languages/contracts/public.ts` 导出）冻结 `PlanExtractFunctionInput` / `ExtractFunctionTransformPlan` / `ExtractFunctionTransformReceipt` 与可选窄端口 `NativeTransformProviderPort.planExtractFunction?`（仅 TypeScript 实现，不向 Python/Go 塞空实现），新增错误码 `UNSAFE_CONTROL_FLOW` / `INVALID_EXTRACT_RANGE` / `EXTRACT_TYPE_INFERENCE_FAILED`。TS 侧 `src/languages/typescript/transforms/{extractRangeResolver,extractClassGuards,extractCommentBoundary,extractControlFlowGuards,extractScopeUsage,extractTypeInference,extractSafetyAnalyzer,extractPlanner}.ts` 仅允许单入口连续语句、显式类型推导输入与 0 或 1 个可表达输出，严格保留局部样式与注释归属。
- **共享组合入口契约与 `split_module`（14B）**：`src/adapters/contracts/compositeChangesetArgs.ts`（经 `adapters/contracts/public.ts` 导出）成为 CLI `fasc refactor composite --plan-file`（`adapters/cli/compositeCommand.ts`）与 MCP `apply_safe_refactor_step(operation: "compositeChangeset")`（`adapters/mcp/{schemas/refactorSchemas,tools/refactorTool}.ts`，保持 16 工具不变）的唯一组合变更与 `StructuralGoal` 契约真相源；同时打通 `fasc refactor extract --verify-complexity-drop` CLI 入口与 `structuralGraphGoalEvaluator.ts` 的图目标行为行数滞留防线（<25% 拦截）。
- **保守式 `decouple_class` 无状态职责提取与守卫（14C）**：`extractClassGuards.ts` 与 `extractControlFlowGuards.ts` 对类方法提取实施 fail-closed 守卫——装饰类/方法/参数拒绝为 `UNSUPPORTED_DECORATOR`，重载方法拒绝为 `UNSUPPORTED_FUNCTION_OVERLOAD`，动态 `this[key]` / `Reflect.*` / `new Proxy(...)` / `new Function(...)` / 动态 `import()` / `Object.defineProperty` / `Object.setPrototypeOf` 拒绝为 `UNSAFE_DYNAMIC_USAGE`，`this.<field>` 与 `super` 保持 `UNSAFE_CONTROL_FLOW`；通过单 Worktree 组合 `extractFunction` + `moveSymbol` 并绑定 `StructuralGoal(intent: "decouple_class", metric: "max_complexity")` 保持调用方与 Public API 零破坏，同时强制行为测试锁定（`lock_behavior`）在独立前置事务中完成（混批即 `CHANGESET_CONFLICT`），纯类搬迁被 `STRUCTURAL_GOAL_UNMET` 拦截，破坏类公开签名被 `PublicApiGate` 拦截。7 个业务模块保持零新增跨模块依赖箭头。

### 3.14 TypeScript ESLint 接入与外部检查 fail-closed 漂移防护（M34 任务 17 / 切片 34.1、34.2，D-16）

- **工具选择、共存防双计与解析器解耦（34.1）**：`src/languages/typescript/verification/tsExternalLintCheck.ts` 统一 TS lint 工具选择并确定共存优先级 **`oxlint` > `biome` > `eslint`**（单次仅激活 1 个 linter，避免同一规则/发现双计），同时支持经 `TsExternalLintCheckOptions.preferredTool`（及 `composition/createLanguageAdapters.ts` `CreateLanguageRegistryOptions.typescript`）与语言无关契约 `ProbeExternalCheckInput` / `RunExternalCheckInput.preferredTool` 显式指定单一工具（零核心语言分支）。`tsEslintParser.ts` 仅解析 ESLint `--format json` 结构化输出并脱敏工作区外路径；`tsEslintConfigDetector.ts` 纯 FS 检测 flat（`eslint.config.{js,mjs,cjs,ts,mts,cts}`）与 legacy（`.eslintrc*` / `package.json#eslintConfig`）配置、插件/解析器/继承与级联祖先风险、SHA-256 配置指纹及受信根内 `node_modules/eslint/bin/eslint.js`；`tsEslintRunner.ts` 强制传 `--format json --no-cache --no-error-on-unmatched-pattern`（严禁 `--fix`、缓存写入、自动安装与联网，legacy 配置注入 `ESLINT_USE_FLAT_CONFIG=false`）。
- **未授权 0 spawn 与 fail-closed 净新增门禁（34.2）**：可执行配置、插件风险或本地 `node_modules/eslint` 执行均须显式 `executable_config_execution` 授权（`isExecutableConfigAuthorized`；`project_test_execution` 绝不可替代）；`workflows/execute-safe-step/externalChecksCollector.ts` 向 `probe` 传递语言无关已授权工具集并在基线/候选 `runCheck` 锁定同一 `preferredTool`，未授权时探测与执行全程 0 spawn 并返回 `EXECUTABLE_CONFIG_AUTH_REQUIRED`。`modules/verification/domain/externalDiagnosticDiff.ts` 语言无关核验基线/候选的 `toolVersion` / `configPath` / `configFingerprint` / `truncated`，`externalChecksGate.ts` 对配置漂移、JSON 截断、解析异常或非 `0 | 1` 退出码一律 fail-closed 返回 `status: "inconclusive"`（`TOOLCHAIN_INCOMPARABLE` / `EXTERNAL_CHECK_FAILED`），绝不伪装为 0 问题放行，并将工具来源与局限透传至顶层 `limitations`。

### 3.15 统一产品版本源、打包白名单、Codex TOML 客户端适配与真实 stdio 协议闭环（M34 任务 18 / 切片 34.3、34.4、34.5 协议，D-20 / U-05）

- **唯一产品版本源与协议版本解耦（34.3）**：`src/composition/productVersion.ts` 通过 `import.meta.url` 相对解析读取并校验 `package.json#version`（与 `process.cwd()` 解耦，损坏或缺失 fail-closed 抛错），由 `createApplication()` 注入 `Application.productVersion` 并透传至 CLI（`adapters/cli/runCli.ts`）与 MCP（`adapters/mcp/server.ts` `serverInfo.version`），全仓移除硬编码 `"0.1.0"`。分析器版本（`ANALYSIS_SNAPSHOT_ANALYZER_VERSION = "2.2.0"`）、持久化缓存格式（`"1.0"`）、Evidence（`"1.0"`）、SARIF（`"2.1.0"`）与 Public API 快照（`"3.0"`）保持各自独立演进。`package.json` `files` 白名单包含 `dist`（含 `dist/platform/treesitter/wasm/tree-sitter-{python,go}.wasm`）、`README.md`、`LICENSE`、`SECURITY.md`、3 份运行文档、4 份已冻结 ADR 与 `.agents/skills/monolith-refactor/SKILL.md`，零测试/夹具/规划文档泄漏。
- **Codex TOML 配置适配与写失败恢复（34.4）**：`workflows/setup/types.ts` 扩展 `VERIFIED_SETUP_CLIENTS = ["claude", "cursor", "codex"]` 与 `ClientId` 并新增 `INVALID_TOML`；`platform/config/{clientPaths,tomlSectionScanner,tomlConfigMerge,fileClientConfigStore}.ts` 负责实际格式解析与落盘（Codex 默认 `$CODEX_HOME/config.toml` 或 `~/.codex/config.toml`，`[mcp_servers.<name>]` 表），以 `smol-toml` 为严格解析与往返语义校验预言机实现行级注释/无关节/CRLF 保真修改，原子写或重命名失败时自动校验并从备份恢复原配置。`workflows/setup/setupClient.ts` 经 `ClientConfigStorePort.planTomlConfigMerge` 路由 Codex，**绝不将非 JSON 文件交给 `jsonMerge.ts`**；`claude` 与 `cursor` 保持既有 JSON 路径与 JSONC 防护。
- **MCP 契约错误面与真实 stdio 协议闭环（34.5 协议 / `R1v-03`）**：`src/adapters/mcp/tools/patchContractTools.ts` 将 `get_patch_fingerprint` 内部严格校验失败对齐 `apply_verified_patch`（输出含 `issues[{pointer,code,message}]` 的 `INVALID_ARGUMENTS`），清晰区分 MCP SDK `-32602` 线协议先期拒绝、内部结构化参数校验与业务错误（`INVALID_FILE_PATH` 等）。真实 stdio 协议 E2E（`tests/e2e/mcpStdioProtocol.e2e.test.ts`）从 `tools/list` 动态枚举全部 16 工具，验证握手版本、参数错误、全量只读、审批拒绝、dry-run、未授权 0 执行、提交/回滚、并发 `WORKSPACE_BUSY`、取消、重启证据持久化与缓存失效及逐行纯 JSON-RPC `stdout`；真实 LLM Agent 多轮使用实验明确留交任务 19。

---

## 4. 双门禁与排除说明

- **耦合门禁（`npm run lint:arch`）**：`dependency-cruiser`（`.dependency-cruiser.cjs`）校验全局无环、层间隔离、`public.ts` 封装、`no-ts-morph-outside-ts-language`、`no-language-subdomain-mesh`、`no-direct-write-module-runtime-import` 与 `src/integrations/` 四条隔离规则（`integrations-isolation`、`integrations-root-isolation`、`no-core-import-integrations`、`no-integrations-deep-import`），并检查 `src/**/public.ts` 禁止 `export *`。
- **共享入口契约目录守卫（M28 任务 01 预冻结，M28 任务 02 落地）**：`src/adapters/contracts/`（唯一持有 patch 操作联合、结构化 RFC 6901 JSON Pointer 错误与派生的 JSON Schema / 示例 / 帮助）已由四条 `error` 规则锁死——`adapters-contracts-isolation`（仅允许依赖自身、`src/shared/`、`src/languages/contracts/public.ts`、`src/modules/patching/public.ts`）、`adapters-contracts-type-only`（对 `languages/contracts/public.ts` 与 `modules/patching/public.ts` 只允许 `type-only` 导入）、`no-core-import-adapters-contracts`（除 `src/adapters/` 外全仓禁止导入该目录）、`no-adapters-contracts-deep-import`（外部仅允许导入 `src/adapters/contracts/public.ts`）。规则正反双向由 `tests/architecture/arch-guard.test.ts` 验证（含任务 02 新增的 7 个命中具体规则名的非法依赖夹具与 1 个合法装配正例）。
- **内聚与复杂度门禁（`npm run lint`）**：ESLint 强制 `no-explicit-any`、`ban-ts-comment`、`no-empty`、`complexity <= 15`、`max-lines-per-function <= 70`、`max-lines <= 350`。
- **覆盖率门禁（`npm run test:coverage`）**：V8 覆盖率强制全局与 10 个核心目录阈值（`sandbox`、`patching`、`typescript/transforms`、`execute-safe-step`、`languages/registry`、`languages/python`、`languages/go`、`modules/sarif`、`integrations`、`modules/verification`）。
- **显式排除边界**：`fixtures/` 与 `tests/` 被 `.dependency-cruiser.cjs` 与 `tsconfig.build.json` 排除；`fixtures/regression/` 下的最小合成回归夹具同时被 `tsconfig`、`eslint`、`vitest` 与 `depcruise` 排除。

---

## 5. v2.2 明确非目标与诚实边界

- 仅声明支持 TypeScript、Python 与 Go 三种控制平面语言（其他语言仅纳入 `StackInventory` 标为 `inventory_only`，写操作一律 fail-closed）。
- Python 与 Go 原生 `moveSymbol`/`renameSymbol` 当前为 `unsupported`（统一通过 `apply_verified_patch` 闭环）。
- 持久化分析快照缓存严格落入 OS 状态根目录 `<stateRoot>/cache/<repoHash>/`（绝不向目标仓库写入任何缓存文件），脏工作树自动旁路，写事务提交/回滚后立即失效，损坏或未知 schema 自动 fail-closed 删除重建；携带外部 SARIF 输入或开启 `includeDeadCode` 时严格隔离/旁路 MCP 读缓存，绝不返回脏读。
- 外部检查器（`oxlint`/`biome`/`eslint`/`depcruise`/`ruff`/`tach`/`golangci-lint`/`opengrep`）与死代码探测器（`knip`/`deadcode`）严格执行只读无目标仓缓存污染策略；缺失工具诚实降级为 `TOOL_NOT_AVAILABLE` / `skipped` 并透传顶层 `limitations`；涉及加载目标仓可执行 `.js`/`.cjs`/`.mjs`/`.ts` 配置文件或插件的工具未经显式 `ExecutionAuthorization` 0 spawn 拦截（`EXECUTABLE_CONFIG_AUTH_REQUIRED`）；解析异常、输出截断、配置漂移或非预期错误退出一律 fail-closed 报 `inconclusive` 并透传顶层 `limitations`，绝不伪装成 0 问题。
- 不声称子进程或 Git Worktree 构成操作系统级安全沙箱。
- 不声称有限测试、静态 AST 签名或 Public API 对比可以数学证明“100% 零行为变化”。
- 未经用户显式授权，绝不运行目标仓库测试套件、依赖安装、lifecycle scripts 或可执行外部工具配置，绝不自动 `git push` 或破坏性清理用户仓库。

### R4.1

写工作流携带预检时读到的 SHA 和分支。Sandbox 取得仓库锁后在分配工作树前重新核对，漂移返回 REVISION_MISMATCH 并释放锁。底层独立事务仍可不指定预检基点。

### R4.2

CLI/MCP 共享 compositeChangeset 审批范围（项目、revision、planFingerprint）。身份 v2 包含合并前后完整步骤和生效总预算，执行使用分离副本。旧 verifiedPatch 审批不再匹配组合步骤，沿用 APPROVAL_SCOPE_MISMATCH。

### R4.3

patching/public.ts 公开只读 createChangeMeter，通过 composition 注入。每个工作树独立保存首次修改前内容，按步骤和验证完成后复核相对初始版本的净行差分。默认为不同写入文件计数，包括原生计划附带的消费者。已审批范围扩张和预算或读取失败终止事务。

组合工作流把已计量的路径和前后指纹经 `CommitTransactionInput.measuredFiles` 传给 sandbox。暂存后，sandbox 通过 platform/git-cli 的 `readStagedDelta` 和 `readBlobText` 核对相对事务基点的完整 Git 树差分。仅接受普通文件，拒绝未经计量的路径、权限变化、含 NUL 或无法可靠解码的内容。文本指纹沿用 UTF-8 BOM 和 CRLF 归一化规则。临时提交后，`readCommitIdentity` 再核对树和唯一父提交。核对失败返回 `VERIFIED_CANDIDATE_MISMATCH`，由工作流回滚。快进使用已检查的提交 SHA。

该检查复用现有模块依赖。Git 对象读取受输出限额约束。没有传入计量清单的单步事务仍沿用原有验证范围。仓库锁约束遵循锁协议的写入方，无法隔离任意外部进程。

### R4.4

适应度按强连通分量判定，候选成员须属于同一基线分量，Go 优先使用包身份。环总数限制和要求减少环的策略继续生效。

### R4.5

CLI `--require-full-toolchain` 与 MCP `requireFullToolchain` 只保留既有必需门禁的强制性，不授予执行权限。默认策略兼容。静态预检列出初始必需项，实际验证和 Evidence 的 `policyDisclosure` 列出有效必需项与降级项。

入口契约 `resolveVerificationMode` 统一解析 CLI `--verification-mode standard|strict` 与 MCP `verificationMode`。默认 standard，strict 等价于将原工具链开关置为 true。两种写法同时出现必须一致，未知值或冲突在调用工作流前拒绝。CLI 覆盖 verify、patch 与重构命令，MCP 覆盖 apply_verified_patch 和 apply_safe_refactor_step。

### R4.6

仅按本次受控进程的限长输出提取执行证据，Go 使用 `go test -json -count=1`。显式零执行或全跳过失败。严格模式、lock_behavior、应用替代验证缺少可靠计数时不放行。普通模式仅有退出码时披露 TEST_COUNT_UNVERIFIED。输出摘要依赖运行器如实汇报，不能证明断言有效。

### R4.7

MCP 对未覆盖完整清单和契约的 content-hash 仅复用符号、引用、切片查询。发现、分析、规划和评估旁路整份报告缓存，独立的项目源码快照仍可复用。Git 缓存键同时绑定分支和 SHA，脏树继续旁路。
