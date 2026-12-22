# ADR-0002: `fasc` v2 多语言高内聚控制平面架构规范

- **状态**：已冻结（P0 / M16，待 P1–P7 分波次实施）
- **决策日期**：2026-12-07
- **适用范围**：`src/shared/`、`src/platform/`、`src/languages/`（新建）、`src/modules/`、`src/workflows/`、`src/adapters/`、`src/composition/`、`.dependency-cruiser.cjs`、`vitest.config.ts`
- **关联文档**：[AGENTS.md](../../AGENTS.md)、[ARCHITECTURE.md](../../ARCHITECTURE.md)、[ADR-0001](./ADR-0001-worktree-dependencies.md)

---

## 1. v2 目标、非目标与诚实边界

### 1.1 演进目标

在保持 v1 既有 TypeScript 能力、零循环依赖、高内聚复杂度上限（`complexity <= 15`、函数 `<= 70` 有效行、文件 `<= 350` 有效行）与事务回滚安全性 **100% 零退化** 的前提下，将 `fasc` 演进为面向多语言仓库的**架构分析与保守式、可回滚微重构控制平面**：

- **Wave 1（P1–P5，v2.0）**：沉淀跨语言控制平面内核，将 TypeScript 收敛为首个标准语言包，并交付 Python 完整 L1/L2 控制平面能力（分析、切片、规划、受控补丁、`lock_behavior`、适应度门禁、事务提交与非破坏性回滚）。
- **Wave 2（P6–P7，v2.1+）**：落地多 `ProjectUnit` 混合仓契约、3 项语言无关项目理解增强（全仓 `StackInventory`、有界只读 Git 演化信号、目录/模块级依赖矩阵与体检摘要）、Go 语言包及分层只读缓存。

### 1.2 两级执行模型与诚实边界

| 级别 | 名称 | 执行行为 | 授权与隔离要求 |
|---|---|---|---|
| **L1（Tier 0）** | 进程内零执行只读分析 | 仅在主进程内解析源码（TS `ts-morph`、Python/Go `web-tree-sitter` WASM）、提取依赖图/符号/复杂度/逃生舱/切片与写后语法校验；**绝不执行目标代码、解释器、编译器插件或包管理器**。 | 默认无需额外执行授权；受路径边界、防符号链接逃逸与只读文件访问约束。 |
| **L2（Tier 1）** | 显式受控子进程执行 | 调用目标环境外置静态/类型检查器（如 `pyright`、`mypy`、`go vet`）、项目测试运行器（`npm test`、`pytest`/`unittest`、`go test`）及 Worktree 依赖安装。 | 一律经 `platform/process`（`shell: false`、env 白名单、stdout/stderr 截断、超时与进程树强杀）；测试执行与依赖安装强制要求显式 `ExecutionAuthorization`；可能加载/执行目标模块或插件的外置工具必须显式标注执行风险或要求授权，缺工具诚实返回 `skipped(TOOL_NOT_AVAILABLE)`。 |

### 1.3 v2 明确非目标（禁止私自扩 scope）

- 不声称 Git Worktree 或受控子进程构成操作系统级安全沙箱（详见 [ADR-0001](./ADR-0001-worktree-dependencies.md)）。
- 不声称有限测试、Public API 快照或静态类型检查可以数学证明“100% 零行为变化”。
- 不承诺覆盖任意动态元编程、反射、`eval`、CGO、宏展开或未声明隐式副作用；不确定场景一律 fail-closed 拒绝或记录为 `ResidualUnknown`。
- 不对非控制平面语言虚报微重构支持（Wave 2 `StackInventory` 显式区分 `full_control_plane` 与 `inventory_only`）。
- 未经用户显式授权，绝不运行目标仓库测试、依赖安装或生命周期脚本，绝不自动 `git push` 或破坏性清理用户仓库。
- 不做跨大版本 Evidence 文件格式自动迁移、不做 Golden Master 独立 Worker。

### 1.4 六条已拍板架构铁律

1. **单一契约真相源（Zero Triple-DTO Duplication）**：新建 `src/languages/contracts/public.ts` 作为跨语言共享只读 DTO 与窄端口的唯一定义点，允许 `src/modules/*` 与 `src/workflows/*` 单向 `type-only` 导入，彻底消除 `modules/analysis` 与 `modules/verification` 重复拷贝 DTO；历史兼容字段（如 `tsconfigPath` 入参别名）仅存于 `adapters/{cli,mcp}` 与薄 workflow 兼容入口映射层，严禁渗入 Core 新契约。
2. **原始事实提取（Language）vs 纯领域算法（Core）单向数据流**：`src/languages/<lang>/` 仅提取原始语言事实，**严禁导入任何 `src/modules/*`**；`src/modules/analysis/` 独占全部跨语言纯算法（Tarjan SCC、指标/热点、重构规划、工单富化、切片聚类与最小割破环建议）。
3. **原生全异步契约（Async-First）**：所有跨语言会话打开、分析/诊断、语法校验、验证与原生变换端口统一采用 `Promise` 签名，一次性兼容 `ts-morph`、异步 `web-tree-sitter` WASM 与异步 L2 子进程，避免后续同步转异步返工。
4. **双路径坐标系显式分离**：所有跨模块 DTO、依赖图、Patch、Git 暂存与 Evidence 统一使用相对仓库根的 `WorkspacePath`；子进程 `cwd` 与依赖查找根统一经纯函数 `resolveProjectRoot(worktreeRoot, projectUnit.rootPath)` 换算。
5. **能力感知验证策略**：引入纯领域函数 `resolveEffectiveVerificationPolicy`，解决多语言环境中 `required + skipped => inconclusive => rollback` 死锁，同时严守诚实报告红线（绝不将 `skipped` 伪报为 `passed`）。
6. **语言包内部单向子分层 + 写防绕过全覆盖 + 零空壳模块**：每个 `src/languages/<lang>/` 强制 `runtime/ ← {detector, analysis, verification, transforms}/ ← public.ts` 单向分层；写防绕过规则覆盖 `src/languages/*/transforms/` 与 `src/modules/patching/`；TS 变换迁入后直接删除 `src/modules/refactoring/`，不保留空壳透传模块。

---

## 2. 现有代码 10 大耦合面全量审计表

> 以下行号与符号均基于 P0/M16 阶段对真实仓库 `src/` 的逐文件只读核实。

