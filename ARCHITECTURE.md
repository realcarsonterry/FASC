# ARCHITECTURE.md — `fasc` 活架构文档

> 本文档与 [AGENTS.md](./AGENTS.md) 保持一致，记录 `fasc` 的模块拓扑、单向依赖规则、公开 API 契约与 v1 边界。若文档与代码发生冲突，以代码为准并同步修正文档。

---

## 1. 模块拓扑

```text
src/
├── shared/                 # 极小值对象（WorkspacePath, SymbolId, LanguageId, ProjectUnitId, Result），零外部依赖
├── platform/               # 纯技术底座（无业务规则，可被多模块复用）
│   ├── fs/                 # 路径边界校验、防穿越/防符号链接逃逸、双路径坐标系、原子写入
│   ├── process/            # 受控 spawn（shell:false、超时杀进程树、输出截断、env白名单）
│   ├── git-cli/            # 纯 git 命令封装（不含事务状态机与业务策略）
│   ├── config/             # 客户端配置文件读写与备份
│   ├── storage/            # OS 状态根目录、无共享索引原子持久化与跨进程文件写锁
│   └── treesitter/         # 纯 JS/WASM Tree-sitter 运行时（显式工厂缓存、幂等 dispose）与只读 AST 原语
├── languages/              # 多语言契约真相源、显式注册表与语言包（跨包仅允许经由 public.ts 访问）
│   ├── contracts/          # 唯一跨语言只读 DTO、能力矩阵、原始事实、原生变换契约与 5+1 异步窄端口（仅依赖 shared/）
│   ├── registry/           # 零全局状态语言注册表工厂与能力查询校验（仅依赖 shared/ 与 contracts/public.ts）
│   ├── typescript/         # TypeScript 完整语言包（runtime/ + detector/ + analysis/ + patchSupport/ + verification/ + transforms/）
│   └── python/             # Python 语言包（P4 已交付 L1 只读事实分析：runtime/ + detector/ + analysis/；L2 留待 P5）
├── modules/                # 5 个高内聚业务模块（跨模块仅允许经由 public.ts 访问；全语言无关）
│   ├── workspace/          # 工作区身份、多语言项目发现聚合、健康检查、revision 指纹
│   ├── analysis/           # 语言无关异步分析引擎（Tarjan SCC、指标/热点、规划/工单、切片聚类建议）
│   ├── patching/           # 语言无关受控多文件补丁引擎（refactor / lock_behavior 双模式、爆炸半径与异步语法校验）
│   ├── sandbox/            # Git Worktree 事务状态机、仓库写锁、提交/回滚/盘点
│   └── verification/       # 能力感知验证策略、Typecheck / Public API / Fitness / Project Test 门禁与报告
├── workflows/              # 跨模块用例编排 + 轻量 Evidence 记录（拥有窄端口）
├── adapters/
│   ├── cli/                # 薄 CLI 入口（参数校验、调用 workflows、格式化、退出码）
│   └── mcp/                # 薄 MCP 入口（Zod 校验、调用 workflows、协议输出、stderr 日志）
└── composition/            # 唯一组合根（装配具体基础设施实现，不含业务逻辑）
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
| `src/composition/` | 各层具体实现与 `public.ts`（唯一装配根） | 禁止循环依赖、禁止跨模块与 `languages/` deep import、禁止直接导入 `ts-morph`/`typescript` |

### 已登记的跨模块单向依赖

- 当前里程碑（M19A / P4）：**无**（`modules/workspace`、`modules/analysis`、`modules/patching`、`modules/sandbox` 与 `modules/verification` 5 个业务模块彼此零直接耦合，且本阶段零修改 `src/modules/`；全仓除 `src/languages/typescript/` 外零 `ts-morph`/`typescript` 导入，由 `no-ts-morph-outside-ts-language` 永久锁死；`adapters/cli` 与 `adapters/mcp` 彼此零导入）。若后续某业务模块确需直接依赖 `workspace/public.ts`，必须在此处登记单向箭头。

### 当前真实模块依赖图（M19A / P4）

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
  wfPorts --> wsPub["modules/workspace/public.ts"]
  wfPorts --> anPub["modules/analysis/public.ts"]
  wfPorts --> ptPub["modules/patching/public.ts"]
  wfPorts --> vfPub["modules/verification/public.ts"]
  wfPorts --> platProc["platform/process"]
  createApp --> sbPub["modules/sandbox/public.ts"]
  createApp --> platCfg["platform/config"]
  storageBackends --> platStore["platform/storage"]
  createApp --> wfAnalyze["workflows/analyze-workspace"]
  createApp --> wfSymbols["workflows/inspect-symbols"]
  createApp --> wfPlan["workflows/plan-refactor"]
  createApp --> wfVerify["workflows/verify-workspace"]
  createApp --> wfEvidence["workflows/evidence"]
  createApp --> wfSafeStep["workflows/execute-safe-step"]
  createApp --> wfMaint["workflows/sandbox-maintenance"]
  createApp --> wfSetup["workflows/setup"]
  wfAnalyze --> wfShared["workflows/shared"]
  wfSymbols --> wfShared
  wfPlan --> wfShared
  wfVerify --> wfShared
  wfSafeStep --> wfShared
  wfPlan --> anPub
  wfVerify --> vfPub
  wfSafeStep --> wfEvidence
  wfSafeStep --> vfPub
  wfMaint --> wfEvidence
  wsPub --> platFs["platform/fs"]
  wsPub --> platGit["platform/git-cli"]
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
  pyLang --> platTs["platform/treesitter"]
  pyRuntime --> platFs
  pyRuntime --> platTs
  langReg --> contracts["languages/contracts/public.ts"]
  contracts --> shared["shared"]
```

