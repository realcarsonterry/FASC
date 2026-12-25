# `fasc` M28–M34 独立基准裁决与发布准备度验收报告（任务 19 / 切片 34.5）

> **报告性质**：只读独立审计与发布准入裁决。本任务严格未修改任何 `src/` 产品代码、`tests/` 断言、`fixtures/` 夹具或冻结基线 `tests/regression/baseline/*.json`，仅做可复核的证据核账、本仓允许门禁复验、隔离合成/自分析性能测量与诚实发布裁决。  
> **裁决日期**：2026-12-25  
> **对比区间**：基线 `1c2a1689308dddeba2ebdc7bca869a1f500161a8`（M27 / v2.2） → 候选 `5b8ff04ee7e5d56ccea9c9f53802c9334e6e853e`（M34.18，共 **87 笔提交**）  
> **交接去向**：独立最终验收 **F**

---

## 0. 执行摘要（双轨裁决速览）

| 评估轨道 | 裁决结论 | 核心依据 |
|---|---|---|
| **(a) 本仓工程质量能否合并至主干** | **可合并（GO，附 3 项非阻断观察）** | 520 模块 / 3504 依赖边 0 架构违规；ESLint / TypeScript / Build 0 错；`npm test` 复跑 140/140 文件 703 passed \| 1 skipped；冻结回归清单 15 `promoted` + 15 `control`（0 `defect`）且 29 份基线 JSON 零篡改；`npm pack --dry-run` 2018 文件洁净打包。 |
| **(b) 当前产品可诚实宣称的能力范围** | **受限声明（见第 6.2 节白名单/红线）** | TypeScript 完整控制平面 + Python/Go 控制平面与保守 Tier 0 `partial` 原生变换 + JavaScript 仅限只读图（`readonly_graph`）；逻辑身份 Public API v3.0、候选托管服务见证代理、分离式跨进程写锁、CLI/MCP 16 工具 stdio 契约一致。**不可宣称 OS 安全沙箱、0 行为变化数学证明或相对纯 Agent 的实证净收益。** |
| **(c) 是否具备对外正式发布（npm / HN / 生产推荐）证据** | **不建议立即正式发布（NO-GO）** | 全部 5 项外部实证中 **U-01（同预算纯 Agent 对照）与 U-04（15–20 个外部开源仓泛化）为 `NOT RUN`**；U-02 缺外部盲测大样本、U-03 缺外部 10k/50k/100k 多语言大仓与 Linux 数据、U-05 缺真实无源码 LLM 多轮 Agent 首次合法 Patch 率实测；另存在 `README.md` / `docs/security-and-limitations.md` 局部文档滞后、0 Git Tag 与未真实客户端安装实测。 |

---

## 1. 冻结评测契约、环境与本仓全量门禁复验

### 1.1 版本与测量环境

| 维度 | 冻结事实 |
|---|---|
| 基线提交 | `1c2a1689308dddeba2ebdc7bca869a1f500161a8`（M27 / v2.2，CLI 自报 `0.1.0`） |
| 候选提交 | `5b8ff04ee7e5d56ccea9c9f53802c9334e6e853e`（M34.18，+87 commits） |
| 产品版本号（唯一真相源） | `fasc@0.1.0`（`package.json#version` → `src/composition/productVersion.ts` 注入 CLI `--version` 与 MCP `serverInfo.version`）；`git tag --list` 为空 |
| 独立协议/数据格式版本 | 分析器 `2.2.0` · 快照缓存 `1.0` · Evidence `1.0` · Public API 快照 `3.0`（TS `ts-identity-1.6`）· SARIF `2.1.0` |
| 宿主硬件与运行时 | Windows (`win32 x64`, OS release `10.0.26300`), Node `v24.19.0`, 24 核 `Intel(R) Core(TM) Ultra 9 275HX`, 31.4 GB RAM |
| 代码/测试改动约束 | `src/`、`tests/`、`fixtures/`、`tests/regression/baseline/*.json` 零修改 |

### 1.2 候选提交 `5b8ff04` 全量门禁实测记录

