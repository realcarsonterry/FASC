# PROGRESS.md — `refact-mcp` 里程碑进度记录

> 每次里程碑完成 Step 2 验证后如实更新本文件；未运行的命令必须标注 `NOT RUN`，严禁虚报结果。

---

## 里程碑总览

| 里程碑 | 主题 | 状态 | 备注 |
|---|---|---|---|
| M0 | 工程脚手架、耦合/内聚双门禁与迷你巨石夹具 | 已完成 | 双硬门禁、5 项架构负向测试与离线夹具均通过 |
| M1 | 第 1 条纵向切片：只读工作区、依赖图/盲区分析与 CLI doctor/analyze | 已完成 | 36 模块 0 架构违规、27 项测试与编译产物 CLI E2E 全部通过 |
| M2 | 分析纵深切片：符号索引、语义引用、Public API 快照、类型诊断与安全规划 | 已完成 | 52 模块 0 架构违规、43 项测试与编译产物 CLI `plan --json` E2E 全部通过 |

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
