# PROGRESS.md — `refact-mcp` 里程碑进度记录

> 每次里程碑完成 Step 2 验证后如实更新本文件；未运行的命令必须标注 `NOT RUN`，严禁虚报结果。

---

## 里程碑总览

| 里程碑 | 主题 | 状态 | 备注 |
|---|---|---|---|
| M0 | 工程脚手架、耦合/内聚双门禁与迷你巨石夹具 | 已完成 | 双硬门禁、5 项架构负向测试与离线夹具均通过 |
| M1 | 第 1 条纵向切片：只读工作区、依赖图/盲区分析与 CLI doctor/analyze | 已完成 | 36 模块 0 架构违规、27 项测试与编译产物 CLI E2E 全部通过 |
| M2 | 分析纵深切片：符号索引、语义引用、Public API 快照、类型诊断与安全规划 | 已完成 | 52 模块 0 架构违规、43 项测试与编译产物 CLI `plan --json` E2E 全部通过 |
| M3 | 受控子进程与 Git Worktree 事务状态机 | 已完成 | 70 模块 0 架构违规、63 项测试（含真实临时 Git 仓库集成与进程树强杀）及完整 `npm run check` 全部通过 |
| M4 | 多证据验证引擎与 CLI `verify` | 已完成 | 86 模块 0 架构违规、91 项测试（含 5×5×5 纯聚合矩阵、三道门禁、真实子进程超时/截断隔离与 CLI `verify` E2E）及完整 `npm run check` 全部通过 |

---

## M4：多证据验证引擎与 CLI `verify`

### 交付范围
- `src/modules/verification/domain/`（零 I/O）：
  - `verificationTypes.ts`：门禁 5 态（`passed` | `failed` | `skipped` | `needs_approval` | `inconclusive`）、汇总 4 态决策（`safe_to_commit` | `blocked` | `requires_human_approval` | `inconclusive`）、`VerificationPolicy`（含 `DEFAULT_REFACTOR_VERIFICATION_POLICY` 与 `STANDALONE_VERIFY_POLICY`）、独立能力令牌 `ExecutionAuthorization` 与诚实边界声明 `VERIFICATION_LIMITATIONS`；
  - `aggregateDecision.ts`：纯聚合规则与 fail-closed `isValidExecutionAuthorization`；
  - `typeCheckDiff.ts`：基于稳定语义键（`file|category|code|message`，不依赖易漂移行号）的多重集诊断 diff；
  - `publicApiDiff.ts`：TypeScript 版本与 `compilerOptions` 指纹一致性校验及 `added` / `removed` / `changed` 分类。
- `src/modules/verification/`（零跨模块直接依赖，通过窄端口隔离）：
  - `ports.ts`：`TypeDiagnosticsProviderPort`、`PublicApiProviderPort`、`ProcessRunnerPort`；
  - `gates/typeCheckGate.ts`（Gate 1：对比基线与候选诊断，披露基线错误数，新增错误 > 0 必 `failed`）；
  - `gates/publicApiGate.ts`（Gate 2：指纹不一致返 `inconclusive`，`removed`/`changed` 恒阻断，`added` 明确报告并按策略控制，独立无基线诚实返 `skipped`）；
  - `gates/projectTestScriptInspector.ts` + `gates/projectTestGate.ts`（Gate 3：`workspaceBoundary` 边界校验、`package.json` 测试脚本探测、未授权返 `needs_approval` 且零执行、跨平台无 shell `npm-cli.js` 定位与 `platform/process` 受控执行，预留 `envOverrides` 与 `signal`）；
  - `verificationPipeline.ts`（顺序执行、支持 `failFast` 短路、未预期异常隔离为结构化 `inconclusive`）与唯一公开出口 `public.ts`（显式具名导出，禁 `export *`）。
- `src/workflows/verify-workspace/`、`src/adapters/cli/`、`src/composition/createApplication.ts`：
  - 新增 `verify-workspace` 窄端口编排（`index.ts` 显式具名导出，`AnalysisSession` 独占并在 `finally` 幂等释放）；
  - CLI 新增 `verify <workspace> [--tsconfig <path>] [--allow-exec] [--json]` 与 `verifyFormatter.ts`（退出码：`safe_to_commit -> 0`，其余决策 `-> 1`，参数错误 `-> 2`）。