| # | 耦合面 | 真实源码位置（文件与行号） | 核实到的具体耦合问题 | v2 目标解耦方案 |
|---|---|---|---|---|
| 1 | 同步 `AnalysisSession` & 工作区 TS 强绑定 | `src/modules/analysis/analysisSession.ts:63-78,146-168`<br>`src/workflows/execute-safe-step/ports.ts:110-144`<br>`src/workflows/execute-safe-step/baselineCapture.ts:84-88`<br>`src/workflows/execute-safe-step/candidateRunner.ts:181,228`<br>`src/modules/workspace/types.ts:35-60`<br>`src/modules/workspace/inspectWorkspace.ts:51-106`<br>`src/adapters/mcp/readCache.ts:5-10,36-38` | `openAnalysisSession` 与 `AnalysisSession` 全部 10 个方法均为同步签名并直连 `openManagedTsProject`；`WorkspaceDescriptor` 仅含单一 `tsconfigPath` 且健康检查硬编码 `"tsconfig"`；MCP `ReadCacheKey` 按 `tsconfigPath` 分区。 | 升级为全异步 `StaticAnalysisProviderPort` / `LanguageAnalysisSession`；工作区升级为 `Workspace → ProjectUnit[]`；缓存键演进为 `(workspaceKey, projectUnitId, revisionFingerprint, scope)`。 |
| 2 | 平行重复 DTO（Triple-DTO 风险） | `src/modules/analysis/domain/fitnessTypes.ts:4-46` vs `src/modules/verification/domain/architectureFitnessTypes.ts:3-53`<br>`src/modules/analysis/domain/inspectionTypes.ts:71-134` vs `src/modules/verification/domain/verificationTypes.ts:157-199` | `analysis/domain` 与 `verification/domain` 平行复制了适应度快照、逃生舱、文件复杂度、类型诊断（`code: number`）与 Public API 快照（`typeScriptVersion`）三套高度重合 DTO；若 `languages/` 再复制一份将导致 Triple-DTO 漂移。 | 统一收归 `src/languages/contracts/public.ts` 单一定义源；`modules/*/domain/` 与 `workflows/*` 仅做 `type-only` 单向导入。 |
| 3 | `aggregateDecision` 死锁与 TS 诊断文案 | `src/modules/verification/domain/aggregateDecision.ts:90-95,118-129`<br>`src/modules/verification/domain/verificationTypes.ts:108-114`<br>`src/modules/verification/gates/typeCheckGate.ts:53-149`<br>`src/modules/verification/domain/typeCheckDiff.ts:15` | 对任何 `enabled && required` 门禁，返回 `skipped` 或 `inconclusive` 必触发 `decision = "inconclusive"` 导致事务回滚；默认策略硬编码 4 门禁全 `required: true`；`typeCheckGate` 文案硬编码 `"TypeScript check..."`。 | 门禁执行前经纯领域函数 `resolveEffectiveVerificationPolicy` 依据 `CapabilityMatrix` 与工具可用性计算有效策略，降级写入 `limitations`；`typeCheckGate` 文案与 `code: string \| number` 去 TS 化。 |
| 4 | `RefactorSliceReport` 强绑定 `tsconfigSummary` | `src/modules/analysis/domain/refactorSliceTypes.ts:91-96,117-125,143` | `RefactorSliceReport.tsconfigSummary` 为必填字段（`tsconfigPath`/`baseUrl`/`paths`/`verbatimModuleSyntax`/`allowImportingTsExtensions`）；`ExternalImportMode` 仅覆盖 JS/TS 导入语法。 | 替换为语言无关 `projectConfigSummary: ProjectConfigSliceSummary`（可附 `languageMetadata`），并扩展跨语言 `ExternalImportMode`；旧 `tsconfigSummary` 仅在过渡期薄适配层可选映射。 |
| 5 | `architectureFitnessDiff` 硬编码枚举与测试正则 | `src/modules/verification/domain/architectureFitnessTypes.ts:3-20,112-122`<br>`src/modules/verification/domain/architectureFitnessDiff.ts:18-23,32-34` | 7 项 `VerificationEscapeHatchKind` 全为 TS 专属；`LOCK_BEHAVIOR_FORBIDDEN_HATCHES` 写死 `["ts_nocheck", "eslint_disable"]`；`isVerificationTestFilePath` 正则仅匹配 TS/JS 测试后缀。 | 逃生舱升级为 `StandardEscapeHatchCategory` + `rawKind`，`lock_behavior` 禁用类别收归 `checker_suppression`/`linter_suppression`；测试文件判定由语言 `SyntaxAndPatchSupportPort.isTestFile` 注入。 |
| 6 | `transactionFinalizer` 与 `patchExecutorAdapter` 硬编码 npm / tsconfig | `src/workflows/execute-safe-step/transactionFinalizer.ts:173-191`<br>`src/workflows/execute-safe-step/patchExecutorAdapter.ts:20-34,98` | `resolveVerificationFailure` 仅识别 `NO_TEST_SCRIPT` / `DEFAULT_NPM_PLACEHOLDER`，错误文案硬编码 `package.json#scripts.test`；`patchExecutorAdapter` 硬编码 `LOCK_BEHAVIOR_TSCONFIG_LIMITATION` 与 `plan.tsconfigPath`，且强行将 4 门禁全置为 `required: true`。 | 错误码与文案泛化为 `LOCK_BEHAVIOR_REQUIRES_TEST_RUNNER`（由 `VerificationProviderPort` 提供语言级修复提示）；`lock_behavior` 策略复用 `resolveEffectiveVerificationPolicy` 并锁定 `project_tests.required = true`。 |
| 7 | `projectTestGate` 行数高压与 npm 深度耦合 | `src/modules/verification/gates/projectTestGate.ts:1-351`（特别是 `254-308`, `331`） | 总计 351 行（约 329 有效行）已逼近 ESLint `max-lines: 350` 硬上限；内部直接解析根目录 `package.json`、定位 `npm-cli.js` 并记录 `nodeVersion`。无法再内联 `pytest` / `go test` 分支。 | 将测试命令探查与构建下沉至各语言 `VerificationProviderPort.resolveTestCommand`；`projectTestGate.ts` 瘦身为通用受控子进程执行、授权检查、脱敏与退出归类引擎（目标 ≤ 230 有效行）。 |
| 8 | `sandbox` 根级 `node_modules` 单一生态假设 | `src/modules/sandbox/domain/dependencyStrategy.ts:13-65`<br>`src/modules/sandbox/worktreeDependencyResolver.ts:14-21,88-131` | `buildSafeInstallCommand` 写死 `npm`/`pnpm`/`yarn`；`resolveReadonlyNodeModules` 仅查 `canonicalRepoRoot/node_modules` 与 JS Monorepo 标记，硬编码 `NODE_PATH` 与 `tsTypeRoots`，未区分 `worktreeRoot` 与子项目 `rootPath`。 | 拆分独立 `WorktreeDependencyProviderPort`（见第 5 节），结合 `resolveProjectRoot(worktreeRoot, projectUnit.rootPath)` 支持 Node、Python venv、Go module cache 等不同生态的只读回退或授权安装。 |
| 9 | `patching` TS 语法校验、扩展名与指纹耦合 | `src/modules/patching/domain/patchPolicy.ts:19-20,30,228`<br>`src/modules/patching/patchApplier.ts:8-9,25-26,172-228` | `patchApplier` 直导 `platform/ts-project/syntaxVerifier.ts` 并同步调用 `verifyWrittenTypeScriptSyntax`；`TS_SOURCE_EXTENSION_PATTERN` 与 `TEST_FILE_SUFFIX_PATTERN` 仅匹配 TS/JS；指纹载荷字段为 `tsconfigPath`。 | 注入异步 `SyntaxAndPatchSupportPort` 接管源码扩展名、测试路径、忽略目录与写后语法校验；指纹载荷升级为 `projectUnitId`（同时保留对单仓 TS 行为语义等价）。 |
| 10 | `composition` 装配膨胀 & `SymbolId` 扩展边界 | `src/composition/createApplication.ts:1-197`<br>`src/shared/symbolId.ts:12-23,55` | `createApplication.ts` 197 行已承载 storage/sandbox/config/7 组 workflow 装配，叠加多语言注册表易逼近 350 行上限；`SYMBOL_KINDS` 仅 5 项且未定义类方法/接收者编码规范。 | 组合根拆出 `createLanguageRegistry.ts` 与 `wireWorkflows.ts`；`SymbolId` 保留 `sym:v1` 向后兼容，扩展通用 `kind` 并钉死 `Owner.method` 编码规则（见第 6 节）。 |

---

## 3. 目标目录拓扑与 `.dependency-cruiser.cjs` 规则精确草案

### 3.1 目标目录拓扑（P3 / M18 收敛后终态）

```text
src/
├── shared/                      # 零依赖值对象（WorkspacePath, SymbolId, Result）
├── platform/                    # 纯技术底座（无语言业务规则；ts-project 迁入 languages/typescript/runtime）
│   ├── fs/                      # 路径边界、防符号链接逃逸、resolveProjectRoot、原子写入
│   ├── process/                 # 受控 spawn（shell:false、超时杀进程树、截断、env白名单）
│   ├── git-cli/                 # 纯 git 命令封装（含 Wave 2 有界只读 git log 演化查询）
│   ├── config/                  # 客户端配置文件读写与备份
│   └── storage/                 # OS 状态根目录、无共享索引原子持久化、跨进程写锁
├── languages/                   # 新增：多语言契约、注册表与插件化语言包
│   ├── contracts/               # 单一契约真相源（零 I/O，仅依赖 shared/）
│   │   ├── *.ts                 # 端口接口、共享只读 DTO、能力矩阵与错误码
│   │   └── public.ts            # 唯一出口（严禁 export *）
│   ├── registry/                # 显式实例化语言注册表（不静态导入具体语言包）
│   │   └── public.ts
│   ├── typescript/              # TS 语言包（P3/M18 收编 platform/ts-project 与 modules/refactoring）
│   │   ├── runtime/             # ts-morph Project 生命周期、只读依赖宿主、语法解析底层
│   │   ├── detector/            # tsconfig/package.json 探测与 CapabilityMatrix 声明
│   │   ├── analysis/            # 原始事实提取（依赖边、符号、引用、Public API、逃生舱、复杂度、切片事实）
│   │   ├── verification/        # npm 测试命令解析、TS Worktree 依赖上下文解析
│   │   ├── transforms/          # TS AST moveSymbol / renameSymbol 规划、重写、本地逆序回滚
│   │   └── public.ts            # 唯一出口（装配 TypeScript LanguageAdapter）
│   ├── python/                  # Python 语言包（P4/M19；同上单向子分层，无 transforms/ 时不建空目录）
│   └── go/                      # Go 语言包（P7/M22；同上单向子分层，无 transforms/ 时不建空目录）
├── modules/                     # P3/M18 后收敛为 5 个高内聚业务模块（删除空壳 refactoring/）
│   ├── workspace/               # Workspace 身份、ProjectUnit 聚合、revision、Wave 2 StackInventory
│   ├── analysis/                # 独占全部跨语言纯算法（Tarjan SCC、热点、规划、工单、切片建议、演化加权）
│   ├── patching/                # 语言无关受控多文件补丁引擎（经 SyntaxAndPatchSupportPort 校验语法）
│   ├── sandbox/                 # Git Worktree 事务状态机、仓库写锁、通用依赖上下文编排
│   └── verification/            # 能力感知验证策略、4 道通用门禁流水线与决策聚合
├── workflows/                   # 跨模块用例编排 + Evidence（薄兼容映射层仅驻留入口过渡）
├── adapters/
│   ├── cli/                     # 薄 CLI 入口（承载历史 --tsconfig 兼容别名映射）
│   └── mcp/                     # 薄 MCP 入口（承载历史 tsconfigPath 兼容别名映射 + 分层读缓存）
└── composition/                 # 唯一组合根（createApplication + createLanguageRegistry + wireWorkflows）
```

