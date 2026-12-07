# ARCHITECTURE.md — `fasc` 活架构文档

> 本文档与 [AGENTS.md](./AGENTS.md) 保持一致，记录 `fasc` 的模块拓扑、单向依赖规则、公开 API 契约与 v1 边界。若文档与代码发生冲突，以代码为准并同步修正文档。

---

## 1. 模块拓扑

```text
src/
├── shared/                 # 极小值对象（WorkspacePath, SymbolId, LanguageId, ProjectUnitId, Result），零外部依赖
├── platform/               # 纯技术底座（无业务规则，可被多模块复用）
│   ├── fs/                 # 路径边界校验、防穿越/防符号链接逃逸、原子写入
│   ├── process/            # 受控 spawn（shell:false、超时杀进程树、输出截断、env白名单）
│   ├── git-cli/            # 纯 git 命令封装（不含事务状态机与业务策略）
│   ├── ts-project/         # 统一封装 ts-morph Project 加载、tsconfig 解析、SymbolId 解析
│   ├── config/             # 客户端配置文件读写与备份
│   └── storage/            # OS 状态根目录、无共享索引原子持久化与跨进程文件写锁
├── languages/              # 多语言契约真相源、显式注册表与语言包（跨包仅允许经由 public.ts 访问）
│   ├── contracts/          # 唯一跨语言只读 DTO、能力矩阵、原始事实与 5+1 异步窄端口（仅依赖 shared/）
│   ├── registry/           # 零全局状态语言注册表工厂与能力查询校验（仅依赖 shared/ 与 contracts/public.ts）
│   └── typescript/         # TypeScript 语言包（P2 基础端口：detector/patchSupport/verification + 能力矩阵；P3 收编分析与变换）
├── modules/                # 6 个高内聚业务模块（跨模块仅允许经由 public.ts 访问）
│   ├── workspace/          # 工作区身份、健康检查、revision 指纹
│   ├── analysis/           # 依赖图/Tarjan、指标、符号/引用、Public API 快照、unknown
│   ├── refactoring/        # 支持/拒绝矩阵、Move/Rename 计划生成、AST 应用与回执
│   ├── patching/           # 通用受控多文件补丁引擎（refactor / lock_behavior 双模式、爆炸半径与语法校验）
│   ├── sandbox/            # Git Worktree 事务状态机、仓库写锁、提交/回滚/盘点
│   └── verification/       # 验证策略、Typecheck / Public API / Project Test 门禁与报告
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
| `src/languages/<lang>/`（预留守卫） | `runtime/` 仅限自身/`shared/`/`platform/`/`contracts/public.ts`；非 `runtime/` 子域仅限同子域/`runtime/`/`shared/`/`platform/`/`contracts/public.ts` | `modules/`、`workflows/`、`adapters/`、`composition/`、跨语言包互导、同语言跨子域网状互导、`runtime/` 反向导入子域 |
| `src/modules/*/domain/` | `src/shared/`、同模块 `domain/` 纯逻辑、`src/languages/contracts/public.ts`（仅 `type-only`） | `node:fs`、`node:child_process`、`ts-morph`、`zod`、`commander`、`@modelcontextprotocol/sdk`、`src/platform/`、`src/adapters/`、`src/composition/`、对 `contracts/public.ts` 的非 `type-only` 运行期导入 |
| `src/modules/<A>/` | 同模块内部文件、`src/shared/`、`src/platform/`、`src/languages/contracts/public.ts`、登记的单向 `src/modules/<B>/public.ts` | 任何跨模块或 `languages/` deep import、具体语言包 `src/languages/<lang>/`、`src/workflows/`、`src/adapters/`、`src/composition/` |
| `src/workflows/` | `src/shared/`、`src/languages/contracts/public.ts`、`src/modules/*/public.ts`（对写模块仅允许 `type-only` 导入） | `src/modules/*/<internal>`、`src/languages/<lang>/`、`src/adapters/`、`src/composition/`、对 `modules/{refactoring,patching}/` 与 `languages/*/transforms/` 的非 `type-only` 运行期导入 |
| `src/adapters/cli/` | `src/shared/`、`src/workflows/`（及组合根注入的应用接口；对写模块仅允许 `type-only` 导入） | `src/adapters/mcp/`、`src/modules/*/<internal>`、`src/languages/<lang>/`、`src/composition/`、对 `modules/{refactoring,patching}/` 与 `languages/*/transforms/` 的非 `type-only` 运行期导入 |
| `src/adapters/mcp/` | `src/shared/`、`src/workflows/`（及组合根注入的应用接口；对写模块仅允许 `type-only` 导入） | `src/adapters/cli/`、`src/modules/*/<internal>`、`src/languages/<lang>/`、`src/composition/`、对 `modules/{refactoring,patching}/` 与 `languages/*/transforms/` 的非 `type-only` 运行期导入 |
| `src/composition/` | 各层具体实现与 `public.ts`（唯一装配根） | 禁止循环依赖、禁止跨模块与 `languages/` deep import |

### 已登记的跨模块单向依赖

- 当前里程碑（M15）：**无**（`modules/workspace`、`modules/analysis`、`modules/refactoring`、`modules/patching`、`modules/sandbox` 与 `modules/verification` 彼此零直接耦合；`platform/storage` 仅提供零业务依赖泛型存储与文件锁底座，严守 `platform-isolation`；`workflows/sandbox-maintenance` 零依赖 `platform/` 与 `node:fs`；`adapters/cli` 与 `adapters/mcp` 彼此零导入）。若后续某业务模块确需直接依赖 `workspace/public.ts`，必须在此处登记单向箭头。

### 当前真实模块依赖图（M15）

```mermaid
flowchart LR
  cliEntry["composition/cliEntry"] --> createApp["composition/createApplication"]
  cliEntry --> cli["adapters/cli"]
  cliEntry --> mcp["adapters/mcp"]
  mcpEntry["composition/mcpEntry"] --> createApp
  mcpEntry --> mcp
  createApp --> wfAnalyze["workflows/analyze-workspace"]
  createApp --> wfSymbols["workflows/inspect-symbols"]
  createApp --> wfPlan["workflows/plan-refactor"]
  createApp --> wfVerify["workflows/verify-workspace"]
  createApp --> wfEvidence["workflows/evidence"]
  createApp --> wfSafeStep["workflows/execute-safe-step"]
  createApp --> wfMaint["workflows/sandbox-maintenance"]
  createApp --> wfSetup["workflows/setup"]
  createApp --> platCfg["platform/config"]
  createApp --> platProc["platform/process"]
  createApp --> platStore["platform/storage"]
  createApp --> tsLang["languages/typescript/public.ts"]
  createApp --> wsPub["modules/workspace/public.ts"]
  createApp --> anPub["modules/analysis/public.ts"]
  createApp --> rfPub["modules/refactoring/public.ts"]
  createApp --> ptPub["modules/patching/public.ts"]
  createApp --> sbPub["modules/sandbox/public.ts"]
  createApp --> vfPub["modules/verification/public.ts"]
  cli --> wfAnalyze
  cli --> wfPlan
  cli --> wfVerify
  cli --> wfEvidence
  cli --> wfSafeStep
  cli -. "type-only" .-> wfSymbols
  cli -. "type-only" .-> wfMaint
  cli -. "type-only" .-> wfSetup
  cli -. "type-only" .-> ptPub
  mcp -. "type-only" .-> wfAnalyze
  mcp -. "type-only" .-> wfSymbols
  mcp -. "type-only" .-> wfPlan
  mcp -. "type-only" .-> wfEvidence
  mcp -. "type-only" .-> wfSafeStep
  mcp -. "type-only" .-> wfMaint
  mcp -. "type-only" .-> wsPub
  mcp -. "type-only" .-> ptPub
  wfAnalyze -. "type-only" .-> wsPub
  wfAnalyze -. "type-only" .-> anPub
  wfSymbols -. "type-only" .-> wsPub
  wfSymbols -. "type-only" .-> anPub
  wfPlan -. "type-only" .-> wsPub
  wfPlan --> anPub
  wfVerify -. "type-only" .-> wsPub
  wfVerify -. "type-only" .-> anPub
  wfVerify --> vfPub
  wfEvidence -. "type-only" .-> wsPub
  wfEvidence -. "type-only" .-> sbPub
  wfEvidence -. "type-only" .-> vfPub
  wfSafeStep --> wfEvidence
  wfSafeStep -. "type-only" .-> wsPub
  wfSafeStep -. "type-only" .-> anPub
  wfSafeStep -. "type-only" .-> rfPub
  wfSafeStep -. "type-only" .-> ptPub
  wfSafeStep -. "type-only" .-> sbPub
  wfSafeStep --> vfPub
  wfMaint --> wfEvidence
  wfMaint -. "type-only" .-> wsPub
  wfMaint -. "type-only" .-> sbPub
  wsPub --> platFs["platform/fs"]
  wsPub --> platGit["platform/git-cli"]
  anPub --> anDomain["modules/analysis/domain"]
  anPub --> platFs
  anPub --> platTs["platform/ts-project"]
  rfPub --> rfDomain["modules/refactoring/domain"]
  rfPub --> platFs
  rfPub --> platTs
  ptPub --> ptDomain["modules/patching/domain"]
  ptPub --> platFs
  tsLang --> platFs
  tsLang --> platTs
  tsLang --> shared
  sbPub --> sbDomain["modules/sandbox/domain"]
  sbPub --> platFs
  sbPub --> platGit
  vfPub --> vfDomain["modules/verification/domain"]
  vfPub --> platFs
  vfPub --> platProc["platform/process"]
  platStore --> platFs
  platStore --> shared["shared"]
  platGit --> platProc
  platGit --> shared
  platProc --> shared
  platTs --> platFs
  platTs --> shared
  platFs --> shared
  platCfg --> shared
  anDomain --> shared
  rfDomain --> shared
  ptDomain --> shared
  sbDomain --> shared
  vfDomain --> shared
  wfAnalyze --> shared
  wfSymbols --> shared
  wfPlan --> shared
  wfVerify --> shared
  wfEvidence --> shared
  wfSafeStep --> shared
  wfMaint --> shared
  wfSetup --> shared
  cli --> shared
  mcp --> shared
