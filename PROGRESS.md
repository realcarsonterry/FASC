# PROGRESS.md — `refact-mcp` 里程碑进度记录

> 每次里程碑完成 Step 2 验证后如实更新本文件；未运行的命令必须标注 `NOT RUN`，严禁虚报结果。

---

## 里程碑总览

| 里程碑 | 主题 | 状态 | 备注 |
|---|---|---|---|
| M0 | 工程脚手架、耦合/内聚双门禁与迷你巨石夹具 | 已完成 | 双硬门禁、5 项架构负向测试与离线夹具均通过 |
| M1 | 第 1 条纵向切片：只读工作区、依赖图/盲区分析与 CLI doctor/analyze | 已完成 | 36 模块 0 架构违规、27 项测试与编译产物 CLI E2E 全部通过 |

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