- **已落地模块与算法说明**：
  - `src/shared/`：`Result<T, E>`、品牌值对象 `WorkspacePath`（工作区相对 POSIX 路径）、`LanguageId` / `ProjectUnitId` / `ProjectRootPath`、`ExecutionTier` / `GraphGranularity`、纯 POSIX 路径坐标辅助 `joinProjectRelativePath` / `isPathInsideProjectRoot`，以及向后兼容 `sym:v1` 的跨语言 `SymbolId`（`sym:v1|<path>|<kind>|<name>[|<disambiguator>]`，零行号依赖、零外部依赖）。
  - `src/languages/`：
    - `contracts/`（`capabilityTypes.ts`、`projectUnitTypes.ts`、`unifiedModelTypes.ts`、`rawAnalysisFacts.ts`、`transformTypes.ts`、`languagePorts.ts` 与显式具名出口 `public.ts`）：全仓唯一跨语言只读 DTO、5 类标准逃生舱分类、能力矩阵、原始分析事实（含 `ExtractSliceFactsInput.knownCycles`）、原生变换计划/回执/错误契约，以及 5+1 全异步正交窄端口，严格仅依赖 `src/shared/`；
    - `registry/`（`languageRegistry.ts` 与显式具名出口 `public.ts`）：纯工厂 `createLanguageRegistry(adapters)`（零模块级可变状态、重复 `LanguageId` 与端口归属不一致 fail-closed 拒绝、确定性只读排序快照与结构化 `requireCapability` 校验），严格仅依赖 `src/shared/` 与 `src/languages/contracts/public.ts`；
    - `typescript/`（完整 5 端口语言包，`public.ts` 导出 `createTypeScriptLanguageAdapter()`，严守 `no-language-subdomain-mesh` 与 `no-ts-morph-outside-ts-language`）：
      - `runtime/`（迁自原 `platform/ts-project/` 全部 6 文件：隔离 `ts-morph` Project、只读 `node_modules` 回退宿主、路径脱敏、符号索引与写后语法校验）；
      - `detector/`（`tsconfig.json` 发现与 `ProjectUnitDescriptor` 生成）；
      - `analysis/`（10 个原始事实采集器 + `tsAnalysisSession.ts` 异步 `StaticAnalysisProviderPort`——仅提取原始事实与 `knownCycles` 环内符号边，零 Tarjan/热点/规划/聚类逻辑）；
      - `patchSupport/`（异步 `SyntaxAndPatchSupportPort`）；
      - `verification/`（`package.json#scripts.test` 与无 shell `npm-cli.js` 探测）；
      - `transforms/`（迁自原 `modules/refactoring/` 的 TS `moveSymbol`/`renameSymbol` 规划、重写、本地逆序回滚与异步 `NativeTransformProviderPort`）。
    - `python/`（P4 / M19A 交付 L1 零执行只读事实分析闭环，`public.ts` 导出 `PYTHON_LANGUAGE_ID`、`PYTHON_CAPABILITY_MATRIX` 与 `createPythonLanguageAdapter()`，严守 `no-language-subdomain-mesh`、`no-cross-language-import` 与 `no-language-import-modules`）：
      - `runtime/`（`pythonConfigParser.ts` 基于 `smol-toml` 解析 `pyproject.toml` 与 `src/`/扁平布局、`pythonFileScanner.ts` 有界防符号链接逃逸扫描与严格 UTF-8 解码、`pythonProjectContext.ts` 集中管理与幂等释放 `ManagedSyntaxTree`、`pythonPhase4StubPorts.ts` P4 诚实 fail-closed 写后/验证桩端口）；
      - `detector/`（`pythonProjectDetector.ts`：`pyproject.toml` > `setup.cfg` > `setup.py` > `requirements.txt` 按目录去重、忽略虚拟环境与缓存目录）；
      - `analysis/`（`pythonModuleResolver.ts`、`pythonImportFactExtractor.ts`、`pythonComplexityAndEscapeHatches.ts`、`pythonSymbolExtractor.ts`、`pythonReferenceFinder.ts`、`pythonSliceConsumers.ts`、`pythonSymbolAndSliceFacts.ts`、`pythonUnknownScanner.ts`、`pythonTestDiscovery.ts`、`pythonAnalysisSession.ts`：严格 Tier 0 零子进程，AST 注释节点免疫字符串/docstring 伪注释误报，支持 5 类逃生舱、7 类 `ResidualUnknown`、`Owner.method` `SymbolId` 与切片事实）。
  - `src/platform/`：
    - `fs/workspaceBoundary.ts` + `fs/projectRootResolver.ts` + `fs/retryFs.ts` + `fs/atomicWrite.ts`（`realpath` + `path.relative` 边界与符号链接逃逸校验、双路径坐标系 `resolveProjectRoot`、仅对瞬态锁错的有界指数退避重试、行尾保真、安全删除与原子写入）；
    - `process/`（`runProcess.ts` + `envSanitizer.ts` + `killProcessTree.ts` + `packageManagerRunner.ts`：`spawn(..., { shell: false })`、进程树强杀、输出截断与环境变量白名单隔离）；
    - `git-cli/`（纯 Git 只读/写/revert 命令封装）；
    - `config/`（`claude`/`cursor` 客户端配置读写与原子替换）；
    - `storage/`（OS 状态根目录、无共享索引原子持久化 `FileAtomicRecordStore` 与跨进程文件写锁 `createFileRepoWriteLock`）；
    - `treesitter/`（`wasmRuntime.ts` 显式工厂 `createTreeSitterRuntime()` 隔离 `Language` 句柄缓存、经 `createRequire` 精准定位 `tree-sitter.wasm` 零依赖 `process.cwd()`、优先从打包同级 `./wasm/` 加载单语言 `.wasm` 与幂等释放 `ManagedSyntaxTree` + `astUtils.ts` 迭代 `TreeCursor` 遍历、1-based 位置换算、有效行数与 `ERROR`/`MISSING` 扫描原语）。
  - `src/modules/workspace/`：`inspectWorkspace`（经注入的 `projectDetectors` 发现多语言项目单元，零隐式 TS 回退）、不可变 `WorkspaceDescriptor`（含 `projects`、`unmanagedPaths`、过渡投影 `tsconfigPath` 与只读 `submodulePaths`）、`WorkspaceDoctorReport`（含已发现项目能力矩阵）与判别联合 `WorkspaceRevision`。
  - `src/modules/analysis/`（100% 语言无关、零 `ts-morph` 导入）：纯领域层（确定性 Tarjan SCC、文件指标与 `hotspotScore`、统一 DTO `domain/fitnessTypes.ts`/`inspectionTypes.ts`/`types.ts`/`unknowns.ts`、自底向上微重构规划 `buildRefactorPlan` + `domain/workOrderEnricher.ts` 覆盖感知工单、外科手术切片纯领域建议与组装器 `domain/refactorSliceAdvisor.ts` + `domain/refactorSliceAssembler.ts`（`projectConfigSummary: ProjectConfigSliceSummary` + TS 可选兼容投影 `tsconfigSummary?`））+ 异步编排器 `analysisEngine.ts`（消费任意语言异步 `LanguageAnalysisFactsSession`，统一运行 Core Tarjan 并向 `extractSliceFacts` 传入 `knownCycles`，暴露带幂等异步 `dispose()` 的 `AnalysisSession`）。
  - `src/modules/patching/`：语言无关受控多文件补丁引擎（`refactor`/`lock_behavior` 双模式、异步 `SyntaxAndPatchSupportPort` 写后语法校验与失败逆序本地回滚）。
  - `src/modules/sandbox/`：11 态 Git Worktree 事务状态机、跨进程写锁、多生态 `projectRootPath` 依赖解析、自愈恢复与非破坏性 `git revert`。
  - `src/modules/verification/`：能力感知验证策略 `resolveEffectiveVerificationPolicy`（解决 `requires_toolchain` 工具缺失死锁）、4 门禁流水线（`typecheck -> public_api -> architecture_fitness -> project_tests`）、结构化 `actionableFeedback` 与严格决策聚合。
  - `src/workflows/`：
    - `shared/projectUnitResolver.ts`：统一解析 `projectId` 与兼容别名 `tsconfigPath`（单项目自动选中、多项目未指定 fail-closed 返 `AMBIGUOUS_PROJECT_UNIT` 并列候选）；
    - `analyze-workspace/`（`doctorWorkspace` 附能力矩阵）、`inspect-symbols/`、`plan-refactor/`、`verify-workspace/` 与 `execute-safe-step/` 全部异步化：支持 `builtin_session` 与 `external_toolchain` 类型检查、`requireFullToolchain` 严格模式、经 `LanguageAdapter.nativeTransform` 调度原生变换（`null` 时 fail-closed 返 `CAPABILITY_UNSUPPORTED`），所有会话在 `finally` 中幂等异步释放；
    - `evidence/`、`sandbox-maintenance/`、`setup/` 维持零 `platform/`/`node:fs` 依赖与脱敏不变量。
  - `src/adapters/cli/`、`src/adapters/mcp/` + `src/composition/`：
    - 薄 CLI（`sliceFormatter.ts` 兼容语言无关 `projectConfigSummary` 与 TS `tsconfigSummary`）与薄 MCP 12 工具适配器（`readCache.ts` 升级为 `projectKey` 分区缓存），彼此零导入；
    - 拆分组合根：`createLanguageAdapters.ts`（装配 `LanguageRegistry`，支持 `options.languageAdapters` 覆盖注入）+ `createWorkflowPorts.ts`（组装全部 workflow 窄端口）+ `createStorageBackends.ts` + 薄门面 `createApplication.ts`（≤ 160 有效行）。