> **历史过渡字段隔离铁律**：`tsconfigPath` 等 v1 遗留入参别名**仅允许存在于 `adapters/cli/`、`adapters/mcp/` 与 workflow 顶层薄兼容转换函数**，在进入 `ProjectDetectorPort` / `modules/*` / `languages/contracts/public.ts` 之前必须规范化为 `projectUnitId` 或 `ProjectDetectionHint`。

### 3.2 对既有规则的最小更新草案

#### (1) 更新 `domain-purity`（放行 `languages/contracts/public.ts` 的 `type-only` 导入）

现有 `.dependency-cruiser.cjs` 中的 `domain-purity`（L27-37）仅放行 `^src/shared/` 与 `^src/modules/$1/domain/`。为落实铁律 1（消除平行重复 DTO）同时坚守零运行期依赖，自 P1/M17 起拆分为如下两条互补规则：

```js
{
  name: "domain-purity",
  severity: "error",
  comment:
    "modules/*/domain/ may only import src/shared/, same-module domain/, or type-only imports from src/languages/contracts/public.ts.",
  from: {
    path: "^src/modules/([^/]+)/domain/",
  },
  to: {
    pathNot: [
      "^src/shared/",
      "^src/modules/$1/domain/",
      "^src/languages/contracts/public\\.(ts|js)$",
    ],
  },
},
{
  name: "domain-contracts-type-only",
  severity: "error",
  comment:
    "modules/*/domain/ must only perform type-only imports from src/languages/contracts/public.ts (zero runtime coupling).",
  from: {
    path: "^src/modules/[^/]+/domain/",
  },
  to: {
    path: "^src/languages/contracts/public\\.(ts|js)$",
    dependencyTypesNot: ["type-only"],
  },
},
```

#### (2) 扩展 `no-direct-write-module-runtime-import`（覆盖 `src/languages/*/transforms/`）

确保所有落盘变换能力（通用补丁与语言原生 AST 变换）只能经 `composition/` 装配并注入受 Sandbox 保护的事务工作流：

```js
{
  name: "no-direct-write-module-runtime-import",
  severity: "error",
  comment:
    "Runtime imports of write modules (patching, legacy refactoring, and language transforms) are restricted to composition/ and their owning module/package entrypoint.",
  from: {
    path: "^src/",
    pathNot: [
      "^src/composition/",
      "^src/modules/(refactoring|patching)/",
      "^src/languages/[^/]+/transforms/",
      "^src/languages/[^/]+/public\\.(ts|js)$",
    ],
  },
  to: {
    path: "^src/(modules/(refactoring|patching)|languages/[^/]+/transforms)/",
    dependencyTypesNot: ["type-only"],
  },
},
```

> 注：配合下方规则 4（`no-core-import-concrete-language`）与规则 6（`no-cross-language-import` / `no-language-subdomain-mesh`），即使 `languages/<lang>/public.ts` 允许装配本语言 `transforms/`，任何 `modules/`、`workflows/`、`adapters/` 或其他语言包均无法运行期导入 `languages/<lang>/public.ts`，构成纵深防绕过闭环。P3/M18 删除 `src/modules/refactoring/` 后，将正则中的 `(refactoring|patching)` 收敛为 `patching`。

### 3.3 新增 7 条 `.dependency-cruiser.cjs` 规则精确草案

```js
// 规则 1：languages/contracts/ 绝对纯净（仅依赖 shared/ 与自身）
{
  name: "languages-contracts-purity",
  severity: "error",
  comment:
    "src/languages/contracts/ is the single source of truth for cross-language DTOs and ports; only src/shared/ and internal contract files are allowed.",
  from: {
    path: "^src/languages/contracts/",
  },
  to: {
    pathNot: ["^src/shared/", "^src/languages/contracts/"],
  },
},

// 规则 2：languages/registry/ 隔离（严禁静态导入具体语言包）
{
  name: "languages-registry-isolation",
  severity: "error",
  comment:
    "src/languages/registry/ must only depend on src/shared/, src/languages/contracts/public.ts, and itself; concrete language packages must be registered from composition/.",
  from: {
    path: "^src/languages/registry/",
  },
  to: {
    pathNot: [
      "^src/shared/",
      "^src/languages/contracts/public\\.(ts|js)$",
      "^src/languages/registry/",
    ],
  },
},

// 规则 3：严禁跨 languages/<pkg>/ 做 deep import（统一经由 public.ts）
{
  name: "no-languages-deep-import",
  severity: "error",
  comment:
    "External imports into any src/languages/<pkg>/ package must only target src/languages/<pkg>/public.ts (or .js ESM specifier).",
  from: {
    path: "^src/",
  },
  to: {
    path: "^src/languages/([^/]+)/",
    pathNot: "^src/languages/$1/public\\.(ts|js)$",
  },
  // 说明：depcruise 中使用 from.pathNot 排除同包内部导入：
  // 实际落地拆分为 `from: { path: "^src/languages/([^/]+)/" }` 与 `from: { path: "^src/", pathNot: "^src/languages/" }` 两条精确规则，
  // 仿照现有 `no-cross-module-deep-import` 与 `no-external-module-deep-import` 写法。
},

// 规则 4：核心层/工作流/适配器/平台严禁直接导入具体语言包
{
  name: "no-core-import-concrete-language",
  severity: "error",
  comment:
    "Only composition/ may import concrete language implementations under src/languages/<lang>/; Core layers must depend solely on contracts/public.ts (or injected ports).",
  from: {
    path: "^src/(shared|platform|modules|workflows|adapters)/",
  },
  to: {
    path: "^src/languages/(?!contracts/|registry/)[^/]+/",
  },
},

// 规则 5：语言包严禁反向导入 modules / workflows / adapters / composition（强制原始事实 -> Core 单向流）
{
  name: "no-language-import-modules",
  severity: "error",
  comment:
    "src/languages/ must only extract raw language facts and must never import modules/, workflows/, adapters/, or composition/.",
  from: {
    path: "^src/languages/",
  },
  to: {
    path: "^src/(modules|workflows|adapters|composition)/",
  },
},

// 规则 6a：严禁跨具体语言包互导
{
  name: "no-cross-language-import",
  severity: "error",
  comment:
    "Concrete language packages under src/languages/<lang>/ must not import each other.",
  from: {
    path: "^src/languages/(?!contracts/|registry/)([^/]+)/",
  },
  to: {
    path: "^src/languages/(?!contracts/|registry/)[^/]+/",
    pathNot: "^src/languages/$1/",
  },
},

// 规则 6b：同语言包内部严格单向子分层：runtime/ <- {detector, analysis, verification, transforms}/ <- public.ts
{
  name: "no-language-runtime-upward-import",
  severity: "error",
  comment:
    "Within src/languages/<lang>/, runtime/ is the lowest internal layer and must not import detector/, analysis/, verification/, transforms/, or public.ts.",
  from: {
    path: "^src/languages/(?!contracts/|registry/)([^/]+)/runtime/",
  },
  to: {
    path: "^src/languages/$1/(detector|analysis|verification|transforms)/|^src/languages/$1/public\\.(ts|js)$",
  },
},
{
  name: "no-language-subdomain-mesh",
  severity: "error",
  comment:
    "Sibling subdomains ({detector, analysis, verification, transforms}) within src/languages/<lang>/ must not cross-import each other or public.ts; shared helpers belong in runtime/.",
  from: {
    path: "^src/languages/(?!contracts/|registry/)([^/]+)/(detector|analysis|verification|transforms)/",
  },
  to: {
    path: "^src/languages/$1/(detector|analysis|verification|transforms)/|^src/languages/$1/public\\.(ts|js)$",
    pathNot: "^src/languages/$1/$2/",
  },
},

// 规则 7（P3 / M18 启用）：ts-morph 彻底收口至 src/languages/typescript/
{
  name: "no-ts-morph-outside-ts-language",
  severity: "error",
  comment:
    "Enabled in P3/M18: ts-morph must be encapsulated strictly inside src/languages/typescript/.",
  from: {
    path: "^src/",
    pathNot: "^src/languages/typescript/",
  },
  to: {
    path: "node_modules/ts-morph",
  },
},
```