- 测试：`tests/modules/verification/aggregateDecision.test.ts`（含 5×5×5 全组合 125 态矩阵）、`typeCheckGate.test.ts`、`publicApiGate.test.ts`、`projectTestGate.test.ts`、`verificationPipeline.test.ts`、`tests/workflows/verifyWorkspace.integration.test.ts`，以及扩展 `tests/cli/cli.e2e.test.ts`。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (86 modules, 353 dependencies)；`public.ts` `export *` 检查通过 |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（全仓满足 `max-lines <= 350`、`max-lines-per-function <= 70`、`complexity <= 15`） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 21 files, 91 passed（含 125 态聚合矩阵、行号无关诊断 diff、指纹不一致拦截、子进程超时强杀、输出截断且零父进程 stdout 污染与 CLI `verify` E2E） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json` 编译输出至 `dist/` |
| `npm run check` | PASSED | 全量门禁串联通过（退出码 0） |
| `node dist/composition/cliEntry.js verify fixtures/messy-monolith` | PASSED | 退出码 1，`Decision: requires_human_approval`（`project_tests: NEEDS_APPROVAL`，明确提示 `--allow-exec`），无绝对路径泄漏 |
| `node dist/composition/cliEntry.js verify fixtures/messy-monolith --allow-exec` | PASSED | 退出码 0，`Decision: safe_to_commit`（`typecheck: PASSED`、`public_api: SKIPPED`、`project_tests: PASSED`），诚实披露独立模式局限 |

---

## M3：受控子进程与 Git Worktree 事务状态机

### 交付范围
- `src/platform/process/`：`types.ts`、`envSanitizer.ts`（最小白名单环境变量，兼容 Windows 键名大小写并保留 `PATH`/`SystemRoot`/`ComSpec`/`TEMP`/`TMP` 等系统变量，隔离敏感父环境变量）、`killProcessTree.ts`（跨平台进程树终止：Windows 实测 `taskkill /PID /T /F` 并在受限令牌环境下自动降级 `.NET Process.Kill(true)`；POSIX 按进程组 `SIGTERM`→`SIGKILL` 实现）、`runProcess.ts`（`spawn(..., { shell: false })`、超时、`AbortSignal`、`stdout`/`stderr` 独立字节上限截断）
- `src/platform/git-cli/`：`types.ts`、`gitCommandRunner.ts`、`gitParsers.ts`（`status --porcelain=v1 -z --untracked-files=all` 与 `worktree list --porcelain`）、`gitClient.ts`（仅经由 `platform/process` 参数数组调用 git，显式路径暂存、`--no-verify` 提交、ff-only 合并与安全删分支），并将 `readGitRevision.ts` 收口至 `platform/process`
- `src/modules/sandbox/`：
  - 纯领域层：`domain/transactionTypes.ts`（11 态严格判别联合 `SandboxTransactionState`、`WorktreeDependencyStrategy`、`ExecutionAuthorization`、`DirtyWorkspaceError` 与 `SandboxError`）、`domain/transactionStateMachine.ts`（零 I/O 合法转移矩阵与 `InvalidTransitionError`）、`domain/dependencyStrategy.ts`（fail-closed 授权校验与诚实安全边界声明）
  - 运行期组件：`repoWriteLock.ts`（实例级零全局状态仓库写互斥锁）、`managedTempRoot.ts`（受管临时目录二次归属校验、唯一事务 ID/安全分支名与脱敏 `ManualRecoveryInfo`）、`worktreeDependencyResolver.ts`（只读 `NODE_PATH`/TS `typeRoots` 与受控安装上下文，绝不在 Worktree 创建 symlink）、`transactionCommit.ts`（二次洁净校验、HEAD 漂移 `merge_conflict` 拦截、合并后清理降级 `committed_with_cleanup_pending`）、`sandboxTransaction.ts`（幂等 `rollback` 与终态防护）、`sandboxManager.ts`（`begin`、`inventoryStaleResources` 只读盘点）与唯一公开出口 `public.ts`
- 文档与 ADR：新增 `docs/adr/ADR-0001-worktree-dependencies.md`，更新 `ARCHITECTURE.md` 模块依赖图与 M3 说明
- 测试：`tests/platform/process/runProcess.test.ts`（6 项）、`tests/modules/sandbox/transactionStateMachine.test.ts`（7 项，含全部 11×11 转移矩阵穷举）、`tests/modules/sandbox/sandboxTransaction.integration.test.ts`（7 项，全部在 `os.tmpdir()` 临时真实 Git 仓库运行）

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (70 modules, 288 dependencies)；`public.ts` `export *` 检查通过 |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（全仓满足 `max-lines <= 350`、`max-lines-per-function <= 70`、`complexity <= 15`） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 15 files, 63 passed（含受控子进程孙进程树终止、`win32` 实测、状态机全矩阵与 7 项临时真实 Git 仓库事务集成测试） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json` 编译输出至 `dist/` |
| `npm run check` | PASSED | 全量门禁串联通过（退出码 0） |