---

## 3. 公开 API 规则（`public.ts` 契约）

1. **唯一跨模块入口**：任意业务模块 `src/modules/<x>` 对外只暴露 `src/modules/<x>/public.ts`，所有外部导入必须指向该文件（对应 ESM `.js` 扩展名导入同样受校验）。
2. **严格禁止 `export *`**：任何 `**/public.ts` 禁止出现 `export *`（`ExportAllDeclaration`），必须显式列出全部导出符号与类型，由 `eslint.config.js` 与 `npm run lint:arch` 双重强制。
3. **禁止泄漏底层类型**：严禁在 `public.ts` 中导出 `ts-morph`、`node:fs`、Git CLI 或 MCP SDK 的类型；跨模块路径统一使用工作区相对 POSIX 路径（`/`）。
4. **可预期失败显式建模**：跨模块接口的预期业务失败必须返回判别联合结果（Discriminated Union）或带稳定 `code` 的领域错误。

---

## 4. 双门禁与排除说明

- **耦合门禁（`npm run lint:arch`）**：运行 `dependency-cruiser`（`.dependency-cruiser.cjs`）校验全局无环、层间隔离与 `public.ts` 封装，并对 `src/**/public.ts` 运行 ESLint `export *` 检查。
- **内聚与复杂度门禁（`npm run lint`）**：运行 `eslint.config.js`，强制 `no-explicit-any`、`ban-ts-comment`、`no-empty`、`complexity <= 15`、`max-lines-per-function <= 70`、`max-lines <= 350`。
- **显式排除边界**：
  - `fixtures/`：被 `.dependency-cruiser.cjs`、`eslint.config.js`、`tsconfig.json` 排除，因其刻意包含循环依赖、动态 `import(expr)` 与显式 `any`，用于分析与重构测试夹具。
  - `tests/`：被 `.dependency-cruiser.cjs` 与 `tsconfig.build.json` 排除（并在 ESLint 中仅放宽单文件/单函数行数上限），因其属于测试套件而非生产模块拓扑。

---

## 5. v1 明确非目标

- 不支持 TypeScript 以外的编程语言；不承诺覆盖任意 TypeScript 语法（不确定场景一律 fail-closed 拒绝）。
- 不声称子进程或 Git Worktree 构成操作系统级安全沙箱。
- 不声称有限测试或 Public API 对比可以数学证明“100% 零行为变化”。
- v1 不包含 Golden Master 独立 Worker、不做跨大版本 Evidence 文件格式自动迁移、不做带指纹的 Cursor 分页（归入 v2）。
- 未经用户显式授权，不执行目标仓库的 `npm test` / `npm install` / lifecycle scripts，不自动 `git push` 或破坏性清理用户仓库。