> **规则生效时点**：规则 1–6、`domain-purity` 更新及 `no-direct-write-module-runtime-import` 扩展均在 **P1 / M17** 启用并补充 `tests/architecture/arch-guard.test.ts` 正负向单测；规则 7（`no-ts-morph-outside-ts-language`）在 **P3 / M18** 将 `platform/ts-project/` 迁入 `src/languages/typescript/runtime/` 后立即启用。

---

## 4. 两级模型 `Workspace → ProjectUnit[]`、双路径坐标系与 Wave 2 扩展预留

### 4.1 两级模型契约（定义于 `src/languages/contracts/public.ts`）

```ts
export type LanguageId = "typescript" | "python" | "go";

/**
 * 稳定项目单元标识，格式：`<languageId>:<rootPath>`（可选带配置区分后缀，如 `ts:.#tsconfig.app.json`）。
 * 在单仓、Worktree 副本与多次运行间保持逐字节一致。
 */
export type ProjectUnitId = string;

export interface ProjectUnitDescriptor {
  readonly projectUnitId: ProjectUnitId;
  readonly languageId: LanguageId;
  readonly displayName: string;
  /** 相对仓库根目录的 POSIX 路径；单根项目固定为 `"."` */
  readonly rootPath: WorkspacePath | ".";
  /** 相对仓库根目录的配置文件列表（如 `["tsconfig.json"]`、`["services/api/pyproject.toml"]`） */
  readonly configFiles: readonly WorkspacePath[];
  /** 主清单文件相对仓库根目录路径（如 `package.json`、`pyproject.toml`、`go.mod`） */
  readonly manifestPath: WorkspacePath | null;
  readonly capabilityMatrix: CapabilityMatrix;
}
```

`WorkspaceDescriptor`（`src/modules/workspace/`）在 v2 中持有：
- `workspaceId`、`name`、`revision`、`submodulePaths`（保持不变）；
- `projectUnits: readonly ProjectUnitDescriptor[]`（替代单一 `tsconfigPath`）；
- `stackInventory?: StackInventory`（Wave 2 P6 启用，见 4.4 节）。

### 4.2 双路径坐标系规范

| 坐标系 | 表示形式 | 适用范围 | 约束与换算 |
|---|---|---|---|
| **A：仓库相对路径** | `WorkspacePath`（POSIX `/`，绝不带盘符与绝对路径） | 所有跨模块 DTO、依赖图节点与边、`SymbolId.file`、切片、Patch 路径、Git 暂存路径、Evidence 与脱敏错误消息 | 始终相对**仓库根目录**（`repoRoot` 或 `worktreeRoot`），确保主仓与 Worktree 间指纹、图与 API 快照逐字节可比。 |
| **B：项目单元绝对根路径** | 仅限内部运行期 `string`（严禁进入任何对外 DTO/Evidence） | 外部工具/测试子进程 `cwd`、Worktree 依赖目录探测、语言本地配置解析 | 统一由 `src/platform/fs/` 纯边界函数 `resolveProjectRoot(workspaceRootAbs, projectUnit.rootPath)` 换算，强制校验位于 `workspaceRootAbs` 边界内且无符号链接逃逸；`rootPath === "."` 返回规范化 `workspaceRootAbs`。 |

```ts
export function resolveProjectRoot(
  workspaceRootAbs: string,
  projectUnitRootPath: WorkspacePath | ".",
): Result<string, FsBoundaryError>;
```

### 4.3 单项目默认解析与多项目 `AMBIGUOUS_PROJECT_UNIT` fail-closed 规则

1. **0 个受控项目单元**：返回稳定错误 `NO_SUPPORTED_PROJECT_UNIT`（`doctor` 仍返回诊断报告与已发现的非受控栈信息）。
2. **恰好 1 个受控项目单元**：当调用方未显式传 `projectUnitId` 时，自动默认选中该唯一单元（保持 v1 单仓零配置体验）。
3. **≥ 2 个受控项目单元**：
   - 若调用方传入 `projectUnitId`（或在兼容入口传入 `tsconfigPath` 且唯一匹配某 TS `ProjectUnit`），则精准路由至该单元；
   - 若未指定或匹配多个单元，**严格 fail-closed 返回 `AMBIGUOUS_PROJECT_UNIT`**，错误载荷携带脱敏后的候选列表 `candidates: readonly Pick<ProjectUnitDescriptor, "projectUnitId" | "languageId" | "rootPath" | "configFiles">[]`，严禁静默猜测第一个项目单元；
   - 若传入不存在的 `projectUnitId`，返回 `PROJECT_UNIT_NOT_FOUND`。

### 4.4 Wave 2 语言无关项目理解增强预留（P6）

以下 3 项只读能力完全语言无关，分别挂接于 `modules/workspace` 与 `modules/analysis/domain`，不增加具体语言包耦合：

1. **全仓只读栈盘点（`StackInventory`）**：
   - 扫描仓库受跟踪/非忽略文件与典型声明文件（如 `Dockerfile`、`compose.yaml`、`.github/workflows/`、`Cargo.toml`、`pom.xml`、`pyproject.toml`、`go.mod`、`package.json`），输出语言文件/行数占比及框架与基础设施指纹。
   - 每个检测条目强制标注 `supportTier: "full_control_plane" | "inventory_only"`，诚实声明哪些技术栈可进入微重构闭环，哪些仅用于全局架构认知。
2. **有界只读 Git 演化证据（`GitEvolutionSignal`）**：
   - 复用 `platform/git-cli/` 增加只读、无写锁（`GIT_OPTIONAL_LOCKS=0`）、有界窗口（默认最近 90 天且上限 500 commits）的 `git log --numstat` 查询。
   - 在 `modules/analysis/domain/` 计算单文件变更频次（`churnCount`）与文件对共变耦合度（`coChangePairs`），作为可选只读加权因子融入热点与技术债排序；非 Git 仓库或浅克隆自动省略并诚实写入 `limitations`。
3. **目录/模块级依赖矩阵与结构化技术债体检摘要**：
   - 在 `modules/analysis/domain/` 中基于既有静态依赖图（文件或包粒度）按目录前缀向上聚合，生成 `ModuleDependencyMatrix`（模块间入度/出度/跨模块环）与 `TechDebtHealthSummary`（循环密度、逃生舱密度、热点集中度、演化风险 Top-N），为大型仓库提供高层治理视角。

---

## 5. 5 个正交全异步窄端口 + 独立依赖环境端口（`src/languages/contracts/public.ts`）

### 5.1 原始事实提取（Language）vs 纯领域算法（Core）边界

| 归属层 | 职责内容（严禁越界） |
|---|---|
| **`src/languages/<lang>/`**（原始事实提取） | 源码文件集合与有效行数、静态导入有向边（`from -> to`, `kind`）、顶层/成员符号清单与语义引用、Public API 导出签名、逃生舱原始命中（`category` + `rawKind` + 位置）、单文件复杂度原始度量（有效行、最大函数行/复杂度）、残余未知项（`ResidualUnknown`）、关联测试文件映射、单文件内部符号依赖边与外部消费者列表、写后 AST 语法检查、语言特定命令/环境探查。 |
| **`src/modules/analysis/domain/`**（纯领域算法） | 确定性 Tarjan SCC 强连通分量检测、节点 `fanIn`/`fanOut`/`hotspotScore` 计算、自底向上微重构计划（`buildRefactorPlan`）、覆盖感知可执行工单富化（`workOrderEnricher`）、外科手术切片内聚聚类/共享状态瓶颈/最小割破环建议（`refactorSliceAdvisor`）、Wave 2 Git 演化加权排序与目录级依赖矩阵聚合。 |

```ts
export interface RawFileFact {
  readonly path: WorkspacePath;
  readonly effectiveLines: number;
  readonly isTestFile: boolean;
}