---

## M2：分析纵深切片——符号索引、语义引用、Public API 快照、类型诊断与安全规划

### 交付范围
- `src/shared/symbolId.ts`：零依赖品牌类型 `SymbolId`（`sym:v1|<path>|<kind>|<name>[|<disambiguator>]`，无行号依赖，完整解析/格式化/校验）
- `src/platform/ts-project/`：扩展 `managedTsProject.ts`，新增 `pathSanitizer.ts`（仅对影响类型语义的白名单 `compilerOptions` 计算指纹，兼容 Windows 正反斜杠与盘符大小写的文本路径脱敏）、`symbolCandidates.ts` 与 `symbolRegistry.ts`（统一顶层声明提取与按 `SymbolId` 反查，处理函数重载 `ov:<hash8>`/`impl`、同文件合并声明 `#n` 与匿名默认导出 `<default>`）
- `src/modules/analysis/`：
  - 纯领域层：`domain/inspectionTypes.ts`、`domain/planTypes.ts`、`domain/refactorPlan.ts`（基于缩点 DAG 自底向上排序安全微重构步骤，硬隔离 `blocking` unknown 与循环组）
  - 适配器层：`inspectSymbols.ts`（5 类顶层声明与 `offset`/`limit` 上限保护）、`findReferences.ts`（TS Language Service 语义引用与 `import`/`type`/`value`/`export` 分类）、`capturePublicApi.ts`（显式入口或自动发现 `src/index.ts`/`index.ts`，fail-closed，跨目录逐字节一致快照）、`collectTypeDiagnostics.ts`（TS Compiler API 结构化诊断与路径脱敏）
  - 扩展 `analysisSession.ts` 与 `public.ts`（显式具名导出，零底层类型泄漏）