```

- **已落地模块与算法说明**：
  - `src/shared/`：`Result<T, E>`、品牌值对象 `WorkspacePath`（工作区相对 POSIX 路径）、`LanguageId` / `ProjectUnitId` / `ProjectRootPath`、`ExecutionTier` / `GraphGranularity`、纯 POSIX 路径坐标辅助 `joinProjectRelativePath` / `isPathInsideProjectRoot`，以及向后兼容 `sym:v1` 的跨语言 `SymbolId`（`sym:v1|<path>|<kind>|<name>[|<disambiguator>]`，零行号依赖、零外部依赖）。
  - `src/languages/`：
    - `contracts/`（`capabilityTypes.ts`、`projectUnitTypes.ts`、`unifiedModelTypes.ts`、`rawAnalysisFacts.ts`、`languagePorts.ts` 与显式具名出口 `public.ts`）：全仓唯一跨语言只读 DTO、5 类标准逃生舱分类、能力矩阵与查询辅助、原始分析事实契约，以及 5+1 全异步正交窄端口（`ProjectDetectorPort`、`StaticAnalysisProviderPort`、`SyntaxAndPatchSupportPort`、`VerificationProviderPort`、`NativeTransformProviderPort` 与独立 `WorktreeDependencyProviderPort`），严格仅依赖 `src/shared/`；
    - `registry/`（`languageRegistry.ts` 与显式具名出口 `public.ts`）：纯工厂 `createLanguageRegistry(adapters)`（零模块级可变状态、重复 `LanguageId` 与端口归属不一致 fail-closed 拒绝、确定性只读排序快照与结构化 `requireCapability` 校验），严格仅依赖 `src/shared/` 与 `src/languages/contracts/public.ts`；
    - `typescript/`（`detector/tsProjectDetector.ts`、`patchSupport/tsPatchSupport.ts`、`verification/tsVerificationSupport.ts` 与显式具名出口 `public.ts`）：P2/M17B 落地 TS 项目单元发现（`ProjectDetectorPort`）、写后语法校验与源码/测试路径分类（`SyntaxAndPatchSupportPort`）、`package.json#scripts.test` 与无 shell `npm-cli.js` 探测（`VerificationProviderPort`，显式标注 `tier1_exec`）及 `TYPESCRIPT_CAPABILITY_MATRIX`，严守 `no-language-subdomain-mesh` 且仅经 `composition/` 注入。
  - `src/platform/`：
    - `fs/workspaceBoundary.ts` + `fs/projectRootResolver.ts` + `fs/retryFs.ts` + `fs/atomicWrite.ts`（`realpath` + `path.relative` 边界与符号链接逃逸校验、双路径坐标系 `resolveProjectRoot`（供 `sandbox`/`verification` 与语言包统一复用）、仅对瞬态锁错 `EBUSY`/`EPERM`/`ENOTEMPTY`/`EMFILE` 的有界指数退避重试、行尾检测与保真 `detectLineEnding`/`preserveLineEndings`、边界内安全删除 `deleteFileInBoundary`、同步/异步临时文件原子写入与 UTF-8 SHA-256 内容指纹）；
    - `process/`（`runProcess.ts` + `envSanitizer.ts` + `killProcessTree.ts` + `packageManagerRunner.ts`：`spawn(..., { shell: false })`、超时/AbortSignal 强杀整棵进程树、stdout/stderr 独立字节上限截断、最小环境变量白名单隔离、Windows 无 shell 包管理器安全入口解析）；
    - `git-cli/`（`gitClient.ts` 薄门面 + `gitReadOps.ts` + `gitWriteOps.ts` + `gitCommandRunner.ts` + `gitParsers.ts` + `readGitRevision.ts`：统一防卡死 `-c` 配置与只读 `GIT_OPTIONAL_LOCKS=0`、`commit.gpgsign=false` + `signed: false`、`worktree list --porcelain -z` 回退解析、`-c submodule.recurse=false`、60s 大 Worktree 清理超时、显式路径暂存含删除跟踪文件、`listSubmodules`、`isAncestor`、`pruneWorktrees` 与非破坏性 `revertCommit`（冲突自动 `git revert --abort` 返 `REVERT_CONFLICT`））；
    - `ts-project/`（单次隔离 `ts-morph` Project、只读静态依赖回退宿主 `readonlyDependencyFsHost.ts`（仅 `/node_modules` 回退、全写拒绝、`realpathSync`/`readDirSync` 虚拟化与多根脱敏）、释放时 `sourceFile.forget()` + `removeSourceFile()` 内存卫生、白名单语义 `compilerOptions` 指纹、`getModuleResolutionConfig()`（`baseUrl` 根目录映射 `"."`/子目录相对 POSIX/越界脱敏与 `paths` 脱敏）、顶层声明 `SymbolId` 注册与反查、写后内存 AST 语法诊断 `syntaxVerifier.ts`）；
    - `config/`（`clientPaths.ts`、`fileClientConfigStore.ts`：已核实客户端 `claude`/`cursor` 跨平台默认路径解析、备份复制与临时文件原子替换）；
    - `storage/`（`stateDirectory.ts`、`fileEvidenceStore.ts`、`fileRepoWriteLock.ts`：跨平台 OS 状态根目录与 `FASC_STATE_DIR` 覆盖、零业务依赖泛型单文件原子存储 `FileAtomicRecordStore<TRecord, TSummary>`（`<stateRoot>/evidence/<repoHash>/<15位补零EpochMs>_<id>.json`，无共享 `index.json`、损坏 fail-closed 返 `CORRUPT_EVIDENCE_FILE`、安全文件名防穿越、并发淘汰忽略 `ENOENT`）与物理分目录跨进程文件写锁 `createFileRepoWriteLock`（`<stateRoot>/locks/<repoHash>.lock.json` 原子 `wx`、`.unref()` 降级心跳、`EPERM` 存活 + 心跳 TTL 判死锁防 PID 复用））。
  - `src/modules/workspace/`：`inspectWorkspace`（经注入的 `projectDetectors` 发现多语言项目单元，零隐式 TS 回退）、不可变 `WorkspaceDescriptor`（含 `projects`、`unmanagedPaths`、过渡投影 `tsconfigPath` 与只读 `submodulePaths`）、判别联合 `WorkspaceRevision`（`git` / `content-hash` 降级）。
  - `src/modules/analysis/`：纯领域层（确定性 Tarjan SCC、文件指标与 `hotspotScore`、`ResidualUnknown`、自底向上微重构规划算法 `buildRefactorPlan` + `domain/workOrderEnricher.ts` 覆盖感知可执行工单与 `lock_behavior` 前置建议、架构适应度 DTO `domain/fitnessTypes.ts`、外科手术切片纯领域建议器 `domain/refactorSliceTypes.ts` + `domain/refactorSliceAdvisor.ts`）+ 适配器层（依赖图、统一逃生舱 AST/词法扫描器 `astEscapeHatchScanner.ts`、纯 TS AST/词法复杂度测量 `measureFileComplexity.ts`、`captureArchitectureFitness.ts`、符号链接安全有界关联测试发现 `discoverRelatedTests.ts`、单文件 AST 切片采集与组装 `sliceAstCollector.ts` + `extractRefactorSlice.ts`、顶层符号列表、TS Language Service 语义 `findReferences`、跨目录逐字节一致 Public API 快照、TS Compiler API 结构化诊断）+ `AnalysisSession`。
  - `src/modules/refactoring/`：
    - 纯领域层（`domain/refactoringTypes.ts`、`domain/renameValidation.ts`、`domain/supportMatrix.ts` 固化 v1 `moveSymbol` + `renameSymbol` 判别联合计划/回执、标识符/保留字校验、支持/拒绝矩阵、稳定错误码与规范化计划指纹序列化器，零 I/O）；
    - `moveSymbol` 与 `renameSymbol` 共享只读符号解析/支持检查底座（`supportChecker.ts` + `renameSupportChecker.ts` + `renameScopeChecker.ts` + `renamePublicApiCheck.ts`）、纯规划零落盘（`movePlanner.ts` + `renamePlanner.ts`）、内存重写（`importRewriter.ts` + `renameApplier.ts`）以及统一执行管线（`planExecutionHelpers.ts` + `planApplier.ts`：指纹与磁盘指纹校验、原子落盘、读回 AST 语法验证与无源码 `TransformReceipt`）及唯一公开出口 `public.ts`；
    - 详见 [docs/supported-transformations.md](./docs/supported-transformations.md)。
  - `src/modules/patching/`：
    - 纯领域层（`domain/patchTypes.ts`、`domain/patchPolicy.ts`、`domain/hunkApplier.ts`：定义 `refactor`/`lock_behavior` 双模式、7 类补丁意图、4 种判别联合文件操作、默认/绝对爆炸半径护栏、18 个稳定错误码、测试路径判定、LF 归一化精确唯一 hunk 匹配与 CRLF 还原，以及覆盖完整规范化操作载荷的确定性指纹序列化，零 I/O）；
    - 只读规划与原子落盘（`patchPathResolver.ts`、`patchComputation.ts`、`patchPlanner.ts`、`patchApplier.ts` 与纯出口 `public.ts`：零依赖 `platform/ts-project`，经注入的异步 `SyntaxAndPatchSupportPort` 判定源码/测试路径并执行写后 AST 语法校验，工作区边界与磁盘大小写冲突拦截、SHA-256 实时指纹与 `planFingerprint` 二次防漂移核验、经 `platform/fs` 原子写入/安全删除与失败逆序本地回滚，返回严格无源码的 `VerifiedPatchPlan`/`VerifiedPatchReceipt`）。
  - `src/modules/sandbox/`：
    - 纯领域层（`domain/transactionStateMachine.ts` 11 态判别联合与显式转移矩阵、`InvalidTransitionError`、`domain/dependencyStrategy.ts` 泛化 `ecosystem`/`projectRootPath` 的 fail-closed 策略校验）；
    - 运行期组件（`repoPreflight.ts` 含 `DIRTY_SUBMODULE` 拦截、抽象窄端口 `RepoWriteLockPort` 与内存实现 `repoWriteLock.ts`（`safeReleaseLock` 防覆盖原始业务异常）、受管临时根 `fasc/t_` 二次校验与 `retryFs` 清理 `managedTempRoot.ts`、`worktreeDependencyResolver.ts` 基于 `platform/fs/projectRootResolver.ts` 优先收集 `projectRoot/node_modules` 再收集仓根与 Monorepo 祖先 `node_modules`、`sandboxMaintenanceOps.ts`（锁诊断盘点与三重确认孤儿清理 + `git worktree prune`）、`sandboxRevertOps.ts`（写锁保护的非破坏性 `revertCommittedSha`）、`transactionCommit.ts`、`sandboxTransaction.ts`、`sandboxManager.ts` 与纯出口 `public.ts`）；
    - 详见 [ADR-0001: Worktree 依赖解析策略与安全边界](./docs/adr/ADR-0001-worktree-dependencies.md)。
  - `src/modules/verification/`：
    - 纯领域层（`domain/verificationTypes.ts` 与 `domain/architectureFitnessTypes.ts` 经 `type-only` 引用 `languages/contracts/public.ts` 消灭平行 DTO；`domain/capabilityPolicy.ts` 纯函数 `resolveEffectiveVerificationPolicy` 按能力矩阵与运行期工具可用性计算有效策略并防 `required + skipped` 死锁；`domain/aggregateDecision.ts` 零 I/O 严格聚合规则；`domain/typeCheckDiff.ts` 行号无关稳定键多重集诊断 diff；`domain/publicApiDiff.ts` 通用分析器与配置指纹校验；`domain/architectureFitnessDiff.ts` + `domain/complexityFitnessDiff.ts` 零 I/O 按 `StandardEscapeHatchCategory` 与 `category:rawKind` 反作弊逃生舱净增、循环单调/`break_cycle` 强制消环与大文件两步拆分过渡豁免；`domain/actionableFeedback.ts` 4 门禁结构化修复指令提取）；
    - 四道独立门禁与流水线（`ports.ts` 结构化窄端口新增 `ProjectTestCommandResolverPort`、`gates/typeCheckGate.ts` 去 TS 硬编码、`gates/publicApiGate.ts`、`gates/architectureFitnessGate.ts`、`gates/projectTestGate.ts` 基于 `platform/fs/projectRootResolver.ts` + `testCommandResolver` 在子项目 `cwd` 受控执行、`gateFallbacks.ts` + `verificationPipeline.ts` 按 `typecheck -> public_api -> architecture_fitness -> project_tests` 顺序调度并输出 `actionableFeedback`，唯一公开出口 `public.ts`）。
  - `src/workflows/`：
    - `analyze-workspace/`、`inspect-symbols/`（含 `runListSymbols`、`runFindReferences`、`runGetRefactorSlice`）、`plan-refactor/`（单次 `AnalysisSession` 顺采 `architectureFitness` 与 `discoverRelatedTests` 生成含 `workOrders` 的重构计划）与 `verify-workspace/` 窄端口编排，单会话独占 + `finally` 幂等释放且不覆盖业务主异常；
    - `evidence/`：异步 Evidence 子域（零依赖 `modules/refactoring`，自包含 `EvidenceReceiptSummary` 与多文件兼容 `EvidenceTargetSummary`、异步 `EvidenceStorePort`（`Promise` 契约，含 `CORRUPT_EVIDENCE_FILE` fail-closed 错误码）、`InMemoryEvidenceStore` 支持可配置 `maxEntries` 与 `fifo`/`lru` 淘汰、`schemaVersion: "1.0"`，`pathRedactor.ts` + `verificationSanitizer.ts` + `evidenceSanitizer.ts` 实现双路径 `workspaceRoot`/`worktreePath` 脱敏与白名单结构投影含 `architecture_fitness` 详情与 `actionableFeedback`，严禁存源码与环境变量值）；
    - `execute-safe-step/`：安全重构事务闭环（薄协调器 `executeSafeRefactorStep` + OCP 通用变换适配 `changeAdapter.ts` / `patchExecutorAdapter.ts` (`PreparedChangeStep` / `PreparedChangeExecution` 透传 `fitnessContext`) + `preflightCheck`（含 `SUBMODULE_BOUNDARY_UNSUPPORTED` 通用边界拦截） / `approvalVerifier`（支持 `moveSymbol` / `renameSymbol` / `verifiedPatch` 精确作用域绑定） / `baselineCapture`（单主仓只读会话非 `dryRun` 顺采基线 `architectureFitness`） / `candidateRunner`（统一透传 `step.affectedFiles` 为 `touchedFiles`、`break_cycle` 自动开启 `requireCycleReduction`，保持默认策略为纯静态常量） / `transactionFinalizer`（`lock_behavior` 缺少 `scripts.test` 时诚实映射 `LOCK_BEHAVIOR_REQUIRES_TEST_SCRIPT`） / `evidenceRecorder` / `outcomeAssembler`，严格保证 `prepared -> executing -> verified -> committing` 状态转移与 `dispose(candidateProject) -> commit/rollback(sandbox) -> saveEvidence` 顺序，`committed_with_cleanup_warning` 永不误报回滚）；
    - `sandbox-maintenance/`：零 `platform/`/`node:fs` 依赖的生产运维编排（`runSandboxStatus` 只读诊断、`runSandboxRecover` 默认 `dryRun: true` 三重确认孤儿与死锁自愈清理、`runSafeRollback` 默认 `dryRun: true` 校验已提交 Evidence 与工作区匹配后执行非破坏性 `git revert --no-edit` 并写入新 `operation: "rollback"` 脱敏 Evidence）；
    - `setup/`：通过窄端口 `ClientConfigStorePort`（零 `node:fs` 依赖）实现字符串感知 JSONC 检测、无损保留其他 `mcpServers`/顶层字段、已有冲突项 `EXISTING_ENTRY_CONFLICT` 防覆写、严格零写 `--dry-run` 与多目标逐项 `planned/written/skipped/failed` 报告。
  - `src/adapters/cli/`、`src/adapters/mcp/` + `src/composition/`：
    - 薄 `commander` + `zod` CLI（`runCli.ts` 极薄装配 + `analysisCommands.ts`、`sliceCommand.ts`、`sliceFormatter.ts`、`refactorCommand.ts`、`patchCommand.ts`、`patchFileLoader.ts`、`maintenanceCommands.ts`、`maintenanceFormatter.ts`、`setupCommand.ts`：`doctor` / `analyze [--json]` / `plan [--json]` / `slice <workspace> --file <path> [--symbol <id>] [--json]` / `verify [--allow-exec] [--json]` / `refactor move|rename|patch ...` / `sandbox status|recover [--apply]` / `rollback --evidence <id> [--apply]` / `setup --client ...` / `serve`），`serve` 通过组合根注入回调启动 MCP stdio server，保持 `adapters/cli` 与 `adapters/mcp` 零相互导入；
    - 薄 `@modelcontextprotocol/sdk` + `zod` MCP 适配器（`server.ts`、`readCache.ts`、`concurrencyGuard.ts`、`responseFormatter.ts`、`schemas/{common,workspaceSchemas,symbolSchemas,planAndEvidenceSchemas,refactorSchemas,patchSchemas,maintenanceSchemas,index}.ts`、`tools/readCacheHelper.ts`、`tools/workspaceTools.ts`、`tools/symbolTools.ts`、`tools/planAndEvidenceTools.ts`、`tools/refactorTool.ts`、`tools/patchTool.ts`、`tools/maintenanceTools.ts` 与显式出口 `index.ts`），提供 **12 个**只读/写工具（M15 新增 `sandbox_maintenance` 与 `rollback_evidence`，写操作走同工作区写互斥并在提交后失效 `readCache`）、显式实例化有界 LRU 只读分析缓存、`stdout` 100% 协议纯净与 `stderr` 脱敏日志；
    - `composition/cliEntry.ts`（`fasc` bin）与 `composition/mcpEntry.ts`（`fasc-server` bin）共享同一 `createApplication()`（默认 `storageMode: "file"` 启用 `platform/storage/` 原子持久化与跨进程锁，支持 `"memory"` 与 `stateRoot`/`FASC_STATE_DIR` 隔离注入），维持组合根单向装配边界。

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