export interface RawProjectAnalysisFacts {
  readonly languageId: LanguageId;
  readonly projectUnitId: ProjectUnitId;
  readonly graphGranularity: "file" | "package";
  readonly files: readonly RawFileFact[];
  readonly edges: readonly DependencyEdge[];
  readonly unknowns: readonly ResidualUnknown[];
  readonly escapeHatches: readonly EscapeHatchFinding[];
  readonly fileComplexity: readonly FileComplexityMetrics[];
  readonly relatedTestsByFile: Readonly<Record<WorkspacePath, readonly WorkspacePath[]>>;
  readonly limitations: readonly string[];
}

export interface RawFileSliceFacts {
  readonly file: WorkspacePath;
  readonly focusSymbolId: SymbolId | null;
  readonly complexity: FileComplexityMetrics;
  readonly escapeHatches: readonly EscapeHatchFinding[];
  readonly symbols: readonly SliceSymbolNode[];
  readonly internalEdges: readonly SliceInternalEdge[];
  readonly cycleSymbolEdges: readonly SliceCycleSymbolEdge[];
  readonly externalConsumers: ExternalConsumersSlice;
  readonly projectConfigSummary: ProjectConfigSliceSummary;
  readonly relatedTestFiles: readonly WorkspacePath[];
  readonly unknowns: readonly ResidualUnknown[];
  readonly limitations: readonly string[];
}
```

### 5.2 五个正交全异步窄端口精确签名

#### 端口 1：`ProjectDetectorPort`（项目单元发现）

```ts
export interface ProjectDetectionHints {
  readonly preferredProjectUnitId?: ProjectUnitId;
  /** 仅用于从薄兼容层传递特定配置文件路径提示（例如旧 `--tsconfig`） */
  readonly explicitConfigPath?: WorkspacePath;
}

export interface ProjectDetectorPort {
  readonly languageId: LanguageId;
  detectProjects(
    workspaceRootAbs: string,
    hints?: ProjectDetectionHints,
  ): Promise<Result<readonly ProjectUnitDescriptor[], LanguageError>>;
}
```

#### 端口 2：`StaticAnalysisProviderPort` & `LanguageAnalysisSession`（含 TS 零二次冷启动复用）

> **避免 TS 会话二次冷启动**：支持进程内内置类型检查的语言（如 TypeScript，`capabilityMatrix.typecheckSource === "builtin_session"`）直接在活跃的 `LanguageAnalysisSession` 上实现可选方法 `collectBuiltinTypeDiagnostics()`。工作流在单次主仓基线会话与单次 Worktree 候选会话内，复用同一个已加载的 `ts-morph` Project 完成依赖图、适应度、Public API 与类型诊断采集，**杜绝二次冷启动 `ts-morph`**；而外置 L2 工具链语言（Python `pyright`/`mypy`、Go `go vet`，`typecheckSource === "external_toolchain"`）不实现该方法，统一走 `VerificationProviderPort.runExternalTypeCheck()`。

```ts
export interface OpenLanguageSessionInput {
  readonly workspaceRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly readonlyDependencyLookupRoots?: readonly string[];
}

export interface LanguageAnalysisSession {
  readonly languageId: LanguageId;
  readonly projectUnitId: ProjectUnitId;
  extractProjectFacts(): Promise<Result<RawProjectAnalysisFacts, LanguageError>>;
  extractFileSliceFacts(
    input: ExtractRefactorSliceInput,
  ): Promise<Result<RawFileSliceFacts, LanguageError>>;
  listSymbols(input?: ListSymbolsInput): Promise<Result<SymbolListReport, LanguageError>>;
  findReferences(input: FindReferencesInput): Promise<Result<SymbolReferencesReport, LanguageError>>;
  capturePublicApi(input?: CapturePublicApiInput): Promise<Result<UnifiedPublicApiSnapshot, LanguageError>>;
  /**
   * 仅当 language.capabilityMatrix.typecheckSource === "builtin_session" 时提供（如 TS），
   * 允许复用同一次活跃会话提取类型诊断，避免二次冷启动。
   */
  collectBuiltinTypeDiagnostics?(): Promise<Result<TypeDiagnosticsReport, LanguageError>>;
  /** 幂等异步释放（释放 ts-morph SourceFile 或 WASM Tree/Parser 内存），严禁抛错覆盖主异常 */
  dispose(): Promise<void>;
}

export interface StaticAnalysisProviderPort {
  readonly languageId: LanguageId;
  openSession(
    input: OpenLanguageSessionInput,
  ): Promise<Result<LanguageAnalysisSession, LanguageError>>;
}
```

#### 端口 3：`SyntaxAndPatchSupportPort`（补丁与写后语法校验）

```ts
export interface SyntaxCheckFileInput {
  readonly workspacePath: WorkspacePath;
  readonly content: string;
}

export interface SyntaxDiagnosticItem {
  readonly file: WorkspacePath;
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

export type SyntaxCheckResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly diagnostics: readonly SyntaxDiagnosticItem[] };

export interface SyntaxAndPatchSupportPort {
  readonly languageId: LanguageId;
  isSourceFile(filePath: WorkspacePath): boolean;
  isTestFile(filePath: WorkspacePath): boolean;
  getIgnoredScanDirs(): readonly string[];
  verifySyntax(files: readonly SyntaxCheckFileInput[]): Promise<SyntaxCheckResult>;
}
```

#### 端口 4：`VerificationProviderPort`（仅聚焦验证门禁：工具探查、L2 类型检查与测试命令解析）

> **解耦沙箱职责**：`VerificationProviderPort` **不包含** Worktree 依赖解析方法（已拆出为独立端口 `WorktreeDependencyProviderPort`，见 5.3 节），确保 `modules/sandbox` 在事务准备阶段零耦合验证层。

```ts
export interface ToolchainProbeItem {
  readonly available: boolean;
  readonly toolName: string | null;
  readonly version: string | null;
  readonly detail: string;
}

export interface RuntimeToolchainAvailability {
  readonly typecheck: ToolchainProbeItem;
  readonly projectTests: ToolchainProbeItem;
}

export interface ExternalTypeCheckInput {
  readonly workspaceRootAbs: string;
  readonly projectRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export interface TestCommandSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly display: string;
  readonly cwdAbs: string;
  readonly runnerLabel: string;
  readonly extraAllowedEnvKeys?: readonly string[];
}

export type TestCommandResolution =
  | { readonly kind: "command"; readonly spec: TestCommandSpec }
  | {
      readonly kind: "skipped";
      readonly reasonCode: "NO_TEST_RUNNER" | "DEFAULT_PLACEHOLDER" | "TOOL_NOT_AVAILABLE";
      readonly message: string;
    }
  | {
      readonly kind: "inconclusive";
      readonly reasonCode: "INVALID_PROJECT_MANIFEST" | "TEST_RUNNER_UNAVAILABLE";
      readonly message: string;
    };

export interface VerificationProviderPort {
  readonly languageId: LanguageId;
  probeToolchain(
    projectRootAbs: string,
    projectUnit: ProjectUnitDescriptor,
  ): Promise<RuntimeToolchainAvailability>;
  /** 仅当 capabilityMatrix.typecheckSource === "external_toolchain" 时提供（如 Pyright/Mypy、go vet） */
  runExternalTypeCheck?(
    input: ExternalTypeCheckInput,
  ): Promise<Result<TypeDiagnosticsReport, LanguageError>>;
  resolveTestCommand(
    workspaceRootAbs: string,
    projectRootAbs: string,
    projectUnit: ProjectUnitDescriptor,
  ): Promise<TestCommandResolution>;
  describeLockBehaviorTestRequirement(projectUnit: ProjectUnitDescriptor): string;
}
```

#### 端口 5：`NativeTransformProviderPort`（可选：原生 AST 原子微重构）

```ts
export interface NativeTransformProviderPort {
  readonly languageId: LanguageId;
  planMoveSymbol(
    input: PlanMoveSymbolInput,
  ): Promise<Result<MoveSymbolTransformPlan, RefactoringError>>;
  planRenameSymbol(
    input: PlanRenameSymbolInput,
  ): Promise<Result<RenameSymbolTransformPlan, RefactoringError>>;
  applyTransformPlan(
    input: ApplyTransformPlanInput,
  ): Promise<Result<TransformReceipt, RefactoringError>>;
}
```

### 5.3 独立可选窄端口：`WorktreeDependencyProviderPort` 与 `LanguageAdapter` 聚合

将沙箱依赖解析独立成单职责窄端口，由组合根直接注入给 `modules/sandbox/`，彻底解耦 `sandbox` 与 `verification`：

```ts
export interface ResolveWorktreeDependencyInput {
  readonly strategy: WorktreeDependencyStrategy;
  readonly canonicalRepoRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
}

export interface WorktreeDependencyProviderPort {
  readonly languageId: LanguageId;
  resolveDependencyContext(
    input: ResolveWorktreeDependencyInput,
  ): Promise<Result<WorktreeDependencyContext, LanguageError>>;
}