- `src/workflows/plan-refactor/`、`src/composition/createApplication.ts`、`src/adapters/cli/`：窄端口编排（单会话 + `finally` 幂等释放不覆盖主异常）、显式具名导出 `index.ts`、新增 `planFormatter.ts` 与 CLI `plan <workspace> [--tsconfig <path>] [--json]`
- 测试：`tests/shared/symbolId.test.ts`、`tests/platform/ts-project/symbolRegistry.test.ts`、`tests/modules/analysis/symbolsAndReferences.test.ts`、`tests/modules/analysis/publicApiAndDiagnostics.test.ts`、`tests/modules/analysis/refactorPlan.test.ts`、`tests/workflows/planRefactor.integration.test.ts`，以及扩展 `tests/cli/cli.e2e.test.ts`

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (52 modules, 202 dependencies)；`public.ts` `export *` 检查通过 |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（全仓最大单文件 311 行、复杂度 ≤ 15） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 12 files, 43 passed（含 SymbolId 行号不变性、语义引用防误伤、跨目录逐字节一致 Public API 快照、TS 2322 诊断、规划纯单测与 CLI `plan --json` E2E） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json` 编译输出至 `dist/` |
| `node dist/composition/cliEntry.js plan fixtures/messy-monolith` | PASSED | 退出码 0，隔离 `src/dynamicLoader.ts`（blocked）与 `billingFlow<->orderFlow`（cycleBreak），自底向上输出 3 个安全步骤且无绝对路径泄漏 |

---

## M1：第 1 条纵向切片——只读工作区、依赖图/盲区分析与 CLI doctor/analyze

### 交付范围
- 生产依赖：`ts-morph`、`commander`、`zod`（仅限 CLI 入口边界）与 `package.json` `bin`（`refact-mcp -> ./dist/composition/cliEntry.js`）
- `src/shared/`：`Result<T, E>` 判别联合与品牌值对象 `WorkspacePath`（零外部依赖）
- `src/platform/`：`fs/workspaceBoundary.ts`（防穿越/跨盘符/符号链接逃逸 + Windows 路径归一化）、`git-cli/readGitRevision.ts`（最小只读 Git 探测）、`ts-project/managedTsProject.ts`（隔离 `ts-morph` 实例、目录过滤、中途失败清理与幂等 `dispose()`）
- `src/modules/workspace/`：`inspectWorkspace`、不可变 `WorkspaceDescriptor`、判别联合 `WorkspaceRevision`（`git` / `content-hash` 降级）与 `public.ts`
- `src/modules/analysis/`：纯领域层（确定性 Tarjan SCC、原始指标与可解释热点公式、确定性 ID `ResidualUnknown` 与诚实 `ANALYSIS_LIMITATIONS`）、AST 依赖边与盲区扫描适配器、`AnalysisSession` 与 `public.ts`
- `src/workflows/analyze-workspace/`、`src/adapters/cli/`、`src/composition/`：窄端口编排（`finally` 幂等释放不覆盖主异常）、薄 CLI（`doctor` / `analyze [--json]`、`stdout`/`stderr` 分流、稳定退出码 `0`/`1`/`2`）与唯一装配根
- 测试：`tests/shared/workspacePath.test.ts`、`tests/platform/fs/workspaceBoundary.test.ts`、`tests/modules/analysis/domain.test.ts`、`tests/workflows/analyzeWorkspace.integration.test.ts`、`tests/cli/cli.e2e.test.ts`

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (36 modules, 111 dependencies)；`public.ts` `export *` 检查通过 |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（含复杂度与行数硬门禁） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 6 files, 27 passed (含单测、集成测试与编译产物 CLI E2E) |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json` 编译输出至 `dist/` |
| `node dist/composition/cliEntry.js doctor fixtures/messy-monolith` | PASSED | 退出码 0，输出健康报告，无绝对路径泄漏 |
| `node dist/composition/cliEntry.js analyze fixtures/messy-monolith` | PASSED | 退出码 0，检出 `orderFlow<->billingFlow` 环、1 个 `dynamic_import` 与 4 个 `explicit_any` |

---

## M0：工程脚手架、耦合/内聚双门禁与迷你巨石夹具

### 交付范围
- TypeScript ESM 工程（`Node >= 22`、`tsconfig.json` / `tsconfig.build.json`、`vitest.config.ts`、仅 6 项 devDependencies、`package-lock.json`）
- 核心活文档（`ARCHITECTURE.md`、`PROGRESS.md`）与顶级目录结构（`src/`、`tests/architecture/`、`fixtures/messy-monolith/`、`docs/adr/`），并将 `DEVELOPMENT_PLAYBOOK.md` 归档至 `docs/DEVELOPMENT_PLAYBOOK.md`
- 耦合 + 内聚双硬门禁（`.dependency-cruiser.cjs`、`eslint.config.js`、`npm run lint:arch`）
- 架构门禁负向测试（`tests/architecture/arch-guard.test.ts`：覆盖 5 类架构违规 + 真实 `src/` 正向通过）
- 离线可运行迷你巨石夹具（`fixtures/messy-monolith/`：含巨石服务、循环依赖、动态 `import(expr)`、显式 `any`、显式公开重导出与离线 `node:test` 测试）

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (1 modules, 0 dependencies)；`public.ts` `export *` 检查通过 |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 1 file, 6 passed (1 positive + 5 negative guardrail tests) |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json` 仅编译 `src/` 至 `dist/`（含 `.js`/`.d.ts`/sourcemaps） |
| `npm run clean` | PASSED | 安全仅删除 `dist/` |
| `npx tsc --noEmit -p fixtures/messy-monolith/tsconfig.json` | PASSED | 夹具 `src/**/*.ts` 类型检查 0 errors |
| `npm test --prefix fixtures/messy-monolith` | PASSED | 离线 `node --test`: 5 passed, 0 failed |