| 命令 | 退出码 | 实测输出与说明 |
|---|---:|---|
| `npm run lint:arch` | `0` | `depcruise`: `520 modules, 3504 dependencies cruised, 0 violations`；`src/**/public.ts` 无 `export *`；7 个业务模块彼此零直接耦合 |
| `npm run lint` | `0` | `eslint .`: 0 errors, 0 warnings（所有生产文件 ≤ 350 有效行、函数 ≤ 70、复杂度 ≤ 15） |
| `npm run typecheck` | `0` | `tsc --noEmit`: 0 errors |
| `npm run build` | `0` | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` |
| `npm test`（**首跑**，默认并发） | `1` | `Test Files 1 failed \| 139 passed (140)`，`Tests 1 failed \| 702 passed \| 1 skipped (704)`，耗时 `206.03s`。**0 断言失败**；唯一失败为 Windows 24 核并发冷启动超时：`tests/cli/cli.e2e.test.ts:106`（`returns stable non-zero exit codes...`，实际 `17774ms > 15000ms` 默认超时）。`1 skipped` 为既有 M27 场景 4 本机缺 `oxlint`/`ruff`/`golangci-lint` 诚实跳过 |
| 定向复验（10 核心套件） | `0` | `npx vitest run tests/cli/cli.e2e.test.ts tests/regression/regressionBaseline.test.ts tests/regression/schemaDrift.test.ts tests/e2e/mcpStdioProtocol.e2e.test.ts tests/modules/sandbox/crossProcessLockCoordination.integration.test.ts tests/modules/sandbox/faultInjectionRecovery.integration.test.ts tests/workflows/execute-safe-step/managedServiceVerification.integration.test.ts tests/e2e/applicationAlternativeVerification.e2e.test.ts tests/workflows/execute-safe-step/compositeChangesetAndStructuralGoal.e2e.test.ts tests/workflows/execute-safe-step/decoupleClass.e2e.test.ts` → **`10/10` 文件、`78/78` 测试全部通过**（`105.70s`，含 `cli.e2e.test.ts` 5/5 与 `regressionBaseline.test.ts` 33/33） |
| `npm test`（**次跑**，默认并发） | `0` | `Test Files 140 passed (140)`，`Tests 703 passed \| 1 skipped (704)`，耗时 `197.28s`，0 失败 / 0 超时 / 0 EPERM |
| `npm pack --dry-run --json` | `0` | 沙箱缓存隔离复验：`fasc@0.1.0`，`2018` 文件，压缩包 `1,433,481 B` / 解压 `7,327,213 B`；含 `tree-sitter-go.wasm`、`tree-sitter-python.wasm`、4 份 ADR（`ADR-0001`～`ADR-0004`）与 Skill；`tests/`、`fixtures/`、`FASC-*.md`、`fasc-defects-*.md` **0 泄漏** |
| `npm run test:coverage` | `NOT RE-RUN` | 任务 19 未改动任何 `src/` 或 `tests/` 文件；同一代码快照 `5b8ff04` 在任务 18 已完整执行并退出码 `0`（140/140 文件，703 passed \| 1 skipped，782.50s，全局 `84.25% S / 72.43% B / 92.83% F / 86.49% L`，10 核心目录门槛全绿；此为引用任务 18 历史记录，未在任务 19 重复执行） |

---

## 2. 冻结回归基线与 103 例跨语言静态分析对照核查

### 2.1 `tests/regression/manifest.json` 演进与 `baseline/*.json` 零篡改核证

通过 `git show` 与 `git log --oneline --stat -- tests/regression/baseline/` 独立核实：

1. **回归清单演进（原 `defect` 100% 提升为 `promoted`，当前 0 条残留 `defect`）**：
   - `2d68d98`（任务 01 冻结基线）：共 `19` 例 = **`9` `defect`**（覆盖 D-01、D-02、D-03、D-04×2、D-08、D-10、D-13、D-14）+ `10` `control`；
   - `363a692`（A-01 返修补充 `.js` 说明符与全局脚本 polyfill 复现）：共 `27` 例 = **`13` `defect`**（+4 条 D-14 全局脚本/混合导入）+ `14` `control`；
   - `4be64ba` / `b11f9e2`（任务 05 与 R2-01 补充伴生阻断用例与多别名子路径用例）：最终在 `5b8ff04` 达到 **`30` 例 = `15` `promoted` + `15` `control` + `0` `defect`**（含任务 09 提升 1 条 + 任务 10 提升 5 条共最后 6 条 `defect` 清零，以及前期任务 02/03/04/05 提升的全部原 `defect`）。
   - `tests/regression/regressionBaseline.test.ts` 在 `5b8ff04` 实跑 **33/33 全部通过**（30 条用例均双跑验证可复现性 + 3 条清单/路径/夹具自包含守卫）。
2. **冻结基线文件零篡改证明**：
   - `tests/regression/baseline/` 下全部 **29 份 `.json` 文件**（`2d68d98` 创建 20 份、`363a692` 新增 8 份、`b11f9e2` 新增 1 份 `ts-alias-subpath-delete.json`）在创建提交之后**无任何后续修改或删除提交**（100% 逐字节冻结留证）。

### 2.2 对照原 103 例跨语言静态分析的差异裁决（边 / 环 / 标签 / 能力）

> **诚实边界声明**：原 103 例源码与评测运行器位于本仓之外的独立目录 `fasc-benchmark/tool-only`，本任务未获授权且不直接执行外部评测仓。下表严格区分「**本仓已复现并已由回归/单测证实的引擎修复**」与「**仍需在外部 103 例运行器复跑确认的外部待验项**」。

| 语言 | 原 103 例基线 (`1c2a168`) | 根因归类 | 候选 `5b8ff04` 本仓已证实变化（边 / 环 / 标签 / 能力） | 103 例原运行器复跑状态 |
|---|---|---|---|---|
| **TypeScript** | 69 例：65 精确 / 4 偏差 | 副作用导入 0 边、混合值+类型双边、嵌环自环未单列、动态字面量未分层（D-14） | `tsModuleSpecifierResolver.ts` 修复全局脚本 polyfill 副作用导入（1 边/3 边均 `promoted`）；`facts`/`files`/`runtime` 视图分离使混合导入在默认/文件视图去重为 1 条并保留 `facts` 全量明细；`selfLoops` 与 `nestedInCycleId` 独立暴露；`ImportDetail.form="dynamic"` 区分字面量动态 `import()`；缓存 v2.2.0 持久化 `rawFacts` | `NOT RUN`（待外部 103 例运行器复跑） |
| **Python** | 15 例：3 精确 / 12 标签偏差 | 边与环原本 100% 准确；仅边标签全标 `[runtime]` 未细分相对/绝对（D-19） | `pythonImportFactExtractor.ts` 与 `ImportDetail` 在 `facts` 视图补齐 `relativeDepth`、绝对导入与动态属性标记；默认图保持向后兼容，另补充 Tier 0 保守 `renameSymbol`/`moveSymbol`（`partial`） | `NOT RUN`（待外部运行器核对新 `facts` 字段口径） |
| **Go** | 14 例：2 精确 / 12 偏差 | 1 处确凿 `//go:build ignore` 漏洞 + `representativeFileByPackageDir` 伪造单文件边（D-13）；其余为包粒度 vs 文件粒度及不含 stdlib/不存在目录的口径差异 | `buildConstraints.ts` 统一静态解析 `//go:build` 与 `// +build` 默认排除 `ignore`（`go-build-tag` 已 `promoted`）；输出一等 `packageDependencies` 与诚实 `file -> package` 边（彻底移除字母序代表文件伪装）；`packages` 视图显式可用、`files` 视图诚实返回 `GRAPH_VIEW_UNAVAILABLE` | `NOT RUN`（待外部运行器按包级诚实口径复跑） |
| **JavaScript** | 5 例：1 空图 / 4 非空全 0 边并漏环 | 无独立 JS 适配器且无 `allowJs` 时全漏（D-12） | 在 `languages/typescript/` 内交付独立受限 JS 适配器（`SupportLevel: "readonly_graph"`，仅 `dependency_graph: "partial"`，其余 11 项 `unsupported`）；`jsReadOnlyGraph.e2e.test.ts` 与 `r4ReworkRegressions.test.ts` 覆盖 4/4 非空 D-12 基准（`js-chain-2`/`3`/`js-default-export`/`js-cycle-2`）、纯 JS 无 tsconfig、ESM/CJS、`require` 词法遮蔽、混合去重与全套 `CAPABILITY_UNSUPPORTED` 拒绝 | `NOT RUN`（4/4 等价合成基准已在本仓 E2E 通过，原外部运行器待复跑） |

---

## 3. D-01～D-21 逐项证据账本（`1c2a168` → `5b8ff04`）

状态定义严格采用四级口径：**`已证实`**（本仓契约与正负回归/E2E 闭环证实，且无未决本仓缺口）、**`部分证实`**（本仓核心机制已交付并实测，但受方案明确范围限制、仅靠 Mock/模拟或尚缺外部真实仓/外部预算实证）、**`失败`**、**`外部待验`**。

| 编号 | 级别 | 方案切片 | 关键提交（`1c2a168..5b8ff04`） | 本仓验证测试位置 | 裁决状态 | 证据摘要与剩余边界 |
|---|---|---|---|---|---|---|
| **D-01** | P0 | 28.2, 29.1, 29.5 | `cd1cc8b`, `4be64ba`, `b11f9e2`, `fca29de`, `7b6b2c5`, `b434375` | `tests/regression/regressionBaseline.test.ts`（`ts-deep-export-delete`, `ts-deep-export-delete-all-exports`, `ts-alias-subpath-delete` 均 `promoted`）、`tests/adapters/publicApiScopeSurface.e2e.test.ts`（15/15） | **已证实** | `all-exports` 严格阻断深层导出删除并回滚；默认 `auto` 明确点名披露 `uncoveredExports` 消除静默盲区；R2-01 多别名 exports 子路径删除阻断。外部 `fasc-spaghetti-rpg` 原仓复跑归入 U-04。 |
| **D-02** | P0 | 29.2 | `9d79d6e`, `3bea93d`, `7b6b2c5`, `1cc89e0`, `0a5037d`, `78a61be`, `80dbd04`, `feb9116`, `8918b1f` | `tests/regression/regressionBaseline.test.ts`（`ts-union-reorder` `promoted`）、`tests/languages/typescript/tsPublicApiIdentity.test.ts`（17/17） | **已证实** | 从 `ts.Type` 图规范化比较签名（`ts-identity-1.6`），联合重排等价通过，真实类型/元组/只读/类可见性/`abstract`/`export type *`/重载顺序变更准确拦截，预算耗尽 fail-closed。 |
| **D-03** | P0 | 29.3–29.5 | `ce661d5`, `9d79d6e`, `3bea93d` | `tests/regression/regressionBaseline.test.ts`（`go-same-package-move` `promoted`）、`tests/languages/go/goPublicApiIdentity.test.ts`（2/2）、`tests/e2e/triLanguagePublicApi.e2e.test.ts` | **已证实** | Go 导出身份切换为模块导入路径 + 接收者限定名，同包搬迁合法通过，改名/接收者变化/跨包破坏准确拦截，排除 `//go:build ignore`；按 ADR-0004/M29 契约 `internal/` 仍检查内部消费者。 |
| **D-04** | P0 | 29.1, 29.5, 30.1 | `f46c645`, `cd1cc8b`, `95e0089`, `ebf0575`, `0f20f61` | `tests/regression/regressionBaseline.test.ts`（`ts-missing-entry`, `ts-missing-entry-cli-phantom-option` 均 `promoted`）、`tests/workflows/preflightExplainGates.test.ts`（3/3）、`tests/e2e/applicationAlternativeVerification.e2e.test.ts`（2/2） | **已证实** | CLI `--entry-files` / `--public-api-mode` 与 MCP 单源对齐；必需 API 缺入口在写前预检零写入阻断；`doctor --explain-gates` 与写事务共用唯一阻断源；`application` 模式在绑定授权替代验证（`project_tests`）时可提交且 `public_api` 保持 `skipped`。 |
| **D-05** | P0 | 30.4–30.5 | `8be9b9e`, `ebf0575`, `0f20f61`, `e7a4c63`, `f95957b` | `tests/workflows/execute-safe-step/managedServiceVerification.integration.test.ts`（8/8）、`tests/modules/verification/testTargetAndPassEnv.unit.test.ts`、`tests/e2e/applicationAlternativeVerification.e2e.test.ts`（2/2） | **已证实** | 按用途细分授权 + 白名单 `--pass-env`/`passEnv`（值绝不入报告/Evidence，全路径 `<redacted-env-value>`）；托管候选服务 + `127.0.0.1` 回环见证代理 + 实例就绪与前后源码指纹漂移防线；旧服务 200 / 候选 500、忽略 `BASE`、502 假退出 0、伪就绪、端口占用与源码漂移全部拦截。外部真实服务仓归入 U-04。 |
| **D-06** | P0 | 30.2 | `f38a024`, `664b07d`, `91f3776` | `tests/modules/sandbox/worktreeDependencyBoundary.test.ts`（6/6）、`tests/modules/verification/localCompilerAndComparability.test.ts`（R3-05） | **部分证实** | 三项依赖能力（静态/运行期/隔离恢复）、pnpm `.pnpm` 布局、monorepo 祖先提升、越界 Junction/symlink fail-closed、Go/Python 缓存边界与未授权 `explicit-install` 0 spawn 均已证实。**残余缺口**：Windows OS 真实 Junction 创建写权限测试在沙箱中以模拟 `realpath`/`lstat` 验证，尚未在真实 OS Junction 与外部 monorepo 仓实测；ADR-0001 扩展缓存恢复未实施。 |
| **D-07** | P0 | 30.3 | `785fdee`, `91f3776`, `f95957b` | `tests/modules/verification/localCompilerAndComparability.test.ts`（6/6）、`tests/modules/verification/typeCheckGate.test.ts` | **已证实** | 默认内置静态检查 0 spawn；独立 `local_toolchain_execution` 授权启用本地 `tsc`（`realpath` 受受信根约束，R3-05 0 spawn 拒越界）；`TOOLCHAIN_INCOMPARABLE` 阻断失配对比；TS5107 存量 diff 透明披露并指向相对 `tsconfig.json`（不伪造行号）。外部旧 TS 仓复跑归入 U-04。 |
| **D-08** | P0 | 28.3, 31.1–31.2 | `f46c645`, `26b1b20`, `97cddf5`, `5b8ff04` | `tests/regression/regressionBaseline.test.ts`（`patch-invalid` `promoted`）、`tests/adapters/contracts/patchContract.unit.test.ts`、`tests/adapters/entryPatchContract.e2e.test.ts`（8/8）、`tests/e2e/mcpStdioProtocol.e2e.test.ts` | **已证实** | `adapters/contracts` 单一真相源导出精确 `oneOf` JSON Schema、可编辑示例与 RFC 6901 JSON Pointer 错误；`fasc schema patch` / `fasc patch fingerprint` 与 MCP `describe_patch_contract` / `get_patch_fingerprint` 双端一致（含 `R1v-03` 三级错误面收口）。无源码真实 LLM 首次合法构造率归入 U-05。 |
| **D-09** | P1 | 33.2–33.4 | `99503fe`, `9300877`, `c3949d7`, `4f5e27e`, `7c3d846`, `703e358`, `48c09b4`, `75c41b8`, `9bc2197`, `4cf11a4`, `a233768` | `tsTransformFidelityAndClosure.test.ts`（9/9）、`extractFunction.{unit,e2e}.test.ts`、`splitModule.e2e.test.ts`、`decoupleClass.e2e.test.ts`（5/5）、`goRenameSymbol.{unit,e2e}.test.ts`、`goMoveSymbol.{unit,e2e}.test.ts`、`pythonRenameSymbol.{unit,e2e}.test.ts`、`pythonMoveSymbol.{unit,e2e}.test.ts` | **部分证实** | 按方案 33.4 明确子集交付：TS 补齐 opt-in 独占私有闭包/普通类搬迁、受限 `extractFunction`、`split_module` 与无状态 `decouple_class`；Go 与 Python 各自独立交付 Tier 0 保守 `renameSymbol` 与同包/同项目顶层函数 `moveSymbol`（能力均诚实标 `partial`）。**未覆盖边界**：Go 跨包/方法/接口隐式实现、Python 装饰器/类方法/私有依赖/动态属性、Go & Python `extractFunction`（`unsupported`）及 JS 全写能力（`CAPABILITY_UNSUPPORTED`）仍须回退 `verified_patch` 或人工处理。 |
| **D-10** | P1 | 31.3 | `e4947b2`, `720c8bc` | `tests/regression/regressionBaseline.test.ts`（`patch-distant-two-lines` `promoted`）、`tests/modules/patching/changedLineDiff.test.ts`（4/4） | **已证实** | 有预算行级 Myers 编辑脚本 `changedLineDiff.ts` 统一计量 `replace_full` 与 `edit_hunks`（3000 行改 1 行=2、首尾改两行=4、等长全改=6000 拒绝），保留 600/2000 上限与 `DIFF_BUDGET_EXCEEDED` fail-closed。 |
| **D-11** | P1 | 31.4, 32.5, 33.1 | `e4947b2`, `25951db`, `720c8bc`, `9729fe6`, `67697e1` | `tests/workflows/execute-safe-step/deletionApproval.e2e.test.ts`（4/4）、`tests/modules/analysis/deletionRiskProfile.unit.test.ts`、`tests/modules/analysis/dependencyFactsAndViews.test.ts` | **已证实** | 风险剖析、指纹绑定审批请求（绑定 `projectId`/`revision`/`file`/`contentFingerprint`/`operation`/`riskReasons`，绝不自动批准）与 `modules/patching` 已批准删除范围三层解耦；零引用 `eval` 文件即使 `--allow-delete` 仍阻断 `HUMAN_APPROVAL_REQUIRED`，内容漂移即失效，展示截断（`--unknowns-limit 0`）永不削弱阻断。 |
| **D-12** | P1 | 32.3 | `6a4eb3b`, `adf403e`, `aaa037e`, `edeb5f0`, `ef2dc15`, `01fe2c8` | `tests/languages/javascript/jsReadOnlyGraph.e2e.test.ts`（3/3）、`tests/languages/javascript/r4ReworkRegressions.test.ts`（6/6）、`tests/languages/portContract.test.ts` | **已证实** | 在明确 `readonly_graph` 边界内交付独立 JS 只读图适配器：4/4 非空 D-12 基准（`js-chain-2`/`3`/`js-default-export`/`js-cycle-2`）、纯 JS 无 tsconfig、ESM/CJS、`require` 词法遮蔽（含 `var` 提升/`switch` 贯通）、混合 TS/JS 去重及 11 项未支持能力显式 `CAPABILITY_UNSUPPORTED` 全部证实。 |
| **D-13** | P1 | 29.3, 32.4, 32.6 | `ce661d5`, `24e9e84`, `9729fe6`, `0c00125` | `tests/regression/regressionBaseline.test.ts`（`go-build-tag` `promoted`）、`tests/languages/go/buildConstraints.test.ts`（13/13）、`tests/languages/go/buildSelectionCache.test.ts`、`tests/modules/analysis/dependencyFactsAndViews.test.ts` | **已证实** | `buildConstraints.ts` 为唯一构建文件选择源（默认排除 `//go:build ignore`、未决条件阻断写事务），构建条件指纹折入缓存键与 Public API 快照，Go 图边诚实产出 `file -> package` 与一等 `packageDependencies`。 |
| **D-14** | P1 | 32.1–32.2, 32.6 | `363a692`, `24e9e84`, `9729fe6`, `0c00125`, `edeb5f0`, `01fe2c8` | `tests/regression/regressionBaseline.test.ts`（5 条原 D-14 缺陷全部 `promoted`）、`tests/modules/analysis/dependencyFactsAndViews.test.ts`（4/4） | **已证实** | 全部 3 条全局脚本副作用导入与 2 条混合值/类型双边均已 `promoted`；新增 `facts`/`files`/`runtime`/`packages` 视图、独立 `selfLoops` 与 `nestedInCycleId` 跨项目重映射、动态字面量 `ImportDetail` 与持久化 `rawFacts` v2.2.0 缓存。外部 103 例直接复跑归入 U-04。 |
| **D-15** | P1 | 30.1, 31.1, 34.5 | `f46c645`, `cd1cc8b`, `95e0089`, `0f20f61`, `e7a4c63` | `tests/workflows/preflightExplainGates.test.ts`（3/3）、`tests/adapters/entryPatchContract.e2e.test.ts`（8/8）、`tests/e2e/applicationAlternativeVerification.e2e.test.ts`（2/2） | **部分证实** | 本仓已清除迫使打 `chore(fasc-precondition)` 的根因（无 `src/index.ts` 应用支持 `application` + 托管服务替代验证、`doctor --explain-gates`、可自描述 Patch Schema 与指纹工具）；**但尚未在无前置提交的真实外部遗留开源仓实测首次落地**（依赖 U-04/U-01）。 |
| **D-16** | P2 | 34.1–34.2 | `d750846`, `658c1df` | `tests/languages/typescript/eslintExternalCheck.unit.test.ts`（10/10）、`tests/e2e/eslintExternalCheck.e2e.test.ts`（3/3） | **部分证实** | ESLint flat/legacy 配置与插件风险检测、`--format json --no-cache` 结构化解析、`oxlint > biome > eslint` 共存优先级不双计、未授权 `executable_config_execution` 0 spawn（`project_test_execution` 不可替代）、配置漂移/截断/exit-2 fail-closed 与净新增阻断均已由单测 + 模拟 CLI + 隔离临时 Git 仓证实。**残余缺口**：本机环境缺真实外部 ESLint 工程与真实 `oxlint`/`biome`/`eslint` 二进制实跑（留 U-04）。 |
| **D-17** | P2 | 31.5, 33.2 | `99503fe`, `9300877` | `tests/languages/typescript/tsTransformFidelityAndClosure.test.ts`（9/9 含黄金 Diff） | **已证实** | `moveSymbol`/`renameSymbol`/`extractFunction` 保留原文件 BOM、CRLF、单双引号、分号、缩进、文件头与归属明确 JSDoc，归属不明注释/指令 fail-closed 返回 `COMMENT_OWNERSHIP_UNCLEAR`。 |
| **D-18** | P1 | 33.1–33.6, 34.5 | `67697e1`, `b322ac9`, `4532f03`, `aa399b1`, `c3949d7`, `4f5e27e`, `7c3d846`, `703e358`, `48c09b4` | `tests/workflows/execute-safe-step/compositeChangesetAndStructuralGoal.e2e.test.ts`（11/11）、`decoupleClass.e2e.test.ts`（5/5）、`splitModule.e2e.test.ts`、`extractFunction.e2e.test.ts`（4/4） | **部分证实** | 本仓已落地单 Worktree `compositeChangeset`（同任务单步 vs 组合实测 Worktree 次数 `2 vs 1`、非跳过门禁执行 `2x vs 1x` 且整仓逐字节一致）与基线驱动防作弊 `StructuralGoal`（真实降低复杂上帝类最大圈复杂度、拦截纯搬迁/转嫁/删行为）。**残余缺口**：同预算对比纯 Agent 的真实合格重构率与外部 LLM Token 成本改善为 `NOT RUN`（U-01）。 |
| **D-19** | P2 | 32.5 | `24e9e84`, `9729fe6`, `0c00125` | `tests/modules/analysis/dependencyFactsAndViews.test.ts`（4/4）、`tests/modules/analysis/domain.test.ts` | **已证实** | `unknowns` 支持按类别/目录汇总与 `--unknowns-limit` / `--only-blocking`（CLI/MCP 同步），截断显示永不削弱审批/适应度阻断；Python 在 `facts` 视图补齐 `relativeDepth`/绝对/动态属性。 |
| **D-20** | P2 | 34.3–34.5 | `d0e351a`, `2ac75a8`, `5b8ff04` | `tests/composition/productVersionAndPack.test.ts`（4/4）、`tests/platform/config/{tomlConfigMerge,fileClientConfigStore}.test.ts`、`tests/cli/setup.e2e.test.ts`（4/4）、`tests/e2e/mcpStdioProtocol.e2e.test.ts`（3/3） | **部分证实** | CLI 与 MCP 产品版本统一源自 `package.json#version`（`0.1.0`），独立协议版本分离；新增 Codex TOML 客户端支持且保留 Claude/Cursor 回归；`npm pack --dry-run` 2018 文件洁净打包且外部 `cwd` 启动验证通过。**残余缺口**：尚无 Git Tag、尚未 `npm publish`、未在真实宿主客户端实装测试；另发现 `README.md` 与 `docs/security-and-limitations.md` 有少量正文滞后（见第 6.1 节）。 |
| **D-21** | P2 | 30.6, 34.5 | `2a70fb9`, `e13c4ef`, `134e579`, `f302466`, `523837e`, `b24724e` | `tests/modules/sandbox/crossProcessLockCoordination.integration.test.ts`（3/3）、`tests/modules/sandbox/faultInjectionRecovery.integration.test.ts`（5/5）、`tests/platform/process/killProcessTree.test.ts`（8/8） | **已证实** | 写锁协调根与 `FASC_STATE_DIR` 彻底分离并锚定规范 `git-common-dir`，不同状态根/路径别名/关联 Worktree 互斥（`REPO_WRITE_LOCKED` / MCP `WORKSPACE_BUSY`）、异仓并行、`lockToken` 防误删、`unknown_owner` 不自动删、不可用协调根 fail-closed；全仓文档与输出显式声明“非 OS 级安全沙箱”；Windows Win32 Toolhelp32 自底向上强杀 12 路 3 层树 0 逃逸/0 EPERM。Linux 跨进程实测留 U-04 跨平台补验。 |

**D-01～D-21 汇总**：`已证实` **15 项**（D-01～D-05、D-07、D-08、D-10～D-14、D-17、D-19、D-21）；`部分证实` **6 项**（D-06、D-09、D-15、D-16、D-18、D-20）；`失败` **0 项**；纯 `外部待验` **0 项**（但 D-01/D-05/D-06/D-07/D-08/D-14/D-15/D-16/D-18/D-20 的外部真实仓/外部模型/真实发包维度均明确转入 U-01～U-05）。

---

## 4. U-01～U-05 逐项独立裁决

> 严格执行 `FASC-M28-M34-PLAN.md`「实验协议与判定」计分纪律：分母为零写 `NO_EVIDENCE` / `NOT RUN`；不把内部合成夹具或 Mock 测试冒充外部真实仓或真实 LLM 实验；不移出任何失败样本。

### 4.1 U-01：同预算纯 Agent 对照（Track 3 真实净收益）

- **裁决状态**：**`NOT RUN`（`NO_EVIDENCE`）**
- **样本分母**：`0 / 0`（无正式配对实验数据）
- **当前已具备本仓前提**：
  - 消除基线 D 组 0% 落地的核心死锁（D-01～D-08、D-10、D-11、D-15 机制闭环）；
  - 交付单 Worktree 组合重构 `compositeChangeset` 与防作弊 `StructuralGoal`，具备降低多事务摩擦的工程机制；
  - 交付可自描述 CLI/MCP Patch 契约（`fasc schema patch` / `describe_patch_contract`）与只读预检（`doctor --explain-gates`）。
- **缺失的外部条件（阻塞关闭）**：
  1. 独立的外部评测仓与未向被测方暴露的隐藏行为测试集（沿用独立 A/B/C/D 对照方案）；
  2. 多模型/同模型外部 LLM API 预算，在严格相同的中性基线（无 `chore(fasc-precondition)`）、任务说明、上下文、步数/时间与 Token 预算下运行随机配对的纯 Agent 组与 `fasc` 组；
  3. 预注册的样本量、配对置信区间、回归率与每个合格任务成本统计运行器。
- **最小复现关闭步骤**：
  1. 在独立评测仓冻结至少 3–5 个中性遗留基线仓（无针对 `fasc` 的前置提交）与隐藏测试集；
  2. 预注册随机配对协议（模型版本、最大步数、Token/时间上限、合格重构四重判定标准与排除规则）；
  3. 同步运行纯 Agent 与 `fasc`（CLI 或 MCP）对照，输出合格率差、配对置信区间、回归率、单位合格任务 Token/耗时成本及原始轨迹位置；仅当统计结果满足预注册标准时方可宣称净收益。

---

### 4.2 U-02：门禁拦截精度与故障注入恢复（Track 2）

- **裁决状态**：**`部分证实`**（本仓隔离合成与集成压测样本 **100% 通过**；外部盲测大样本分母 `0` 仍待扩充）
- **本仓实测样本分母汇总（全部在 `5b8ff04` 实跑通过，严守“本仓合成/集成”口径，不冒充外部盲测）**：

| 样本类别 | 测试套件位置 | 实测分母（通过 / 总数） | 关键指标实测结果 |
|---|---|---:|---|
| 冻结回归 + 防误诊对照 | `tests/regression/regressionBaseline.test.ts` | **30 / 30**（15 `promoted` + 15 `control`） | 已知受保护 API 漏放 **0**；等价重排/同包迁移误拒 **0**；双跑确定性 **100%** |
| 跨语言 Public API 身份与范围对抗 | `tsPublicApiIdentity.test.ts`（17）+ `publicApiScopeSurface.e2e.test.ts`（15）+ `goPublicApiIdentity.test.ts`（2）+ `pythonPublicApiIdentity.test.ts`（2） | **36 / 36** | 已知受保护 API 漏放 **0**（覆盖类/泛型/命名空间/可见性/`export type *`/别名子路径/Go 接收者/Python 冻结范围） |
| 托管候选服务与旧服务假通过反例 | `managedServiceVerification.integration.test.ts`（8）+ `applicationAlternativeVerification.e2e.test.ts`（2） | **10 / 10** | 旧服务 200 / 候选 500、忽略 `BASE`、502 假退出 0、伪就绪、错端口、源码漂移假通过率 **0%**；未授权 0 spawn **100%** |
| 补丁计量、风险删除审批与结构防作弊 | `changedLineDiff.test.ts`（4）+ `deletionApproval.e2e.test.ts`（4）+ `compositeChangesetAndStructuralGoal.e2e.test.ts`（11）+ `decoupleClass.e2e.test.ts`（5）+ `splitModule.e2e.test.ts`（4）+ `extractFunction.e2e.test.ts`（4） | **32 / 32** | 非法删除/预算超限/纯搬迁/复杂度转嫁/行为行数骤降/混批 `lock_behavior` 拦截率 **100%**（32/32） |
| **故障注入、跨进程锁与进程树回收** | `faultInjectionRecovery.integration.test.ts`（5）+ `crossProcessLockCoordination.integration.test.ts`（3）+ `killProcessTree.test.ts`（8） | **16 / 16** | 覆盖持有者 `SIGKILL`+孤儿树接管、`AbortSignal` 取消、子进程超时、注入磁盘 `ENOSPC`、提交前 HEAD 漂移、提交后 `EBUSY` 清理失败（`committed_with_cleanup_warning` 不误报回滚）、跨 `FASC_STATE_DIR`/别名/关联 Worktree 互斥、异仓并行、`LOCK_COORDINATION_UNAVAILABLE`、`unknown_owner` 禁删、12 路并发 3 层 Windows 树强杀（0 逃逸/0 EPERM）。**本仓故障恢复率：16/16（100%）**，逐项核验 HEAD、用户文件、锁、进程、临时树与证据 |
| **本仓 U-02 聚焦样本合计** | 上述 17 份聚焦套件 | **124 / 124（100%）** | 本仓已知受保护 API 漏放 **0**、旧服务假通过 **0**、故障恢复 **100%** |

- **仍待外部扩充的缺口（未达完全关闭）**：
  1. 尚未在外部独立项目上构造预标注的大规模盲测合法/非法补丁集（建议 ≥100 例）以统计无偏的「合法放行率 ≥95% / 非法拦截率 ≥99%」；
  2. Linux/macOS 宿主上的跨进程写锁、POSIX 进程组超时强杀与真实磁盘满载故障注入尚未实测（本机仅 Windows 实测）。

---

### 4.3 U-03：冷/热缓存性能与内存占用

- **裁决状态**：**`部分证实`**（同机 `1c2a168` 基线 20 对冷/热对比 + 引擎内失效重算与 `fasc src/` ~95k LOC 自分析内存实测已完成；外部 10k / 50k / 100k 多语言大仓与 Linux 数据为 **`NOT RUN`**）

#### (1) 全链路 CLI 子进程冷/热对照（`scripts/measure-cold-hot.mjs`，`fixtures/polyglot-ecommerce-sample`，8 文件 / 83 LOC）

| 指标 | 基线 `1c2a168`（`cold-hot-initial.json`，`n=3`） | 候选 `5b8ff04`（`--pairs 20`，`n=20`） | 相对变化 | 判定说明 |
|---|---:|---:|---:|---|
| Cold P50（中位数） | `2706 ms` | **`2697 ms`** | `-0.3%` | 基本持平略优 |
| Cold P95（20 次取第 19 名） | `2847 ms`（`n=3` 最大值） | **`2804 ms`**（max `2805 ms`） | `-1.5%` | 满足 `< +10%` 退化阈值 |
| Hot P50（中位数） | `2135 ms` | **`2296 ms`** | `+7.5%` | 轻微上升（CLI 启动模块数由 360→520 + 缓存 v2.2.0 含 `rawFacts`） |
| Hot P95（20 次取第 19 名） | `2141 ms`（`n=3` 最大值） | **`2354 ms`**（max `2493 ms`） | **`+9.95%`**（max `+16.4%`） | **临界观察项**：紧贴 +10% 退化线；小夹具下约 2.0s 为 Node/ESM/ts-morph/WASM 进程冷启动固定开销（注意基线仅 `n=3`，同机方差需结合下方进程内引擎数据解读） |
| 冷/热加速比（P50） | `1.27×` | `1.17×` | - | 子进程启动开销主导小夹具端到端耗时 |
| 磁盘缓存命中率 | `3/3 (100%)`（缓存文件 `2 → 2`） | **`20/20 (100%)`**（缓存文件 `2 → 2`） | 一致 | 0 重复写入 |
| `coldHotOutputIdentical` | `true` | **`true`** | 一致 | 逐字节等价 |

> 原始 20 组毫秒样本（`5b8ff04`）：  
> `coldMs`: `[2799, 2672, 2758, 2715, 2727, 2662, 2662, 2800, 2805, 2804, 2760, 2667, 2723, 2564, 2774, 2678, 2628, 2626, 2368, 2551]`  
> `hotMs`: `[2309, 2240, 2323, 2340, 2354, 1860, 2328, 2331, 2334, 2300, 2179, 2286, 2493, 2292, 2320, 2208, 2068, 2108, 2089, 2181]`

#### (2) 进程内引擎冷缓存 / 热缓存 / 修订失效重算与峰值内存（隔离只读采样，`n=5`）

| 样本（均属本仓内部数据，**非外部开源仓**） | 规模 | Cold P50 / P95 | Hot P50 / P95 | 失效重算 P50 / P95 | 热缓存加速比 | 峰值 RSS / Heap |
|---|---|---:|---:|---:|---:|---:|
| `fixtures/polyglot-ecommerce-sample` | 8 文件 / 83 LOC | `529 / 791 ms` | `323 / 338 ms` | `544 / 619 ms` | **`1.64×`** | `426.1 MB` / `224.9 MB`（`maxRSS 426.7 MB`） |
| `fasc src/` 隔离清洁副本（本仓自分析） | 501 TS 文件 / **94,863 LOC**（2498 边 / 0 环） | `8316 / 8892 ms` | **`474 / 487 ms`** | `8309 / 9084 ms` | **`17.54×`** | **`1583.1 MB` / `1356.8 MB`**（`maxRSS 1587.5 MB`） |

- **重要工程发现（真实风险）**：
  1. 在 ~95k LOC TypeScript 代码库上，持久化快照缓存对引擎分析的加速效果显著（`8.32s → 0.47s`，`17.54×`），且修订变更后失效重算耗时与冷启动完全一致（`8.31s`），证明无陈旧串读；
  2. **内存峰值警示**：进程内 `ts-morph` 分析 ~95k LOC TS 峰值 RSS 达 **`1.58 GB`**（连续 5 轮未强触发 GC 下堆峰值 `1.36 GB`），外部 100k+ LOC 或多项目 monorepo 存在显著内存压力风险，发布前必须在真实 50k/100k 大仓压测单次与长驻 MCP 进程的内存回收表现；
  3. **CLI 进程启动开销**：520 模块 ESM 图导致短命令 CLI 启动约 2s，Hot CLI P95 处于 `+9.95%` 临界位，建议后续对非活跃语言包/重型依赖做按需延迟加载。
- **外部待测项（`NOT RUN`）**：10k / 50k / 100k LOC 外部真实开源仓（覆盖 TS/Go/Python/JS 与多项目 monorepo）在 Windows 与 Linux 下的各 ≥20 次冷/热/失效采样与阶段耗时剖析。

---

### 4.4 U-04：外部真实开源仓泛化能力（Track 4）

- **裁决状态**：**`NOT RUN`（`NO_EVIDENCE`）**
- **样本分母**：`0 / 18`（未获授权执行任何外部开源仓库代码、依赖安装或测试套件）
- **推荐冻结的 18 个外部开源目标仓库清单（待外部评测阶段按精确 commit SHA 冻结）**：

| # | 类别 / 语言 | 推荐目标仓库 | 重点覆盖的真实工程特征 | 计划验证能力面 |
|---|---|---|---|---|
| 1 | TS 库 | `colinhacks/zod` | 复杂泛型、重载、`package.json#exports` 子路径 | 发现、分析、Public API、TS 原生变换、Patch |
| 2 | TS 库 | `immerjs/immer` | 高密度只读/映射类型、条件导出、Rollup/dist 映射 | 入口解析、类型规范化、不可确定条件 fail-closed |
| 3 | TS 库 | `trpc/trpc`（单子包 + monorepo 根） | **pnpm workspace**、tsconfig project references、path aliases | 多项目聚合、pnpm 依赖边界、跨项目写阻断 |
| 4 | TS 应用/服务端 | `nestjs/nest`（选定示例或子包） | **装饰器**、DI 反射、ESLint 配置 | 装饰器 fail-closed、ESLint 净新增与 0-spawn 授权 |
| 5 | TS 应用/服务端 | `fastify/fastify`（TS 生态插件/示例） | HTTP 服务测试、`application` 模式 | `application` 替代验证、托管服务回环见证代理 |
| 6 | TS CLI/工具 | `vitejs/vite`（单子包） | 混合 TS/JS、大仓规模（50k+ LOC）、复杂构建 | 混合 TS/JS 去重、大仓 U-03 性能与内存 |
| 7 | TS 生成代码 | `prisma/prisma-client-js` 或 OpenAPI 生成示例 | 生成代码、大文件、OpenAPI/SQL 契约 | 跨语言契约影响扫描、`CONTRACT_IMPACT_WARNING` |
| 8 | JS（纯 ESM） | `chalk/chalk` 或 `sindresorhus/got`（ESM） | 纯 `.js` `"type":"module"`、无 `tsconfig.json` | **仅计只读图**（`readonly_graph`）+ 写入 `CAPABILITY_UNSUPPORTED` |
| 9 | JS（纯 CJS） | `expressjs/express` | 纯 CommonJS `require()`、目录 `index.js`、`package.json#main` | **仅计只读图** + 循环/未知项核验 |
| 10 | JS（混合遗留） | `lodash/lodash`（子目录）或 `moment/moment` | 大量 `.js` 模块、无类型标注 | **仅计只读图**、告警信噪比与截断 |
| 11 | Go 标准服务 | `gin-gonic/gin` | `internal/` 包、方法接收者、构建标签、`go vet`/`go test` | Go 包粒度图、Public API、`renameSymbol`/`moveSymbol` |
| 12 | Go CLI/基础设施 | `cli/cli`（GitHub CLI） | 多层 `internal/`、平台后缀 `_windows.go`/`_unix.go` | `buildConstraints.ts` 跨 OS 选择与缓存隔离 |
| 13 | Go 含 cgo/反射 | `mattn/go-sqlite3` 或 `spf13/viper` | `import "C"` / `reflect` / `golangci-lint` | `blocking unknown`、反射 fail-closed、`external_checks` |
| 14 | Python（`src/` 布局） | `encode/httpx` | `pyproject.toml`、`src/` 布局、相对/绝对导入、`__all__` | Python 依赖图、AST Public API、`rename`/`move`、`pytest` |
| 15 | Python（高动态） | `pallets/flask` | 装饰器、动态属性、`__init__.py` 再导出、循环导入风险 | 保守拒绝矩阵（装饰器/动态反射）+ `verified_patch` |
| 16 | Python（类型检查） | `pydantic/pydantic`（核心纯 Python 子集） | `pyright`/`mypy`、`ruff`、高复杂度模块 | L2 Typecheck/Ruff 净新增与 `.venv` 只读隔离 |
| 17 | 混合多语言仓 | `open-telemetry/opentelemetry-demo`（选定 TS+Py+Go 子集） | Polyglot 多子项目 + Protobuf 契约 | `discover` 盘点、Protobuf 契约链接、跨项目写隔离 |
| 18 | 混合多语言 + Windows/Linux | 自冻结遗留应用三仓（中性无 `chore(fasc-precondition)` 基线） | 零前置改造首次预检、Windows Junction/CRLF + Linux POSIX | D-15 零侵入落地验证、跨 OS 锁与进程树回收 |

- **最小外部评测执行步骤**：
  1. 在隔离外部评测环境（Linux + Windows 双平台）克隆并冻结上述 18 仓的 commit SHA，**禁止提前添加 `src/index.ts` 或改造测试脚本**；
  2. 对每仓依次运行 Tier 0（`discover` → `doctor --explain-gates` → `analyze` → `assess` → `plan`）与获显式授权的 Tier 1（`verify` + 至少 1 个合法变更 + 1 个刻意破坏契约/测试的非法变更 + 1 个回滚恢复）；JS 仓仅计只读并核验写入拒绝；
  3. 按语言与能力分别公开成功数/总数、失败原因、跳过原因、未覆盖平台与原始日志引用，失败仓不得移出分母。

---

### 4.5 U-05：MCP stdio 协议全链路与真实多轮 Agent 构造率

- **裁决状态**：**`部分证实`**（**协议 E2E 全链路已完全证实**；**真实无源码多轮 LLM Agent 首次合法 Patch 构造率 ≥95% 为 `NOT RUN`**）
- **协议 E2E 实测结果（`tests/e2e/mcpStdioProtocol.e2e.test.ts`，在 `5b8ff04` 实跑 `3/3` 全绿，连接编译产物 `dist/composition/mcpEntry.js` 与官方 `StdioClientTransport`）**：

| 检查项 | 协议目标 | 实测结果（`5b8ff04`） | 状态 |
|---|---|---|---|
| `tools/list` 动态全量枚举与调用 | 覆盖全部 16 工具（无硬编码漏网） | **16 / 16** 全部通过真实 stdio 调用验证 | 已证实 |
| `stdout` JSON-RPC 2.0 协议纯净度 | 污染 = **0** | 裸 `child_process.spawn` 在 40 行高噪 `console.log` 测试期间逐行审计：3 请求精确对应 **3 帧合法 JSON-RPC 2.0**，**0 字节非协议污染** | 已证实 |
| 核心输入裁决 CLI / MCP 一致率 | **100%** | `patch fingerprint`、`analyze`、Patch `dry-run`、错误输入、`PublicApiScope` 裁决一致率 **100%**（并明确记录 MCP SDK `-32602` 与内部结构化 `INVALID_ARGUMENTS` + `R1v-03` 三级错误面） | 已证实 |
| 未授权目标代码执行次数 | **0** | 只读全链、dry-run、未授权写均以磁盘标记文件核验 **0 执行** | 已证实 |
| 并发互斥、取消、重启与缓存失效 | 零死锁、零残留、写后失效 | 并发写精确 1 `committed` + 1 `WORKSPACE_BUSY`；`AbortController` 取消后服务可立即续用；重启新 stdio 进程后持久化 `get_evidence`、`rollback_evidence` 与读缓存立即失效全部通过 | 已证实 |
| **无源码 LLM Agent 首次合法 Patch 构造率** | 建议 ≥95%（独立任务分母） | **`NOT RUN`（`0 / 0`，`NO_EVIDENCE`）** | **外部待验** |

- **关闭 U-05 剩余项最小条件**：向不阅读 `fasc` 源码的外部 LLM Agent（通过真实 stdio MCP 客户端如 Claude Code / Codex / Cursor 连接 `fasc serve`）分发至少 20 个独立微重构任务，仅允许其调用 `describe_patch_contract` 与 `get_patch_fingerprint` 等公开工具，统计首次调用 `apply_verified_patch` 即通过 Schema 与指纹校验的任务比例（目标 ≥95%）。

---

## 5. 本仓审计发现的残余非阻断问题（如实披露）

在零修改 `src/` 和测试的前提下，本次独立核账额外检出 4 项真实残余工程观察，均纳入交接透明度记录：

1. **文档局部滞后（不影响代码功能，但影响对外发布诚实性）**：
   - `README.md` 第 16、31、36、125、147 行仍称 Go/Python 原生 `moveSymbol`/`renameSymbol` 为 `unsupported`、未列出 JS `readonly_graph`、`extract`/`composite` CLI 及 `eslint` 外部检查，且正文称 `v2.2` 而 `package.json` 为 `0.1.0`；
   - `docs/security-and-limitations.md` 第 33 行仍提及已于 R3v2 移除的 `.NET Process.Kill(true)`、第 69 行仍称 Go 未解析构建标签、第 75 行仍称 `setup` 仅支持 `claude`/`cursor`（未同步任务 18 新增的 `codex` TOML）。
2. **Windows 24 核全量并发冷启动偶发超时**：`npm test` 首跑在 24 核并发下 `tests/cli/cli.e2e.test.ts:106` 耗时 `17.77s` 触发默认 `15s` 超时（0 断言失败；定向复跑 5/5 通过、次跑全量 140/140 通过）。虽非功能缺陷，但在高并发 CI 宿主上存在偶发抖动风险。
3. **CLI 短命令启动耗时与 ~95k LOC TS 峰值内存**：见 U-03（Hot CLI P95 `+9.95%` 临界位；501 文件 / 94,863 LOC TS 自分析峰值 RSS `1.58 GB`）。
4. **未覆盖的宿主与外部工具实跑**：本机无真实 `oxlint`/`ruff`/`golangci-lint`/`eslint` 外部工程实跑（测试套 1 skipped 为 M27 场景 4 诚实跳过），且无 Linux/macOS CI 实测记录。

---

## 6. 双轨最终发布建议（分开回答）

### 6.1 (a) 本仓工程质量能否合并？

**结论：建议可合并至仓库主干，并交接进入独立最终验收 F（GO FOR INTERNAL MERGE）。**

理由：
- 架构边界与代码内聚硬门禁全绿（520 模块 / 3504 边 0 违规、7 业务模块零直接耦合、ESLint 350/70/15 全 0、`tsc --noEmit` 与 `build` 全 0）；
- M28–M34 冻结的 15 条 `promoted` 回归与 15 条防误诊对照全部通过且 29 份基线证据 JSON 零篡改；
- 140 个测试文件 / 703 项测试全部具备真实断言与回滚/故障恢复验证（首跑仅 1 例 15s 并发冷启动超时，定向与全量次跑均全绿）；
- D-01～D-21 无任何失败项（15 项已证实、6 项按明确边界部分证实），核心 P0 漏洞（API 盲区/误报/Go 过锁/缺入口死锁/旧服务假通过/黑盒 Schema）均已在本仓闭环根治。

### 6.2 (b) 当前产品可诚实宣称的能力范围

**可以诚实宣称的能力（基于已证实证据）：**
- **Tier 0 零执行只读架构分析**：支持 TypeScript（文件级）、Python（文件级）、Go（包/文件双粒度，静态解析 `//go:build` 与 `// +build`）、以及 **JavaScript 仅限只读依赖图（`readonly_graph`，`dependency_graph: "partial"`）**；支持多子项目混合仓聚合、OpenAPI/Protobuf/SQL 跨语言契约影响扫描、Git 演化与技术债体检、SARIF 2.1 零执行融合，以及带 `facts`/`files`/`runtime`/`packages` 视图与 `unknowns` 分级聚合的持久化只读缓存。
- **逻辑身份与范围透明的 Public API 门禁（v3.0）**：支持 `auto` / `package-exports` / `explicit-entries` / `all-exports` / `application` 五模式，基于 `(projectId, scopeId, qualifiedName)` 与 TS `ts.Type` 规范化比较，窄范围显式披露未覆盖导出，严格模式拦截深层删除与别名子路径缩窄。
- **可回滚微重构控制平面**：单项目 Git Worktree 事务 + 跨 `FASC_STATE_DIR`/关联 Worktree 的规范 `git-common-dir` 写锁 + 崩溃自愈恢复 + 非破坏性 `git revert` 跨会话回滚；支持 TS/Python/Go `apply_verified_patch`（含预算行级 Myers 计量与指纹绑定删除审批）、TS 原生 `moveSymbol`（含 opt-in 独占私有闭包与普通类）/`renameSymbol`/`extractFunction`、Go & Python 保守 Tier 0 `partial` `renameSymbol`/`moveSymbol`，以及单 Worktree `compositeChangeset` + 防作弊 `StructuralGoal`。
- **细分授权与真实候选验证**：`project_test_execution` / `local_toolchain_execution` / `candidate_build_execution` / `managed_service_execution` / `worktree_dependency_install` / `executable_config_execution` 严格隔离，未授权 0 spawn；托管服务模式通过独立回环见证代理与内容指纹验证候选实例；接入 `oxlint`/`biome`/`eslint`/`ruff`/`golangci-lint`/`opengrep`/`depcruise` 净新增检查。
- **CLI 与 MCP 16 工具双端一致 + 客户端安全配置**：统一由 `package.json` 注入版本，真实 stdio 0 协议污染，支持 `claude` / `cursor`（JSON）与 `codex`（TOML 保真）客户端预览/备份/恢复。

**严禁对外宣称的内容（诚实红线）：**
- 严禁宣称 `fasc` 是操作系统级安全沙箱；
- 严禁宣称门禁全绿能数学证明“100% 零运行时行为变化”；
- 严禁宣称 `fasc` 已在同预算下统计证明优于纯 AI Agent（U-01 `NOT RUN`）；
- 严禁宣称已在外部真实开源大仓（monorepo / 10k–100k LOC / Linux）完成泛化与性能验证（U-03/U-04 外部 `NOT RUN`）；
- 严禁宣称 JavaScript 支持写入/补丁/验证或 Go/Python 原生变换支持任意复杂语义（JS 仅只读图，Go/Python 原生变换为保守 `partial`）。

### 6.3 (c) 是否具备对外正式发布（npm / HN / 生产推荐）证据？

**明确结论：不具备对外正式发布条件 — 建议 `NO-GO`（暂不发 npm 正式版、不做 HN 公开宣传、不宣称生产级通用推荐）。**  
当前版本仅适合作为 **内部候选版 / 源码级 Early Preview** 交付独立最终验收 **F**，并启动外部评测阶段。

**对外正式发布前的最小阻塞前置动作清单（按阻塞优先级排序）：**

1. **[阻断 #1 · U-04 外部开源仓泛化]** 在隔离外部环境（Windows + Linux 双平台）冻结第 4.4 节 18 个外部开源仓（至少 15–20 仓，不做前置改造），实测发现/分析/预检/合法变更/非法拦截/恢复，补齐真实 ESLint/oxlint/biome/ruff/golangci-lint、真实 Windows Junction 与 Linux 跨进程锁/进程树回收证据并公开失败仓；
2. **[阻断 #2 · U-03 大仓扩展性与内存治理]** 在外部 10k / 50k / 100k LOC 多语言仓（双平台各 ≥20 次）完成冷/热/失效基准，并针对本仓实测暴露的 **~95k LOC TS 1.58 GB 峰值 RSS** 与 **CLI Hot P95 +9.95%** 完成定位评估或设明示内存/规模预算；
3. **[阻断 #3 · U-02 外部盲测精度验证]** 在外部仓构造预标注的合法/非法补丁与故障注入盲测集，验证合法放行率 ≥95%、非法拦截率 ≥99%、已知受保护 API 漏放 = 0、旧服务假通过 = 0、双平台故障恢复率 = 100%；
4. **[阻断 #4 · U-01 & U-05 外部 LLM 实证（若需对外宣称 Agent 增益或免学可用性）]** 在预注册同预算协议下运行纯 Agent vs `fasc` 配对实验（U-01）以及无源码 LLM 多轮 stdio MCP 首次合法 Patch 构造率测试（U-05，目标 ≥95%）；如暂不投入外部模型预算，则对外文档必须明确删除任何“优于纯 Agent”表述；
5. **[阻断 #5 · 发布收口卫生]** 同步修复 `README.md` 与 `docs/security-and-limitations.md` 中已检出的 4 处能力/客户端文案漂移，明确正式版本号（消除 `0.1.0` 与文档 `v2.2` 的对外歧义），在隔离真实宿主验证 `claude`/`cursor`/`codex` 安装与 `npx` 离线包启动，随后再经单独显式授权打 Git Tag 并执行 `npm publish`。