export interface LanguageAdapter {
  readonly languageId: LanguageId;
  readonly detector: ProjectDetectorPort;
  readonly analysis: StaticAnalysisProviderPort;
  readonly syntaxAndPatch: SyntaxAndPatchSupportPort;
  readonly verification: VerificationProviderPort;
  readonly dependencyProvider?: WorktreeDependencyProviderPort;
  readonly nativeTransforms?: NativeTransformProviderPort;
}
```

---

## 6. 唯一共享 DTO 规范（`src/languages/contracts/public.ts`）

### 6.1 `SymbolId` 向后兼容扩展与唯一方法/接收者编码规范

- **版本与结构不变**：保持 `SYMBOL_ID_VERSION = "sym:v1"` 与 4/5 段格式 `sym:v1|<file>|<kind>|<name>[|<disambiguator>]`（`src/shared/symbolId.ts`），所有现有 TypeScript `SymbolId` 100% 逐字节兼容。
- **扩展 `SYMBOL_KINDS`**：在保留现有 5 项的基础上追加 4 项跨语言通用符号类别：
  ```ts
  export const SYMBOL_KINDS = [
    "function",
    "class",
    "interface",
    "type",
    "variable",
    "method",
    "struct",
    "constant",
    "module",
  ] as const;
  ```
- **钉死方法/接收者唯一编码规范（防止多语言分裂）**：
  - 所有带宿主类型的方法（Python 类方法/静态方法/实例方法、TS 类方法（若未来扩展）、Go 值/指针接收者方法）统一将宿主类型编码入 `<name>` 段，格式固定为 **`Owner.method`**（嵌套类以点分路径 `Outer.Inner.method` 编码）。
  - **Go 接收者规范化**：值接收者 `(s Service)` 与指针接收者 `(s *Service)` 均去除 `*` 与泛型类型参数 `[T]`，统一编码为 `Service.Handle`（`<kind>` 为 `"method"`），因 Go 规范禁止同包同类型同名值/指针接收者共存，故保证唯一性。
  - **Python 类方法规范化**：`class BillingService: def charge(self): ...` 统一编码为 `sym:v1|services/billing.py|method|BillingService.charge`；模块级函数编码为 `sym:v1|services/billing.py|function|compute_tax`。
  - **`VALID_DISAMBIGUATOR` 保持向后兼容**：继续沿用 `/^(?:ov:[0-9a-f]{8}(?:#[1-9]\d*)?|impl(?:#[1-9]\d*)?|#[1-9]\d*)$/`，不引入语言私有消歧语法；`SymbolSummary` 可附带只读展示字段 `ownerName?: string`。

### 6.2 跨语言逃生舱模型（`StandardEscapeHatchCategory` + `rawKind`）

```ts
export type StandardEscapeHatchCategory =
  | "type_bypass"
  | "checker_suppression"
  | "linter_suppression"
  | "unsafe_cast"
  | "swallowed_error";

export interface EscapeHatchFinding {
  readonly category: StandardEscapeHatchCategory;
  /** 语言原始细分标签（保留可读性与向后兼容统计） */
  readonly rawKind: string;
  readonly file: WorkspacePath;
  readonly position: SourcePosition;
  readonly detail: string;
}
```

| 标准类别 (`category`) | TypeScript `rawKind` | Python `rawKind` | Go `rawKind` |
|---|---|---|---|
| `type_bypass` | `explicit_any` | `typing_any` | `any_interface`（仅非泛化滥用场景按规则） |
| `checker_suppression` | `ts_ignore`, `ts_nocheck`, `ts_expect_error` | `type_ignore`, `pyright_ignore` | `go_directive_bypass`（预留） |
| `linter_suppression` | `eslint_disable` | `noqa`, `pylint_disable` | `nolint` |
| `unsafe_cast` | `double_cast_unknown` | `typing_cast_any` | `unsafe_pointer` |
| `swallowed_error` | `empty_catch` | `bare_except_pass`, `empty_except` | `ignored_error` |

- `architectureFitnessDiff` 在 `refactor` 模式下禁止全部 5 类标准逃生舱在受触及生产文件中净增；在 `lock_behavior` 模式下对测试文件禁止 `["checker_suppression", "linter_suppression"]` 净增（彻底消除对 `ts_nocheck`/`eslint_disable` 的硬编码）。

### 6.3 诊断 DTO 宽化与 Public API 泛化

1. **诊断码宽化**：`TypeDiagnostic.code` 从 `number` 宽化为 **`string | number`**（兼容 TS `2322`、Pyright `"reportGeneralTypeIssues"`、Mypy `"arg-type"`、Go `"vet/printf"`）；`diffTypeDiagnostics` 的稳定键继续按 `${fileKey}|${category}|${String(code)}|${message}` 比较。
2. **泛化 `UnifiedPublicApiSnapshot`**：
   ```ts
   export type PublicExportCategory = "value" | "type" | "value-and-type" | "callable" | "constant";

   export interface AnalyzerConfigFingerprint {
     readonly hash: string;
     readonly options: Readonly<Record<string, unknown>>;
   }

   export interface UnifiedPublicApiSnapshot {
     readonly schemaVersion: "1.0";
     readonly languageId: LanguageId;
     readonly entryFiles: readonly WorkspacePath[];
     readonly analyzerVersion: string;
     readonly configFingerprint: AnalyzerConfigFingerprint;
     readonly exportCount: number;
     readonly exports: readonly PublicApiExportEntry[];
   }
   ```
   - `publicApiDiff` 的环境不兼容报告同步泛化为 `AnalyzerEnvironmentMismatchInfo`（比较 `languageId`、`analyzerVersion`、`configFingerprint.hash`）。

### 6.4 `RefactorSliceReport` 去 TS 化与 `graphGranularity` 预留

- 将必填 `tsconfigSummary` 替换为语言无关的 `projectConfigSummary`：
  ```ts
  export type ExternalImportMode =
    | "named"
    | "default"
    | "namespace"
    | "type_only"
    | "export_star"
    | "module_import"
    | "wildcard";

  export interface ProjectConfigSliceSummary {
    readonly languageId: LanguageId;
    readonly projectUnitId: ProjectUnitId;
    readonly rootPath: WorkspacePath | ".";
    readonly configFiles: readonly WorkspacePath[];
    readonly moduleResolutionStyle: string | null;
    /** 仅存脱敏后的纯值语言配置元数据（例如 TS 的 paths/verbatimModuleSyntax、Python 的 srcLayout） */
    readonly languageMetadata?: Readonly<Record<string, unknown>>;
  }
  ```
- **图粒度预留字段**：`DependencyGraphReport` 与 `RawProjectAnalysisFacts` 新增 `readonly graphGranularity: "file" | "package"`（TS/Python 固定 `"file"`；Go 原生包依赖图使用 `"package"`，Tarjan SCC 与热点算法均按节点 ID 无缝运行）。

---

## 7. `CapabilityMatrix` 与 `resolveEffectiveVerificationPolicy` 真值表

### 7.1 能力矩阵模型

```ts
export type CapabilityLevel = "supported" | "partial" | "requires_toolchain" | "unsupported";
export type TypeCheckSource = "builtin_session" | "external_toolchain" | "none";

export interface CapabilityMatrix {
  readonly dependencyGraph: CapabilityLevel;
  readonly symbolsAndReferences: CapabilityLevel;
  readonly refactorSlice: CapabilityLevel;
  readonly verifiedPatch: CapabilityLevel;
  readonly nativeMoveSymbol: CapabilityLevel;
  readonly nativeRenameSymbol: CapabilityLevel;
  readonly typecheckSource: TypeCheckSource;
  readonly gates: {
    readonly typecheck: CapabilityLevel;
    readonly public_api: CapabilityLevel;
    readonly architecture_fitness: CapabilityLevel;
    readonly project_tests: CapabilityLevel;
  };
}
```

**各语言基线能力声明**：

| 能力项 | TypeScript（Wave 1） | Python（Wave 1） | Go（Wave 2） |
|---|---|---|---|
| `dependencyGraph` | `supported` (`file`) | `supported` (`file`) | `supported` (`package`) |
| `symbolsAndReferences` | `supported` | `partial`（静态单仓符号/导入引用） | `partial` |
| `refactorSlice` / `verifiedPatch` | `supported` | `supported` | `supported` |
| `nativeMoveSymbol` / `nativeRenameSymbol` | `supported` | `unsupported`（统一走 `verifiedPatch`） | `unsupported` |
| `typecheckSource` / `gates.typecheck` | `builtin_session` / `supported` | `external_toolchain` / `requires_toolchain`（Pyright/Mypy） | `external_toolchain` / `requires_toolchain`（`go vet`） |
| `gates.public_api` | `supported` | `partial`（`__all__` 与顶层非 `_` 导出签名） | `supported`（大写导出符号签名） |
| `gates.architecture_fitness` | `supported` | `supported` | `supported` |
| `gates.project_tests` | `requires_toolchain`（Node/npm） | `requires_toolchain`（`pytest`/`unittest`） | `requires_toolchain`（`go test`） |

### 7.2 纯领域函数 `resolveEffectiveVerificationPolicy` 签名与真值表

```ts
export interface ResolvePolicyOptions {
  readonly mode: "refactor" | "lock_behavior";
  readonly requireFullToolchain?: boolean;
}

export interface PolicyDegradationNotice {
  readonly gateId: VerificationGateId;
  readonly capability: CapabilityLevel;
  readonly reasonCode: "TOOL_NOT_AVAILABLE" | "UNSUPPORTED_BY_LANGUAGE" | "PARTIAL_CAPABILITY";
  readonly message: string;
}

export interface EffectiveVerificationPolicyResult {
  readonly effectivePolicy: VerificationPolicy;
  readonly degradations: readonly PolicyDegradationNotice[];
  readonly limitations: readonly string[];
}

export function resolveEffectiveVerificationPolicy(
  basePolicy: VerificationPolicy,
  capabilityMatrix: CapabilityMatrix,
  runtimeAvailability: RuntimeToolchainAvailability,
  options: ResolvePolicyOptions,
): EffectiveVerificationPolicyResult;
```

**完整真值表**（解决 `aggregateVerificationDecision` 中 `required + skipped => inconclusive => rollback` 死锁）：

| `CapabilityLevel` | 运行期工具状态 | `mode: "refactor"` 默认 (`requireFullToolchain: false`) | `mode: "refactor"` 严格 (`requireFullToolchain: true`) | `mode: "lock_behavior"`（无论是否严格） |
|---|---|---|---|---|
| `supported` | 可用 | 保持 `basePolicy`（默认 `enabled: true, required: true`）；正常执行。 | 同左。 | 正常执行；`project_tests` 恒 `required: true`。 |
| `partial` | 可用 | 保持 `basePolicy`（`enabled: true`, 保留 `required`），但将能力边界声明写入 `Evidence.limitations`。 | 同左；若门禁执行产出 `inconclusive` 则严格阻断。 | 同左；若 `public_api` 为 `partial` 仍执行并在 `limitations` 披露覆盖边界。 |
| `requires_toolchain` | 已安装可用 | 保持 `basePolicy`（`enabled: true, required: true`）；需授权门禁无授权时仍诚实返 `needs_approval`。 | 同左。 | 同左；`project_tests` 恒 `required: true` 且无授权返 `needs_approval`。 |
| `requires_toolchain` | **未安装 / 不可用** | **降级为 `{ enabled: true, required: false }`**；门禁诚实返回 `status: "skipped", reasonCode: "TOOL_NOT_AVAILABLE"`，降级事实强制写入 `Evidence.limitations` 与 `optionalCaveats`（**绝不伪报 `passed`**）。 | **保持 `{ enabled: true, required: true }`**；门禁返回 `skipped(TOOL_NOT_AVAILABLE)` 后由 `aggregateVerificationDecision` fail-closed 判 `inconclusive` 阻断提交。 | 对非测试门禁（如 `typecheck`）遵循 `requireFullToolchain` 规则；**对 `project_tests` 永不降级**（强制 `{ enabled: true, required: true }`，缺测试运行器直接阻断并映射为 `LOCK_BEHAVIOR_REQUIRES_TEST_RUNNER`）。 |
| `unsupported` | N/A | **降级为 `{ enabled: true, required: false }`**；门禁短路返回 `status: "skipped", reasonCode: "UNSUPPORTED_BY_LANGUAGE"` 并写入 `Evidence.limitations`。 | **保持 `{ enabled: true, required: true }`**；触发 fail-closed 阻断（`inconclusive`）。 | 对非测试门禁遵循 `requireFullToolchain` 规则；**对 `project_tests` 永不降级**（直接阻断）。 |

> **兜底不变量**：若所有门禁降级后导致有效 `requiredGates.length === 0`，`aggregateVerificationDecision`（`aggregateDecision.ts:84-89`）仍严格返回 `decision: "inconclusive"`，确保绝不会在“零必需门禁通过”的情况下误放行 `safe_to_commit`（Wave 1/2 中 `architecture_fitness` 始终为 `supported` 且默认 `required: true`）。

---

## 8. `modules/refactoring/` 收敛方案与 `vitest.config.ts` 覆盖率平移策略

### 8.1 零空壳收敛计划（P3 / M18 原子落地）

| 原文件路径 | 目标归属 | 处理说明 |
|---|---|---|
| `src/modules/refactoring/domain/refactoringTypes.ts`（跨语言通用 plan/receipt/error 类型） | `src/languages/contracts/`（经 `contracts/public.ts` 导出） | 保留现有 `MoveSymbolTransformPlan`、`RenameSymbolTransformPlan`、`TransformReceipt`、`RefactoringError` 等契约，字段 `tsconfigPath` 演进为 `projectUnitId`（兼容层可选投影）。 |
| `src/modules/refactoring/domain/{renameValidation,supportMatrix}.ts` | `src/languages/typescript/transforms/` | TS 标识符/保留字校验与 v1 支持/拒绝矩阵归属 TS 语言包。 |
| `src/modules/refactoring/{supportChecker,renameSupportChecker,renameScopeChecker,renamePublicApiCheck,movePlanner,renamePlanner,importRewriter,renameApplier,planExecutionHelpers,planLocalRollback,planApplier}.ts` | `src/languages/typescript/transforms/` | 连同内存快照逆序本地回滚一并迁入，内部通过 `../runtime/` 访问 `ts-morph`，严禁被兄弟子域导入。 |
| `src/platform/ts-project/*` | `src/languages/typescript/runtime/` | 彻底移除 `platform/` 对 `ts-morph` 的依赖，同时启用规则 `no-ts-morph-outside-ts-language`。 |
| `src/modules/refactoring/`（整个目录） | **直接删除** | 严禁保留空壳透传目录；同期将 `AGENTS.md` 与 `ARCHITECTURE.md` 中的“6 个高内聚业务模块”更新为“5 个高内聚业务模块”以同步通过 `tests/architecture/arch-guard.test.ts`。 |

### 8.2 `vitest.config.ts` 覆盖率阈值无缝平移策略

保持现有全局底线（`lines: 75 / statements: 75 / branches: 62 / functions: 82`）与核心目录严格底线只增不减：

| 里程碑阶段 | `vitest.config.ts` 关键目录阈值变更 |
|---|---|
| **当前基线（M15.1–P2）** | 维持 `src/modules/{sandbox,patching,refactoring}/**` 与 `src/workflows/execute-safe-step/**` 现有阈值；P1 新增 `src/languages/registry/**`（`lines: 80, statements: 80, branches: 70, functions: 85`）。 |
| **P3 / M18（删除 `modules/refactoring/` 同次提交）** | 将 `"src/modules/refactoring/**": { lines: 80, statements: 80, branches: 70, functions: 90 }` **原子平移**为 `"src/languages/typescript/transforms/**": { lines: 80, statements: 80, branches: 70, functions: 90 }`，零窗口空窗期。 |
| **P4 / M19（Python 语言包落地）** | 新增 `"src/languages/python/**": { lines: 78, statements: 78, branches: 65, functions: 85 }`（覆盖分析、语法校验与验证适配）。 |
| **P7 / M22（Go 语言包落地）** | 新增 `"src/languages/go/**": { lines: 78, statements: 78, branches: 65, functions: 85 }`。 |

---

## 9. 安全模型、WASM / 子进程资源唯一所有权与幂等异步释放规范

### 9.1 边界与命令执行安全

1. **零 Shell 执行**：所有 L2 外部工具（`pyright`、`mypy`、`pytest`、`python -m unittest`、`go vet`、`go test`、`npm`/`pnpm`/`yarn`）均通过 `platform/process/runProcess.ts` 以 `spawn(..., { shell: false })` 执行；Windows 上若无法定位无 shell 原生可执行入口直接 fail-closed，绝不退化为 `cmd.exe /c` 或 `shell: true`。
2. **最小环境变量白名单 + 路径脱敏**：L2 子进程仅继承 `envSanitizer.ts` 最小白名单键与显式声明的受控覆盖键（如 `NODE_PATH`、`VIRTUAL_ENV`、`GOPATH`/`GOMODCACHE` 只读路径）；所有 stdout/stderr 与错误消息必须同时脱敏 `workspaceRoot`、`worktreePath` 与 `readonlyDependencyLookupRoots`。
3. **WASM 离线确定性**：`web-tree-sitter` 与各语言 `.wasm` 语法文件随 npm 依赖本地静态分发，运行时仅从受控包路径加载，**严禁运行时从网络下载 `.wasm` 二进制**。

### 9.2 资源唯一所有权与幂等异步释放

| 资源类型 | 唯一所有者 | 释放动作与确定性约束 |
|---|---|---|
| `ts-morph Project`（TS） | 单次 `TypeScriptAnalysisSession` 实例 | `await session.dispose()` 幂等执行 `sourceFile.forget()` + `removeSourceFile()`；释放后再次调用 `dispose()` 为无害 no-op。 |
| `web-tree-sitter` `Parser` & `Tree`（Python / Go） | 单次 `LanguageAnalysisSession` 实例 | 每个会话独占其 `Parser` 与解析产出的 `Tree`，在 `await session.dispose()` 中显式调用 `tree.delete()` / `parser.delete()` 释放 WASM 线性内存（严禁依赖 JS GC）；不可变只读 `Language` 语法句柄归属于 `create<Lang>LanguageAdapter()` 实例（**禁止模块级可变全局单例**）。 |
| L2 受控子进程 | 单次 `runProcess()` 调用 | 超时或 `AbortSignal` 触发 `killProcessTree` 终止整棵进程树；`finally` 清理定时器与事件监听。 |
| Git Worktree 与跨进程锁 | `SandboxTransaction` 实例 | 遵循既有严格顺序：**`await candidateSession.dispose()` → `commit/rollback(sandbox)` → `safeReleaseLock()` → `saveEvidence()`**，确保 Windows 下 Worktree 删除前无残留文件句柄；任何释放错误写入 `CleanupDiagnostic`，绝不覆盖原始业务异常。 |

---

## 10. 两波次演进路线图与验收矩阵

### Wave 1：P1–P5（交付 TS + Python v2.0 与实战验货）

| 里程碑 | 核心交付范围 | 架构门禁与验收标准 |
|---|---|---|
| **P1 / M17** | 新建 `src/languages/contracts/public.ts` 与 `src/languages/registry/public.ts`；落地 `resolveProjectRoot`、`resolveEffectiveVerificationPolicy`（含全真值表纯单测）；组合根拆出 `createLanguageRegistry.ts`；在 `.dependency-cruiser.cjs` 启用规则 1–6、`domain-purity` 更新与写防绕过扩展。 | `arch-guard.test.ts` 覆盖全部新增 depcruise 正负向用例；`npm run check` 全绿；既有 236+ 测试零破坏。 |
| **P2 / M17.5** | 全异步化 `AnalysisSession` / `execute-safe-step` / 只读 workflows；消除 `analysis` 与 `verification` 平行重复 DTO；重构 `projectTestGate`（≤ 230 有效行）、`typeCheckGate`、`architectureFitnessDiff`、`patching`、`sandbox`（接入 `WorktreeDependencyProviderPort`）与 `transactionFinalizer`。 | 零 Triple-DTO；`projectTestGate.ts` 有效行大幅脱离 350 警戒线；`npm run check` 与 `npm run test:coverage` 全绿。 |
| **P3 / M18** | 新建 `src/languages/typescript/`（收编 `platform/ts-project/` 与 `modules/refactoring/`）；删除 `src/modules/refactoring/`；启用规则 7 `no-ts-morph-outside-ts-language`；平移 `vitest.config.ts` 覆盖率阈值；同步更新 `AGENTS.md` / `ARCHITECTURE.md`（5 模块）。 | `src/modules/refactoring/` 零残留；TS 单会话零二次冷启动实测验证；全量 TS 单元/集成/CLI/MCP E2E 100% 绿灯。 |
| **P4 / M19** | 新建 `src/languages/python/`（`web-tree-sitter` + `tree-sitter-python` L1 静态分析、符号/切片、逃生舱/复杂度、写后语法校验 + Pyright/Mypy/Pytest L2 受控验证 + venv 依赖上下文）；新增 Python 迷你巨石夹具与全链路测试。 | 无 Pyright/Mypy 环境不死锁（诚实 `skipped(TOOL_NOT_AVAILABLE)` + `limitations`），`requireFullToolchain: true` 严格阻断；`lock_behavior` 缺测试运行器返回 `LOCK_BEHAVIOR_REQUIRES_TEST_RUNNER`；Python 覆盖率达标。 |
| **P5 / M20** | **v2.0 实战验货**：对真实复杂 TS 与 Python 仓库执行 `doctor -> analyze -> plan -> slice -> lock_behavior -> refactor -> rollback` 端到端闭环验证；同步 CLI/MCP Schema、文档、`SKILL.md` 与跨平台 CI。 | `npm ci && npm run clean && npm run check && npm run test:coverage` + `npm pack --dry-run` 全绿；TS 零退化 + Python 实战闭环通过。 |

### Wave 2：P6–P7（混合仓契约 + 语言无关理解增强 + Go + 分层缓存）

| 里程碑 | 核心交付范围 | 架构门禁与验收标准 |
|---|---|---|
| **P6 / M21** | 落地多 `ProjectUnit` 混合仓契约（`AMBIGUOUS_PROJECT_UNIT` fail-closed、`--project-unit` / MCP 参数、双路径跨项目隔离）+ 3 项语言无关项目理解增强：① 全仓 `StackInventory`（区分 `full_control_plane` vs `inventory_only`）；② `platform/git-cli` 有界只读 Churn/Co-change 演化加权排序；③ 目录/模块级依赖矩阵与结构化技术债体检摘要。 | TS+Python 混合仓夹具 E2E 通过（未指定单元必报 `AMBIGUOUS_PROJECT_UNIT`，指定单元精准隔离操作且子进程 `cwd` 指向子项目根）；非 Git 仓演化查询诚实降级无报错。 |
| **P7 / M22** | 新建 `src/languages/go/`（`tree-sitter-go` + `go.mod`、`graphGranularity: "package"`、`Owner.method` 接收者符号、导出 API 快照、`go vet` / `go test` L2 验证）+ 分层只读缓存（按 `(workspaceId, projectUnitId, revisionFingerprint, scope)` 隔离与单项目精准失效）。 | Go 夹具包级循环检测、切片、`verifiedPatch` 与 L2 验证 E2E 通过；跨语言缓存无串扰且写后精准失效；全仓 `npm run check` 与 `npm run test:coverage` 全绿。 |

---

## 11. 增补决策（M32 / 切片 32.3）：受限 JavaScript 只读依赖图能力边界

1. **诚实能力范围**：新增 `LanguageId = "javascript"`，仅提供 Tier 0 静态只读依赖图能力（`.js` / `.mjs` / `.cjs`；ESM `import`/`export ... from`、静态字面量动态 `import()` 与未被局部词法作用域遮蔽的 CommonJS 字面量 `require()`），**严禁宣称完整 JS 控制平面**。
2. **12 项能力矩阵与 `SupportLevel`**：保留现有 12 项能力矩阵，仅 `dependency_graph` 声明为 `"partial"`（`executionTier: "tier0_static"`），其余 11 项（`symbols_and_references`、`refactor_slice`、`verified_patch`、`native_move_symbol`、`native_rename_symbol`、`gate_typecheck`、`gate_public_api`、`gate_architecture_fitness`、`gate_project_tests`、`gate_external_checks`、`dead_code_analysis`）一律声明为 `"unsupported"`，`typecheckSource: "none"`。`StackInventory` 的 `SupportLevel` 增补 `"readonly_graph"`，不得把 JS 标记为 `"full_control_plane"`。
3. **承载位置与依赖封口**：为严格保持 `no-ts-morph-outside-ts-language` 与语言包零互导规则，受限 JS 工厂驻留于 `src/languages/typescript/` 内部（复用 TS 编译器只读语法解析器 `ts.createSourceFile`，不创建类型检查器），经 `src/languages/typescript/public.ts` 导出独立 `createJavaScriptLanguageAdapter()` 并由 `src/composition/createLanguageAdapters.ts` 注册为独立 `javascript` 适配器。
4. **未实现端口与混合仓去重**：所有未实现的分析/符号/切片/API/类型检查/写入/变换入口一律显式返回 `CAPABILITY_UNSUPPORTED`，禁止靠返回空图或忽略文件冒充成功；混合 TS/JS 仓库聚合时按规范 `WorkspacePath` 去重（优先保留完整 TS 控制平面文件度量，避免 `allowJs: true` 双计）。
