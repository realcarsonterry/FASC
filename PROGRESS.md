# PROGRESS.md — `fasc` 里程碑进度记录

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
| M5 | 保守式 AST 原子变换引擎——`moveSymbol` | 已完成 | 102 模块 0 架构违规、103 项测试（含 `messy-monolith` 真实移动 + `tsc`/`node --test` 验证、3 种扩展名策略、`verbatimModuleSyntax` 与全量 fail-closed 拒绝矩阵）及完整 `npm run check` 全部通过 |
| M6 | 安全重构事务闭环与轻量证据系统 | 已完成 | 121 模块 0 架构违规、120 项测试（含 Evidence 淘汰/脱敏、行为型 Fake 顺序/异常/审批单测与真实临时 Git 仓库正负向 E2E）及完整 `npm run check` 全部通过 |
| M7 | 语义重命名（`renameSymbol`）与重构闭环补全 | 已完成 | 129 模块 0 架构违规、131 项测试（含跨文件语义重命名、别名/属性简写/防误改、作用域冲突/动态反射/PublicApiGate 拦截回滚与 CLI `refactor rename` 真实临时 Git 仓库 E2E）及完整 `npm run check` 全部通过 |
| M8 | 薄 MCP Server 适配器与协议 E2E 闭环 | 已完成 | 150 模块 0 架构违规、139 项测试（含 LRU 只读缓存/脏工作树绕过/写互斥单测，以及官方 MCP SDK `InMemoryTransport` + `StdioClientTransport` 8 工具协议全闭环、高噪 `console.log` 零污染、并发 `WORKSPACE_BUSY` 与 `npm run clean && npm run check`）全部通过 |
| M9 | 客户端 Setup、Agent Skill、跨平台 CI、Dogfooding 与发布收口 | 已完成 | 160 模块 0 架构违规、151 项测试（含安全 `setup` 单测/FS/CLI E2E）、`npm pack --dry-run` 洁净校验、本仓库自分析（0 环 0 unknown）+ 临时副本正负向真实 Dogfooding、`src/modules/refactoring/` 人工架构审查与 `npm ci && npm run clean && npm run check` 全绿 |
| M10 | 纯结构整备：事务/证据层解耦、主仓会话合并与高压入口预防性拆分 | 已完成 | 169 模块 0 架构违规、160 项测试（零削弱断言 + 4 项新增行为型/脱敏单测）、`workflows/evidence` 零依赖 `modules/refactoring`、所有新建/改造生产文件 ≤ 240 有效行与 `npm run clean && npm run check` 全绿 |
| M11 | 真实环境底座加固与 Worktree 依赖闭环 | 已完成 | 176 模块 0 架构违规、184 项测试（+24 项 M11 正负向单测/集成/E2E）、`modules/refactoring` 零依赖 `platform/git-cli`、所有新建/重构生产文件 ≤ 240 有效行与 `npm run clean && npm run check` 全绿 |
| M12 | 控制平面核心 #1：通用受控补丁模块 `src/modules/patching/` 与「先锁后改」模式 | 已完成 | 189 模块 0 架构违规、205 项测试（+21 项 M12 纯领域/模块集成/真实 Git+CLI+MCP E2E）、零修改 `modules/refactoring/`、所有新增/重构生产文件 ≤ 235 有效行与 `npm run clean && npm run check` 全绿 |
| M13 | 控制平面核心 #2：防作弊架构适应度门禁 `ArchitectureFitnessGate` 与结构化修复反馈 | 已完成 | 199 模块 0 架构违规、218 项测试（+13 项 M13 AST/领域/真实 Git+MCP E2E，4 门禁 625 态聚合矩阵）、零修改 `modules/refactoring/` 与 `modules/patching/`、全部新增/改造生产文件 ≤ 230 有效行与 `npm run clean && npm run check` 全绿 |
| M14 | 控制平面核心 #3：外科手术只读切片、工单升级、SOP 闭环与 5 类真实复杂 TS 屎山 E2E 验收 | 已完成 | 207 模块 0 架构违规、224 项测试（+6 项新增单测/集成/5 类复杂 TS 屎山 E2E + 扩展 MCP 10 工具缓存闭环）、零修改 `modules/{refactoring,patching,sandbox,verification}/`、全部新增生产文件 ≤ 228 有效行与 `npm run clean && npm run check` 全绿 |
| M15 | 生产运维闭环：无共享索引原子持久化 + 跨进程锁 + 自愈恢复与非破坏性回滚 + 跨平台 CI 收口 | 已完成 | 226 模块 0 架构违规、232 项测试（+8 项新增单测/真实子进程/跨重启回滚与自愈 E2E + 扩展 MCP 12 工具闭环）、全部新增/重构生产文件 ≤ 237 有效行、零污染宿主机状态目录、`npm pack --dry-run` 洁净与 `npm run clean && npm run check` 全绿 |
| M15.1 | 工程硬化：文档同步防漂移 + 写模块防绕过/本地快照逆序回滚 + V8 覆盖率门禁 | 已完成 | 228 模块 0 架构违规、236 项测试（+4 项新增架构守卫/本地回滚测试）、全量 `npm run clean && npm run check` 与 `npm run test:coverage`（全局 81.96% 行 / 四核心目录 82%–90% 行）全绿 |
| M16 | P0：v2 多语言高内聚架构 RFC 冻结（`ADR-0002`）与宪章第 1 节更新 | 已完成 | 零代码/依赖改动；完成 10 大耦合面源码审计，冻结 5 异步窄端口 + 独立沙箱依赖端口、7 条 depcruise 规则 + `domain-purity` 更新、`resolveEffectiveVerificationPolicy` 真值表、`SymbolId` `Owner.method` 规范、`refactoring/` 收敛与 Wave 1/Wave 2 路线图；`npm run check` 全绿（228 模块 0 违规、54 文件 236 测试通过） |
| M17A | P1：多语言纯增量底座（`shared/` 泛化 + 唯一契约真相源 `languages/{contracts,registry}/` + 架构守卫） | 已完成 | 237 模块 0 架构违规、251 项测试（+15 项新增单测与架构沙箱测试，既有 236 项零改动全绿）、零修改 `modules/`/`workflows/`/`adapters/`/`composition/`、所有新增生产文件 ≤ 235 有效行、`languages/registry` 100% 覆盖率、`npm run clean && npm run check && npm run test:coverage` 全绿 |
| M17B | P2：零过渡债切净 Core 4 模块 + 建立 `src/languages/typescript/` 基础 4 端口 | 已完成 | 243 模块 0 架构违规、262 项测试（+11 项新增跨语言/双路径/能力策略测试，既有全部用例零削弱全绿）、`projectTestGate.ts` 329 → 225 有效行、`verificationTypes.ts` → 241 有效行、`patchApplier.ts` 279 → 251 有效行、全部新建/改造生产文件 ≤ 258 有效行、`modules/patching` 零依赖 `platform/ts-project`、`npm run clean && npm run check && npm run test:coverage`（全局 82.23% 行 / `capabilityPolicy.ts` 97.36% 行）全绿 |
| M18 | P3：`analysis` 事实与算法彻底分离 + `refactoring` 去空壳收敛 + 全链路异步化 + 异步 `FakeLanguageAdapter` E2E 验收 | 已完成 | 245 模块 0 架构违规（启用 `no-ts-morph-outside-ts-language`，全仓除 `src/languages/typescript/` 外零 `ts-morph`/`typescript` 导入）、62 文件 267 项测试全绿（+5 项新增测试，既有 262 项零削弱断言）、删除 `src/modules/refactoring/` 与 `src/platform/ts-project/`、覆盖率门槛平移至 `src/languages/typescript/transforms/**`（84.36% 行 / 74.16% 分支 / 96.59% 函数）、`createApplication.ts` 150 行、全量 `npm run clean && npm run check && npm run test:coverage`（全局 82.62% 行 / 90.28% 函数）全绿 |
| M19A | P4：纯 JS/WASM Tree-sitter 底座 + Python L1 只读事实分析闭环（零修改 `src/modules/`） | 已完成 | 268 模块 0 架构违规（`git diff --stat src/modules/` 严格为空）、64 文件 276 项测试全绿（+9 项新增测试，含 `messy-python-monolith` 全链路分析、5 类逃生舱 docstring/字符串零误报、负向矩阵与外部 `cwd` 编译产物 CLI/MCP 冒烟）、全部新增生产文件 ≤ 234 有效行、`npm pack --dry-run --json` 精确携带 `dist/platform/treesitter/wasm/tree-sitter-python.wasm` 且零泄漏、`npm run clean && npm run check && npm run test:coverage`（全局 83.17% 行 / 90.43% 函数、`platform/treesitter` 83.12% 行、`languages/python/analysis` 88.94% 行）全绿 |
| M19B | P5：Python 控制平面安全重构闭环 + L2 门禁 + v2.0 生产级收口 | 已完成 | 274 模块 0 架构违规、66 文件 282 项测试全绿（+6 项新增单测与真实 Python 屎山全链路 E2E）、新增 `src/languages/python/**` 覆盖率硬门槛（78/78/65/85）一次过线、`npm pack --dry-run --json` 洁净打包 1042 文件（含 `tree-sitter-python.wasm`）、本仓真实 Dogfooding 0 cycles / 0 unknowns（顺带根治 `tsUnknownScanner.ts` 外部包解析误报）、全量 `npm run clean && npm run check && npm run test:coverage` 全绿 |
| M20A | P6：全仓技术栈指纹盘点 + 多子项目混合仓聚合 + 确定性跨语言契约模块 + 跨子项目写边界防线 | 已完成 | 289 模块 0 架构违规（同步为 6 个高内聚业务模块，`modules/contracts` 零跨模块耦合）、70 文件 298 项测试全绿（+16 项新增单测与混合仓 5 项硬断言 E2E）、全局 V8 覆盖率 84.23% 行 / 91.48% 函数（`projectBoundaryGuard.ts` 98.83% 行 / 84.88% 分支 / 100% 函数）、本仓自分析 `273 files / 1524 edges / 0 cycles / 0 unknowns` 与 `npm run clean && npm run check && npm run test:coverage` 全绿 |
| M20B | P7：Git 演化真实证据 + 模块级依赖拓扑聚合 + 证据驱动的架构质量与技术债体检报告 | 已完成 | 303 模块 0 架构违规（零新增跨业务模块耦合、100% 语言无关、全部新生产文件 ≤ 232 有效行）、74 文件 308 项测试全绿（+10 项新增纯领域与真实 Git 混合仓 E2E + MCP 14 工具缓存/写失效闭环）、全局 V8 覆盖率升至 84.73% 行 / 91.71% 函数（`modules/analysis/domain` 98.25% 行、`assessArchitecture.ts` 97.29% 行）、本仓 Dogfooding `assess`（`30 modules / 138 cross-module edges / 0 module cycles / 27 commits`）与 `npm run clean && npm run check && npm run test:coverage` 全绿 |
| M21 | P8：Go 语言双粒度适配 + 持久化只读分析缓存 + v2.1 终版收口 | 已完成 | 322 模块 0 架构违规（`git diff --stat src/modules/{patching,sandbox,verification}/` 严格为空）、77 文件 317 项测试全绿（+9 项新增持久化缓存、Go 双粒度/验证单测与真实 Go 屎山控制平面 E2E）、全局 V8 覆盖率升至 85.09% 行 / 91.77% 函数（新增 `src/languages/go/**` 78/78/65/85 硬门槛一次过线，核心子域 80.88%–91.93% 行）、`npm pack --dry-run --json` 洁净打包 1235 文件（含 `tree-sitter-python.wasm` + `tree-sitter-go.wasm` 零测试/夹具污染）、本仓 Dogfooding `306 files / 1794 edges / 0 cycles / 0 unknowns` 与 `31 modules / 0 module cycles` 全绿 |
| M22 | 纯结构整备、门禁调度/策略前瞻加固与全泛化变换契约 | 已完成 | 329 模块 0 架构违规（`modules/analysis/public.ts`、`adapters/mcp/` 与规则配置零改动）、79 文件 324 项测试全绿（+5 项新增单测，既有测试零削弱）、4 大高压核心文件拆解全部达标（`architectureAssessment.ts` 85 / `workOrderEnricher.ts` 189 / `candidateRunner.ts` 168 / `verificationPipeline.ts` 137 有效行）、修复 `capabilityPolicy.ts` 可选门禁不变量、跨语言泛化 `transformTypes.ts` 并锁死 TS 5 类 rename 符号、接入单所有权幂等 `Application.dispose()` |
| M23 | 外部工具编排契约冻结（`ADR-0003`）、`integrations/` 隔离守卫与分组扩展端口 | 已完成 | 331 模块 0 架构违规（新增 4 条 `src/integrations/` 强隔离规则含顶层文件封口）、79 文件 327 项测试全绿（+3 项正负向架构/授权/12 能力矩阵测试）、冻结 `ADR-0003` 与 `externalToolTypes.ts`（168 有效行）+ 单分组 `tier1Extensions?`、扩展严格作用域隔离的 `ExecutionAuthorizationScope` 与 `isExecutableConfigAuthorized`、未提前创建 `src/platform/lsp/` 或空壳 `src/integrations/` |
| M24 | Tier 0 通用 SARIF 2.1 消费模块与零耦合体检/规划融合 | 已完成 | 341 模块 0 架构违规（7 个业务模块彼此零直接耦合）、82 文件 333 项测试全绿（+6 项单测/融合/混合仓 CLI+MCP E2E）、全部新生产文件 ≤ 226 有效行、`modules/analysis/public.ts` 仅增量导出 4 个只读 DTO、未传 `--sarif`/`sarifPaths` 时逐字节零变化、MCP 14 工具不变且携带 `sarifPaths` 直接旁路 `readCache` 杜绝 `.gitignore` 脏读 |
| M25 | 统一 L2 `external_checks` 净新增门禁（Lint / Security / 团队原生架构规则） | 已完成 | 355 模块 0 架构违规（`ArchitectureFitnessGate` 保持 100% 纯 Tier 0、`src/integrations/` 仅由 `composition/` 经 `public.ts` 导入）、88 文件 351 项测试全绿（+18 项 M25 单测/Mock CLI/真实 Git 仓 E2E）、全部新建与重构生产文件 ≤ 230 有效行、`.dependency-cruiser.{cjs,js,mjs}` 未授权 0 spawn 拦截并强制透传部分跳过 `limitations` 至顶层报告、6 检查器全禁写目标仓缓存 |
| M26 | Opt-in L2 只读死代码体检与第 7 类架构技术债 `dead_code_bloat` | 已完成 | 360 模块 0 架构违规、92 文件 359 项测试全绿（+8 项 M26 纯领域/Mock CLI/混合仓 CLI+MCP+readCache E2E）、全部新建与修改生产文件 ≤ 226 有效行、默认 `assess` 0 死代码子进程调用且未开启时既有 6 类报告逐键零变化、可执行 `knip.{ts,js,mjs,cjs}` 配置未授权 0 spawn 拦截、MCP 14 工具不变且 `readCache` 严格隔离 `includeDeadCode` 开关 |
| M27 | v2.2 覆盖率门禁加固、全链路 E2E 验收与生产收口 | 已完成 | 360 模块 0 架构违规、93 文件 363 passed \| 1 skipped（场景 4 本机无 `oxlint`/`ruff`/`golangci-lint` 诚实跳过）、V8 覆盖率全局 85.90% 行 / 92.60% 函数且 10 核心目录门槛全绿（`sarif` 88.01% / `integrations` 97.44% / `verification` 92.85%）、全仓静态/安全体检全绿、本仓 Dogfooding 0 cycles / 0 unknowns / 0 module cycles、`npm pack --dry-run --json` 洁净打包 1383 文件（845.7 KB） |
| M34.19 | 独立基准裁决与发布准备度验收（任务 19：切片 34.5 及全阶段复验，D-01～D-21 / U-01～U-05） | 已完成（交接独立最终验收 F） | 严格零修改 `src/` 与 `tests/`；520 模块 3504 边 0 架构违规、ESLint/typecheck/build/`npm pack --dry-run`（2018 文件 1.43 MB 0 泄漏）全 0；默认并发 `npm test` 首跑 139/140（1 例 Windows 24 核并发冷启动超时 `cli.e2e.test.ts:106` @ `17.77s > 15s`，0 断言失败），10 核心套件定向复跑 10/10（78/78）且默认并发次跑 140/140（703 passed \| 1 skipped，197.28s，0 超时/0 EPERM）；核实 `tests/regression/manifest.json` 30 例（15 `promoted` + 15 `control`，0 `defect`）且 29 份 `tests/regression/baseline/*.json` 创建后零篡改；D-01～D-21 账本 15 已证实 / 6 部分证实 / 0 失败；U-03 同机 20 对冷/热 CLI 实测 Cold P50 `2697ms`（P95 `2804ms`，较 `1c2a168` `-1.5%`）、Hot P50 `2296ms`（P95 `2354ms`，`+9.95%` 临界观察）、100% 命中且输出逐字节一致，进程内自分析 `fasc src/`（501 文件/94,863 LOC）热缓存加速 `17.54×`（`8316→474ms`）但峰值 RSS `1583.1 MB`；U-01/U-04 如实标 `NOT RUN`，U-02/U-03/U-05 标 `部分证实`；交付 `docs/release-readiness-report.md` 给出双轨建议：**本仓可合并（GO），对外正式发布暂不建议（NO-GO）**，未触碰 7 份未跟踪文档 |
| M34.18 | 统一产品版本、安装包和客户端接入（切片 34.3 / 34.4 / 34.5 协议，D-20 / U-05 + `R1v-03` / `R1v2-01` / `R1v2-02`） | 已完成 | 520 模块 0 架构违规（3504 依赖边，7 业务模块零直接耦合，严守 350/70/15）、ESLint/typecheck/build/`git diff --check` 全 0；`src/composition/productVersion.ts` 以 `package.json#version` 为唯一产品版本源注入 CLI（`fasc --version`）与 MCP（`serverInfo.version`），保持分析器（`2.2.0`）/缓存（`1.0`）/Evidence（`1.0`）/SARIF（`2.1.0`）独立版本不变；`package.json` `files` 补齐全部 4 份已冻结 ADR，`npm pack --dry-run --json` 洁净产出 2018 文件（1.43 MB / 含 `tree-sitter-{python,go}.wasm` 与 Skill / 0 测试·夹具·规划文档泄漏），并在外部临时 `cwd` 实测 `dist/composition/{cliEntry,mcpEntry}.js` 正常启动；扩展 `ClientId`/`VERIFIED_SETUP_CLIENTS` 支持 `codex`（`$CODEX_HOME/config.toml` 或 `~/.codex/config.toml` 的 `[mcp_servers.<name>]`），在 `src/platform/config/` 新增 `tomlSectionScanner.ts` 与 `tomlConfigMerge.ts`（`smol-toml` 严格解析与往返语义校验、行级保留注释/无关节/CRLF）及 `fileClientConfigStore.ts` 写失败自动从备份恢复（严禁把 TOML 交给 `jsonMerge.ts`），在隔离临时目录完成 Codex 全量矩阵与 Claude/Cursor 回归；复核历史项：`R1v-03`（`get_patch_fingerprint` 内部严格校验对齐 `apply_verified_patch` 输出 `issues[{pointer,code,message}]` 并区分 SDK `-32602` 与业务 `INVALID_FILE_PATH`，已补协议测试）、`R1v2-01`（订正 `ARCHITECTURE.md` §3.1 第 2 项尾部误称运行期 `UNKNOWN_OPERATION_KIND`）、`R1v2-02`（核实 `PROGRESS.md` 各章无重复 `### 回退方法`）；新增 `tests/e2e/mcpStdioProtocol.e2e.test.ts` 用官方 `StdioClientTransport` 连接编译后 `dist/composition/mcpEntry.js`，从真实 `tools/list` 动态枚举全部 16 工具跑完多轮握手、参数错误、全量只读、审批拒绝、dry-run、未授权 0 执行、提交/回滚、并发 `WORKSPACE_BUSY`、取消、重启证据持久化、写后缓存失效、逐行纯 JSON-RPC `stdout` 与 CLI/MCP 一致性（真实 Agent 多轮使用实验明确留交任务 19）；全量六项门禁全部退出码 0：原样默认并发 `npm test` 140/140 文件 703 passed \| 1 skipped（166.78s，0 超时/0 EPERM；首跑在宿主峰值负载下出现 7 项既有重负载 E2E `TestTimeoutError` 且 0 断言失败，复跑 140/140 全绿），`npm run test:coverage` 140/140 文件 703 passed \| 1 skipped（782.50s；全局 84.25% S / 72.43% B / 92.83% F / 86.49% L，10 核心目录门槛全绿，`platform/config` 86.53% L、`workflows/setup` 95.23% L）；未触碰真实本机配置，未执行 `npm publish` / 打 tag / `git push` |
| M34.17 | 接入 ESLint 并验证净新增判定（切片 34.1 / 34.2，D-16） | 已完成 | 517 模块 0 架构违规（3489 依赖边，零核心语言分支、7 业务模块零直接耦合，严守 350/70/15）、ESLint/typecheck/build/`git diff --check` 全 0；在 `src/languages/typescript/verification/` 新增 `tsEslintParser.ts`（仅解析 ESLint `--format json` 结构化结果，空输出/截断/非数组/畸形条目 fail-closed 并脱敏工作区外路径）、`tsEslintConfigDetector.ts`（纯 FS 检测 flat `eslint.config.{js,mjs,cjs,ts,mts,cts}` 与 legacy `.eslintrc*`/`package.json#eslintConfig` 配置、插件/继承/解析器/级联祖先风险、SHA-256 指纹与受信根内 `node_modules/eslint/bin/eslint.js` 静态定位）、`tsEslintRunner.ts`（`--format json --no-cache --no-error-on-unmatched-pattern`，禁 `--fix`/缓存/自动安装/联网，legacy 注入 `ESLINT_USE_FLAT_CONFIG=false`，截断与非 `0\|1` 退出码 fail-closed）；在 `tsExternalLintCheck.ts` 统一 `oxlint` > `biome` > `eslint` 共存优先级与显式 `preferredTool`（单次仅激活 1 个 linter 杜绝双计），经 `languages/typescript/public.ts`（`gate_external_checks` 补充 `biome`/`eslint`）与 `composition/createLanguageAdapters.ts` 装配；在 `externalToolTypes.ts`/`externalDiagnosticDiff.ts`/`externalChecksGate.ts`/`externalChecksCollector.ts` 语言无关补齐配置/版本/截断漂移与执行失败 fail-closed（`inconclusive` + `TOOLCHAIN_INCOMPARABLE`/`EXTERNAL_CHECK_FAILED`，绝不伪装 0 问题）、未授权 0 spawn（`project_test_execution` 绝不可替代 `executable_config_execution`）及顶层 `limitations` 透传；本仓以解析器单测 + 受控模拟 CLI + 隔离临时 Git 仓夹具完成验证（`eslintExternalCheck.{unit,e2e}.test.ts` 共 13 项全绿），同步 `ARCHITECTURE.md`；全量六项门禁全部退出码 0：原样默认并发 `npm test` 137/137 文件 686 passed \| 1 skipped（147.83s），`npm run test:coverage` 137/137 文件 686 passed \| 1 skipped（542.08s；全局 84.16% S / 72.32% B / 92.73% F / 86.42% L，10 核心目录门槛全绿，`tsEslintParser` 93.75% L、`tsEslintRunner` 93.58% L、`tsEslintConfigDetector` 87.2% L、`tsExternalLintCheck` 88.4% L、`externalChecksCollector` 100% L） |
| M33.16B | Python 顶层函数原生 `moveSymbol` 与任务 16 全量六项门禁收口（切片 33.4 Python 部分，D-09） | 已完成 | 514 模块 0 架构违规（3459 依赖边，零触碰 `src/modules/`/`src/workflows/`/`src/languages/contracts/`/`src/adapters/`/`src/composition/` 及其他语言包，严守 `no-language-subdomain-mesh` 与 350/70/15）、ESLint/typecheck/build/`git diff --check` 全 0；在 `src/languages/python/transforms/` 新增 `pythonDunderAll`/`pythonMoveValidation`/`pythonMoveFreeRefs`/`pythonMoveDependencies`/`pythonMoveCycleCheck`/`pythonMoveSafetyGuards`/`pythonMoveFunctionBlock`/`pythonMoveConsumerRewriter`/`pythonMoveRewriter`/`pythonMovePlanner` 并扩展 `pythonImportParser`/`pythonRenameSafetyGuards`/`pythonRenameApplier`/`pythonNativeTransformProvider`（支持 `future_import_statement` 识别、新建目标文件失败时本地逆序删除回滚及落盘 BOM/CRLF 保真），交付 Tier 0 纯 Tree-sitter + `pythonModuleResolver` 保守式同项目独立顶层函数 `moveSymbol`（自动迁入所需依赖导入并跨子包重算相对导入、清理源无用导入、更新显式消费者相对/绝对/别名/多符号拆分导入与 `__init__.py` 再导出及静态 `__all__`、保留导入执行顺序/缩进/归属明确前置注释与写后 Tree-sitter 无 `ERROR`/`MISSING`+块级缩进校验；模块级可变状态与 `global`/私有未导出依赖/装饰器/投影静态循环导入/星号导入/动态属性与反射/非顶层函数与非函数/无法证明消费者/目标同名与内建遮蔽冲突/归属不明注释/位置敏感 dunder/顶层副作用一律 fail-closed 零写入并提示回退 `verified_patch`）；全部单测与 E2E 通过后将 `PYTHON_CAPABILITY_MATRIX.capabilities.native_move_symbol` 升为 `"partial"` 并同步 `ARCHITECTURE.md`、`docs/supported-transformations.md`、`portContract.test.ts` 与既有 Python 测试；新增 `pythonMoveSymbol.{unit,e2e}.test.ts`（9 项全绿，含真实临时 Git 仓 CLI `fasc refactor move`、MCP `apply_safe_refactor_step`、`executeSafeRefactorStep`、dry-run、PublicApiGate 破坏拦截回滚、失败逆序回滚含删新建目标文件与未授权外部工具 0 spawn）；任务 16 统一全量六项门禁全部退出码 0：原样默认并发 `npm test` 135/135 文件 673 passed \| 1 skipped（182.81s，0 失败/0 超时/0 EPERM），`npm run test:coverage` 135/135 文件 673 passed \| 1 skipped（549.84s；全局 84.07% S / 72.22% B / 92.65% F / 86.33% L，10 核心目录门槛全绿，`languages/python/transforms` 84.35% L / 90.69% F、`languages/python/runtime` 88.50% L） |
| M33.16A | Python 静态可绑定原生 `renameSymbol`（切片 33.4 Python 部分，D-09） | 已完成 | 504 模块 0 架构违规（3358 依赖边，零触碰 `src/modules/`/`src/workflows/`/`src/languages/contracts/`/`src/adapters/`/`src/composition/` 及其他语言包，严守 `no-language-subdomain-mesh` 与 350/70/15）、ESLint/typecheck/build/`git diff --check` 全 0；在 `src/languages/python/runtime/{pythonFileScanner,pythonProjectContext}.ts` 补充向后兼容的 `truncated` 截断标记，在 `src/languages/python/transforms/` 交付 Tier 0 纯 Tree-sitter + `pythonModuleResolver` 保守式顶层符号 `renameSymbol`（`pythonRenameValidation`/`pythonLexicalScope`/`pythonImportParser`/`pythonModuleIndex`/`pythonRenameClosure`/`pythonRenameSafetyGuards`/`pythonExprVisitor`/`pythonReferenceBinder`/`pythonRenamePublicApiCheck`/`pythonRenamePlanner`/`pythonRenameFileIo`/`pythonRenameApplier`/`pythonNativeTransformProvider`），覆盖模块内定义/调用、相对/绝对导入、导入别名保留（`from .mod import fn as alias`）、`__init__.py` 再导出、静态 `__all__` 同步更新、LEGB 同名遮蔽保护、BOM/CRLF 保真与 `publicExportPolicy`/`PublicApiGate` 保护，星号导入/动态属性（`getattr`/`setattr`/`globals`/`locals`/`vars`/`__dict__`）/反射（`inspect`/`sys.modules`/`importlib`/PEP 562 `__getattr__`/自定义 `metaclass`）/装饰器/未解析或非顶层导入/模块别名逃逸/作用域与内建名冲突一律 fail-closed 零写入，`planMoveSymbol` 保持 `TRANSFORM_UNSUPPORTED`（留给 16B）；全部单测与 E2E 通过后单独将 `PYTHON_CAPABILITY_MATRIX.capabilities.native_rename_symbol` 升为 `"partial"`（保留 `native_move_symbol: "unsupported"`）并同步 `portContract.test.ts`、`pythonAnalysis.integration.test.ts`、`pythonVerification.test.ts`、`ARCHITECTURE.md` 与 `docs/supported-transformations.md`；新增 `pythonRenameSymbol.{unit,e2e}.test.ts`（9/9，含 dry-run、真实 Git Worktree 事务提交、`PublicApiGate` 拦截回滚、本地写/语法/混合缩进失败逆序回滚与未授权外部工具 0 spawn），Python 全量 + `pythonControlPlane.e2e` + `portContract` + `languageRegistry` + `arch-guard` 共 10/10 文件 60/60 全绿（全仓 `npm test` / `test:coverage` 标明 `NOT RUN`） |
| M33.15B | Go 同包独立顶层函数原生 `moveSymbol` 与任务 15 全量六项门禁收口（切片 33.4 Go 部分，D-09） | 已完成 | 491 模块 0 架构违规（3242 依赖边，零触碰 `src/modules/`/`src/workflows/`/`src/languages/contracts/`/`src/adapters/`/`src/composition/` 及其他语言包，严守 `no-language-subdomain-mesh` 与 350/70/15）、ESLint/typecheck/build 全 0；在 `src/languages/go/runtime/{buildConditions,buildConstraints}.ts` 导出 `describeGoFileNameBuildConstraint` 保持构建约束单一所有权，并在 `src/languages/go/transforms/` 新增 `goMoveValidation`/`goMoveSafetyGuards`/`goMoveImportAnalysis`/`goMoveFunctionBlock`/`goMoveRewriter`/`goMovePlanner`、泛化 `goRenameFileIo`/`goRenameApplier`/`goNativeTransformProvider`（支持新建目标文件失败时本地逆序删除回滚与 worktree `buildConditions` 透传），交付 Tier 0 保守式同包独立顶层函数 `moveSymbol`（自动精确迁入所需 imports、清理源文件不再使用 imports、保留 `//go:build`/文件注释/CRLF/BOM，同包导出函数搬迁保持 Go 逻辑包 API 身份合法过 `PublicApiGate`；跨包/构建标签或平台后缀不兼容/未决构建标签/目标同名或别名与包级符号遮蔽冲突/`init()` 与包级 `var` 初始化顺序风险与 blank import/方法接收者与非顶层函数/反射/cgo/dot-import/指令/`runtime.Caller` 全部 fail-closed 拒绝）；全部单测与 E2E 通过后将 `GO_CAPABILITY_MATRIX.capabilities.native_move_symbol` 升为 `"partial"` 并同步 `ARCHITECTURE.md`、`docs/supported-transformations.md`、`portContract.test.ts` 与 `goVerification.test.ts`；新增 `goMoveSymbol.{unit,e2e}.test.ts`（10 项全绿，覆盖真实临时 Git 仓 `executeSafeRefactorStep` + CLI `fasc refactor move` + MCP `apply_safe_refactor_step`、真实 `go vet`/`go test`、破签回滚与未授权外部工具 0 spawn）；任务 15 统一全量六项门禁全部退出码 0：原样默认并发 `npm test` 131/131 文件 655 passed \| 1 skipped（141.36s，0 超时/0 EPERM），`npm run test:coverage` 131/131 文件 655 passed \| 1 skipped（676.58s；全局 84.35% S / 72.47% B / 92.77% F / 86.5% L，10 核心目录门槛全绿，`languages/go/runtime` 90.52% L、`languages/go/transforms` 81.82% L） |
| M33.15A | Go 原生语义 `renameSymbol`（切片 33.4 Go 部分，D-09） | 已完成 | 485 模块 0 架构违规（3176 依赖边，零触碰 `src/modules/`/`src/workflows/`/`src/languages/contracts/`/`src/composition/` 及其他语言包，严守 `no-language-subdomain-mesh` 与 350/70/15）、ESLint/typecheck/build 全 0；在 `src/languages/go/transforms/` 交付 Tier 0 纯 Tree-sitter + 任务 03 唯一 `GoBuildSelection` 静态保守语义 `renameSymbol`（`goRenameValidation`/`goTypeResolver`/`goPackageIndex`/`goRenameSafetyGuards`/`goRenamePublicApiCheck`/`goLexicalScope`/`goScopeStatementVisitors`/`goReferenceBinder`/`goRenamePlanner`/`goRenameFileIo`/`goRenameApplier`/`goNativeTransformProvider`），覆盖同包多文件、`_test.go`/`pkg_test`、import 别名、接收者类型区分、局部同名遮蔽与 CRLF/BOM/UTF-8 保真，未决构建标签/未决接收者/接口隐式实现/嵌入类型/反射/cgo/dot-import 保守 fail-closed，导出符号受 `publicExportPolicy` 与 `PublicApiGate` 保护，`planMoveSymbol` 保持 `TRANSFORM_UNSUPPORTED`（留给 15B）；单独将 `GO_CAPABILITY_MATRIX.capabilities.native_rename_symbol` 升为 `"partial"`（保留 `native_move_symbol: "unsupported"`）并同步 `portContract.test.ts` 与 `ARCHITECTURE.md`；新增 `goRenameSymbol.{unit,e2e}.test.ts`（11/11，含真实 Git Worktree 事务提交、真实 `go vet`/`go test` 通过、`PublicApiGate` 拦截回滚、本地写/解析失败逆序回滚与未授权外部工具 0 spawn），Go 全量 + `portContract` + `languageRegistry` + `arch-guard` 共 12/12 文件 71/71 全绿（全仓 `npm test` 标明 `NOT RUN`） |
| M33.14 | 结构拆分与组合重构三切片收口：`extract_function`（14A）+ `split_module`（14B）+ `decouple_class`（14C）及复杂上帝类 E2E 验收（切片 33.3 / 33.6，D-09 / D-18） | 已完成 | 473 模块 0 架构违规（3058 依赖边，7 业务模块零直接耦合）、ESLint/typecheck/build 全 0（全仓生产文件 ≤ 350 有效行、函数 ≤ 70、复杂度 ≤ 15）；14A 交付可选窄端口 `planExtractFunction?`、TS 受限提取与 `fasc refactor extract --verify-complexity-drop`；14B 交付共享 `adapters/contracts/compositeChangesetArgs.ts`、CLI `fasc refactor composite --plan-file`、MCP `apply_safe_refactor_step(operation:"compositeChangeset")`（保持 16 工具）与 `split_module` 破环 E2E；14C 新增 `extractClassGuards.ts`（装饰器 `UNSUPPORTED_DECORATOR` / 重载方法 `UNSUPPORTED_FUNCTION_OVERLOAD` / 动态 `this[key]`·`Reflect`·`Proxy`·`Object.defineProperty`·动态 `import()` `UNSAFE_DYNAMIC_USAGE`）与复杂业务上帝类 E2E 夹具 `decoupleClass.e2e.test.ts`（5/5 覆盖独立 `lock_behavior` → `decouple_class` 双事务、CLI/MCP 真实入口、混批/有状态/`super`/装饰器/动态 `this[key]` 拒绝、纯搬迁 `STRUCTURAL_GOAL_UNMET`、破签 `PublicApiGate` 拦截与取消零残留恢复），并按 R3-04 惯例拆分既有 `triLanguagePublicApi.e2e.test.ts:239` 三语言串行超时用例（100% 保留原断言）；全量六项门禁在最终候选全部退出码 0：原样默认并发 `npm test` 127/127 文件 634 passed \| 1 skipped（165.35s，0 超时/0 EPERM），`npm run test:coverage` 127/127 文件 634 passed \| 1 skipped（450.24s；全局 84.84% S / 72.88% B / 92.9% F / 86.8% L，10 核心目录门槛全绿，`languages/typescript/transforms` 87.2% L、`workflows/execute-safe-step` 90.07% L） |
| M33.13 | 交付可回滚的组合变更和结构目标验证（任务 13：切片 33.5 / 33.6，D-18 / U-02） | 已完成 | 460 模块 0 架构违规（7 业务模块零直接耦合）、ESLint/typecheck/build 全 0（全部新建生产文件 ≤ 311 有效行）；交付 `workflows/execute-safe-step/{compositeChangeTypes,compositeChangeMerge,compositeChangePlan,compositeSubStepRunner,compositeChangeExecutor,symbolMetricsCapture}.ts`（冻结基线指纹、DAG 依赖与读写集、兼容同文件 `edit_hunks` 合并、冲突/`lock_behavior`/测试混批拒绝 `CHANGESET_CONFLICT`、单受锁 Worktree 步进复核语法与 `AbortSignal` 取消、末尾统一全量必需门禁与单次原子提交）及 `modules/verification/domain/{structuralGoalEvaluator,structuralGraphGoalEvaluator}.ts`（`StructuralGoal` 严格基于真实基线快照并忽略自报 baseline，阻断纯搬文件、复杂度转嫁既有辅助符号、行为行数骤降 <25%、改统计范围导致未触碰基线文件消失及不可比度量 `STRUCTURAL_GOAL_UNMET`）；当前触达面为公开 `Application.executeSafeRefactorStep` / `workflows/execute-safe-step`（含 CLI `refactorFormatter.ts` 格式化支持），CLI 子命令与 MCP 16 工具 Wire Schema 保持不变；新增 `compositeChangesetAndStructuralGoal.e2e.test.ts`（11/11，含单步串行 vs 组合执行 Worktree 次数 2 vs 1、门禁执行次数 2x vs 1x 同集合、耗时与全仓逐字节一致对照，外部 LLM Token 标明 `NOT MEASURED`），并按 R3-04 惯例拆分既有 `tsTransformFidelityAndClosure.test.ts:513` 双事务超时用例补齐 `app.dispose()`（100% 保留原断言）；`npm run test:coverage` 123/123 文件 613 passed \| 1 skipped（退出码 0，803.55s；全局 84.73% S / 72.48% B / 92.98% F / 86.67% L，10 核心目录门槛全绿，`modules/verification` 98.70% 行、`execute-safe-step` 90.03% 行）；原样默认并发 `npm test` 如实记录退出码 1（116/123 文件 604 passed \| 9 failed \| 1 skipped，301.26s，0 断言失败，9 项均为 Windows 宿主高负载 `TestTimeoutError`，任务 13 新增 11/11 全绿） |
| M33.12 | TypeScript 改写保真、只读切片闭包证据与显式私有闭包/普通类迁移（任务 12：切片 31.5 / 33.1 / 33.2，D-09 / D-11 / D-17） | 已完成 | 452 模块 0 架构违规、ESLint/typecheck/build 全 0；交付 `styleAndCommentFidelity.ts` + `atomicWrite.ts` UTF-8 BOM/CRLF/引号/分号/缩进/文件头/JSDoc 保真与 `COMMENT_OWNERSHIP_UNCLEAR` 拒绝、`modules/analysis/domain/sliceClosureCandidateBuilder.ts` 零写入 `advice.closureCandidates`、`privateClosureAnalyzer.ts` 显式有界独占私有闭包（`SHARED_PRIVATE_DEPENDENCY`/`CLOSURE_LIMIT_EXCEEDED`/`CIRCULAR_INITIALIZATION_BLOCKED`）与普通类迁移（拒绝抽象类/装饰器/`static {}`/非纯静态初始化，默认保守拒绝不变），并打通 CLI/MCP（16 工具不变）；新增 `tsTransformFidelityAndClosure.test.ts`（8/8 含黄金 Diff、只读零写入证据与跨公开入口失败完整 Git Worktree 回滚）；原样默认并发 `npm test` 122/122 文件 601 passed \| 1 skipped（退出码 0，197.39s）；`npm run test:coverage` 122/122 文件 601 passed \| 1 skipped（退出码 0，590.91s；全局 84.59% S / 72.37% B / 92.87% F / 86.47% L，10 核心目录门槛全绿） |
| R4v 定向返修 | R4v 残余 `R4-03` + 新检出 3 项（`R4v-01` P1、`R4v-02` P2、`R4v-03` P3）定向返修与全量六门禁收口 | 已通过（R4v2 PASS @ `01fe2c8`） | 448 模块 0 架构违规、ESLint/typecheck/build 全 0；`R4-03`（`multiProjectAnalyzer.ts` 与 `assessSnapshotCollector.ts` 跳过 `javascript` 单元中已被非 JS 单元覆盖文件的重复 unknowns，彻底消除 `ts_reflect_call`/`js_reflect_call`、`ts_proxy_new`/`js_proxy_new`、`unresolved_import`/`js_unresolved_*` 跨 `rawCategory` 双计）、`R4v-01`（`projectBoundaryGuard.ts` 将同根 `.js` 显式接管严格收窄为 `explicitUnit.language === "typescript"`，阻断 `python:.`/`go:.` 越界改 `.js` 返回 `CROSS_PROJECT_PATCH_BLOCKED`）、`R4v-02`（`graphDeduplicator.ts` `accumulateCyclesAndSelfLoops` 将多项目合并后 `selfLoops[].nestedInCycleId` 重映射至真实带前缀的 `cycles[].id`）、`R4v-03`（`jsLexicalScope.ts` 按 ECMAScript 规范在 `CaseBlock` 级收集跨 `case` 贯通词法遮蔽）、并补齐 `analyze` 写回缓存保留 `cached?.builtinDiagnostics`；`r4ReworkRegressions.test.ts` 补齐 4 项 fail-to-pass 回归；原样默认并发 `npm test` 121/121 文件 593 passed \| 1 skipped（退出码 0，176.91s，0 超时/0 EPERM）；`npm run test:coverage` 121/121 文件 593 passed \| 1 skipped（退出码 0，533.58s；全局 84.55% S / 72.21% B / 92.85% F / 86.37% L，10 核心目录门槛全绿） |
| R4 定向返修 | R4 检出全部 8 项问题定向返修（`R4-01`～`R4-03` P1 + `R4-04`～`R4-07` P2 + `R4-08` P3） | 已完成（由 R4v 定向返修收口） | 448 模块 0 架构违规、ESLint/typecheck/build 全 0；`R4-01`（`managedJsProject.ts` `resolveNearestPackageType` 抵达 `boundary.canonicalRoot` 时不再被 `resolveInside` 提前中断，子目录 `.js` 正确继承仓根 `package.json#type`）、`R4-02`（`modules/workspace/revision.ts` `HASHED_EXTENSIONS` 扩至 `.js`/`.mjs`/`.cjs`/`.jsx`/`.py`/`.pyi`/`.go`/`.toml`/`.mod`，非 Git 仓改 JS 源码不再命中陈旧缓存）、`R4-03`（`multiProjectAnalyzer.ts` 去重 `unknowns`、`assessSnapshotCollector.ts` 与 `multiProjectPlanner.ts` 全链路按规范 `WorkspacePath` 去重重叠 TS `allowJs`/JS 文件/边/工单、`projectBoundaryGuard.ts` 允许显式 `projectId: "typescript:."` 操作同根 `.js` 文件）、`R4-04`（`graphViews.ts` `extractSelfLoopEvidence` 跳过 `cycle.isSelfLoop`，独立自环 `nestedInCycleId === undefined`）、`R4-05`（`multiProjectAnalyzer.ts` 全子项目均因 `GRAPH_VIEW_UNAVAILABLE` 失败时返回 `err(GRAPH_VIEW_UNAVAILABLE)` 而非空图）、`R4-06`（`jsLexicalScope.ts` 补齐 `var` 函数级提升、`switch case`/`default` 块声明与具名 `ClassExpression` 遮蔽）、`R4-07`（`jsModuleResolver.ts` 将忽略目录 `node_modules`/`dist` 归为 `external` 不污染工作区节点，并支持 `package.json#main` 指向目录解析 `index.{js,cjs,mjs}`）、`R4-08`（`assessSnapshotCollector.ts` 与 `planRefactor.ts` 写回缓存时保留 `rawFacts`）；新增 `tests/languages/javascript/r4ReworkRegressions.test.ts`（5 项全覆盖 `R4-01`～`R4-08`），7 组定向回归 58/58 全绿（`baseline/*.json` 逐字节未改） |
| M32.11 | 新增受限 JS 只读图能力（任务 11：切片 32.3 / 32.6 JS，D-12 / D-14） | 已完成 | 448 模块 0 架构违规、ESLint/typecheck/build 全 0；先增补 `ADR-0002` 第 11 节与 `ARCHITECTURE.md` §3.10，保留 `no-ts-morph-outside-ts-language` 与语言包零互导；在 `src/languages/typescript/` 内交付独立 JS 只读图工厂（`detector/jsProjectDetector.ts`、`runtime/managedJsProject.ts`、`analysis/{jsLexicalScope,jsModuleResolver,jsDependencyFactExtractor,jsAnalysisSession}.ts`、`verification/jsUnsupportedPorts.ts`）并经 `public.ts` + `composition/createLanguageAdapters.ts` 注册为独立 `javascript` 适配器；12 项能力矩阵仅 `dependency_graph: "partial"`（`tier0_static`），其余 11 项全部 `"unsupported"`（`typecheckSource: "none"`），`StackInventory` 新增诚实 `SupportLevel = "readonly_graph"`（绝不宣称 `full_control_plane`）；`LanguagePortErrorCode` 与 `AnalysisErrorCode` 统一支持 `CAPABILITY_UNSUPPORTED`（`portContract.test.ts` 同步冻结为 14 项），写入/补丁/验证/符号/切片/原生变换一律显式 `CAPABILITY_UNSUPPORTED` 拒绝；支持 `.js`/`.mjs`/`.cjs`、模块模式（`.mjs`/`.cjs`/`package.json#type`）、CJS 默认扩展名/目录索引/`package.json#main`、静态字面量动态 `import()`、词法作用域遮蔽 `require` 排除与动态表达式/缺失内部目标 `Unknown`；`workflows/analyze-workspace/graphDeduplicator.ts` 实现混合 TS/JS 规范 `WorkspacePath` 去重；`tests/languages/javascript/jsReadOnlyGraph.e2e.test.ts` 经真实 CLI 与 MCP（保持 16 工具）验证全部 4 个非空 D-12 JS 基准（`js-chain-2`/`3`/`js-default-export`/`js-cycle-2`）、纯 JS 无 tsconfig、合法零依赖空图、混合去重与全套 `CAPABILITY_UNSUPPORTED` 拒绝；`npm run test:coverage` 120/120 文件 587 passed \| 1 skipped（退出码 0，798.36s；全局 84.33% S / 71.89% B / 92.80% F / 86.12% L，10 核心目录门槛全绿）；原样默认并发 `npm test` 如实记录退出码 1（106/120 文件，14 文件均为宿主高负载 `TestTimeoutError`，0 断言失败） |
| M32.10 | 修复依赖事实、图视图和告警噪音（任务 10：切片 32.1 / 32.2 / 32.4 / 32.5 / 32.6，D-11 / D-13 / D-14 / D-19） | 已完成 | 440 模块 0 架构违规、ESLint/typecheck/build 全 0；`languages/contracts/rawAnalysisFacts.ts` 新增可选 `ImportDetail`、`RawPackageDependencyFact`、`GraphView`；TS 新增 `tsModuleSpecifierResolver.ts`（按项目局部 `ModuleResolutionCache`，零全局状态）与 `tsImportUnknownScanner.ts`，修复 NodeNext `.js`→`.ts` 全局脚本副作用导入 0 边、动态字面量 `import()` 与混合值/类型多边，且 `ts-side-effect-import-{js,ts}-global-script*` 与 `ts-mixed-value-and-type-import*` 共 5 条 `manifest.json` 已知缺陷全部提升为 `promoted`（清单现已 0 条剩余 `role: "defect"`，`baseline/*.json` 逐字节未改）；Go 输出一等 `packageDependencies` 与诚实 `file -> package` 边（彻底移除伪装精确目标的 `representativeFileByPackageDir`）并披露 `cgoEnabled=true` 宿主默认值；Python 保留 `relativeDepth` / 绝对导入 / 动态属性；`modules/analysis/domain/graphViews.ts` 分离 `facts` / `files` / `runtime` / `packages` 视图与 `selfLoops` / `GRAPH_VIEW_UNAVAILABLE`；`unknowns.ts` 按类别与目录汇总并支持 `--unknowns-limit` / `--only-blocking` 与 MCP 同名参数，且审批与适应度永远读取全量（实测 `--unknowns-limit 0` 缓存后删除含 `eval` 文件仍 `HUMAN_APPROVAL_REQUIRED` 阻断）；`ANALYSIS_SNAPSHOT_ANALYZER_VERSION` 升至 `"2.2.0"` 并持久化 `rawFacts` 使视图在缓存后派生、MCP `readCache` 纳入视图与告警投影参数（保持 16 工具）；`npm run test:coverage` 119/119 文件 584 passed \| 1 skipped（退出码 0，763.64s；全局 84.59% S / 72.10% B / 92.98% F / 86.30% L，10 核心目录门槛全绿）；原样默认并发 `npm test` 实测退出码 1（105/119 文件 568 passed \| 1 skipped，14 文件 16 项均为当前宿主高负载下 `TestTimeoutError` — 含纯 CLI `setup.e2e.test.ts` 耗时 38.2s — 0 断言失败，如实记录未用受限并发覆盖） |
| R3v2 定向返修 | R3v2 同源两项 Windows 进程树强杀缺陷（`R3v-01` / `R3-04` P1 + `R3v2-01` P2）彻底根治 | 已通过（R3v3 PASS @ `bdc5ee4`） | 436 模块 0 架构违规、ESLint/typecheck/build 全 0；新增 `src/platform/process/windowsKillTreeScript.ts`（173 有效行），`killProcessTree.ts`（226 有效行）令 `pwsh` 与 `powershell.exe` 共享同一套零 WMI/CIM、零 Roslyn `Add-Type` 的 CLR `System.Reflection.Emit` Win32 `kernel32.dll` P/Invoke 强杀实现（`CreateToolhelp32Snapshot` 全量快照 → `OpenProcess` + `GetProcessTimes` 校验创建时间防 PID 复用并锁定全部目标句柄 → 按深度降序自底向上 `TerminateProcess` 叶子→中间层→根 → 最多 3 轮补拍快照捕获间隙新 fork 子进程 → `WaitForSingleObject` 等待全部后代句柄退出释放 `cwd` → `finally` 释放全部句柄与非托管缓冲），彻底移除 `.NET Process.Kill($true)` 与 `Get-CimInstance` + `catch {}`；`tests/platform/process/killProcessTree.test.ts` 新增 12 路并发 3 层真实进程树（`node → cmd.exe → node leaf`）回归（修前 `6589533` 复现 4/12 叶子逃逸 → 修后 0/12 逃逸、0 `EPERM`，离线 48 树压测 `pwsh` 3×12 + `powershell.exe` 1×12 全部 0 逃逸 / 0 `EPERM`）与受限令牌下真实 `powershell.exe` 3 层强杀回归；原样默认并发 `npm test` 连续 2 次 118/118 文件 580 passed \| 1 skipped（退出码 0，161.52s / 149.79s，0 超时 / 0 EPERM）；`test:coverage` 118/118 文件 580 passed \| 1 skipped（退出码 0，711.39s；全局 84.89% S / 72.50% B / 93.37% F / 86.58% L，10 核心目录门槛全绿） |
| R3v 定向返修 | R3v 唯一未闭环问题 `R3v-01` / `R3-04`（B5 Windows `killProcessTree` 进程树强杀退化）定向返修 | 已完成（由 R3v2 定向返修根治收口） | 435 模块 0 架构违规、ESLint/typecheck/build 全 0；`killProcessTree.ts` 分离 `TASKKILL_TIMEOUT_MS`（`3_000`）与 `PWSH_KILLER_TIMEOUT_MS` / `POWERSHELL_KILLER_TIMEOUT_MS`（`15_000`），避免受限令牌 `taskkill` 失败后高并发 `pwsh` 冷启动 >3s 截断退化为单杀父进程导致孙进程锁死 Worktree 目录句柄；捕获有界 stderr 并将 `pwsh` `ArgumentException`（进程已退出）视为已终止（脚本内亦捕获 `ArgumentException`/`InvalidOperationException` 并 `WaitForExit(2000)`），仅 `pwsh` `ENOENT` 时兜底 `powershell.exe`；核验 `runProcess.ts`/`managedProcess.ts` 全路径等待 `killPromise` 完成后放行关闭；新增 `tests/platform/process/killProcessTree.test.ts` 6 项 fail-to-pass 回归（含真实 >3s helper、已退出 `ArgumentException` 与孙进程持有目录 `cwd` 强杀后立即 `fs.rmSync` 0 `EPERM`）；原样默认并发 `npm test` 连续 2 次 118/118 文件 578 passed \| 1 skipped（退出码 0，217.22s / 190.57s，0 超时/0 EPERM）；`test:coverage` 118/118 文件 578 passed \| 1 skipped（退出码 0，587.19s；全局 84.87% S / 72.48% B / 93.37% F / 86.57% L，10 核心目录门槛全绿） |
| R3 定向返修 | R3 检出 6 项问题定向返修（`R3-01`～`R3-06` + B4 热点文件降水位） | 已完成（`R3v-01` 由 R3v 定向返修收口） | 435 模块 0 架构违规、ESLint/typecheck/build 全 0；`R3-01`（代理 502 不计有效命中 + `serviceExitedEarly` 阻断 `TEST_TARGET_UNVERIFIED`/`unverified`）、`R3-02`（先解析 profile 取 `buildOutputDirs` 并在 `build`/`start` 前锚定指纹与漂移基准 + 快照失败 fail-closed）、`R3-03`（`build`/`start`/gate/`verifyWorkspace` 全路径透传秘密值 `<redacted-env-value>` 0 泄漏）、`R3-04`（拆分 3 处单体超时集成/E2E 用例，100% 保留断言且零改配置）、`R3-05`（`tsLocalCompiler` 复用 `trustedNodeRoots` 校验 `realpath` 越界 0 spawn 拒绝）、`R3-06`（更新 `baselineCapture` 过期 M29 文案）全部先补 fail-to-pass 再修根因；B4 热点文件均降至 ≤ 286 有效行；原样默认并发 `npm test` 连续 2 次 117/117 文件 572 passed \| 1 skipped（退出码 0，142.76s / 137.33s，0 超时/0 EPERM）；`test:coverage` 117/117 文件 572 passed \| 1 skipped（退出码 0，468.11s；全局 84.86% S / 72.51% B / 93.33% F / 86.55% L，10 核心目录门槛全绿） |
| M31.09 | 让补丁计量与删除审批可复核（任务 09：切片 31.3 / 31.4，D-10 / D-11） | 已完成 | 429 模块 0 架构违规、ESLint/typecheck/build 全 0；`modules/patching/domain/changedLineDiff.ts` 交付有预算（`maxBytes`/`maxLines`/`maxSteps`/`maxEditDistance`）行级 Myers 编辑脚本计量（`DIFF_BUDGET_EXCEEDED`），`hunkApplier.ts` 与行计数彻底解耦，`patchComputation.ts` 统一按 `added + removed` 计量（`replace_full` 与 `edit_hunks` 同值，保留 600/2000 策略），`patch-distant-two-lines` 提升为 `promoted`（原基线 `baseline/patch-distant-two-lines.json` 逐字节不动）；`modules/analysis/domain/deletionRiskProfile.ts` + `workflows/execute-safe-step/{approvalVerifier,deletionApprovalRequest,sessionApprovalCheck}.ts` + `modules/patching` 已批准删除范围校验 + `adapters/contracts/approvalArgs.ts` 交付三层解耦的指纹绑定删除审批（绑定 `projectId`/`revision`/`file`/`contentFingerprint`/`operation:"delete"`/`riskReasons`，`HUMAN_APPROVAL_REQUIRED` 产出 `approvalRequest` 绝不自动批准，零引用与 `--allow-delete` 均不能豁免 `eval`/反射/动态入口/跨文件动态导入风险，CLI 与 MCP 真实入口全通，MCP 保持 16 工具）；`npm run test:coverage` 117/117 文件 562 passed \| 1 skipped（退出码 0，全局 84.81% S / 72.40% B / 93.33% F / 86.52% L，10 核心目录门槛全绿）；默认并发 `npm test` 116/117 文件 561 passed \| 1 skipped（退出码 1，1 例既有 Windows 24 核并发冷启动 30s 超时 `pythonAnalysis.integration.test.ts:341` @ 30.28s，单跑 5/5 通过且 `test:coverage` 通过，零 EPERM/零功能回归） |
| M30.08 | 证明服务测试确实命中候选版本（任务 08：切片 30.4 / 30.5 / 29.5 替代验证复验，D-05） | 已完成 | 424 模块 0 架构违规、ESLint/typecheck/build 全 0；先固定旧服务 200 / 候选 500 假通过反例（基线 `f302466` 复现 `status: "committed"`）；按用途独立细分 `candidate_build_execution`/`managed_service_execution`/`worktree_dependency_install`（原 `project_test_execution` 0 隐含授权、未授权 0 spawn）与白名单 `--pass-env`/`passEnv`（Windows 大小写归一冲突校验，值绝不入报告/Evidence）；新增 `managedProcess.ts` / `loopbackWitnessProxy.ts` / `candidateFingerprint.ts` 与 `CandidateServiceLease` + `VerificationProvenance` + `TEST_TARGET_UNVERIFIED` / `CANDIDATE_DRIFT` 闭环（含未跟踪候选文件指纹、实例身份就绪核验、回环见证代理防忽略 `BASE` 假通过、测试前后源码漂移检测与幂等回收）；CLI/MCP 真实入口打通 `application` 模式替代验证（通过时提交且 `public_api` 保持 `skipped`，未指定/未授权/未验证/失败一律阻断或回滚，MCP 保持 16 工具）；默认并发 `npm test` 114 文件 551 passed \| 1 skipped（退出码 0，152.08s）；`test:coverage` 114 文件 551 passed \| 1 skipped（退出码 0，485.75s；全局 84.62% S / 72.04% B / 93.10% F / 86.39% L，10 核心目录门槛全绿） |
| M30.07 | 验证跨进程互斥与异常恢复（任务 07：切片 30.6 / 34.5 故障注入 + B5 + R2-02，D-21 / U-02） | 已完成 | 407 模块 0 架构违规、ESLint/typecheck/build 全 0；写锁协调根与 `FASC_STATE_DIR` 分离并锚定规范 `git-common-dir`（不同 `FASC_STATE_DIR`/路径别名/关联 Worktree 互斥，异仓并行，不可用协调根 fail-closed `LOCK_COORDINATION_UNAVAILABLE`）；每把锁携带唯一 `lockToken`（无 `O_CREAT` `open("r+")` 校验心跳与释放，被接管旧进程零误覆盖/零误删，`unknown_owner` 绝不自动删除）；新增 2 份跨进程竞争与故障注入集成套件（SIGKILL 接管/延迟心跳/AbortSignal 取消/子进程超时/磁盘写失败/提交前 HEAD 漂移/提交后清理失败保真 `committed_with_cleanup_warning`）；R2-02 单所有权 `TreeSitterRuntime.dispose()`/`LanguageAdapter.dispose?()` 接入 `Application.dispose()`；B5 根治 `runProcess` 未等 `killProcessTree` 结束即 resolve、MCP stdio 未监听 `stdin` EOF 优雅关闭与 CLI 静态急加载 `adapters/mcp`；默认并发 `npm test` 111 文件 536 passed \| 1 skipped（退出码 0，154.68s，0 超时/0 EPERM）；`test:coverage` 111 文件 536 passed \| 1 skipped（退出码 0，443.25s；全局 84.87% S / 72.06% B / 93.54% F / 86.64% L，10 核心目录门槛全绿） |
| M30.06 | 把依赖、编译器和验证计划接到同一预检（任务 06：切片 30.1 / 30.2 / 30.3，D-06 / D-07） | 已完成 | 406 模块 0 架构违规、ESLint/typecheck/build 全 0；新增 3 份聚焦测试文件（+14 项正负单测/集成/CLI+MCP E2E），覆盖三项依赖能力、pnpm/monorepo/受信内 vs 越界 Windows Junction（模拟 realpath/lstat，沙箱无 OS Junction 写权限单列待验）、Go 缓存、TS5107 存量 diff 与 `tsconfig.json` 配置指针、`TOOLCHAIN_INCOMPARABLE`、独立 `local_toolchain_execution` 0-spawn 拦截与授权本地 `tsc`、统一 Tier 0 `doctor --explain-gates` + MCP `open_workspace(explainGates)` + `preflightCheck` 单源复用；`npm run test:coverage` 109 文件 525 passed \| 1 skipped（退出码 0，481.58s；全局 84.78% S / 71.89% B / 93.48% F / 86.57% L，10 核心目录门槛全绿）；默认并发 `npm test` 108/109 文件 524 passed \| 1 skipped（1 例既有 B5 Windows `pythonAnalysis.integration.test.ts:330` 30s 超时/EPERM，单跑 10/10 通过） |
| R2v4 定向返修 | R2v4 新检出 2 项 P2 问题定向返修（`R2v4-01`、`R2v4-02` + `ts-identity-1.6`） | 待复验 | 391 模块 0 架构违规、ESLint/typecheck/build 全 0；2 项全部先补 fail-to-pass 回归复现（含真实 Git Worktree CLI 写事务静默 `committed` 复现）再修根因（新增单源 `tsExportTypeOnly.ts` 统一判定别名链与有界防环 `export type *` 星号重导出可达性，接入顶层入口与命名空间成员；`describeTypeCategoryExport` 对顶层纯值符号 type-only 导出保值输出 `type-only-value` 且对无值无类型/未解析别名 fail-closed 绝不坍缩为 `"any"`；`TS_PUBLIC_API_IDENTITY_VERSION` 升至 `ts-identity-1.6` + `factContextFingerprint` 缓存失效）；全部新建/修改生产文件 ≤ 305 有效行；默认并发 `npm test` 106 文件 511 passed \| 1 skipped（退出码 0，153.57s）；`test:coverage` 106 文件 511 passed \| 1 skipped（退出码 0，402.85s；全局 84.67% S / 72.08% B / 93.25% F / 86.50% L，10 核心目录门槛全绿） |
| R2v3 定向返修 | R2v3 新检出 3 项问题定向返修（`R2v3-01` P1、`R2v3-02` P2、`R2v3-03` P2 + `ts-identity-1.5`） | 已完成（由 R2v4 定向返修收口） | 390 模块 0 架构违规、ESLint/typecheck/build 全 0；3 项全部先补 fail-to-pass 回归复现（含真实 Git Worktree CLI 写事务静默 `committed` 复现）再修根因（新增 `getConstructSignatureVisibilityPrefix` 编码构造器 `private`/`protected` 并保持显式/隐式 `public` 等价；`describePublicExport` 复用 `isExportAliasTypeOnly` 统一沿整条别名链判定 `export *` barrel 与 `import type; export` 并移除重复的 `isExportedAsTypeOnly`；`renderTypeOnlyValueFallback` 统一保留 `type-only-value` 契约以保护 `export type * as ns` 下游 `typeof` 并与 `coveredNamespaceModules` 声明一致；`TS_PUBLIC_API_IDENTITY_VERSION` 升至 `ts-identity-1.5` + `factContextFingerprint` 缓存失效）；全部修改生产文件 ≤ 267 有效行；默认并发 `npm test` 106 文件 508 passed \| 1 skipped（退出码 0，145.98s）；`test:coverage` 106 文件 508 passed \| 1 skipped（退出码 0，393.74s；全局 84.70% S / 72.08% B / 93.22% F / 86.55% L，10 核心目录门槛全绿；首跑仅出现 1 次无关 Windows `projectTestGate.test.ts` `afterEach` `fs.rmSync` EPERM，复跑全绿） |
| R2v2 定向返修 | R2v2 新检出 2 项问题定向返修（`R2v2-01` P1、`R2v2-02` P2 + `ts-identity-1.4`） | 已完成（由 R2v3 定向返修收口） | 390 模块 0 架构违规、ESLint/typecheck/build 全 0；2 项全部先补 fail-to-pass 回归复现（含真实 Git Worktree CLI 写事务静默 `committed` 复现）再修根因（新增聚焦子模块 `tsTypeModifiers.ts` 保持全文件 ≤ 296 有效行，规范编码 `private`/`protected` 与显式/隐式 `public` 等价及类/成员/构造签名 `abstract`；补齐 `export type * as ns` 的 `category: "type"`/`type-namespace` 与命名空间内 `export type { ... }` / `export { type ... }` 别名值空间剥离；`TS_PUBLIC_API_IDENTITY_VERSION` 升至 `ts-identity-1.4` + `factContextFingerprint` 缓存失效）；默认并发 `npm test` 106 文件 504 passed \| 1 skipped（退出码 0，145.90s）；`test:coverage` 106 文件 504 passed \| 1 skipped（退出码 0，381.54s；全局 84.61% S / 71.96% B / 93.22% F / 86.45% L，10 核心目录门槛全绿） |
| R2v 定向返修 | R2v 检出 6 项问题定向返修（`R2v-01`～`R2v-06` + `ts-identity-1.3`） | 已完成（由 R2v2 定向返修收口） | 389 模块 0 架构违规、ESLint/typecheck/build 全 0；6 项全部先补 fail-to-pass 回归再修根因（工作区类/泛型类/泛型接口/泛型别名结构展开、`export * as ns` 值+类型空间联合规范化与无宿主路径模块标识、`verificationSanitizer` 脱敏 `public_api` 条目、`Readonly<T>`/映射 `readonly`/`as const` 语义识别、`ts-identity-1.3` + `factContextFingerprint` 缓存失效、`package.json` `exports` subpath 键 `*` 通配符 fail-closed、MCP/CLI 作用域参数单源收敛与冗余导出清理）；默认并发 `npm test` 106 文件 501 passed \| 1 skipped（退出码 0，129.47s）；`test:coverage` 106 文件 501 passed \| 1 skipped（全局 84.60% S / 71.94% B / 93.09% F / 86.45% L，10 核心目录门槛全绿） |
| Batch B 返修 | R2-01 测试接管 + B1～B4 根因修复 + R2 未测项补齐 | 已返修（由 R2v 定向返修收口） | 387 模块 0 架构违规、ESLint/typecheck/build 全 0；B1～B3 全部先复现后修根因并补 fail-to-pass（TS 身份升至 `ts-identity-1.2` + `factContextFingerprint` 缓存失效）；补齐不可读/非法 `package.json`、Python 冻结入口删除（顺修删除最后入口误判 `inconclusive`）及三语言合成混合仓 Public API E2E；`test:coverage` 106 文件 495 passed \| 1 skipped（全局 84.69% S / 71.94% B / 93.17% F / 86.50% L）；默认并发 `npm test` 仍复现既有 B5/A-05 两例 Windows 宿主超时/EPERM（原始退出码 1 如实记录，单跑 10/10 通过） |
| M29 | 打通 API 保护范围和应用型项目预检（任务 05：切片 29.1 / 29.5 全链路 / 30.1 入口解释） | 已完成 | 386 模块 0 架构违规、105 文件 481 passed \| 1 skipped（首跑 2 例 A-05 宿主超时/EPERM，按协议 `--maxWorkers=4` 复跑全绿）、覆盖率全局 84.51% 语句 / 86.34% 行；五模式保护范围 + 冻结逻辑范围 + 必需门禁预检零写入阻断；D-01 `ts-deep-export-delete` 按 M29 决策表重述并提升（A-06 待 R2 裁决）+ 新增 `all-exports` 阻断伴生用例、D-04 `ts-missing-entry` 提升；D-14 归属修正为任务 10 |
| M28.4 | 让 API 比较认逻辑身份，保持跨语言隔离（任务 04：切片 29.2 / 29.4 / 29.5） | 已完成 | 379 模块 0 架构违规、104 文件 463 passed \| 1 skipped、覆盖率全局 86.39% 行 / 93.02% 函数；`PublicExportIdentity` 三元组 + `identityVersion` + `scopeFingerprint` + `comparisonSignature` 进入语言契约（快照 `schemaVersion` 1.0 → 2.0）；比较器在建索引前 fail-closed 拒绝重复身份 / 不确定签名 / schema·身份版本·作用域·工具链不可比；TS 比较值改由 `ts.Type` 图推导（零文本切分排序、预算耗尽返回显式不确定原因）；D-02 `ts-union-reorder` 提升为 `promoted` |
| M28.3 | 先统一 Go 的有效构建文件集合（任务 03：切片 29.3 / 32.6） | 已完成 | 373 模块 0 架构违规、101 文件 446 passed \| 1 skipped、覆盖率全局 86.26% 行 / 92.95% 函数；Go 语言包新增 `runtime/buildConstraints.ts` / `buildConditions.ts` / `buildTagExpression.ts` 作为「文件是否参与构建」唯一真相源，包索引 / 依赖图 / 符号 / 引用 / Public API 快照 / 缓存键全部复用同一份选择结果；缓存键纳入规范化构建条件 + 选择规则版本；未决参与保守阻断写事务；D-03 `go-same-package-move` 与 D-13 `go-build-tag` 提升为 `promoted` |
| M28.2 | 让 CLI 和 MCP 共用可发现的 Patch 契约（任务 02：切片 28.3 / 28.4 / 31.1 / 31.2） | 已完成 | 370 模块 0 架构违规、98 文件 427 passed \| 1 skipped；新增 `src/adapters/contracts/`（唯一入口契约真相源）+ `src/workflows/patch-fingerprint/`（只读指纹用例）；`fasc schema patch [--example]` / `fasc patch fingerprint` 与 MCP `describe_patch_contract` / `get_patch_fingerprint`（14 → 16 工具，真实 `tools/list` 枚举确认）；7 个命中具体规则名的非法依赖夹具；D-08 `patch-invalid` 与 D-04 `ts-missing-entry-cli-phantom-option` 提升为常规回归 |
| M28.1 | 冻结可复现基线与架构边界（任务 01：切片 28.1 / 28.2 / 28.4） | 任务 01 已完成；**A-01 返修已完成**（新增 8 组 `.js` 说明符 / 全局脚本 polyfill 夹具 + 8 条清单用例 + 8 份基线实测，定位 D-14 副作用导入 0 边的真实复现条件为「目标为全局脚本」，归属任务 10；详见下文「A-01 返修记录」） | 360 模块 0 架构违规（新增 4 条 `src/adapters/contracts/` 预冻结守卫，零违规）、96 文件 397 passed \| 1 skipped（+3 文件 +34 测试）、V8 覆盖率全局 86.08% 行 / 92.80% 函数；交付 19 个最小合成回归夹具用例 + 基线实测、8 项语言端口契约测试、旧模式 JSON 零漂移测试、冷/热测量脚本与初始基线、`ADR-0004` 语义冻结；零生产 `src/` 行为变更 |
| R1 返修 | 独立审查 R1 登记的 6 条问题（R1-01 P1 + R1-02～R1-06 P2） | 已完成 | R1-01 选路线 (b) 并把可达入参违规映射为共享 `PatchInputIssue`（advertised Schema 未削弱）；R1-02 补 `describe_patch_contract` 异常兜底 + 抛错回归；R1-03 补 4 处编译期穷尽守卫 + `ARCHITECTURE.md` 必改清单；R1-04 U-02 如实登记 `NOT RUN`；R1-05 登记 `parsePatchOperations` 偏离；R1-06 移除无消费者导出 |

---

## M34.19 任务 19：独立基准裁决与发布准备度验收（切片 34.5 及全阶段复验，D-01～D-21 / U-01～U-05）

> 基准提交 `1c2a1689308dddeba2ebdc7bca869a1f500161a8`（M27 / v2.2）→ 候选提交 `5b8ff04ee7e5d56ccea9c9f53802c9334e6e853e`（M34.18，+87 commits）。本任务严格遵守**零修改 `src/`、`tests/`、`fixtures/` 与冻结基线 `tests/regression/baseline/*.json`**，仅新增独立裁决报告 [docs/release-readiness-report.md](./docs/release-readiness-report.md) 并更新 `PROGRESS.md`，未触碰 7 份未跟踪文档，未执行 `npm publish`、打 Git Tag 或 `git push`。

### 独立核账与裁决摘要

1. **回归基线与零篡改核证**：
   - `tests/regression/manifest.json` 从 `2d68d98`（9 `defect` + 10 `control`）→ `363a692`（13 `defect` + 14 `control`）→ `5b8ff04`（**15 `promoted` + 15 `control` = 30 例，0 `defect` 残留**），全部原缺陷均已提升为正确行为必跑回归，`regressionBaseline.test.ts` 实跑 `33/33` 全绿。
   - `tests/regression/baseline/*.json` 共 29 份文件经 `git log --stat` 核实自创建以来 **0 修改 / 0 删除 / 0 篡改**。
2. **D-01～D-21 证据账本**：`已证实` **15 项**（D-01～D-05、D-07、D-08、D-10～D-14、D-17、D-19、D-21）；`部分证实` **6 项**（D-06 缺真实 OS Junction 写权限与外部 monorepo 实测、D-09 Go/Python 原生变换为保守 `partial` 且不含 `extractFunction`、D-15 缺外部零前置遗留仓实测、D-16 缺本机真实 ESLint 外部工程实跑、D-18 缺 U-01 同预算纯 Agent Token/合格率对照、D-20 缺 Git Tag/真实发包且 `README.md` 与 `docs/security-and-limitations.md` 有 4 处局部滞后）；`失败` **0 项**。
3. **U-01～U-05 独立裁决**：
   - **U-01（同预算纯 Agent 对照）**：`NOT RUN`（`NO_EVIDENCE`，缺独立外部评测仓隐藏测试与外部 LLM API 预算）；
   - **U-02（拦截精度与故障注入恢复）**：`部分证实`（本仓 17 份聚焦套件 `124/124` 全过，含故障恢复 `16/16 = 100%`、已知受保护 API 漏放 `0`、旧服务假通过 `0`；外部大规模盲测与 Linux 故障注入待扩充）；
   - **U-03（冷/热缓存与内存）**：`部分证实`（`node scripts/measure-cold-hot.mjs --pairs 20` 实测 `fixtures/polyglot-ecommerce-sample` Cold P50 `2697ms` / P95 `2804ms` 较 `1c2a168` `-1.5%`，Hot P50 `2296ms` / P95 `2354ms` `+9.95%` 处于 +10% 临界观察位，20/20 命中且输出逐字节一致；进程内自分析隔离 `fasc src/` 501 文件/94,863 LOC 热缓存加速 `17.54×`（`8316ms → 474ms`）且失效重算 `8309ms`，峰值 RSS **`1583.1 MB`**；外部 10k/50k/100k 多语言大仓与 Linux 为 `NOT RUN`）；
   - **U-04（外部开源仓泛化）**：`NOT RUN`（`NO_EVIDENCE`，已列出推荐冻结的 18 个多语言外部开源仓清单与评测步骤）；
   - **U-05（MCP stdio 全链路）**：`部分证实`（协议 E2E `mcpStdioProtocol.e2e.test.ts` `3/3` 通过，16/16 工具枚举、0 stdout 污染、0 未授权执行、100% 核心裁决一致、并发/取消/重启/失效全通；真实无源码多轮 LLM Agent 首次合法 Patch 构造率 ≥95% 为 `NOT RUN`）。
4. **双轨最终建议**（详见 [docs/release-readiness-report.md](./docs/release-readiness-report.md) 第 6 节）：
   - **(a) 本仓工程质量能否合并**：**可合并（GO）**，交接独立最终验收 **F**；
   - **(b) 当前可诚实宣称的能力范围**：按第 6.2 节白名单/红线严格界定（TS 全控制平面、Py/Go 控制平面与保守 `partial` 原生变换、JS 仅 `readonly_graph`、非 OS 安全沙箱、无行为零变化数学证明、无优于纯 Agent 实证声明）；
   - **(c) 是否具备对外正式发布（npm / HN / 生产推荐）证据**：**不建议立即正式发布（NO-GO）**，须先关闭报告第 6.3 节列出的 5 项外部阻断前置动作。

### 门禁验证记录（候选提交 `5b8ff04`）

| 命令 | 退出码 | 说明 |
|---|---:|---|
| `npm run lint:arch` | `0` | `520 modules, 3504 dependencies cruised, 0 violations`；`src/**/public.ts` 无 `export *` |
| `npm run lint` | `0` | `eslint .` 0 errors, 0 warnings |
| `npm run typecheck` | `0` | `tsc --noEmit` 0 errors |
| `npm run build` | `0` | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` |
| `npm test`（首跑，默认并发） | `1` | `139/140` 文件，`702 passed \| 1 failed \| 1 skipped`（`206.03s`，0 断言失败；唯一失败为 24 核并发下 `tests/cli/cli.e2e.test.ts:106` `TestTimeoutError` `17.77s > 15s`） |
| 10 核心套件定向复跑 | `0` | `10/10` 文件、`78/78` 测试全绿（`105.70s`，含 `cli.e2e.test.ts` 5/5、`regressionBaseline.test.ts` 33/33、`mcpStdioProtocol.e2e.test.ts` 3/3） |
| `npm test`（次跑，默认并发） | `0` | `140/140` 文件，`703 passed \| 1 skipped`（`197.28s`，0 失败 / 0 超时 / 0 EPERM） |
| `npm pack --dry-run --json` | `0` | `fasc@0.1.0`，2018 文件（1,433,481 B），含 2 个 WASM + 4 份 ADR + Skill，0 泄漏 |
| `npm run test:coverage` | `NOT RUN` | 任务 19 零修改 `src/`/`tests/`；同一代码快照 `5b8ff04` 已于任务 18 全量通过（全局 `86.49% L`，10 核心目录门槛全绿） |

### 回退方法

- 本任务仅新增 `docs/release-readiness-report.md` 与更新 `PROGRESS.md`；如裁决需修订，直接 `git revert` 本次文档提交即可，零代码与测试影响。

---

## M34.18 任务 18：统一产品版本、安装包和客户端接入（切片 34.3 / 34.4 / 34.5 协议，D-20 / U-05）

> 基准提交 `658c1df`（M34.17）。全程仅在系统临时目录夹具中验证客户端配置与编译产物启动，严禁且未修改任何用户真实 Claude/Cursor/Codex 配置，未执行 `npm publish`、打 Git tag 或 `git push`；真实 LLM Agent 多轮使用实验（U-05 首次合法 Patch 构造率 ≥95%）留交任务 19。

### 交付与历史遗留复核摘要

1. **统一产品版本源与打包预检（34.3 / D-20）**：
   - 新增 `src/composition/productVersion.ts` 经 `import.meta.url` 读取并校验 `package.json#version`（脱离 `process.cwd()`，损坏/缺失 fail-closed 抛错），由 `createApplication()` 注入 `Application.productVersion` 至 CLI `runCli.ts` 与 MCP `server.ts`（`serverInfo.version`），移除全仓硬编码 `"0.1.0"`；分析器（`2.2.0`）、快照缓存（`1.0`）、Evidence（`1.0`）与 SARIF（`2.1.0`）各自保持独立协议版本。
   - 核查并补齐 `package.json` `files`（含 `dist`、`dist/platform/treesitter/wasm/tree-sitter-{python,go}.wasm`、`README.md`、`LICENSE`、`SECURITY.md`、3 份运行文档、4 份已冻结 ADR 与 `.agents/skills/monolith-refactor/SKILL.md`）。`npm pack --dry-run --json` 实测：`fasc@0.1.0`，2018 文件，压缩包 1,433,481 B / 解压 7,327,213 B，含 2 个 WASM 文件，0 测试/夹具/规划 Markdown 泄漏。`tests/composition/productVersionAndPack.test.ts`（4/4）在外部临时 `cwd` 验证 `dist/composition/{cliEntry,mcpEntry}.js` 正常启动且版本号与 `package.json` 一致。
2. **Codex TOML 客户端适配 + Claude/Cursor 回归（34.4 / D-20）**：
   - 核实 Codex CLI 官方配置为 `~/.codex/config.toml`（或 `$CODEX_HOME/config.toml`）的 `[mcp_servers.<name>]` TOML 表格式。扩展 `workflows/setup/types.ts`（`VERIFIED_SETUP_CLIENTS = ["claude", "cursor", "codex"]`、`ClientId`、`INVALID_TOML`）与 `ClientConfigStorePort.planTomlConfigMerge`；在 `src/platform/config/` 新增 `tomlSectionScanner.ts` 与 `tomlConfigMerge.ts`（`smol-toml` 严格解析与往返语义校验、行级保真注释/无关节/其他服务器/CRLF）并在 `fileClientConfigStore.ts` 增加原子写失败自动从备份恢复逻辑。`setupClient.ts` 将 `codex` 路由至 TOML 端口，绝不经过 `jsonMerge.ts`。
   - `tests/platform/config/{tomlConfigMerge,fileClientConfigStore}.test.ts`、`tests/workflows/setup/setupClient.unit.test.ts` 与 `tests/cli/setup.e2e.test.ts` 全量覆盖 Codex 预览、首次写入、幂等跳过、自定义字段/注释保留、冲突拒绝与 `--overwrite-existing`、畸形 TOML 与不安全 inline 表拒绝、写失败从备份恢复，以及 Claude/Cursor JSON/JSONC 回归。
3. **真实 stdio MCP 全链路协议 E2E（34.5 / U-05 协议部分）**：
   - 新增 `tests/e2e/mcpStdioProtocol.e2e.test.ts`（3/3）以官方 `StdioClientTransport` 连接编译后 `dist/composition/mcpEntry.js`，从真实 `tools/list` 动态枚举并跑遍全部 16 工具，覆盖：握手版本核对、参数校验错误（SDK `-32602` 与内部 `INVALID_ARGUMENTS`）、全量只读工具、风险删除审批拒绝（`HUMAN_APPROVAL_REQUIRED`）、dry-run、未授权写被拦截且测试标记文件证明未授权执行为 0、授权真实提交、破坏性 Public API 改动回滚、并发写互斥（`WORKSPACE_BUSY`）、`AbortController` 取消与续用、进程重启后 Evidence 持久化、写/回滚后读缓存失效、CLI/MCP 裁决一致，以及裸 `child_process.spawn` 逐行审计证明高噪测试下 `stdout` 100% 仅含合法 JSON-RPC 2.0 帧（3 请求精确对应 3 帧、0 污染）。
4. **历史遗留复核（`R1v-03` / `R1v2-01` / `R1v2-02`）**：
   - `R1v-03`：**检出差异并修齐** — `get_patch_fingerprint` 原用 `formatValidationError` 输出点分路径且无 `issues` 数组，现已在 `src/adapters/mcp/tools/patchContractTools.ts` 对齐 `apply_verified_patch` 输出含 `issues[{pointer,code,message}]` 的 `INVALID_ARGUMENTS`，明确区分 SDK `-32602`、内部结构化参数错误与业务错误 `INVALID_FILE_PATH`，并由 `tests/adapters/entryPatchContract.e2e.test.ts` 与 `tests/e2e/mcpStdioProtocol.e2e.test.ts` 双重锁死。
   - `R1v2-01`：**检出文档误述并订正** — 核实 `PATCH_OPERATION_KINDS` 未被 `patchOperationSchema` 运行期消费，已修正 `ARCHITECTURE.md` §3.1 第 2 项，移除“漏改时运行期 `UNKNOWN_OPERATION_KIND`”的错误尾部描述并如实说明其由单测完备性断言与常量消费者覆盖。
   - `R1v2-02`：**核实已无问题** — 脚本扫描 `PROGRESS.md` 全文全部 `##` 章节，每章最多出现 1 次 `### 回退方法`（0 处重复）。

### 门禁验证记录

| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run lint:arch` | PASSED（退出码 0） | `depcruise`: 520 modules, 3504 dependencies, 0 violations；`src/**/public.ts` 无 `export *` |
| `npm run lint` | PASSED（退出码 0） | `eslint .` 0 errors, 0 warnings（所有生产文件 ≤ 350 有效行、函数 ≤ 70、复杂度 ≤ 15） |
| `npm run typecheck` | PASSED（退出码 0） | `tsc --noEmit` 0 errors |
| `npm run build` | PASSED（退出码 0） | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` |
| `npm pack --dry-run --json` | PASSED（退出码 0） | `fasc@0.1.0`，2018 文件（1,433,481 B），含 2 个 WASM + 4 份 ADR + Skill，0 泄漏 |
| `npm test`（默认并发） | PASSED（退出码 0） | 140/140 文件，703 passed \| 1 skipped（166.78s，0 超时/0 EPERM；首跑因 Windows 24 核并发峰值出现 7 项既有重负载 E2E `TestTimeoutError` 且 0 断言失败，复跑全绿） |
| `npm run test:coverage` | PASSED（退出码 0） | 140/140 文件，703 passed \| 1 skipped（782.50s；全局 84.25% S / 72.43% B / 92.83% F / 86.49% L，10 核心目录门槛全绿，`platform/config` 86.53% L、`workflows/setup` 95.23% L） |

---

## M33.14 任务 14：结构拆分与组合微重构三切片收口（14A / 14B / 14C，切片 33.3 / 33.6，D-09 / D-18）

> 基准提交 `aa399b1`（14A 提交 `c3949d7` + `4f5e27e`；14B 提交 `7c3d846`；14C 及综合验收收口于本里程碑）。7 个业务模块保持零直接耦合，MCP 保持 16 工具不变，未修改 `vitest.config.ts` / 覆盖率阈值 / 7 份未跟踪 Markdown 文档。

### 三项切片交付摘要

1. **切片 14A（受限 `extract_function`）**：
   - `src/languages/contracts/extractTransformTypes.ts` 冻结 `PlanExtractFunctionInput` / `ExtractFunctionTransformPlan` / `ExtractFunctionTransformReceipt` 与可选窄端口 `NativeTransformProviderPort.planExtractFunction?`（不向 Python/Go 塞空实现），新增错误码 `UNSAFE_CONTROL_FLOW` / `INVALID_EXTRACT_RANGE` / `EXTRACT_TYPE_INFERENCE_FAILED`。
   - TS 侧交付 `extract{RangeResolver,CommentBoundary,ControlFlowGuards,ScopeUsage,TypeInference,SafetyAnalyzer,Planner}.ts`，仅允许单入口连续语句、TS 类型检查器推导显式输入（拒绝 `any` 与外层泛型参数）与 0/1 个可表达输出，保留 UTF-8 BOM/CRLF/引号/分号/缩进/注释，接线至 `execute-safe-step`、`compositeChangeset` 与 CLI `fasc refactor extract --verify-complexity-drop`。
2. **切片 14B（`split_module` 与组合变更入口契约）**：
   - `src/adapters/contracts/compositeChangesetArgs.ts` 作为唯一组合变更与 `StructuralGoal` 入口契约真相源，打通 CLI `fasc refactor composite --plan-file` 与 MCP `apply_safe_refactor_step(operation: "compositeChangeset")`（保持 16 工具）；强化 `structuralGraphGoalEvaluator.ts` 图目标行为行数滞留防线（<25% 拦截）。
   - `tests/workflows/execute-safe-step/splitModule.e2e.test.ts` 验证只读切片聚类/破环提示 → 单 Worktree `split_module` 破环（`cycle_count: 1 -> 0`）、CLI/MCP 真实入口与环引入/共享私有依赖/可变状态/纯搬迁/第 N 步失败完整回滚。
3. **切片 14C（保守式 `decouple_class` 无状态职责提取与任务 14 复杂上帝类综合验收）**：
   - 新增 `src/languages/typescript/transforms/extractClassGuards.ts`（142 有效行）并接入 `extractRangeResolver.ts` 与 `extractControlFlowGuards.ts`，严守无状态边界：装饰类/装饰方法/装饰参数拒为 `UNSUPPORTED_DECORATOR`，方法重载拒为 `UNSUPPORTED_FUNCTION_OVERLOAD`，动态 `this[key]` / `Reflect.*` / `new Proxy(...)` / `new Function(...)` / 动态 `import()` / `Object.defineProperty` / `Object.setPrototypeOf` 拒为 `UNSAFE_DYNAMIC_USAGE`，`this.<field>` 与 `super` 维持 `UNSAFE_CONTROL_FLOW`。
   - 扩充 `tests/languages/typescript/extractFunction.unit.test.ts`（新增 8 项类装饰器/重载/动态反射零写入负例）并新增 `tests/workflows/execute-safe-step/decoupleClass.e2e.test.ts`（5/5）：固定复杂业务上帝类夹具 `OrderBillingEngine`（高圈复杂度多分支无状态计价 + 有状态 `this.ledger`/`this.currency` + 公共入口 `src/index.ts` + 外部调用方 `CheckoutService` + 独立行为测试），完整实测独立 `lock_behavior` 事务 → 独立 `decouple_class` 组合事务（拆出无状态计价到 `src/billing/pricingPolicy.ts`、目标类与拆出函数最大圈复杂度真实严格下降、外部调用方与 Public API 零破坏、无新环、样式与注释保真、真实 CLI 与 MCP 16 工具双入口通过），以及混批 `lock_behavior`（`CHANGESET_CONFLICT`）、有状态/`super`/装饰器/动态 `this[key]` 拒绝、纯搬迁类降复杂度反例（`STRUCTURAL_GOAL_UNMET`）、破坏公开签名/可见性（`PublicApiGate` `BREAKING_PUBLIC_API_CHANGE`）与 `AbortSignal` 取消的 100% 干净恢复。
   - 按 R3-04 惯例拆分既有 `tests/e2e/triLanguagePublicApi.e2e.test.ts:239` 三语言串行超时用例为按语言独立 `it(...)`（100% 保留全部发现与验证断言，零改 `vitest.config.ts`）。
   - 同步更新 `docs/supported-transformations.md`（补充 `extract_function` / `split_module` / `decouple_class` 真实使用示例与 fail-closed 不支持边界）与 `ARCHITECTURE.md` §3.13。

### 全量六项门禁实测结果（最终候选，先 build 后 test）

1. `npm run lint:arch`：通过（退出码 0；`473 modules, 3058 dependencies cruised, 0 violations`）
2. `npm run lint`：通过（退出码 0；0 errors / 0 warnings，全仓生产文件 ≤ 350 有效行、函数 ≤ 70、复杂度 ≤ 15）
3. `npm run typecheck`：通过（退出码 0）
4. `npm run build`：通过（退出码 0）
5. `npm test`（默认并发，未降门槛）：通过（退出码 0；`127 passed (127)`，`634 passed | 1 skipped (635)`，耗时 `165.35s`，0 超时 / 0 EPERM）
6. `npm run test:coverage`：通过（退出码 0；`127 passed (127)`，`634 passed | 1 skipped (635)`，耗时 `450.24s`；全局 V8 覆盖率 `84.84% Stmts / 72.88% Branch / 92.9% Funcs / 86.8% Lines`，10 个核心目录阈值全绿，其中 `languages/typescript/transforms` `85.85% S / 77.71% B / 96.06% F / 87.2% L`、`workflows/execute-safe-step` `88.15% S / 79.81% B / 94.31% F / 90.07% L`）

---

## M33.13 任务 13：交付可回滚的组合变更和结构目标验证（33.5 / 33.6，D-18 / U-02）

> 基准提交 `9300877`。围绕 D-18（单步多次开 Worktree/跑门禁开销与结构重构防作弊验证）与 U-02（第 N 步失败、终验失败、步间取消、跨项目与状态漂移下的原子回滚与零孤儿 Worktree），交付组合变更计划/单 Worktree 原子执行与基线驱动 `StructuralGoal` 验证闭环。7 个业务模块保持零直接耦合，未修改 `vitest.config.ts` / 覆盖率阈值 / 7 份未跟踪 Markdown 文档。

### 两个切片交付摘要

1. **切片 33.5（可回滚单项目单意图组合变更 `compositeChangeset`）**：
   - 新增 `src/workflows/execute-safe-step/{compositeChangeTypes,compositeChangeMerge,compositeChangePlan,compositeSubStepRunner,compositeChangeExecutor}.ts` 并接线至 `changeAdapter.ts`、`projectBoundaryGuard.ts`、`executeSafeRefactorStep.ts`、`ports.ts`、`index.ts`、`composition/createWorkflowPorts.ts`（经 `readFileFingerprint` 窄端口注入，保持 `workflows-layer-isolation` 零违规）与 `adapters/cli/refactorFormatter.ts`。
   - 只读计划阶段冻结全部原始文件 SHA-256 指纹、步骤 DAG 拓扑顺序（拒绝自环与循环依赖）、每步读写/删除集与累计预算上限（`maxTotalFiles` / `maxTotalChangedLines`）；同文件无重叠且基线指纹一致的 `edit_hunks` 合法合并为唯一最终操作，冲突并发写、指纹冲突与任何形式混批 `lock_behavior` / 测试文件编辑（`mode: "lock_behavior"` / `intent: "add_characterization_tests"` / `allowTestFileEdits: true` / `isTestFilePath`）一律拒绝并返回 `CHANGESET_CONFLICT`。
   - 执行阶段先核对冻结基线指纹，再在**单一受锁 Git Worktree** 内逐步执行并复核每步前置/中间指纹与语法校验、步间与末步后响应 `AbortSignal` 取消（`REQUEST_CANCELLED`）、末尾统一执行全量必需验证门禁并产生**单次原子提交**；第 N 步失败、终验失败、步间取消、跨项目（`CROSS_PROJECT_PATCH_BLOCKED`）或状态漂移（`REVISION_MISMATCH` / `STALE_PLAN_FINGERPRINT`）均完整回滚且主分支/用户文件零变动、零半提交、零孤儿 Worktree。
   - **当前触达面**：通过公开 `Application.executeSafeRefactorStep` 及 `workflows/execute-safe-step`（`planCompositeChangeset` / `executeSafeRefactorStep`）直接触达，CLI `refactorFormatter.ts` 支持组合计划文本格式化；既有 CLI 子命令参数与 MCP 16 工具 Wire Schema 保持不变。
2. **切片 33.6（基线驱动防作弊 `StructuralGoal` 验证）**：
   - 新增 `src/modules/verification/domain/{structuralGoalEvaluator,structuralGraphGoalEvaluator}.ts` 与 `src/workflows/execute-safe-step/symbolMetricsCapture.ts`，并在 `modules/analysis`（`ArchitectureFitnessSnapshot.dependencyEdges`）、`modules/verification`（`architectureFitnessTypes.ts` / `architectureFitnessDiff.ts` / `architectureFitnessGate.ts` / `verificationTypes.ts` / `public.ts`）、`workflows/execute-safe-step`（`baselineCapture.ts` / `preflightCheck.ts` / `verificationProviderFactory.ts`）与 `workflows/evidence/verificationSanitizer.ts` 完成全链路接线与脱敏。
   - 支持 `intent: "extract_function" | "split_module" | "decouple_class"` 与 `metric: "max_complexity" | "cycle_count" | "cross_boundary_edges"`；`baseline` 严格由真实基线快照计算并审计忽略调用方自报 `reportedBaseline`；纯搬文件未降复杂度、把分支转嫁给已存在的辅助符号、删除目标或受影响生产文件有效行数骤降（<25%）、改统计范围导致未触碰基线文件从候选快照消失、或基线/候选快照不可比一律返回 `STRUCTURAL_GOAL_UNMET` 并明确报告原因。
3. **测试与对照实测**：
   - 新增 `tests/workflows/execute-safe-step/compositeChangesetAndStructuralGoal.e2e.test.ts`（11/11 全绿），覆盖全部 33.5/33.6 正负向不变量、步间 `AbortSignal` 真实 Worktree 中断回滚、同文件 `edit_hunks` 合并端到端原子提交、零孤儿 Worktree 断言，以及同一重构任务的「单步串行 vs 组合执行」实测对照（Worktree 事务次数 `2 vs 1`、非跳过门禁执行次数 `2x vs 1x` 且执行门禁集合逐项一致、实测耗时 > 0、最终整仓内容逐字节一致；外部 LLM Token 因离线确定性执行明确标明 `NOT MEASURED`）。
   - 同步按 R3-04 惯例将既有 `tests/languages/typescript/tsTransformFidelityAndClosure.test.ts:513` 双事务超时用例拆分为两项独立单事务用例并补齐 `try/finally await app.dispose()`（100% 保留原断言、零改动 `vitest.config.ts` 与阈值）。

### 门禁验证记录（最终候选实测）

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm run lint:arch` | 0 | `✔ no dependency violations found (460 modules, 2942 dependencies cruised)` |
| `npm run lint` | 0 | 0 problems（全部新建与修改生产文件 ≤ 311 有效行、函数 ≤ 70、复杂度 ≤ 15） |
| `npm run typecheck` | 0 | `tsc --noEmit` 无输出 |
| `npm run build` | 0 | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 无输出（先于测试执行） |
| `npm test`（默认并发，未改动配置） | 1 | `Test Files 7 failed \| 116 passed (123)` / `Tests 9 failed \| 604 passed \| 1 skipped (614)`，301.26s；**0 断言失败**，任务 13 新增 11/11 与任务 12 9/9 全绿，9 项失败均为 Windows 宿主高负载 `TestTimeoutError`（`cli.e2e`×2、`externalChecks.e2e`×2、`architectureFitness.e2e`×1、`polyglotWorkspace.e2e`×1、`triLanguagePublicApi.e2e`×1、`crossProcessLockCoordination`×1、`controlPlaneMonolith.e2e`×1；1 skipped 为既有 M27 场景 4 缺外部 linter 诚实跳过） |
| `npm run test:coverage` | 0 | `Test Files 123 passed (123)` / `Tests 613 passed \| 1 skipped (614)`，803.55s；全局 Statements 84.73% (18697/22065) / Branches 72.48% (13207/18221) / Functions 92.98% (3316/3566) / Lines 86.67% (17783/20518)，10 核心目录门槛全绿（`modules/verification` 98.70% 行 / 100% 函数、`workflows/execute-safe-step` 90.03% 行 / 94.20% 函数、`symbolMetricsCapture.ts` 100% 行、`compositeChangePlan.ts` 98.05% 行、`compositeChangeMerge.ts` 97.36% 行、`compositeChangeExecutor.ts` 93.75% 行） |

### 风险边界与回退方法

- **诚实边界**：`StructuralGoal` 仅基于真实基线/候选静态快照验证结构指标未作弊改善，不声称启发式指标能数学证明运行时行为 100% 等价；外部 LLM Token 对比数据因离线测试无模型调用未采集，已单列 `NOT MEASURED`；CLI/MCP 对外子命令与 16 工具 Wire Schema 暂未扩展 `compositeChangeset` 参数，当前经公开 `Application.executeSafeRefactorStep` 触达。
- **回退方法**：按提交逆序 `git revert` 任务 13 的三笔本地提交即可无损退回既有单步事务路径；未触碰 7 份未跟踪 Markdown 文档。

---

## R3v2 定向返修（`R3v-01` / `R3-04` P1 + `R3v2-01` P2 · Windows 进程树 Win32 原生自底向上强杀根治）

> 起始提交 `6589533`。严格限定仅修改 `src/platform/process/` 进程树强杀实现、`tests/platform/process/killProcessTree.test.ts` 与 `PROGRESS.md`；未修改 `vitest.config.ts` / `testTimeout` / 覆盖率阈值 / `npm test` 并发脚本 / 其他旧测试断言 / 7 份未跟踪 Markdown 文档。

### 修复摘要

1. **`R3v-01` / `R3-04`（P1）+ `R3v2-01`（P2）（提交 `b24724e`）**：
   - **根因**：
     1. 原 `pwsh` 脚本调用 `.NET Process.Kill($true)` 采用自顶向下强杀：在 3 层真实进程树（`node → cmd.exe → node leaf`）下，父/中间层先退出导致 `.NET` 遍历断链、漏杀第 3 层叶子进程并返回 `exitCode: 0`，且 `$p.WaitForExit(2000)` 仅等待根进程、不等待后代进程内核释放 `cwd` 目录句柄。
     2. 原 `powershell.exe` 兜底脚本使用 `Get-CimInstance Win32_Process`，在 Windows 受限沙箱令牌下直接报 `无法从客户端中访问 CIM 资源`，并被 `catch {}` 静默吞错退化为仅杀父进程。
   - **修复**：
     - 新增 `src/platform/process/windowsKillTreeScript.ts`（173 有效行），导出 `buildWindowsKillTreeCommand(rootPid, callerPid?)`，供 `pwsh` 与 `powershell.exe` 共用同一套**零 WMI/CIM、零 Roslyn `Add-Type`、零磁盘临时文件**的 CLR `System.Reflection.Emit` Win32 `kernel32.dll` P/Invoke 进程树终止实现（单 `pwsh` 私有内存 ~33 MB，较 Roslyn `Add-Type` 降 ~10 倍）：
       - 调用 `CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)` + `Process32FirstW`/`Process32NextW` 一次性拍摄全量 `(PID, PPID)` 进程快照；
       - 从 `rootPid` 经 BFS 收集整棵后代树（记录深度），打开进程句柄（`PROCESS_TERMINATE | SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION`）并用 `GetProcessTimes` 校验子进程 `creationTime >= parentCreationTime` 防 PID 复用误杀（若 `rootPid` 已先退出，以调用方 `callerPid` 的创建时间作为安全下界，仍可捕获孤儿后代且绝不误杀无关进程或自身/调用方）；
       - 先打开并持有全部后代（含根）句柄（锁住 PID 防止内核复用），按**深度降序（叶子 → 中间层 → 根，自底向上）**依次 `TerminateProcess(h, 1)`；
       - 最多执行 3 轮快照循环（保留全部已开句柄与已知祖先创建时间）直至本轮无新存活后代，捕获终止间隙新 fork 的子进程；
       - 对全部已打开句柄调用 `WaitForSingleObject` 等待内核彻底退出并释放 `cwd` 目录句柄，最后在 `finally` 中 `CloseHandle` 与 `FreeHGlobal` 释放全部资源；
     - `src/platform/process/killProcessTree.ts`（226 有效行）移除 `.NET Process.Kill($true)` 与 `Get-CimInstance` + `catch {}`，保持 `taskkill`（3s）→ `pwsh`（15s）→ 仅 `ENOENT` 兜底 `powershell.exe`（15s）→ `child.kill("SIGKILL")` 分层策略与既有公共签名 100% 向后兼容。
   - **Fail-to-pass 回归与压力实测**：
     - 修前在基线 `6589533` 上实测 `tests/platform/process/killProcessTree.test.ts` 新增 2 项回归即刻复现失败：12 路并发 3 层树（`node → cmd.exe → node leaf`）立即逃逸 **4/12（33.3%）** 叶子进程（PIDs `[59604, 28776, 44172, 5276]`）；`powershell.exe` 兜底脚本检出残留 `Get-CimInstance`（且受限令牌直调 `Get-CimInstance` 实测退出码 1 报 `无法从客户端中访问 CIM 资源`）。
     - 修后升级 `killProcessTree.test.ts` 原 2 条脚本实现字符串断言（从已移除的 `GetProcessById`/`Kill($true)` 升级为校验 Win32 Toolhelp32 `CreateToolhelp32Snapshot`/`GetProcessTimes`/`TerminateProcess`/`WaitForSingleObject` 且不含 `.Kill($true)`/`Get-CimInstance`），全部既有行为断言 100% 保留；单测 8/8 通过（12/12 并发 3 层树立即与延时均 0 逃逸、立即 `fs.rmSync` 0 `EPERM`，受限令牌下实调 `powershell.exe` 兜底同样 0 逃逸 / 0 `EPERM`）；额外 48 树独立压测（`pwsh` 3×12 路 + `powershell.exe` 1×12 路）48/48 全部 0 逃逸 / 0 `EPERM`（每批 1.73s–2.04s）。

### 门禁验证记录（最终候选实测）

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm run lint:arch` | 0 | `✔ no dependency violations found (436 modules, 2749 dependencies cruised)` |
| `npm run lint` | 0 | 0 problems（`windowsKillTreeScript.ts` 173 有效行、`killProcessTree.ts` 226 有效行，复杂度与函数行数全部达标） |
| `npm run typecheck` | 0 | `tsc --noEmit` 无输出 |
| `npm run build` | 0 | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 无输出（先于测试执行） |
| `npm test`（原样默认并发 Run 1） | 0 | `Test Files 118 passed (118)` / `Tests 580 passed \| 1 skipped (581)`，161.52s（0 超时 / 0 EPERM） |
| `npm test`（原样默认并发 Run 2） | 0 | `Test Files 118 passed (118)` / `Tests 580 passed \| 1 skipped (581)`，149.79s（0 超时 / 0 EPERM） |
| `npm run test:coverage` | 0 | `Test Files 118 passed (118)` / `Tests 580 passed \| 1 skipped (581)`，711.39s；全局 Statements 84.89% (16860/19860) / Branches 72.50% (11808/16285) / Functions 93.37% (3017/3231) / Lines 86.58% (16134/18633)，10 核心目录门槛全绿 |

---

## R3v 定向返修（`R3v-01` / `R3-04` · B5 Windows 进程树强杀退化根因修复）

> 起始提交 `2bc3da5`。严格限定仅修 `R3v-01` 唯一生产根因与配套 fail-to-pass 回归测试；未修改 `vitest.config.ts` / `testTimeout` / 覆盖率阈值 / `npm test` 并发脚本 / 旧断言 / 7 份未跟踪 Markdown 文档。

### 修复摘要

1. **`R3v-01` / `R3-04`（提交 `523837e`）**：
   - **根因**：`src/platform/process/killProcessTree.ts` 原对 `taskkill` 与 `pwsh` fallback 共用 `KILLER_HELPER_TIMEOUT_MS = 3_000`。在 Windows 受限沙箱令牌下 `taskkill.exe /PID <pid> /T /F` 必以 `status: 1` 失败，全量走 `pwsh` `.NET Process.Kill($true)` fallback；24 核全并发测试时 `pwsh` 冷启动偶发 >3s 被强杀，退化为仅杀父进程 `child.kill("SIGKILL")`，孙进程逃逸并锁死 Worktree 目录句柄，引发回滚失败与 `EPERM`。
   - **修复**：分离 `TASKKILL_TIMEOUT_MS = 3_000` 与 `PWSH_KILLER_TIMEOUT_MS = 15_000` / `POWERSHELL_KILLER_TIMEOUT_MS = 15_000`；在 `runWindowsKillHelper` 采集有界 stderr（4 KiB）并在 `isProcessAlreadyExitedResult` 将 `pwsh` 报告的 `ArgumentException` / 进程已退出视为已终止而非失败（`pwsh` 脚本内同步捕获 `ArgumentException`/`InvalidOperationException` 并 `WaitForExit(2000)`）；仅在 `pwsh` 返回 `ENOENT` 时兜底 `powershell.exe`；保持 `killProcessTree(child)` 签名 100% 向后兼容并增加可选 `KillProcessTreeOptions`。逐行复核确认 `runProcess.ts` 与 `managedProcess.ts` 均在 `child.once("close")` 等待 `state.killPromise.finally(...)` 完成后才放行关闭，无遗漏路径。
   - **Fail-to-pass 回归**：新增 `tests/platform/process/killProcessTree.test.ts`（6 项测试：修前 4 failed | 2 passed → 修后 6/6 passed），覆盖 `taskkill`/`pwsh` 超时预算分离、真实 >3s（3.3s）helper 在 `PWSH_KILLER_TIMEOUT_MS` 下不截断且紧超时（150ms）正常触发、`pwsh` `ArgumentException` 识别、`ENOENT` 兜底链、以及真实子进程+孙进程持有临时目录 `cwd` 经 `killProcessTree` 与 `spawnManagedProcess().stop()` 终止后立即 `fs.rmSync(..., { recursive: true, force: true })` 0 `EPERM`、零孤儿孙进程残留。

### 门禁验证记录（最终候选实测）

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm run lint:arch` | 0 | `✔ no dependency violations found (435 modules, 2748 dependencies cruised)` |
| `npm run lint` | 0 | 0 problems（`killProcessTree.ts` 函数复杂度 ≤ 15、有效行数达标） |
| `npm run typecheck` | 0 | `tsc --noEmit` 无输出 |
| `npm run build` | 0 | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 无输出（先于测试执行） |
| `npm test`（原样默认并发 Run 1） | 0 | `Test Files 118 passed (118)` / `Tests 578 passed \| 1 skipped (579)`，217.22s（0 超时 / 0 EPERM） |
| `npm test`（原样默认并发 Run 2） | 0 | `Test Files 118 passed (118)` / `Tests 578 passed \| 1 skipped (579)`，190.57s（0 超时 / 0 EPERM） |
| `npm run test:coverage` | 0 | `Test Files 118 passed (118)` / `Tests 578 passed \| 1 skipped (579)`，587.19s；全局 Statements 84.87% (16856/19859) / Branches 72.48% (11801/16280) / Functions 93.37% (3018/3232) / Lines 86.57% (16130/18632)，10 核心目录门槛全绿 |

---

## R3 定向返修（`R3-01`～`R3-06` + B4 热点文件语义降水位）

> 起始提交 `fd2d376`。严格遵循先补 fail-to-pass 回归再修根因的返修纪律，定向收口 R3 检出的全部 6 项问题并对贴近 350 有效行上限的热点文件执行语义拆分降水位。未修改 `vitest.config.ts` / `testTimeout` / 覆盖率阈值 / `npm test` 并发脚本 / 旧断言 / 7 份未跟踪 Markdown 文档。

### 修复摘要（按职责分片）

1. **`R3-05`（P1 · 本地 `tsc` `realpath` 越界防线，提交 `91f3776`）**：
   - 新增 `src/platform/fs/trustedNodeRoots.ts`（与 `nodeDependencyLookup.ts` 共享受信根收集与边界判定）及 `src/languages/typescript/verification/tsLocalCompilerLocator.ts`，校验 `node_modules`、`typescript` 包、`bin/tsc` 与 `package.json` 真实路径均位于受信根（仓根、标记 monorepo 祖先或已验 `readonlyLookupRoots`）内，越界 fail-closed 拒绝探测并返回 `TOOLCHAIN_UNAVAILABLE`/`SYMLINK_ESCAPE`（0 spawn）。
   - `tests/modules/verification/localCompilerAndComparability.test.ts` 新增 `realpath` 越界逃逸拒绝探测与 0 spawn 执行负向回归（修前 `detected: true` 失败 → 修后通过）。
2. **`R3-04`（P1 · 默认并发 `npm test` 超时闭环，提交 `3c710a2`、`77cbc63`）**：
   - 拆分 `tests/languages/python/pythonAnalysis.integration.test.ts`（3 个聚焦 `it`）、`tests/modules/sandbox/crossProcessLockCoordination.integration.test.ts`（2 个聚焦 `it`）与 `tests/e2e/triLanguagePublicApi.e2e.test.ts`（2 个聚焦 `it` 并补齐本地 `treeSitterRuntime.dispose()` 与 Windows 清理重试），100% 保留全部原断言、外部 `cwd` 与跨进程竞争覆盖，零改动配置与超时。
3. **`R3-01` / `R3-02` / `R3-03` / `R3-06` + B4（提交 `f95957b`）**：
   - **`R3-01`（P0）**：`loopbackWitnessProxy.ts` 仅在收到候选后端真实 HTTP 响应（`proxyRes` 回调）时递增 `observedRequestCount`（代理 502/连接错误绝不计数）；`projectTestProvenance.ts` 的 `evaluateManagedServicePostTestProof` 新增 `serviceExitedEarly` 拦截，候选提前退出一律判 `failed` + `TEST_TARGET_UNVERIFIED` + `targetBinding: "unverified"`。
   - **`R3-02`（P0）**：`candidateServiceCoordinator.ts` 暴露 `resolveManagedServiceProfileForTarget`，`candidateRunner.ts` 与 `verifyWorkspace.ts` 在 `build`/`start` 之前即解析 profile 取得 `buildOutputDirs` 并同时锚定 `candidateFingerprint` 与幂等 `candidateDriftTracker` 基准快照；`candidateFingerprintBindings.ts` 在 `beforeSnapshot === null` 或 `!after.ok` 时 fail-closed 返回 `drifted: true` + `captureFailureDetail`（绝不返回 `drifted: false`）。
   - **`R3-03`（P1）**：`createCandidateServicePort.ts`（`redactCandidateServiceMessage`）、`projectTestTargetGuard.ts` 与 `verifyWorkspace.ts`（接入 `sanitizeVerificationReport` 与 `readPassEnvValuesForRedaction`）三层统一脱敏透传 `passEnv` 秘密值（`<redacted-env-value>`）与工作树路径，确保 `build`/`start` 失败及 CLI/MCP 报告 0 泄漏。
   - **`R3-06` & B4（P2）**：`baselineDiagnosticsCapture.ts` 更新过期 M29 文案为准确 `--alternative-verification project_tests` / `alternativeVerification: "project_tests"` + `--allow-exec` 指引；语义拆分 `verifyPipelineBuilder.ts`、`projectTestReporting.ts`、`baselineDiagnosticsCapture.ts` 与 `candidateServiceReadiness.ts`，热点文件有效行数全部显著下降（`verifyWorkspace.ts` 350 → 200、`projectTestGate.ts` 348 → 274、`baselineCapture.ts` 344 → 245、`createCandidateServicePort.ts` 347 → 278、`nodeDependencyLookup.ts` 343 → 251、`tsLocalCompiler.ts` 350 → 286）。

### 门禁验证记录（最终候选实测）

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm run lint:arch` | 0 | `✔ no dependency violations found (435 modules, 2748 dependencies cruised)` |
| `npm run lint` | 0 | 0 problems（全部新建与修改生产文件 ≤ 291 有效行、函数 ≤ 70、复杂度 ≤ 15） |
| `npm run typecheck` | 0 | `tsc --noEmit` 无输出 |
| `npm run build` | 0 | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 无输出（先于测试执行） |
| `npm test`（原样默认并发 Run 1） | 0 | `Test Files 117 passed (117)` / `Tests 572 passed \| 1 skipped (573)`，142.76s（0 超时 / 0 EPERM） |
| `npm test`（原样默认并发 Run 2） | 0 | `Test Files 117 passed (117)` / `Tests 572 passed \| 1 skipped (573)`，137.33s（0 超时 / 0 EPERM） |
| `npm run test:coverage` | 0 | `Test Files 117 passed (117)` / `Tests 572 passed \| 1 skipped (573)`，468.11s；全局 Statements 84.86% (16819/19819) / Branches 72.51% (11776/16240) / Functions 93.33% (3009/3224) / Lines 86.55% (16094/18593)，10 核心目录门槛全绿 |

---

## M31.09 任务 09：让补丁计量与删除审批可复核（31.3 / 31.4，D-10 / D-11）

> 起始提交 `05c3290`。围绕 D-10（`replace_full` 双倍整文件计费导致大文件无法安全重构）与 D-11（零引用死文件含 `eval` 触发 `blocking unknown` 死锁且缺少可复核指纹绑定删除审批与可读申请材料），按两切片完成有预算行级 Diff 计量、`patch-distant-two-lines` 回归提升以及三层解耦的指纹绑定删除审批闭环。7 个业务模块保持零直接耦合，MCP 保持 16 工具不变，未修改 `tests/regression/baseline/*.json` / `vitest.config.ts` / 覆盖率阈值 / 7 份未跟踪 Markdown 文档。

### 两个切片交付摘要

1. **切片 1（31.3 / D-10 — 有预算的行级 Diff 计量 + 提升 `patch-distant-two-lines`）**：
   - 新增纯领域 `src/modules/patching/domain/changedLineDiff.ts`（`measureChangedLines(before, after, budget)`），按 `maxBytes`（默认 2 MiB）、`maxLines`（默认 20,000 行）与 `maxSteps`（默认 2,000,000 步，可选 `maxEditDistance`）裁剪公共前后缀与无交集行后执行有界 Myers 编辑脚本，超限 fail-closed 返回 `DIFF_BUDGET_EXCEEDED`。
   - 职责彻底分离：`hunkApplier.ts` 仅负责 hunk 定位、冲突（空/缺失/重复/重叠）与替换；`patchComputation.ts` 对 `create`/`delete`/`replace_full`/`edit_hunks` 统一以最终前后文本调用 `measureChangedLines` 并按 `added + removed` 计量（`replace_full` 与 `edit_hunks` 严格同值，严禁净差）；`patchPlanner.ts` 汇总单文件与跨文件累计 `changedLines`/`addedLines`/`removedLines` 并保留 600/2000 与文件数上限策略。
   - 新增 `tests/modules/patching/changedLineDiff.test.ts` 验证 3000 行改 1 行计 2、首尾各改 1 行计 4、3000 行等长全量替换计 6000 并触发 2000 绝对上限拒绝、`replace_full` 与 `edit_hunks` 严格等价、预算耗尽（`DIFF_BUDGET_EXCEEDED`）与跨文件累计超限零写入拒绝；并将 `tests/regression/manifest.json` 中 `patch-distant-two-lines` 由 `defect` 提升为 `promoted`（保留原基线证据 `tests/regression/baseline/patch-distant-two-lines.json` 逐字节不动，`regressionBaseline.test.ts` 全绿）。
2. **切片 2（31.4 / D-11 — 三层解耦的可复核指纹绑定删除审批）**：
   - **`modules/analysis`**：新增纯领域 `src/modules/analysis/domain/deletionRiskProfile.ts`（经 `modules/analysis/public.ts` 导出 `assessFileDeletionRisks`），输出 `consumers`、`isZeroIncomingReferences`、`entryRole`（`standard`/`public_entry`/`dynamic_entry`/`config_or_plugin`）、`unknownIds`、`risks`、`riskReasons` 与 `requiresHumanApproval`；TS `tsUnknownScanner.ts` 补充检测 `require(nonLiteral)`、`Reflect.*` 与 `new Proxy()`。
   - **`workflows/execute-safe-step`**：新增 `deletionApprovalRequest.ts` 与 `sessionApprovalCheck.ts` 并收口 `approvalVerifier.ts`，对带风险的 `delete` 操作要求 `scope.operation === "delete"` 人工审批，严格校验 `projectId`、`revision`、`file`、`sourceFingerprint`（`contentFingerprint`）、`operation: "delete"`、`riskReasons` 与非占位审签元数据；无审批时阻断为 `HUMAN_APPROVAL_REQUIRED` 并产出 `approvalRequest`（`autoApproved: false`，含精确绑定字段、消费者/入口角色、风险摘要与模板），内容漂移（哪怕加一个空格/注释）或任一绑定失配即以 `APPROVAL_FINGERPRINT_MISMATCH` / `APPROVAL_SCOPE_MISMATCH` 零写入失效。
   - **`modules/patching`**：零依赖 `modules/analysis`，新增 `validateApprovedDeleteScope` 并在 `patchApplier.ts` 校验 `approvedDeleteFingerprints` / `requiredDeleteApprovalPaths`，仅执行已批准范围与删除策略检查。
   - **入口唯一真相源**：新增 `src/adapters/contracts/approvalArgs.ts`（经 `adapters/contracts/public.ts` 导出）供 CLI（`--approve-unknown` 与 `refactorFormatter.ts` 可读文本输出）与 MCP（`apply_verified_patch.approvedUnknowns`，保持 16 工具不变）共享；新增 `tests/modules/analysis/deletionRiskProfile.unit.test.ts` 与 `tests/workflows/execute-safe-step/deletionApproval.e2e.test.ts` 在真实临时 Git 仓和 CLI/MCP 入口实测全量正反例。

### 门禁验证记录（最终候选实测）

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm run lint:arch` | 0 | `✔ no dependency violations found (429 modules, 2707 dependencies cruised)` |
| `npm run lint` | 0 | 0 problems（全部新建与修改生产文件 ≤ 350 有效行、函数 ≤ 70、复杂度 ≤ 15） |
| `npm run typecheck` | 0 | `tsc --noEmit` 无输出 |
| `npm run build` | 0 | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 无输出（先于测试执行） |
| `npm test`（默认并发，未改动配置） | 1 | `Test Files 1 failed \| 116 passed (117)` / `Tests 1 failed \| 561 passed \| 1 skipped (563)`，185.30s；唯一失败为既有 Windows 24 核并发冷启动 30s 超时 `tests/languages/python/pythonAnalysis.integration.test.ts:341`（30.28s/30s，单跑 5/5 通过且 `test:coverage` 全绿；1 skipped 为既有 M27 场景 4 缺外部 linter 诚实跳过，零 EPERM/零功能回归） |
| `npm run test:coverage` | 0 | `Test Files 117 passed (117)` / `Tests 562 passed \| 1 skipped (563)`，569.24s；全局 Statements 84.81% (16713/19705) / Branches 72.40% (11681/16132) / Functions 93.33% (2997/3211) / Lines 86.52% (15992/18482)，10 核心目录门槛全绿（`approvalVerifier.ts` 96.29% 行 / 100% 函数、`deletionApprovalRequest.ts` 96.00% 行 / 100% 函数） |

### 风险边界与回退方法

- **保守边界**：静态入口角色识别与图覆盖缺失判定仅作保守提示与阻断，不能数学证明所有运行时动态加载路径；`approvalRequest.autoApproved` 恒为 `false`，绝不自动批准，且零引用与 `--allow-delete` 均无法绕过绑定审批。
- **默认并发超时说明**：Windows 24 核宿主上默认并发 `npm test` 下 `pythonAnalysis.integration.test.ts:341`（单测试内串行拉起 4 个编译后 CLI + 1 个 MCP stdio 子进程）出现 30.28s/30s 宿主负载超限，单跑 5/5 通过且 `test:coverage` 117/117 全绿，未放宽任何超时或并发配置，如实登记待 R3/F 核查。
- **回退方法**：按提交逆序 `git revert` 任务 09 的 diff-accounting、deletion-approval、tests 与 docs 分片提交即可无损回退；原基线 `tests/regression/baseline/patch-distant-two-lines.json` 与 7 份未跟踪 Markdown 文档均未触碰。

---

## M30.08 任务 08：证明服务测试确实命中候选版本（30.4 / 30.5 / 29.5，D-05）

> 起始提交 `f302466`。围绕 D-05（环境变量剥离与“旧主仓服务返回 200 假通过”结构漏洞）与 M29 移交的 `application` 模式替代验证证据绑定，交付按用途细分授权、白名单环境变量透传、长生命周期托管候选服务与回环见证命中证明、源码漂移检测及 CLI/MCP 全链路闭环。零新增跨业务模块依赖，MCP 保持 16 工具不变，未修改 `vitest.config.ts` / 覆盖率阈值 / 7 份未跟踪 Markdown 文档。

### 三个切片交付摘要

1. **切片 1（30.4 — 按用途细分授权与环境变量白名单透传）**：
   - 修前基线 `f302466` 复现证实：主仓旧服务监听回环端口返回 200 OK、候选补丁将服务改为返回 500 时，`executeSafeRefactorStep` 运行 `node tests/smoke.mjs` 命中旧服务退出 0 并错误提交（`status: "committed"`, `projectTests: "passed"`）。
   - `ExecutionAuthorizationScope` 新增独立 `"candidate_build_execution"`、`"managed_service_execution"` 与 `"worktree_dependency_install"`，由 `aggregateDecision.ts` 纯守卫严格隔离；原 `"project_test_execution"` 不隐含任何新增权限，未授权路径 0 spawn 拦截。
   - `src/platform/process/envSanitizer.ts` 保持纯技术过滤并严格校验 `extraAllowedKeys` 键名语法；`src/modules/verification/domain/testTargetPolicy.ts` 统一判定保留键（`PORT`/`HOST`/`BASE`/`BASE_URL`/`FASC_*` 及 profile 声明键）并在 Windows 上大小写归一防冲突；`src/adapters/contracts/testExecutionArgs.ts` 作为 CLI（`--pass-env`、`--test-target`、`--service-profile-id`/`--service-profile-file`、`--allow-build`/`--allow-managed-service`、`--alternative-verification`）与 MCP（`passEnv`、`testTarget`、`serviceProfile`、`allowCandidateBuildExecution`、`allowManagedServiceExecution`、`alternativeVerification`）唯一入口契约真相源（严禁 shell 字符串与 `KEY=VALUE` 注入）。
   - 环境变量值绝不入报告或 Evidence：`passedEnvKeys` 仅记录键名，`projectTestProvenance.ts` 与 `workflows/evidence/{pathRedactor,verificationSanitizer}.ts` 对透传宿主值执行定向脱敏（`<redacted-env-value>`）。
2. **切片 2（30.5 — 长生命周期托管进程、回环见证代理与 `VerificationProvenance`）**：
   - 新增纯技术原语 `src/platform/process/{managedProcess,loopbackWitnessProxy}.ts` 与 `src/platform/fs/candidateFingerprint.ts`；`modules/verification/public.ts` 公开 `TestTarget`、`VerificationProvenance`、`ManagedServiceProfile` 及 `TEST_TARGET_UNVERIFIED` / `CANDIDATE_DRIFT` 错误码。
   - `composition/{createCandidateServicePort,managedServiceProfileLoader,candidateFingerprintBindings}.ts` 装配 `startCandidateService(plan, signal)`，由 `workflows/shared/candidateServiceCoordinator.ts` 与 `workflows/execute-safe-step/candidateRunner.ts` 持有 `CandidateServiceLease { instanceId, stop() }` 并在 `finally` 幂等停止回收（早于 `commit`/`rollback`，停止异常记入 `cleanupDiagnostics` 阶段 `"candidate_service_stop"` 不覆盖主错误或真实事务结果）。
   - 候选命中真证明：计算含未跟踪候选文件的 `candidateFingerprint` → 在 Worktree 内按需构建并分配独立 `127.0.0.1` 回环端口（指定端口被占用时 fail-closed `PORT_IN_USE`）→ 注入 `FASC_INSTANCE_ID` 与 `FASC_CANDIDATE_FINGERPRINT` → 就绪探测严格核验返回身份（拒绝普通 HTTP 200 伪就绪）→ 回环见证代理核验测试进程真实向托管实例发出了请求（拒绝测试忽略 `BASE` 退出 0 假通过）→ 测试前后受保护源码漂移核对（改写即 `CANDIDATE_DRIFT` 回滚）；`external-service` 无可信证明一律 fail-closed 返回 `TEST_TARGET_UNVERIFIED`。
3. **切片 3（29.5 替代验证复验 + 完整反例矩阵）**：
   - `workflows/execute-safe-step/applicationVerificationPolicy.ts` 与 `modules/verification/domain/testTargetPolicy.ts` 打通 `application` 模式替代验证：独立 `verify` 中 `public_api` 保持 `skipped`（`PUBLIC_API_APPLICATION_MODE`）；写事务仅在策略允许且显式绑定并授权 `alternativeVerification: "project_tests"` 时进入事务，且仅在 `project_tests` 通过且 `targetBinding` 为 `"local"` 或 `"verified"` 时才允许提交（`public_api` 始终保持 `skipped` 绝不改成 `passed`）；未指定/未授权/目标 `unverified`/测试失败一律阻断或回滚。
   - 新增 3 份聚焦测试套件（`testTargetAndPassEnv.unit.test.ts`、`managedServiceVerification.integration.test.ts`、`applicationAlternativeVerification.e2e.test.ts`），在真实回环服务、临时 Git 仓与真实 CLI/MCP 入口上实测全部 11 项正反例。

### 门禁验证记录（最终候选实测）

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm run lint:arch` | 0 | `✔ no dependency violations found (424 modules, 2675 dependencies cruised)` |
| `npm run lint` | 0 | 0 problems（全部新建与修改生产文件 ≤ 350 有效行、函数 ≤ 70、复杂度 ≤ 15） |
| `npm run typecheck` | 0 | `tsc --noEmit` 无输出 |
| `npm run build` | 0 | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 无输出（先于测试执行） |
| `npm test`（默认并发，未改动配置） | 0 | `Test Files 114 passed (114)` / `Tests 551 passed \| 1 skipped (552)`，152.08s（0 超时、0 EPERM；1 skipped 为既有 M27 场景 4 缺外部 linter 诚实跳过） |
| `npm run test:coverage` | 0 | `Test Files 114 passed (114)` / `Tests 551 passed \| 1 skipped (552)`，485.75s；全局 Statements 84.62% (16359/19331) / Branches 72.04% (11364/15774) / Functions 93.10% (2930/3147) / Lines 86.39% (15660/18127)，10 核心目录门槛全绿 |

### 风险边界与回退方法

- **安全与证明边界**：托管服务与子进程不构成 OS 级安全沙箱；`self-contained` 目标假定测试直接覆盖本地工作树代码（写入 `limitations`）；`external-service` 无可信候选绑定证明时保守阻断，绝不静默回退到任意现有服务。
- **平台边界**：本轮全部 11 项反例与正例均在 Windows 宿主实测通过（含 Windows 大小写归一冲突校验与 `C:\Program Files\nodejs\node.exe` 可执行路径处理）；Linux/macOS POSIX 进程组终止分支保留既有覆盖，跨 OS 实机验证单列平台待验。
- **回退方法**：按提交逆序 `git revert` 任务 08 的 auth/pass-env、managed-service/provenance、application-alt/CLI-MCP、tests 与 docs 分片提交即可无损回退；未触碰 7 份未跟踪 Markdown 文档。

---

## M30.07 任务 07：验证跨进程互斥与异常恢复（30.6 / 34.5 故障注入 + B5 + R2-02，D-21 / U-02）

> 起始提交 `37c6521`。围绕 D-21（跨进程写锁协调根与会话状态根分离）、U-02（竞争/崩溃/取消/超时/磁盘写失败/HEAD 漂移/提交后清理失败故障注入）、R2-02（裸语言适配器 Tree-sitter 资源所有权）与 B5（Windows 默认并发超时与 `EPERM` 根因修复）交付完整闭环。零新增跨业务模块依赖，未修改 `vitest.config.ts` / `testTimeout` / 覆盖率阈值 / `npm test` 并发脚本，未触碰 7 份未跟踪 Markdown 文档。

### 三个切片交付摘要

1. **切片 1（30.6 / D-21 — 跨进程写协调锁根与规范 Git 仓库身份分离）**：
   - 修前双进程真实复现证实：`FASC_STATE_DIR` 不同或目标为关联 Git Worktree 时，两进程同时取得各自写锁（`holder: LOCKED` + `contender: LOCKED`）；旧持有者延迟心跳 `rename` 覆盖新锁（`expected: tx_new, actual: tx_old`）；未知格式锁超过 TTL 被误判为 `stale_dead_pid` 并自动删除。
   - `src/platform/storage/stateDirectory.ts` 新增 `resolveLockCoordinationRoot()` 与测试隔离专用键 `FASC_LOCK_COORDINATION_DIR`，严格忽略 `FASC_STATE_DIR`；`computeRepoHash()` 在同平台路径存在时先经 `realpathSync.native` 规范化。
   - `src/platform/storage/{lockRecordClassifier,lockFileIo,fileRepoWriteLock}.ts` 写入每句柄唯一 `lockToken`，心跳改用无 `O_CREAT` 的 `open("r+")` 校验 `(txId, pid, lockToken)` 原地更新（失权即停表），释放与 `forceReleaseStale` 严格核对所有权；未识别/损坏锁标为 `unknown_owner` 绝不自动删除；协调根阻塞/不可用（含 Windows 上父级为普通文件导致的 `ENOENT` 祖先检测）统一抛 `LockCoordinationUnavailableError`。
   - `src/modules/sandbox/{repoPreflight,repoWriteLock,sandboxManager,sandboxInventory,sandboxMaintenanceOps,sandboxRevertOps,domain/transactionTypes}.ts` 引入 `resolveCanonicalRepoIdentity()`（`topLevelDir` 供 Git 工作树命令、`gitCommonDir` 供写锁），新增 `LOCK_COORDINATION_UNAVAILABLE` 错误码，保持 `REPO_WRITE_LOCKED` 兼容并在 MCP `patchTool.ts`/`refactorTool.ts` 统一对外返回 `WORKSPACE_BUSY`；错误信息与 `docs/worktree-recovery.md` / `docs/security-and-limitations.md` 明确跨版本并存停写迁移限制与非 OS 安全沙箱边界。
2. **切片 2（34.5 / U-02 — 故障注入与异常恢复验证套件）**：
   - 新增 `tests/modules/sandbox/crossProcessLockCoordination.integration.test.ts` 与 `tests/modules/sandbox/faultInjectionRecovery.integration.test.ts`，在真实 OS 进程与临时 Git 仓上反复验证：不同 `FASC_STATE_DIR`/路径别名/关联 Worktree 同仓互斥（含 MCP `WORKSPACE_BUSY`）、异仓并行、不可用协调根 fail-closed、未知所有者锁绝不自动删除、持锁进程 `SIGKILL` 后安全接管、被接管旧持有者延迟心跳/释放零破坏、`AbortSignal` 取消、子进程超时树强杀回收、磁盘写故障（`ENOSPC`）零主仓污染、提交前 `HEAD` 漂移 `MERGE_CONFLICT` 保真回滚、以及提交后清理失败返回 `committed_with_cleanup_warning`（绝不误报 `rolled_back`）并经 `recoverStaleResources` 恢复。
3. **切片 3（R2-02 + B5 — 裸适配器单所有权释放与 Windows 超时/EPERM 根因治理）**：
   - **R2-02**：`src/platform/treesitter/wasmRuntime.ts` 追踪活跃 `ManagedSyntaxTree` 并提供幂等 `dispose()`（释放后操作 fail-closed 返回 `RUNTIME_DISPOSED`，绝不重复释放已释放树）；`LanguageAdapter` 新增可选 `dispose?()`；裸 `createPythonLanguageAdapter()` / `createGoLanguageAdapter()` 仅释放自有 runtime、不触碰外部注入 runtime；`composition/createLanguageAdapters.ts` 新增 `buildManagedLanguageRegistry()` 供 `createApplication.ts` 共享单一 `TreeSitterRuntime` 并由 `app.dispose()` 统一幂等释放；真实子进程验证裸 Python/Go 适配器退出码 `0`（零 `libuv async.c:94` 断言）。
   - **B5 根因与最小修复**：实测定位三项真实生产根因——(a) `src/platform/process/runProcess.ts` 在超时/取消路径中 `child.once("close")` 未等待在途 `killProcessTree` 完成即 resolve，导致 Windows 孙进程仍占临时目录触发 `projectTestGate.test.ts:70` `EPERM`；(b) `src/adapters/mcp/server.ts`（因 `@modelcontextprotocol/sdk` `StdioServerTransport` 不监听 `stdin` EOF）在客户端关闭 `stdin` 时从未触发 `handle.shutdown()` / `app.dispose()`，触发 `pythonAnalysis.integration.test.ts:330` 退出竞争与 `EPERM`；(c) `src/composition/cliEntry.ts` 顶层急加载 `adapters/mcp`（`@modelcontextprotocol/sdk` ~570ms），改为 `serveMcp` 按需动态加载后单次冷启动由 2391ms 降至 1753ms（-27%）。同时在 `tests/globalSetup.ts` 隔离 `FASC_LOCK_COORDINATION_DIR` 并在 `pythonAnalysis.integration.test.ts` 显式释放裸适配器与关闭活跃 MCP 客户端。

### 门禁验证记录（最终候选实测）

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm run lint:arch` | 0 | `✔ no dependency violations found (407 modules, 2576 dependencies cruised)` |
| `npm run lint` | 0 | 0 problems（全部新建与修改生产文件 ≤ 350 有效行、函数 ≤ 70、复杂度 ≤ 15） |
| `npm run typecheck` | 0 | `tsc --noEmit` 无输出 |
| `npm run build` | 0 | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 无输出（先于测试执行） |
| `npm test`（默认并发，未改动配置） | 0 | `Test Files 111 passed (111)` / `Tests 536 passed \| 1 skipped (537)`，154.68s（0 超时、0 EPERM；1 skipped 为既有 M27 场景 4 缺外部 linter 诚实跳过） |
| `npm run test:coverage` | 0 | `Test Files 111 passed (111)` / `Tests 536 passed \| 1 skipped (537)`，443.25s；全局 Statements 84.87% (15561/18333) / Branches 72.06% (10613/14727) / Functions 93.54% (2767/2958) / Lines 86.64% (14881/17174)，10 核心目录门槛全绿 |

### 风险边界与回退方法

- **跨版本迁移限制**：旧版本 `fasc` 使用 `<stateRoot>/locks/<topLevelHash>.lock.json`，与当前版本并存时无法跨版本互斥；升级前必须停止全部活跃写事务。
- **平台边界**：本轮全部双进程竞争、故障注入、R2-02 与 B5 门禁均在 Windows 宿主默认并发实测通过；Linux/macOS symlink 别名与 POSIX 进程组强杀分支保留既有覆盖，真实跨 OS 实机验证单列平台待验。
- **回退方法**：按提交逆序 `git revert` 任务 07 的 lock/sandbox、fault-injection/tests、R2-02/B5 与 docs 分片提交即可无损回退；未触碰 7 份未跟踪 Markdown 文档。

---

## M30.06 任务 06：把依赖、编译器和验证计划接到同一预检（30.1 / 30.2 / 30.3，D-06 / D-07）

> 起始提交 `606e2dd`。围绕 D-06（Worktree 依赖策略边界与三项能力）与 D-07（内置 TS / 授权本地编译器、基线可比性与诊断透明化），将依赖策略、工具链来源、测试清单与写阻断判定统一接入 Tier 0 只读预检计划。零新增跨业务模块依赖，MCP 工具总数保持 16 个不变，未启用 `--explain-gates` 时旧 JSON 键集向后兼容。

### 三个切片交付摘要

1. **切片 30.2（Worktree 依赖解析与策略边界 — D-06）**：
   - 新增纯 FS 底座 `src/platform/fs/nodeDependencyLookup.ts`，供 `modules/sandbox/worktreeDependencyResolver.ts` 与 `languages/typescript/verification/tsWorktreeDependency.ts` 共享同一套查找与边界校验逻辑（支持项目根/仓根/带标记祖先 monorepo 提升、pnpm `.pnpm` 布局、受信仓根内 Windows Junction/symlink 放行与越界 Junction fail-closed `DEPENDENCY_RESOLUTION_UNAVAILABLE`，禁止任意兄弟目录搜索或共享可写 `node_modules`）。
   - `WorktreeDependencyContext` 与 TS/Python/Go `WorktreeDependencyProviderPort` 分别报告三项能力（`staticResolution` / `runtimeResolution` / `isolatedRecovery`）、脱敏 `lookupSources` 与 `limitations`；`readonlyDependencyFsHost.ts` 支持跨多受信查找根解析 pnpm workspace symlink；`candidateRunner.ts` 尊重 `installCommand.cwdRelative` 并在隔离 worktree 目录内执行授权安装，未授权 0 spawn。
2. **切片 30.3（内置 TS 静态检查 + 授权本地编译器 + 可比性与诊断透明化 — D-07）**：
   - `ExecutionAuthorizationScope` 新增独立 `"local_toolchain_execution"` 与可选 `additionalScopes`（纯守卫 `isLocalToolchainAuthorized`），与 `project_test_execution` / `executable_config_execution` 严格隔离；CLI 与 MCP 新增独立 `--allow-local-toolchain` / `--typecheck-engine <builtin|local>` 及 `allowLocalToolchainExecution` / `typecheckEngine`，未授权路径断言 0 spawn。
   - 新增 `src/languages/typescript/verification/{tsLocalCompiler,tsLocalDiagnosticsParser}.ts` 与 `src/workflows/shared/typecheckSourceSelector.ts`：默认保留 Tier 0 内置 TS 静态检查，显式授权后经受控子进程执行目标项目本地 `node_modules/typescript/bin/tsc` 并保证基线与候选同源。
   - `UnifiedDiagnosticsSnapshot` 新增 `comparability?: DiagnosticsComparabilityContext`；`typeCheckDiff.ts` 与 `typeCheckGate.ts` 在比较前核对语言、来源、分析器、版本、配置指纹与依赖条件，失配即 fail-closed 返回 `inconclusive` + `TOOLCHAIN_INCOMPARABLE`。
   - 绝不静默忽略 `TS5107`：写事务同版本存量 `TS5107` 走既有存量 diff（`BASELINE_ERRORS_DISCLOSED`），配置级无位置错误明确指向 `tsconfig.json`（`position: null`，绝不伪造行号）；CLI 文本（`typecheckFormatHelper.ts`）与 MCP / 脱敏证据透明展示 `toolchainSource`、`analyzerName@version`、诊断码与位置。
3. **切片 30.1（统一只读预检与验证计划）**：
   - 新增唯一只读 Tier 0 验证计划生成器 `src/workflows/shared/{verificationPreflightTypes,verificationPreflightGates,verificationPreflightProbes,verificationPreflightPlan}.ts` 与纯 FS 测试清单探针 `src/platform/fs/staticTestManifestProbe.ts`，由 CLI `fasc doctor --explain-gates`、MCP `open_workspace(explainGates: true)` 与 `workflows/execute-safe-step/preflightCheck.ts` 单源复用。
   - 逐道门禁报告必要性、就绪态、检测依据、缺失项、授权缺口、不可验证项、可调用建议参数与是否阻断写事务；检测到测试脚本时标为 `requires_selection` 绝不猜测网络/服务行为；静态预检全程 0 spawn。顺带按 B4 拆出 `src/adapters/cli/verifyCommand.ts` 与 `doctorGatePlanFormatter.ts` 保持所有生产文件符合 ESLint 硬上限。

### 门禁验证记录（最终候选实测）

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm run lint:arch` | 0 | `✔ no dependency violations found (406 modules, 2566 dependencies cruised)` |
| `npm run lint` | 0 | 0 problems（全部新建与修改生产文件 ≤ 350 有效行、函数 ≤ 70、复杂度 ≤ 15） |
| `npm run typecheck` | 0 | `tsc --noEmit` 无输出 |
| `npm run build` | 0 | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 无输出（先于测试执行） |
| `npm test`（默认并发） | 1（既有 B5 Windows 超时 1 例） | `Test Files 1 failed \| 108 passed (109)` / `Tests 1 failed \| 524 passed \| 1 skipped (526)`，160.42s；唯一失败为既有 B5 Windows `tests/languages/python/pythonAnalysis.integration.test.ts:330`（30s 超时 + `afterEach` EPERM，单跑 2 文件 10/10 通过） |
| `npm run test:coverage` | 0 | `Test Files 109 passed (109)` / `Tests 525 passed \| 1 skipped (526)`，481.58s；全局 Statements 84.78% (15380/18139) / Branches 71.89% (10498/14602) / Functions 93.48% (2740/2931) / Lines 86.57% (14699/16979)，10 核心目录门槛全绿 |

### 外部/平台待验与回退方法

- **平台待验**：当前 Windows 沙箱进程禁止 `FSCTL_SET_REPARSE_POINT`（`fs.symlinkSync(..., "junction")` 返回 `EPERM`），故 `tests/modules/sandbox/worktreeDependencyBoundary.test.ts` 通过 `fs.realpathSync.native` + `fs.lstatSync` 精确覆盖了受信内/越界 Junction 与 pnpm workspace symlink 路径，真实 OS Junction/Linux/macOS symlink 实测单列平台待验。
- **回退方法**：按提交逆序 `git revert` 任务 06 的 30.2 / 30.3 / 30.1 / fix / docs 分片提交即可无损回退；无新增后台守护进程或全局状态；未触碰 7 份未跟踪 Markdown 文档。

---

## R2v4 定向返修（`R2v4-01`、`R2v4-02` + `ts-identity-1.6`）

> 起始提交 `425b006`。针对 R2v4 独立复验检出的 2 项 P2 问题（`R2v4-01`、`R2v4-02`）先补 fail-to-pass 回归测试并复现原始失败，再极小范围定向修根因并升级 `TS_PUBLIC_API_IDENTITY_VERSION` 至 `ts-identity-1.6`；零触碰无关模块、既有回归基线与 7 份未跟踪 Markdown 文档。

### 2 项修复摘要（修前失败 → 修后通过）

1. **`R2v4-01`（P2 · 识别 `export type * from "..."` 星号 type-only 重导出）**：
   - **修前失败**：TS `checker.getExportsOfModule` 对星号重导出直接展平目标符号，不创建 `ExportDeclaration` 别名，`isExportAliasTypeOnly` 首跳即返 `false`；`tsPublicApiIdentity.test.ts` 中顶层 `export type * from "./mod.ts"` 将 `MyClass` 误判为 `category: "value-and-type"`，真实 Git Worktree CLI 写事务 E2E 将 `export * from "./mod.ts"` 改为 `export type * from "./mod.ts"` 时静默 `committed`（退出码 `0`）。
   - **修后结果**：在 `src/languages/typescript/analysis/` 新增聚焦叶子模块 `tsExportTypeOnly.ts`（219 有效行），提供统一单源 `isModuleExportTypeOnly`（先查 `isExportAliasTypeOnly`，再对模块直接导出与非 `isTypeOnly` 星号重导出做带 `visited` 防环与访问上限的有界可达性判定），同时接入 `tsPublicApiExportDescriptor.ts` 与 `tsNamespaceCanonicalizer.ts`。单测与真实 Git Worktree CLI 写事务 E2E 覆盖顶层 `export *`→`export type *`、多跳 barrel、命名空间 `export * as barrel` 内星号重导出、混合 `export type *` + 显式 `export { MyClass }` 正反对照及循环 `export *` 防环，全部触发 `rolled_back` + `BREAKING_PUBLIC_API_CHANGE`。
2. **`R2v4-02`（P2 · 顶层入口纯值符号 type-only 导出绝不坍缩为 `"any"`）**：
   - **修前失败**：`tsPublicApiExportDescriptor.ts` 的 `describePublicExport` 在 `category === "type"` 分支无条件调用 `describeDeclaredType`（内部 `checker.getDeclaredTypeOfSymbol`），对无 `SymbolFlags.Type` 的纯值函数/常量（`export type { compute, VERSION }`、`import type { ... }; export { ... }`）返回错误类型 `"any"`，`tsPublicApiIdentity.test.ts` 实测 `compute` 产出 `comparisonSignature === "any"`。
   - **修后结果**：在 `tsPublicApiExportDescriptor.ts` 新增 `describeTypeCategoryExport` 与 `isUnresolvedAliasTarget`：当 `category === "type"` 且无 `SymbolFlags.Type` 时，若存在 `SymbolFlags.Value` 则走值类型规范化并带 `type-only-value ` 前缀（与运行时 `value` 严格区分且保持可读展示签名）；若既无值又无类型或为未解析别名（含 TS 内置 `unknownSymbol`）则 fail-closed 返回 `comparisonSignature: null` + `comparisonIndeterminateReason`。单测与真实 Git Worktree CLI 写事务 E2E 验证 `compute`/`VERSION` 签名突变、`export`↔`export type` 对比及未解析别名 fail-closed 全部通过且触发 `rolled_back` + `BREAKING_PUBLIC_API_CHANGE`。
3. **身份版本升级与缓存失效**：`TS_PUBLIC_API_IDENTITY_VERSION` 由 `"ts-identity-1.5"` 升至 `"ts-identity-1.6"`（自动同步 `factContextFingerprint`）；已验证 `ts-identity-1.1`～`1.5` vs `1.6` 触发 `IDENTITY_VERSION_MISMATCH` 与 `computeProjectUnitConfigFingerprint` 缓存指纹失效，并同步 `tests/languages/portContract.test.ts`、`tests/e2e/triLanguagePublicApi.e2e.test.ts` 与 `ARCHITECTURE.md` §3.3。

### 门禁验证记录（最终候选实测）

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm run lint:arch` | 0 | `✔ no dependency violations found (391 modules, 2449 dependencies cruised)` |
| `npm run lint` | 0 | 0 problems（全部新建与修改生产文件 ≤ 305 有效行、函数 ≤ 70、复杂度 ≤ 15） |
| `npm run typecheck` | 0 | `tsc --noEmit` 无输出 |
| `npm run build` | 0 | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 无输出（先于测试执行） |
| `npm test`（默认并发） | 0 | `Test Files 106 passed (106)` / `Tests 511 passed \| 1 skipped (512)`，153.57s（1 skipped 为既有 M27 场景 4 本机缺外部 linter 诚实跳过） |
| `npm run test:coverage` | 0 | `Test Files 106 passed (106)` / `Tests 511 passed \| 1 skipped (512)`，402.85s；全局 Statements 84.67% (14759/17430) / Branches 72.08% (9985/13851) / Functions 93.25% (2628/2818) / Lines 86.50% (14088/16285)，10 核心目录门槛全绿 |

### 回退方法

按提交逆序 `git revert` 本次 R2v4 定向返修分片提交即可无损回退；无新增长生命周期资源或后台进程；未触碰 `tests/regression/baseline/*.json` 或 7 份未跟踪 Markdown 文档。

---

## R2v3 定向返修（`R2v3-01`、`R2v3-02`、`R2v3-03` + `ts-identity-1.5`）

> 起始提交 `205b5f9`。针对 R2v3 独立复验新检出的 3 项问题（`R2v3-01` P1、`R2v3-02` P2、`R2v3-03` P2）先补 fail-to-pass 回归测试并复现原始失败，再极小范围定向修根因并升级 `TS_PUBLIC_API_IDENTITY_VERSION` 至 `ts-identity-1.5`；零触碰无关模块、既有回归基线与 7 份未跟踪 Markdown 文档。

### 3 项修复摘要（修前失败 → 修后通过）

1. **`R2v3-01`（P1 · 类构造函数可见性 `public` / `protected` / `private`）**：
   - **修前失败**：`tsTypeMemberCanonicalizer.ts` 的 `renderSignature` 未编码 `ts.ConstructorDeclaration` 的可见性修饰符；`tsPublicApiIdentity.test.ts` 中 `public constructor` 与 `protected constructor` / `private constructor` 产出完全相同的 `comparisonSignature`，真实 Git Worktree CLI 写事务 E2E 将 `public constructor` 改为 `protected constructor` 时静默 `committed`（退出码 `0`）。
   - **修后结果**：在 `tsTypeModifiers.ts` 新增 `getConstructSignatureVisibilityPrefix(sig)`（读取 `ts.ConstructorDeclaration` 的 `ts.getCombinedModifierFlags(decl)`，显式 `public constructor()` 与隐式构造器均映射为 `""`），并在 `tsTypeMemberCanonicalizer.ts` 的 `renderSignature` / `renderSignatureList` 输出可见性前缀且保留既有 `abstract` 前缀。单测覆盖显式/隐式 `public` 等价、`public`→`protected`/`private`、`protected`→`private`、子类继承基类受限构造器与子类重写 `public constructor()`；真实 Git Worktree CLI 写事务 E2E（`protected` / `private`）全部触发 `rolled_back` + `BREAKING_PUBLIC_API_CHANGE`。
2. **`R2v3-02`（P2 · 统一顶层入口与命名空间内的 type-only 别名链识别）**：
   - **修前失败**：`tsPublicApiExportDescriptor.ts` 的 `isExportedAsTypeOnly` 仅扫描 `entryFile` 表层 AST，无法追踪 `export * from "./barrel.ts"` 转发的 `export type * as mod` / `export type { MyClass }` 及 `import type { ... }; export { ... };` 别名链，`mutatedSnap` 将 `mod` 误判为 `category: "value"`。
   - **修后结果**：导出 `tsNamespaceCanonicalizer.ts` 的 `isExportAliasTypeOnly`；`tsPublicApiCollector.ts` 将未解引用的原始 `exportSymbol` 传入 `describePublicExport`，在 `classifyExportCategory` 中复用 `isExportAliasTypeOnly(checker, exportSymbol.compilerSymbol)` 统一沿整条别名链判定并删除重复的 `isExportedAsTypeOnly`。单测与真实 Git Worktree CLI 写事务 E2E 覆盖 `export *` barrel 转发 `export type * as mod` / `export type { MyClass }` 及 `import type` + `export`（含直接导出与别名导出），全部触发 `rolled_back` + `BREAKING_PUBLIC_API_CHANGE`。
3. **`R2v3-03`（P2 · `export type * as mod` 保留值成员类型契约，与全覆盖声明一致）**：
   - **修前失败**：`tsNamespaceCanonicalizer.ts` 的 `renderTypeOnlyValueFallback` 对 `namespaceTypeOnly === true` 返回空串 `""`，导致 `export type * as mod from "./mod.ts"` 虽被计入 `coveredNamespaceModules` 声明全覆盖，却静默丢弃 `export function compute`，删除 `compute` 不触发变更。
   - **修后结果**：移除 `namespaceTypeOnly` 返回空串的特殊分支与死分支，统一编码为 `type-only-value ${exportName}: ${valSig};`（既与运行时 `namespace` 的 `value ${exportName}` 严格区分，又完整保护下游 `typeof mod.<value>` 契约且使覆盖声明诚实）。单测验证 `export type * as mod` 保留 `type-only-value compute:` 且删除 `compute` 触发 `BREAKING_PUBLIC_API_CHANGE`。
4. **身份版本升级与缓存失效**：`TS_PUBLIC_API_IDENTITY_VERSION` 由 `"ts-identity-1.4"` 升至 `"ts-identity-1.5"`（自动同步 `factContextFingerprint`）；已验证 `ts-identity-1.1` / `1.2` / `1.3` / `1.4` vs `1.5` 触发 `IDENTITY_VERSION_MISMATCH` 与 `computeProjectUnitConfigFingerprint` 缓存指纹失效，并同步 `tests/languages/portContract.test.ts`、`tests/e2e/triLanguagePublicApi.e2e.test.ts` 与 `ARCHITECTURE.md` §3.3。

### 门禁验证记录（最终候选实测）

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm run lint:arch` | 0 | `✔ no dependency violations found (390 modules, 2447 dependencies cruised)` |
| `npm run lint` | 0 | 0 problems（全部修改生产文件 ≤ 267 有效行、函数 ≤ 70、复杂度 ≤ 15） |
| `npm run typecheck` | 0 | `tsc --noEmit` 无输出 |
| `npm run build` | 0 | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 无输出（先于测试执行） |
| `npm test`（默认并发） | 0 | `Test Files 106 passed (106)` / `Tests 508 passed \| 1 skipped (509)`，145.98s（1 skipped 为既有 M27 场景 4 本机缺外部 linter 诚实跳过） |
| `npm run test:coverage` | 0 | `Test Files 106 passed (106)` / `Tests 508 passed \| 1 skipped (509)`，393.74s（首跑出现 1 次无关 Windows `tests/modules/verification/projectTestGate.test.ts` `afterEach` `fs.rmSync` EPERM，复跑全绿）；全局 Statements 84.70% (14679/17330) / Branches 72.08% (9913/13752) / Functions 93.22% (2615/2805) / Lines 86.55% (14010/16187)，10 核心目录门槛全绿 |

### 回退方法

按提交逆序 `git revert` 本次 R2v3 定向返修分片提交即可无损回退；无新增长生命周期资源或后台进程；未触碰 `tests/regression/baseline/*.json` 或 7 份未跟踪 Markdown 文档。

---

## R2v2 定向返修（`R2v2-01`、`R2v2-02` + `ts-identity-1.4`）

> 起始提交 `5d2da72`。针对 R2v2 独立复验新检出的 2 项问题（`R2v2-01` P1、`R2v2-02` P2）先补 fail-to-pass 回归测试并复现原始失败，再极小范围定向修根因并升级 `TS_PUBLIC_API_IDENTITY_VERSION` 至 `ts-identity-1.4`；零触碰无关模块、既有回归基线与 7 份未跟踪 Markdown 文档。

### 2 项修复摘要（修前失败 → 修后通过）

1. **`R2v2-01`（P1 · 类成员可见性与 `abstract` 修饰符）**：
   - **修前失败**：`tsTypeMemberCanonicalizer.ts` 未编码成员可见性（`private` / `protected`）与类声明/成员/构造签名上的 `abstract` 修饰符；`tsPublicApiIdentity.test.ts` 中 `public`→`private` 产出完全相同的 `comparisonSignature`，真实 Git Worktree CLI 写事务 E2E 将 `export class Svc { public token = "a"; public run(): number { return 1; } }` 改为 `export abstract class Svc { private token = "a"; protected run(): number { return 1; } }` 时静默 `committed`（退出码 `0`）。
   - **修后结果**：在 `src/languages/typescript/analysis/` 同子域新建聚焦叶子模块 `tsTypeModifiers.ts`（139 有效行，使 `tsTypeMemberCanonicalizer.ts` 由 333 降至 263 有效行），集中提取语义 `readonly`、`private`/`protected`（保持显式 `public` 与隐式等价）及类声明/成员/构造签名 `abstract` 修饰符（按类符号本身判定，避免继承构造器误判）。单测覆盖 `public`↔隐式等价、`public`→`private`/`protected`、`private`→`protected`、`class`→`abstract class`、具体方法→`abstract` 方法及 `abstract new`，真实 Git Worktree CLI 写事务 E2E 触发 `rolled_back` + `BREAKING_PUBLIC_API_CHANGE`。
2. **`R2v2-02`（P2 · `export type * as ns` 与命名空间内 type-only 别名导出）**：
   - **修前失败**：`tsPublicApiExportDescriptor.ts` 的 `isExportedAsTypeOnly()` 漏查 `exportDecl.getNamespaceExport()`，`export type * as mod` 被判为 `category: "value"` 且签名与 `export * as mod` 相同；`tsNamespaceCanonicalizer.ts` 的 `renderNamespaceMember()` 未检查别名声明自身的 `isTypeOnly`，对 `export { type MyClass as Alias }` / `export type { MyClass }` 仍按值+类型双空间序列化。
   - **修后结果**：`isExportedAsTypeOnly()` 覆盖 `exportDecl.getNamespaceExport()`，`describePublicExport()` / `describeModuleNamespace()` 对 type-only 命名空间标记 `category: "type"` 并以 `type-namespace` 仅序列化类型成员；`renderNamespaceMember()` 沿别名链检查 `ExportSpecifier` / `NamespaceExport` / `ImportSpecifier` / `NamespaceImport` / `ImportClause` 的 `isTypeOnly` 标志，剥离运行时值空间。单测覆盖 `export * as mod`↔`export type * as mod`、`export { MyClass as Alias }`↔`export { type MyClass as Alias }` 与 `export type { MyClass }`，真实 Git Worktree CLI 写事务 E2E 触发 `rolled_back` + `BREAKING_PUBLIC_API_CHANGE`。
3. **身份版本升级与缓存失效**：`TS_PUBLIC_API_IDENTITY_VERSION` 由 `"ts-identity-1.3"` 升至 `"ts-identity-1.4"`（自动同步 `factContextFingerprint`）；已验证 `ts-identity-1.1` / `1.2` / `1.3` vs `1.4` 触发 `IDENTITY_VERSION_MISMATCH` 与 `computeProjectUnitConfigFingerprint` 缓存指纹失效，并同步 `tests/languages/portContract.test.ts`、`tests/e2e/triLanguagePublicApi.e2e.test.ts` 与 `ARCHITECTURE.md` §3.3。

### 门禁验证记录（最终候选实测）

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm run lint:arch` | 0 | `✔ no dependency violations found (390 modules, 2446 dependencies cruised)` |
| `npm run lint` | 0 | 0 problems（全部新建与修改生产文件 ≤ 296 有效行、函数 ≤ 70、复杂度 ≤ 15） |
| `npm run typecheck` | 0 | `tsc --noEmit` 无输出 |
| `npm run build` | 0 | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 无输出（先于测试执行） |
| `npm test`（默认并发） | 0 | `Test Files 106 passed (106)` / `Tests 504 passed \| 1 skipped (505)`，145.90s（1 skipped 为既有 M27 场景 4 本机缺外部 linter 诚实跳过） |
| `npm run test:coverage` | 0 | `Test Files 106 passed (106)` / `Tests 504 passed \| 1 skipped (505)`，381.54s；全局 Statements 84.61% (14666/17332) / Branches 71.96% (9899/13755) / Functions 93.22% (2615/2805) / Lines 86.45% (13997/16189)，10 核心目录门槛全绿 |

### 回退方法

按提交逆序 `git revert` 本次 R2v2 定向返修分片提交即可无损回退；无新增长生命周期资源或后台进程；未触碰 `tests/regression/baseline/*.json` 或 7 份未跟踪 Markdown 文档。

---

## R2v 定向返修（`R2v-01`～`R2v-06` + `ts-identity-1.3`）

> 起始提交 `9a83ded`。针对 R2v 独立复验检出的 6 项问题（2 个 P0、2 个 P1、2 个 P2）逐项先补 fail-to-pass 回归测试并复现原始失败，再修根因并按 B4 拆分为高内聚子模块；不重做 03～05 整项，不削弱任何既有断言或回归基线。

### 6 项修复摘要（修前失败 → 修后通过）

1. **`R2v-01`（P0 · 工作区类 / 泛型类 / 泛型接口 / 泛型别名结构展开）**：
   - **修前失败**：`tsTypeCanonicalizer.ts` 对带 `ts.ObjectFlags.Reference` 的类/泛型类/泛型接口直接返回裸名（`Box` / `GenIface<T>`），删光实例成员静默放行；泛型类型别名缺少声明类型参数约束/默认。
   - **修后结果**：按 B4 拆出 `tsTypeMemberCanonicalizer.ts` 与 `tsNamespaceCanonicalizer.ts`（全文件 ≤ 350 有效行、函数 ≤ 70、复杂度 ≤ 15），在 `tsTypeCanonicalizer.ts` 中区分外部/标准库具名引用与工作区类/接口结构展开（编码声明类型参数约束与默认、保留 `<cycle:...>` 与 `activeTargets` 防环及节点/深度预算），并经 `canonicalizeTsDeclaredSymbol` 为泛型类型别名补齐类型参数。`Box`、`GenClass`、`GenClassMembers`、`GenIface`、`GenAlias`、`RecursiveBox` 全部被 `PublicApiGate` 拦截为 `BREAKING_PUBLIC_API_CHANGE`。
2. **`R2v-02`（P0 · `export * as ns` 覆盖混合模块与纯类型模块的类型导出）**：
   - **修前失败**：`export * as ns from "./payment.ts"` 将整文件计入 `coveredNamespaceModules`（`uncoveredExports: []`），但 `describePublicExport` 仅遍历值空间，删除 `export interface` / `export type` 零披露静默放行。
   - **修后结果**：`tsNamespaceCanonicalizer.ts` 的 `renderModuleNamespace` 经 `checker.getExportsOfModule` 联合序列化模块的值空间与类型空间（`value` / `type` / `value-and-type` / 嵌套 `namespace`，未解析别名 fail-closed 返回 indeterminate），`tsPublicApiExportDescriptor.ts` 接入 `ValueModule | NamespaceModule` 分支。混合模块与纯类型模块经 `export * as ns` 暴露时删除 `interface`/`type` 均触发 `BREAKING_PUBLIC_API_CHANGE`。
3. **`R2v-03`（P1 · 消除模块符号宿主路径泄漏与 `public_api` Evidence 脱敏）**：
   - **修前失败**：TS 对模块命名空间符号 `symbol.getName()` 返回带引号宿主绝对路径（`"C:/.../src/payment"`）并写入 `comparisonSignature`，导致含 `export * as ns` 的项目在真实 Git Worktree 写事务中加一行无害注释即 100% 误回滚；且 `verificationSanitizer.ts` 仅浅拷贝 `public_api` 的 `added`/`removed`/`changed`，导致主仓与沙箱绝对路径泄漏到持久化 Evidence。
   - **修后结果**：`resolveCanonicalSymbolName` 将工作区模块符号映射为无宿主路径的 `module("<workspacePath>")` 并对 `renderLeaf` 经 `managedProject.sanitizeText` 兜底；`verificationSanitizer.ts` 新增 `sanitizePublicApiDetails` 对 `added`/`removed`/`changed` 全部签名与比较签名字段脱敏。跨目录快照逐字节相等，真实 Git Worktree 写事务加无害注释 `committed` + `public_api: passed`，破坏性改动 `rolled_back` 且 `app.getEvidence` 零主仓/沙箱路径泄漏。
4. **`R2v-04`（P1 · 语义 `readonly` 识别：`Readonly<T>` / 映射类型 / `as const`）**：
   - **修前失败**：`isReadonlyProperty` 仅检查声明 AST `ts.ModifierFlags.Readonly`，漏检 `Readonly<T>`、`{ readonly [K in keyof T] }`、`{ -readonly [K in keyof T] }` 与 `as const` 对象。
   - **修后结果**：`tsTypeMemberCanonicalizer.ts` 新增 `collectPropertyReadonlyMap`（通过公开 `checker.typeToTypeNode` 读取解析后 `TypeLiteralNode` 的语义 `ReadonlyKeyword` 并递归采集继承基类，结合只读 getter 与声明修饰符，零 `any`、零 `@ts-ignore`）；未实例化泛型映射类型回退规范渲染。覆盖 `Readonly<T>` 双向、映射 `readonly` / `-readonly`、`as const` 与嵌套 `as const` 单测及真实 Worktree 写事务回滚。
5. **身份版本升级与缓存失效**：`TS_PUBLIC_API_IDENTITY_VERSION` 由 `"ts-identity-1.2"` 升至 `"ts-identity-1.3"`，`tsAnalysisSession.ts` 的 `factContextFingerprint` 自动更新；已验证 `ts-identity-1.1` / `ts-identity-1.2` vs `1.3` 触发 `IDENTITY_VERSION_MISMATCH` 与缓存指纹失效，并同步 `portContract.test.ts`、`triLanguagePublicApi.e2e.test.ts` 与 `ARCHITECTURE.md` §3.3。
6. **`R2v-05`（P2 · `package.json` `exports` subpath 键 `*` 通配符 fail-closed）**：`packageExportsResolver.ts` 在 `resolveSubpathEntries` 中拦截含 `*` 的 subpath 键（如 `{ "./*": "./src/index.ts" }`）并输出 limitation，在 `auto`/`package-exports`/`all-exports` 三模式均返回 `PUBLIC_API_SCOPE_INDETERMINATE`（`explicit-entries` 仍可用）。
7. **`R2v-06`（P2 · MCP/CLI 作用域参数单源收敛与导出清理）**：`adapters/contracts/publicApiScopeArgs.ts` 新增共享组合校验 `validatePublicApiScopeCombination`，`adapters/mcp/schemas/{common,patchSchemas,refactorSchemas}.ts` 复用 `PUBLIC_API_SCOPE_MODES` 与 `validatePublicApiScopeCombination`（消除 MCP 硬编码副本），并从 `adapters/contracts/public.ts` 移除零外部消费者的 3 个导出（`isPublicApiScopeMode`、`PublicApiScopeParseResult`、`RawPublicApiScopeInput`），与 `ARCHITECTURE.md` §3.4 同步。

### 门禁验证记录（最终候选实测）

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm run lint:arch` | 0 | `✔ no dependency violations found (389 modules, 2444 dependencies cruised)` |
| `npm run lint` | 0 | 0 problems（全部新建与修改生产文件 ≤ 350 有效行、函数 ≤ 70、复杂度 ≤ 15） |
| `npm run typecheck` | 0 | `tsc --noEmit` 无输出 |
| `npm run build` | 0 | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 无输出（先于测试执行） |
| `npm test`（默认并发） | 0 | `Test Files 106 passed (106)` / `Tests 501 passed \| 1 skipped (502)`，129.47s（1 skipped 为既有 M27 场景 4 本机缺外部 linter 诚实跳过） |
| `npm run test:coverage` | 0 | `Test Files 106 passed (106)` / `Tests 501 passed \| 1 skipped (502)`，430.23s；全局 Statements 84.60% (14596/17251) / Branches 71.94% (9822/13653) / Functions 93.09% (2602/2795) / Lines 86.45% (13930/16113)，10 核心目录门槛全绿 |

### 回退方法

按提交逆序 `git revert` 本次 R2v 定向返修分片提交即可无损回退；无新增长生命周期资源或后台进程；未触碰 `tests/regression/baseline/*.json` 或 7 份未跟踪 Markdown 文档。

---

## Batch B 补验与返修（R2-01 测试接管 + B1～B4 + R2 未测项补齐）

> 起始提交 `b11f9e2`（R2-01 主修复）。接管工作树中已核验的两条 R2-01 CLI 测试（blob `2deee254e292e52b9f5fa063fcb6db7a7897e66a`），在不重做 01～05、不覆盖 `b11f9e2` 的前提下，先在未改 `src/` 状态下逐项复现 B1～B3，再实施根因修复、B4 语义收敛与 R2 未测项补齐；顺手修复 `R1v2-02`（下文 `## R1 返修记录` 中重复的 `### 回退方法` 标题）。

### B1～B3 复现结论与根因修复

1. **B1（05 / R2v · D-01，复现成立 → 已修根因）**：
   - **修复前可观察失败**：`payment.ts` 导出 `pay`、`refund`、`cancel`，`index.ts` 仅再导出 `pay`；`tsPublicApiCollector.ts` 原按文件级 `declaringFiles` / `coveredFiles` 判定覆盖，导致 `src/payment.ts` 整文件被视作已覆盖，`coverage.uncoveredExports` 返回 `undefined`（未披露 `refund`/`cancel`），删除 `refund` 时 `auto` 静默放行；且多个逻辑键共享同一文件时 `protectedCount` 直接取 `exports.length`，会大于或虚增逼近 `discoveredCount`。
   - **修复后结果**：`src/languages/typescript/analysis/tsPublicApiCollector.ts` 改为按实际导出符号绑定（沿别名链追踪 `coveredSymbols` + `coveredBindings` + `export * as ns` 模块集合）精确判定覆盖，并按去重入口绑定数计算 `protectedCount`；`src/modules/verification/gates/publicApiGate.ts` 的 `candidateExportKeys` 同时纳入 `reExportSource` 绑定避免提升至入口时误报删除；`src/workflows/evidence/verificationSanitizer.ts` 补齐 `public_api` 的 `coverage.limitations` 与 `incomparableDetail` 脱敏。覆盖部分再导出、别名再导出、全量再导出、多键覆盖率及 CLI/MCP/脱敏证据端到端验证。
2. **B2（04 / R2v · D-02，复现成立 → 已修根因）**：
   - **修复前可观察失败**：`tsTypeCanonicalizer.ts` 将 `[string, number]` 与 `readonly [string, number]` 均规范为 `'[string, number]'`；忽略 `TupleType.elementFlags` 导致 `[string, number?]` 与 `[string, number | undefined]`、`[string, ...number[]]` 与 `[string, number]` 均静默判等；且 `checker.isArrayType()` 在 TS 6 中对 `readonly string[]` 也返回 `true`，导致 `readonly string[]` 与 `string[]` 均规范为 `'(string)[]'`。
   - **修复后结果**：`tsTypeCanonicalizer.ts` 新增 `renderTuple` 编码 `target.readonly` 与逐元素 `ts.ElementFlags`（Required / Optional / Rest / Variadic，未知/不完整标志 fail-closed 返回 indeterminate），并在 `isArrayType` 之前识别标准 `ReadonlyArray` 编码为 `readonly (T)[]`；保持顺序敏感与节点/深度预算。TS 身份版本由 `ts-identity-1.1` 升级为 `ts-identity-1.2`，`tsAnalysisSession.ts` 暴露 `factContextFingerprint: TS_PUBLIC_API_IDENTITY_VERSION` 使缓存键自动失效；已补 `IDENTITY_VERSION_MISMATCH` 拒比、缓存指纹变化与 `portContract.test.ts` 回归。
3. **B3（04/05 / R2v · D-01，复现成立 → 已修根因）**：
   - **修复前可观察失败**：`all-exports` 完全跳过 `package.json` `exports` 且在冻结重解析中豁免缺失检查，`logicalEntries` 仅含 `['./src']`，删除 `./alias` 时严格模式反比 `auto` 漏放；真实包键 `./src` 与文件推导子路径 `./src` 共用同字串命名空间，删除 `exports` 后被 `src/index.ts` 回退掩盖；`packageExportsResolver.ts` 对缺 `default` 的条件导出（如 `{ development: "./src/index.ts" }`）、含 `null` 分支及非对象根 JSON 未 fail-closed。
   - **修复后结果**：新增 `src/languages/typescript/runtime/tsLogicalScope.ts`（同时满足 B4：`entryResolution.ts` 由 346 降至 252 有效行），文件推导子路径统一加 `module:` 前缀与真实包键（`.`/`./...`）严格不相交；`all-exports` 同时保护所有非测试源模块与基线声明的可判定公开键，冻结重解析强制保留基线包键且对源模块删除仍通过 diff 阻断；`packageExportsResolver.ts` 对缺 `default`、`null` 排除、多分支回退数组、非对象根 JSON 统一 fail-closed 输出 `PUBLIC_API_SCOPE_INDETERMINATE`（`auto` / `package-exports` / `all-exports` 一致拒绝，不冒充已验，并经 `API_SCOPE_EXPLICIT_ENTRIES_HINT` 仅提议真实可用的显式入口）；已补 `auto`/`package-exports`/`all-exports` 写事务回滚与搬迁正反测试及 CLI/MCP 客户端 `frozenScope` 禁伪造测试。
4. **R2 未测项补齐（含实测发现并修复的 Python 缺陷）**：
   - 新增不可读（目录 EISDIR）、非法 JSON、非对象 JSON `package.json` 测试（`packageExportsResolver.ts` 覆盖率 69.33% → 80.59% Stmts）。
   - 新增 Python 冻结入口删除正反测试与三语言（TS + Python + Go）合成混合仓 Public API E2E（`tests/e2e/triLanguagePublicApi.e2e.test.ts`）。实测发现 `src/languages/python/verification/pythonApiScope.ts` 的 `resolveFrozenDefaultEntries` 在候选删除最后一个基线入口时直接返回 `PUBLIC_API_ENTRY_NOT_FOUND`（`inconclusive`）而非检查缺失基线入口返回 `PUBLIC_API_SCOPE_ENTRY_REMOVED`（`failed` / `BREAKING_PUBLIC_API_CHANGE`），已修根因并验证转绿（`pythonApiScope.ts` 覆盖率 77.08% → 91.30% Stmts）。

### 门禁验证记录（最终候选实测）

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm run lint:arch` | 0 | `✔ no dependency violations found (387 modules, 2432 dependencies cruised)` |
| `npm run lint` | 0 | 0 problems（全部修改生产文件 ≤ 325 有效行、函数 ≤ 70、复杂度 ≤ 15） |
| `npm run typecheck` | 0 | `tsc --noEmit` 无输出 |
| `npm run build` | 0 | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 无输出（先于测试执行） |
| `npm test`（默认并发） | 1 | `Test Files 2 failed \| 104 passed (106)` / `Tests 2 failed \| 493 passed \| 1 skipped (496)`，165.01s；两例失败均为既有 B5/A-05 Windows 高并发子进程超时/EPERM（`tests/cli/cli.e2e.test.ts:106` 15s 超时；`tests/languages/python/pythonAnalysis.integration.test.ts:330` 30s 超时 + `afterEach` `EPERM`）；隔离单跑该两文件 `2 passed (2) / 10 passed (10)`（31.13s，退出码 0），**未用受限并发覆盖默认失败结论** |
| `npm run test:coverage` | 0 | `Test Files 106 passed (106)` / `Tests 495 passed \| 1 skipped (496)`，467.45s；全局 Statements 84.69% / Branches 71.94% / Functions 93.17% / Lines 86.50%，10 核心目录门槛全绿 |

### 回退方法

按提交逆序 `git revert` 本次 Batch B 分片提交即可无损回退；无新增长生命周期资源或后台进程；未触碰 `tests/regression/baseline/*.json` 或未跟踪文档。

---

## M29：API 保护范围与应用型项目预检（任务 05）

> 起始提交 `a901591`（覆盖率并发封顶）。切片 **29.1 / 29.5（全链路）/ 30.1（入口解释）**；覆盖 **D-01、D-04、D-15**。
> 本记录由**第三续接实施子 Agent**完成：part 1（`cd1cc8b`，55 文件）与 part 2（`4be64ba`，15 文件）已实现并提交主体。本轮**先验收审计、后补齐缺口**：新增 6 个验收证据测试、补 1 个契约冻结键、修正 1 处 D-14 归属转录错误，**未重写任何已交付实现**。

### 交付范围

- **`src/languages/typescript/runtime/entryResolution.ts`（新建）**：TS Public API 入口解析唯一所有者——四个 index 候选（含 `.tsx` / `.mts` / `.cts`）、显式入口、冻结逻辑范围重解析；候选删除基线入口 → `PUBLIC_API_SCOPE_ENTRY_REMOVED` fail-closed，`all-exports` 的删除以 diff removed 呈现。
- **`src/languages/typescript/runtime/packageExportsResolver.ts`（新建）**：零执行只读解析 `package.json` `exports` 到项目内 TS 源文件入口；条件 / 通配符 / dist 映射输出 limitations（不可静态确定即要求显式入口）。
- **`src/languages/contracts/apiScopeTypes.ts`（新建）**：五模式范围契约唯一真相源——`ApiScopeMode` / `ApiScopeRequest` / `ResolvedApiScope`（冻结**逻辑**范围，客户端禁止提供 `frozenScope`）/ `ApiCoverage`（只有计数 + limitations + 点名 `uncoveredExports`，未知总数绝不换算百分比）/ `normalizeApiScopeSelection()`（参数互斥裁决）/ `API_SCOPE_CALLABLE_HINT`（错误中提议的每个参数真实可调用）。
- **`src/adapters/contracts/publicApiScopeArgs.ts`（新建）**：CLI `--public-api-mode` / `--entry-files` 与 MCP `publicApiMode` / `entryFiles` 共享参数唯一真相源；空数组、越界、跨项目、模式冲突在入口即拒绝（零写入）。
- **`src/languages/{go,python}/verification/{goApiScope,pythonApiScope}.ts`（新建）**：Go / Python 保护范围生产者（逻辑包导入路径 / 模块 id；application 与缺入口 fail-closed）。
- **`src/modules/verification/gates/publicApiScopeDisclosure.ts`（新建）**：纯披露计算——默认 `auto` 点名入口外未覆盖导出（含「删除时仍未覆盖」警示），绝不把窄范围放行伪装成全覆盖。
- **`src/modules/verification/gates/publicApiGate.ts`**：范围缺口 → 独立 verify `skipped`（点名缺口 + 可用参数 + 写事务影响）/ diff 模式 `inconclusive`；`application` → `skipped`（`PUBLIC_API_APPLICATION_MODE`）；`ENTRY_REMOVED` → `failed` + `BREAKING_PUBLIC_API_CHANGE`；不可比原因映射沿用任务 04。
- **`src/workflows/execute-safe-step/{preflightCheck,baselineCapture}.ts`**：必需 Public API 门禁而范围不可解析 → **任何工作树写入之前** `blocked`（零写入）；application 附 `APPLICATION_MODE_BLOCK_NOTE`（策略允许 AND 已通过替代验证绑定尚不可用）。
- **全链路接线**：`verify-workspace/verifyWorkspace.ts`、`verificationProviderFactory.ts`、`adapters/cli/{analysisCommands,patchCommand,refactorCommand,refactorArgs,schemas}.ts`、`adapters/mcp/schemas/*` 与工具入口透传 scope；`tsPublicApiCollector.ts` 与 `renamePublicApiCheck.ts` 共用 `entryResolution`；快照 `schemaVersion` 2.0 → 3.0（新增 `scope` + `coverage`）。
- **测试（part 1–2）**：`tests/adapters/publicApiScopeSurface.e2e.test.ts`（7 例，真实 `runCli` + 真实 MCP 协议，证明提议参数可调用且非法输入零写入拒绝）、`goVerification.test.ts` 冻结逻辑范围（同包新文件可比较 / 删包与删显式入口 fail-closed）、`buildSelectionCache.test.ts` 预检 `blocked` 零写入、回归清单更新。
- **测试（本轮补齐）**：`publicApiAndDiagnostics.test.ts` +4 例（application 拒绝 / 条件 dist 导出 `PUBLIC_API_SCOPE_INDETERMINATE` + 可调用参数 / TSX index 自动发现 / 显式多入口冻结范围：删入口 fail-closed、包内新文件仍可比较）；`publicApiGate.test.ts` +1 例 application `skipped` 并强化既有 skipped 用例的「点名缺口 + 写事务影响」断言；`executeSafeRefactorStep.unit.test.ts` +1 例 application 预检 `blocked` 零写入（`sandboxBeginCalls` / `applyCalls` / 候选会话均为 0）；`portContract.test.ts` `FROZEN_COVERAGE_KEYS` 补 `uncoveredExports`（与 D-01 披露契约对齐）。
- **文档**：`ARCHITECTURE.md` 新增 §3.4（范围契约 / 入口解析所有权 / 预检阻断与披露），§3.3 同步快照 3.0。

### 门禁验证记录（本轮最终改动后实测）

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm run lint:arch` | 0 | `✔ no dependency violations found (386 modules, 2421 dependencies cruised)` |
| `npm run lint` | 0 | 0 problems |
| `npm run typecheck` | 0 | `tsc --noEmit` 无输出 |
| `npm run build` | 0 | 无输出（先于测试执行，保证编译产物 E2E 使用新鲜 `dist/`） |
| `npm test`（首跑） | 1 | `Test Files 2 failed \| 103 passed (105)` / `Tests 2 failed \| 479 passed \| 1 skipped (482)`，92.22s。两例失败**均为 A-05 宿主抖动类**：`tests/cli/cli.e2e.test.ts` `TestTimeoutError: Test timed out in 15000ms`；`tests/languages/python/pythonAnalysis.integration.test.ts` `TestTimeoutError: Test timed out in 30000ms` + 清理临时目录 `EPERM, Permission denied` |
| `npx vitest run --maxWorkers=4`（A-05 协议复跑一次） | 0 | `Test Files 105 passed (105)` / `Tests 481 passed \| 1 skipped (482)`，178.09s |
| `npm run test:coverage` | 0 | `Test Files 105 passed (105)` / `Tests 481 passed \| 1 skipped (482)`，285.15s；全局 Statements 84.51% / Branches 71.74% / Functions 92.93% / Lines 86.34%，全部目录门槛过线 |

任务 05 改动目录覆盖率（S / B / F / L）：`modules/verification` 98.5 / 90.76 / 100 / 98.5（`publicApiGate.ts` 94.82 / 72.91 / 100 / 94.73，`publicApiScopeDisclosure.ts` 100 / 91.66 / 100 / 100，`publicApiDiff.ts` 97.59 / 92.15 / 100 / 97.53）；`languages/go/verification` 86.85 / 65.73 / 98.61 / 93.3（`goApiScope.ts` 90 / 78.12 / 100 / 89.28）；`languages/python/verification` 83.63 / 65.29 / 95.14 / 88.47（`pythonApiScope.ts` 77.08 / 62.5 / 83.33 / 77.77）；`languages/registry` 100 / 100 / 100 / 100；`languages/typescript/runtime` 82.92 / 69.04 / 88.23 / 83.07（`entryResolution.ts` 91.48 / 81.81 / 90.47 / 92.39，`packageExportsResolver.ts` 69.33 / 62.74 / 85.71 / 70.27）；`languages/typescript/analysis` 85.43 / 68.79 / 95.95 / 87.97（`tsPublicApiCollector.ts` 95.77 / 75 / 100 / 95.52）；`languages/typescript/transforms` 84.8 / 74.17 / 96.61 / 84.72；`adapters/contracts` 94.16 / 78.57 / 100 / 94.16（`publicApiScopeArgs.ts` 96.15 / 95 / 100 / 96.15）；`workflows/execute-safe-step` 87.07 / 78.17 / 94.78 / 87.9。

> 说明：覆盖率配置沿用既有排除规则（`*Types.ts` / `public.ts` 等不计行），故 `apiScopeTypes.ts` 无独立覆盖行；**未改任何门槛、`vitest.config.ts`、`testTimeout` 或 `npm test` 脚本**。`skipped` 的 1 例仍为 M27 场景 4（本机无 `oxlint`/`ruff`/`golangci-lint` 的诚实跳过），未报成 passed。全量门禁在本轮全部代码/测试改动之后执行；其后的 `PROGRESS.md` / `ARCHITECTURE.md` 文档编辑另以定向复跑验证（`arch-guard` + `architectureAssessment` + `regressionBaseline` 共 3 文件 54 测试，退出码 0）。

### 与计划/契约的偏离（逐条理由）

1. **A-06：D-01 `ts-deep-export-delete` 期望重述（待 R2 裁决）**。任务 01 原期望为默认 auto 下 `rolled_back` + `BREAKING_PUBLIC_API_CHANGE`；冻结的 M29 决策表（`FASC-M28-M34-PLAN.md` 第 124 行「默认 auto 报告入口外导出未覆盖；严格 all-exports 对删除深层模块负责」、第 126 行「严格范围阻断、窄范围明确披露」）把责任一分为二。本任务把期望重述为 `committed` + `public_api: passed` + `uncoveredExports` 点名 `src/deep/beta.ts::beta` / `::gamma`（**按设计提交但显式披露**），并新增同夹具伴生用例 `ts-deep-export-delete-all-exports`（同一删除在 `all-exports` 下 `rolled_back` + `BREAKING_PUBLIC_API_CHANGE`）钉住阻断半边。冻结基线 JSON 逐字节保留为「静默漏放」历史证据；这是期望重述而非断言削弱，**pending R2 adjudication（issue A-06）**。
2. **M15 脱敏断言调整（供 R2 复核）**。`tests/workflows/sandbox-maintenance/maintenanceAndRollback.e2e.test.ts` 的泄漏探针从导出名 `FLAT_FEE` 改为私有源标记 `PRIVATE_RATE_MARKER` + 字面源文本行（`export const FLAT_FEE` / `import { FLAT_FEE } from "./fee.ts"`），同时**正向断言**披露身份 `src/fee.ts::FLAT_FEE` 必须存在。理由：M29 窄范围披露契约要求按名点名未覆盖导出，而导出名是结构化 API 元数据（证据本就携带 added/removed/changed 导出名），继续以导出名为泄漏探针会与披露契约直接冲突。脱敏意图（目标仓**原始源码内容**与宿主绝对路径绝不进入证据）由私有标记 + 源文本探针保留并加强。
3. **D-14 归属修正**。`ts-mixed-value-and-type-import`（defect 与 control）`ownerTask` 05 → 10，defect 的 `ciPromotion.afterTask` 05 → 10；control 的 `afterTask` 保持 01（任务 01 已提升进常规 CI，不得降级）。依据：`FASC-AGENT-PROMPTS.md` 任务表第 93 行（任务 05 = D-01/D-04/D-15）与第 98 行（任务 10 = D-11/D-13/D-14/D-19）、计划切片 32.1/32.2。`expected` / `role` / 断言零改动；原 05 为任务 01 转录错误。
4. **application 替代验证绑定未实施（属任务 08）**。显式 `application` 目前一律 fail-closed：独立 verify `skipped`（API 未执行），必需写事务 `blocked`。决策表「仅在策略允许且已指定替代验证时可进入事务，替代证据未通过不能合并」中的证据绑定能力由任务 08（切片 29.5 替代验证复验 / 30.5）交付；在此之前相关事务保持阻断，无静默降级。
5. **30.1 仅实施「入口解释」部分**。skipped/blocked 信息点名缺口、可用参数（`API_SCOPE_CALLABLE_HINT`）与写事务影响；完整 `doctor --explain-gates` 属任务 06，本轮未实施。
6. **`buildSelectionCache.test.ts` 期望更新为更强拒绝**。`BUILD_CONTEXT_UNRESOLVED` 从任务 03 的 `rolled_back`（浪费一次工作树写入后回滚）改为预检 `blocked`（零写入、无 gate report）——写拒绝语义严格更强，非放宽。

### 未采集项 / 遗留风险

- **`packageExportsResolver.ts` 覆盖率偏低**（69.33 / 62.74 / 85.71 / 70.27）：未覆盖 unreadable / 非法 JSON `package.json` 与非法 workspace path 分支；目录级门槛过线，本轮未新增专门夹具。
- **`pythonApiScope.ts` 部分冻结重解析分支无专门 Python 夹具**（77.08 / 62.5 / 83.33 / 77.77；目录聚合过线）。Go 侧已有完整冻结逻辑范围正负向证据。
- **A-05 宿主抖动仍在**：`npm test` 默认并发下子进程 E2E 偶发超时/EPERM（本轮首跑 2 例，均为 timeout 类），按协议 `--maxWorkers=4` 复跑一次全绿；两次结果均如实记录于上表。
- **未做真实多语言仓库端到端采集**：验收证据为隔离临时夹具 + 回归清单 + 真实 CLI/MCP 协议 E2E。
- **应用型项目替代验证证据绑定（任务 08）未交付**：依赖该证据的事务在此之前保持阻断。

### 回归用例提升（任务 05）

| caseId | 缺陷 | 修复前（冻结基线 `1c2a168`） | 修复后 | 状态 |
|---|---|---|---|---|
| `ts-deep-export-delete`（D-01） | 深层导出删除静默漏放 | `committed` + `public_api: passed` + **零披露** | `committed` + `passed` + `uncoveredExports` 点名 beta/gamma + 窄范围警示（A-06 重述） | **promoted** |
| `ts-deep-export-delete-all-exports`（新增伴生） | — | — | 同一删除在 `all-exports` 下 `rolled_back` + `BREAKING_PUBLIC_API_CHANGE` | **promoted** |
| `ts-missing-entry`（D-04） | 缺入口浪费写入后回滚 | `inconclusive` + `rolled_back`（`VERIFICATION_INCONCLUSIVE`） | 预检 `blocked` + `PUBLIC_API_ENTRY_NOT_FOUND`，零写入、无 gate report | **promoted** |
| `ts-missing-entry-control` | — | 显式入口 `committed` | 期望强化：仍 `committed` 且必须披露 `src/helper.ts::helper` 未覆盖 | control（随主用例强化） |
| `ts-missing-entry-cli-phantom-option`（D-04/D-15） | — | 任务 02 已提升 | 本轮未降级、期望未改 | promoted（任务 02） |

清单现状：**28 用例 = 8 promoted / 14 control / 6 defect**。剩余 defect 与归属：`patch-distant-two-lines`（09）、`ts-mixed-value-and-type-import`（本轮修正为 10）、4 例 D-14 全局脚本用例（10）。`tests/regression/baseline/*.json` **逐字节未改动**。

---

## M28.4：让 API 比较认逻辑身份，保持跨语言隔离（任务 04）

> 起始提交 `1fe3045`（任务 03 记录）。切片 **29.2 / 29.4 / 29.5（比较器）**；覆盖 **D-02、D-03（身份部分）**。
> 本记录由**续接实施子 Agent**完成：上一位任务 04 实施 Agent 在 150 轮上限中止，留下 22 个已改文件 + 6 个新增未跟踪文件（**全部未提交**）。本轮**先审计后补齐，未重写已完成部分**：补完唯一未接线的 TS 生产者调用、修掉 2 条 ESLint 错误、判定 1 条回归漂移为「预期修复」并提升、修正 1 条任务 03 遗留期望，再补 3 组验收证据测试。

### 交付范围

- **`src/languages/contracts/publicApiIdentity.ts`（新建）**：`PublicExportIdentity { projectId, scopeId, qualifiedName }` 与 `UnifiedPublicApiIdentityVersion` 的唯一真相源；显式声明定位信息（入口文件 / 声明文件 / 重导出来源）**不属于**身份三元组。
- **`src/languages/contracts/unifiedModelTypes.ts` / `public.ts`**：快照升到 `schemaVersion: "2.0"`，新增 `identityVersion` 与逻辑 `scopeFingerprint`；导出条目新增 `comparisonSignature: string | null` + `comparisonIndeterminateReason: string | null` + `identity`；`signature` 明确降级为「仅展示、绝不判等」。
- **`src/languages/typescript/analysis/tsTypeCanonicalizer.ts`（新建）**：从 `ts.Type` 图推导比较值——联合成员逐个规范化后按规范值排序；交叉 / 元组 / 类型实参 / 调用与构造签名列表（重载）/ 参数列表**保序**；对象属性按名排序但保留 `?` 与 `readonly`；字面量保留原文；`TS_CANONICAL_TYPE_MAX_NODES` / `TS_CANONICAL_TYPE_MAX_DEPTH` 预算耗尽返回显式不确定原因。**零文本分隔符切分与排序**。
- **`src/languages/typescript/analysis/tsPublicApiExportDescriptor.ts`（新建）**：分离展示签名与比较签名；分类（value / type / value-and-type）；显式与隐式重导出来源解析；不透明具名接口按结构展开。
- **`src/languages/typescript/analysis/tsPublicApiCollector.ts`**：`resolveTsPublicSubpath()` 把入口文件映射为可导入子路径（`index.*` 收敛到所在目录）作为 `scopeId`；`TS_PUBLIC_API_IDENTITY_VERSION = "ts-identity-1.0"`；`scopeFingerprint` 取逻辑作用域集合而非物理文件列表。
- **`src/languages/typescript/analysis/tsAnalysisSession.ts`**：`capturePublicApi` 改为经 `capturePublicApiForSession()` 统一入口（补完上一位 Agent 未接线的最后一步，同时把 `createTsAnalysisFactsSession` 压回 70 有效行以内）。
- **`src/languages/go/verification/goPublicApiIdentity.ts`（新建）**：模块导入路径为作用域、接收者限定名为 `qualifiedName`（`(*Box[T]).Unwrap` 与 `(Box[T]).Unwrap` 永不塌缩）；`computeGoScopeFingerprint(modulePath, buildSelection)`；**`internal/` 包不做任何豁免**（未使用常量 `GO_INTERNAL_SCOPE_NOTE` 已删除，理由移入注释并由测试钉住）。
- **`src/languages/go/verification/goSignatureNormalizer.ts`（新建）**：Tier 0 AST 令牌规范化（去注释 / 去空白差异），指针接收者保持在比较签名中可见。
- **`src/languages/python/verification/pythonPublicApiIdentity.ts`（新建）**：可导入点分模块路径为作用域、导出别名为 `qualifiedName`；`entryFile` 与 `reExportSource` 保留为定位信息。
- **`src/modules/verification/domain/publicApiDiff.ts`**：**语言无关**比较器（零 `languageId` 分支）——`encodeIdentityKey()` 用 JSON 数组编码三元组（任何分隔符都无法制造碰撞）；**建 Map 之前**先做 fail-closed 校验：重复身份 → `IDENTITY_COLLISION`、比较签名不确定 → `SIGNATURE_INCONCLUSIVE`、schema / `identityVersion` / `scopeFingerprint` 不一致 → `SNAPSHOT_SCHEMA_MISMATCH` / `IDENTITY_VERSION_MISMATCH` / `SCOPE_INCOMPARABLE`、分析器或配置指纹不一致 → `TOOLCHAIN_MISMATCH`。
- **`src/modules/verification/gates/publicApiGate.ts`**：新增原因码映射 `API_IDENTITY_COLLISION` / `API_SIGNATURE_INCONCLUSIVE` / `API_SCOPE_INCOMPARABLE`；端口错误 `BUILD_CONTEXT_UNRESOLVED` 升为独立 `GateReasonCode`（`status` 仍为 `inconclusive`，写事务仍回滚）。
- **`src/modules/verification/{domain/verificationTypes.ts,public.ts,gateFallbacks.ts}` + `src/workflows/evidence/verificationSanitizer.ts`**：新增 `PublicApiIncomparableReason`、`PublicApiExportChange.identity` 与 before/after 比较签名、`PublicApiGateDetails.incomparableReason/incomparableDetail`，并纳入证据脱敏投影。
- **测试**：新增 `tests/languages/typescript/tsPublicApiIdentity.test.ts`（5 例）、`tests/languages/go/goPublicApiIdentity.test.ts`（2 例）、`tests/languages/python/pythonPublicApiIdentity.test.ts`（1 例）；扩充 `tests/modules/verification/publicApiGate.test.ts`（同作用域迁移放行 / 跨作用域拦截 / 同名不同接收者不互相覆盖 / 联合重排等价 / 同展示签名下的真实变更 / 重复身份拒绝 / 不确定签名拒绝 / 旧快照·版本漂移·作用域漂移拒绝 / 未决构建上下文）；`tests/languages/portContract.test.ts` 冻结 2.0 结构。
- **文档**：`ARCHITECTURE.md` 新增 §3.3「Public API 逻辑身份与比较表示（M28 任务 04）」。

### 门禁验证记录

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm run lint:arch` | 0 | `✔ no dependency violations found (379 modules, 2358 dependencies cruised)` |
| `npm run lint` | 0 | 0 problems |
| `npm run typecheck` | 0 | `tsc --noEmit` 无输出 |
| `npm test` | 0 | `Test Files 104 passed (104)` / `Tests 463 passed \| 1 skipped (464)` |
| `npm run build` | 0 | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 无输出 |
| `npm run test:coverage` | 0 | Statements 84.52%（13973/16531）、Branches 71.71%（9321/12998）、Functions 93.02%（2479/2665）、Lines 86.39%（13325/15424）；`modules/verification` 98.48 / 90.76 / 100 / 98.48（`publicApiDiff.ts` 100 / 95.74 / 100 / 100，`publicApiGate.ts` 97.61 / 80.55 / 100 / 97.56）；`languages/go/verification` 85.38 / 64.13 / 98.5 / 91.89；`languages/python/verification` 84.1 / 65.65 / 95.83 / 89；`languages/typescript/analysis` 85.35 / 68.5 / 95.29 / 88.04（`tsTypeCanonicalizer.ts` 84.17 / 66.91 / 100 / 91.79，`tsPublicApiExportDescriptor.ts` 93.24 / 76.05 / 100 / 94.52） |

> 说明：`npm test` 首次运行有 1 例编译产物 CLI 用例失败，原因是本轮先跑测试后跑 `npm run build`，`dist/` 为上一版本陈旧产物；`npm run build` 之后原样重跑全绿，**未改任何测试或配置**。上表为**最终一次**实测。

### 与计划/契约的偏离

- **`FASC-AGENT-PROMPTS.md` 任务 04 只授权核对切片 29.2 / 29.4 / 29.5**：因此 **29.1（TS 入口解析集中化）未实施**，`ts-deep-export-delete`（D-01）与 `ts-missing-entry`（D-04）的缺陷**仍然复现**，二者**保持 `role: "defect"` 未提升**（提升会把仍复现的缺陷写进必跑回归，属造假）。详见「回归用例提升」。
- **`BUILD_CONTEXT_UNRESOLVED` 门禁原因码**：任务 03 明确把「提升为独立 `GateReasonCode`」留给切片 29.5（任务 04）。本轮在 `gates/publicApiGate.ts` 完成映射，并同步把 `tests/languages/go/buildSelectionCache.test.ts` 的期望从 `PUBLIC_API_UNAVAILABLE` 改为 `BUILD_CONTEXT_UNRESOLVED`（**附注释说明**）；`status` 仍为 `inconclusive`、写事务仍 `rolled_back`，**未放宽任何阻断**。摘要中保留 `[BUILD_CONTEXT_UNRESOLVED]` 字样，使既有「摘要必须披露原因」的断言继续成立。
- **删除 `GO_INTERNAL_SCOPE_NOTE`**：该导出无任何消费者（死代码），理由改为生产者注释 + `goPublicApiIdentity.test.ts` 的实测定理。
- **`tsAnalysisSession.ts` 未新增函数**：`createTsAnalysisFactsSession` 超 70 有效行的根因是上一位 Agent 已写好 `capturePublicApiForSession()` 却未接线；接线后自然回到限内，**未用 `eslint-disable`、未放宽配置、未删逻辑**。

### 未采集项 / 遗留风险

- **深层导入保护范围未扩大（29.1）**：`ts-deep-export-delete`（D-01）仍以 `committed` 复现——入口文件未 re-export 的深层模块导出删除不会被 Public API 门禁拦截。归属**任务 05 / 29.1**。
- **缺入口仍硬阻断（29.1 / 30.1）**：`ts-missing-entry`（D-04）仍以 `inconclusive` + `PUBLIC_API_ENTRY_NOT_FOUND` 复现。归属**任务 05 / 30.1**。
- **`pythonPublicApiIdentity.ts` 覆盖率偏低**（58.33 / 16.66 / 75 / 66.66）：未覆盖的是「文件不在任何声明 source root 时的路径派生回退」（第 30–32 行）。目录级门槛仍过线；该回退路径属既有保守降级，未在本任务新增专门夹具。
- **TS 比较值的「等价性」边界**：规范值由 `ts.Type` 图推导，对联合成员顺序、对象属性顺序等价；对交叉 / 元组 / 重载 / 参数列表**敏感**（保守方向，只会多报不会漏报）。真实等价但顺序敏感的写法（例如交叉成员顺序）会被判为变更，属已知保守偏差。
- **未做真实多语言仓库端到端采集**：本轮验收证据为隔离临时夹具 + 回归清单，未新增真实三语言混合仓 E2E。

### 回归用例提升（任务 04）

| caseId | 缺陷 | 修复前（冻结基线 `1c2a168`） | 修复后 | 归属 |
|---|---|---|---|---|
| `ts-union-reorder`（D-02） | 联合重排误拒 | `rolled_back` + `public_api: failed` + `changed: ["src/index.ts::resolveBattle"]` | `committed` + `public_api: passed` + `changed: []` | 任务 04（**已提升为 `promoted`**） |
| `ts-union-reorder-control` | — | `failed` + `BREAKING_PUBLIC_API_CHANGE` | **不变**（仍阻断），证明规范化是「保等价」而非「忽略一切签名变化」 | 任务 04（随主用例同步） |
| `ts-deep-export-delete`（D-01） | 深层导出删除漏放 | `committed`（false negative） | **未修复**，仍复现冻结基线 | 任务 05 / 29.1（**保持 `defect`**） |
| `ts-deep-export-delete-control` | — | `failed` + `removed: ["src/index.ts::alpha"]` | **不变** | 任务 01 |
| `ts-missing-entry`（D-04） | 缺入口硬阻断 | `inconclusive` + `PUBLIC_API_ENTRY_NOT_FOUND` | **未修复**，仍复现冻结基线 | 任务 05 / 30.1（**保持 `defect`**） |
| `go-same-package-move`（D-03） | 同包迁移误拒 | `rolled_back` | `committed`（任务 03 已提升，本轮**未降级**、期望未改） | 任务 03（`promoted`） |
| `go-same-package-move-control` | — | `failed` + `BREAKING_PUBLIC_API_CHANGE` | **不变**（`added example.com/regression/lib::Bar` / `removed ::Foo`） | 任务 03 |
| `go-build-tag`（D-13） | `//go:build ignore` 文件进入依赖图 | 收录该文件 | 排除该文件（任务 03 已提升，本轮**未降级**、期望未改） | 任务 03（`promoted`） |

`tests/regression/baseline/*.json` **逐字节未改动**（`git status tests/regression/baseline` 为空）；仅 `tests/regression/manifest.json` 的 `ts-union-reorder` 的 `role`（`defect` → `promoted`）与 `notes`（补提升证据）更新。

---

## M28.3：先统一 Go 的有效构建文件集合（任务 03）

> 起始提交 `97cddf5`（任务 02 + R1 返修）。切片 **29.3 / 32.6（构建条件）**；覆盖 **D-03、D-13**。
> 本记录由**续接实施子 Agent**完成：上一位任务 03 实施 Agent 中止时留下 21 个已改文件 + 5 个新增未跟踪文件（门禁已绿但**未提交**）。本轮先本地提交保护既有成果（`ce661d5`），再逐条审计 5 项验收标准，最后补齐记录；**未重写已完成部分**。

### 交付范围

- **`src/languages/go/runtime/buildConditions.ts`（新建）**：规范化构建条件（GOOS / GOARCH / 去重排序标签 / cgo）的唯一持有者；`go/build.matchTag` 等价标签解析（OS / ARCH / `unix` / `cgo` / `gc` / `gccgo` / `go1.N` 发布标签）与 `go/build.goodOSArchFile` 等价平台文件名判定；`GO_BUILD_SELECTION_RULE_VERSION` 与 `formatGoBuildSelectionFingerprint()`。
- **`src/languages/go/runtime/buildTagExpression.ts`（新建）**：Tier 0 语法持有者——现代 `//go:build`（`||` / `&&` / `!` / 括号）与旧式 `// +build`（空格 OR、逗号 AND、`!` NOT、多行 AND）解析为同一 AST，三值逻辑（`true` / `false` / `unknown`）求值；无法解析一律返回 `null`，绝不猜测。
- **`src/languages/go/runtime/buildConstraints.ts`（新建）**：「该文件是否参与构建」唯一判定 `selectGoBuildFiles()`——只解析文件头注释段（重复 `//go:build`、约束与 `package` 之间缺空行、现代/旧式约束冲突均判为未决），产出 `GoBuildSelection { ruleVersion, conditions, fingerprint, decisions, includedFiles, unresolvedPaths, unresolvedConditions }`；**零字符串黑名单**（普通注释里出现 `ignore` 永不排除文件）。
- **`src/languages/go/runtime/goProjectContext.ts`**：`openGoProjectContext()` 消费扫描结果后**一次性**执行选择，只解析 `includedFiles`，并把 `buildSelection` 挂在上下文上供全部消费者读取；`goFileScanner.ts` 保持纯扫描（不含任何构建过滤）。
- **`src/languages/go/analysis/goAnalysisSession.ts`**：事实 / 符号 / 引用 / 切片全部读同一上下文；`buildGoLimitations()` 把未决条件写入 `limitations`；`factContextFingerprint` 暴露语言侧事实上下文指纹。
- **`src/languages/go/verification/goPublicApi.ts`**：存在未决条件时 `captureGoPublicApiSnapshot()` 直接返回 `BUILD_CONTEXT_UNRESOLVED`（Public API 证据不可用 → 写事务必需门禁不得通过）；`configFingerprint.options.buildSelection` 记录同一指纹；导出身份按模块导入路径（包级）而非物理文件。
- **`src/languages/go/public.ts`**：显式具名导出选择 API 与 4 个类型（零 `export *`、零第三方类型泄漏）；`GoLanguageAdapterOptions.buildConditions?` 允许显式 Tier 0 条件。
- **缓存键**：`src/languages/contracts/languagePorts.ts` 新增可选 `StaticAnalysisProviderPort.factContextFingerprint?`；`src/composition/createWorkflowPorts.ts` 派生注册表级摘要 `analysisContextFingerprintDigest`；`analyze-workspace` / `multiProjectAnalyzer` / `assess-architecture` / `plan-refactor` 把它作为 `buildProjectSnapshotCacheKey(..., extraConfigTag)` 折进持久化快照键；`src/adapters/mcp/{types,server,readCache,tools/readCacheHelper}.ts` 把它折进 MCP 只读缓存键；`src/modules/analysis/analysisEngine.ts` 登记 `BUILD_CONTEXT_UNRESOLVED`。
- **测试**：`tests/languages/go/buildConstraints.test.ts`（13 例纯静态判定矩阵）、`tests/languages/go/buildSelectionCache.test.ts`（3 例真实临时 Git 仓 E2E）、`tests/adapters/mcp/readCacheAndGuard.test.ts`（本轮补 1 例 MCP 读缓存跨语言上下文不串读的负向断言）。
- **文档**：`ARCHITECTURE.md` 新增 §3.2「Go 有效构建文件集合的唯一真相源」（唯一判定点 / Tier 0 零执行 / 新增端口字段与缓存键义务 / 未决即阻断）。

### 门禁验证记录

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm run lint:arch` | 0 | `✔ no dependency violations found (373 modules, 2330 dependencies cruised)` |
| `npm run lint` | 0 | 0 problems |
| `npm run typecheck` | 0 | `tsc --noEmit` 无输出 |
| `npm test` | 0 | `Test Files 101 passed (101)` / `Tests 446 passed \| 1 skipped (447)` |
| `npm run build` | 0 | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 无输出 |
| `npm run test:coverage` | 0 | `Test Files 101 passed (101)` / `Tests 446 passed \| 1 skipped (447)`；Statements 84.46%（13755/16284）、Branches 71.76%（9182/12794）、Functions 92.95%（2440/2625）、Lines 86.26%（13120/15209）；`src/languages/go/**` 门槛一次过线（`go/runtime` 87.32/76.40/97.22/89.97，`go/analysis` 86.44/72.97/93.18/90.90，`go/verification` 85.24/64.26/98.43/91.68；新增三文件 `buildConditions.ts` 89.21/77.06/92.30/97.33、`buildConstraints.ts` 92.98/91.76/100/94.11、`buildTagExpression.ts` 93.02/83.15/100/95.19） |

> 说明：第一次 `npm run test:coverage` 因本机负载出现 `tests/languages/python/pythonAnalysis.integration.test.ts` 的 30s 超时（该用例 spawn 编译产物 `dist/`，与任务 03 代码路径无关，`npm test` 同轮全绿）；未改任何阈值或超时配置，原样重跑后全绿。上表为**最终一次**实测。

### 与计划/契约的偏离

- **29.3 措辞「`goFileScanner.ts` 和 `goProjectContext.ts` 共用 `buildConstraints.ts`」**：实现为扫描器保持纯扫描（零构建过滤），选择只在 `openGoProjectContext()` 执行一次；全仓仅 `goProjectContext.ts` 调用 `scanGoProjectFiles()`，因此仍满足「唯一判定点、无第二真相源」，且避免扫描器与选择器互相依赖。
- **32.6 措辞「更新 `workflows/shared/analysisSnapshotCachePort.ts`」**：该文件**未改动**，改为复用其既有 `extraConfigTag` 参数把语言上下文指纹折进 `configFingerprintHash`，改动面更小且语义等价（缓存键仍含构建条件 + 规则版本）。
- **`BUILD_CONTEXT_UNRESOLVED` 门禁原因映射**：当前 `gates/publicApiGate.ts` 仍把该端口错误映射为 `PUBLIC_API_UNAVAILABLE` + `inconclusive`（摘要中保留 `BUILD_CONTEXT_UNRESOLVED` 字样，E2E 已断言 `rolled_back`）；把 `BUILD_CONTEXT_UNRESOLVED` 提升为独立 `GateReasonCode` 属切片 **29.5（任务 04）**，本任务未越界修改。

### 未采集项 / 遗留风险

- **显式构建条件尚未暴露到 CLI / MCP 入口**：生产装配 `src/composition/createLanguageAdapters.ts` 仍以 `createGoLanguageAdapter()` 默认（宿主平台映射）构造；显式 GOOS / GOARCH / 标签目前只能由嵌入方经 `createApplication({ languageAdapters })` 注入，无 CLI flag / MCP tool 入参。冷/热读切换验证在测试中经该注入路径完成。
- **`cgoEnabled` 默认 `true`**：未显式给定时按文档化默认值判定（不读取目标仓 `go env`，Tier 0 保持零执行）；若真实工具链 `CGO_ENABLED=0`，会把 `//go:build cgo` 文件多计入只读分析（偏保守，不会静默丢文件）。
- **Opt-in L2 死代码体检未走统一选择**：`goDeadCodeProvider` 仍由外部 `deadcode` 二进制自行判定包集合，属既有 Tier 1 外部工具路径，不在本任务 29.3 的「API / 引用 / 图 / 缓存」清单内。
- **`internal/` 可见性语义**：本任务只保证「`internal/` 包**保留在有效构建集合与只读分析**中」（已有断言）；「内部包仍检查消费者」属切片 **29.4（任务 04）**。

### 回归用例提升（任务 03）

| caseId | 缺陷 | 修复前（冻结基线 `1c2a168`） | 修复后 | 归属 |
|---|---|---|---|---|
| `go-same-package-move`（D-03） | 同包迁移误拒 | `rolled_back`（`removed lib/a.go::Foo` + `added lib/b.go::Foo`） | `committed` + `public_api: passed`（身份改为模块导入路径 `example.com/regression/lib::Foo`） | 任务 03（**已提升为 `promoted`**） |
| `go-same-package-move-control` | — | `failed` + `BREAKING_PUBLIC_API_CHANGE` | 阻断结论与原因码不变，diff 键改为包级 `example.com/regression/lib::Bar` / `::Foo` | 任务 03（随主用例同步） |
| `go-build-tag`（D-13） | `//go:build ignore` 文件进入依赖图 | `app/main.go -> lib/ignored.go` | 该文件被集中选择排除，依赖图与 Public API 快照均不含它 | 任务 03（**已提升为 `promoted`**） |

`tests/regression/baseline/*.json` **未改动**（冻结基线保持原样）；仅 `tests/regression/manifest.json` 的 `role` 与 control 期望 diff 键更新。

---

## M28.2：让 CLI 和 MCP 共用可发现的 Patch 契约（任务 02）

> 起始提交 `363a6920ea7c40f3545d7f37812f997947cf16c8`（任务 01 + A-01 返修）。切片 **28.3 / 28.4（入口守卫落地）/ 31.1 / 31.2**；覆盖 **D-08、D-15（首次使用成本）、D-04（CLI 幽灵参数）**。
> 本记录由**续接实施子 Agent**完成：上一位任务 02 实施 Agent 中止时留下 21 个已改文件 + 9 个新增未跟踪文件、`npm run typecheck` 8 处失败、4 个 e2e 套件仍断言旧 14 工具数。本轮**审计后补完，未重写已完成部分**。

### 交付范围

- **`src/adapters/contracts/`（新建，唯一入口契约真相源，仅经 `public.ts` 访问）**
  - `patchOperations.ts`：唯一 patch 操作联合 `patchOperationSchema`（`create` / `replace_full` / `edit_hunks` / `delete` 四个 `strictObject` 分支，`additionalProperties: false`）、`patchOperationsSchema`（`min(1)`）、`patchPolicySchema`、`PATCH_EXECUTION_MODES` / `PATCH_INTENTS` / `PATCH_OPERATION_KINDS`；结构化错误 `PatchInputIssue { pointer, code, message }`（`code ∈ INVALID_TYPE | UNEXPECTED_FIELD | VALUE_TOO_SMALL | UNKNOWN_OPERATION_KIND | INVALID_VALUE`）、`toJsonPointer(base, path)`（RFC 6901 `~0`/`~1` 转义）、`toPatchInputIssues(error, basePointer)`（`unrecognized_keys` 逐字段展开）、`parsePatchOperations(value, basePointer)`、`formatPatchInputIssues(issues)`。对 `modules/patching/public.ts` 仅 `type-only` 导入（由 `adapters-contracts-type-only` 强制）。
  - `patchContractDocument.ts`：`getPatchContractSchemaDocument()` / `getPatchContractExample()` / `formatPatchContractHelp()` **全部由同一组 Zod schema 对象派生**（`z.toJSONSchema(..., { io: "input" })`），禁止手写第二份形状。
  - `public.ts`：显式具名导出，**零 `export *`**，零 `ts-morph` / `node:fs` / Git CLI / MCP SDK 类型泄漏。
- **`src/adapters/cli/`**：`patchFileLoader.ts` 删除本地操作联合，改为消费 `parsePatchOperations`（数组短格式 base pointer `""`，对象外壳 base pointer `"/operations"`）；`--patch-file` 读取失败只回显 Node `error.code`（杜绝宿主绝对路径泄漏）；`patchCommand.ts` 追加由共享契约派生的 `--help` 尾部；新增 `schemaCommand.ts`（`fasc schema patch [--example] [--describe]`）与 `patchFingerprintCommand.ts`（`fasc patch fingerprint <workspace> <file> [--json]`）；`runCli.ts` 注册两条新命令；`types.ts` 扩 `CliApplication.readPatchFingerprint`。
- **`src/adapters/mcp/`**：`schemas/patchSchemas.ts` / `schemas/index.ts` 改为复用共享契约；`tools/patchTool.ts` 改为消费共享解析器；新增 `tools/patchContractTools.ts` 注册 `describe_patch_contract`（`candidateOperations?` → Schema + 示例 + 帮助 + 结构化 JSON Pointer 校验）与 `get_patch_fingerprint`（`workspacePath` / `filePath`）；`server.ts` 挂载。**MCP 工具数 14 → 16**（真实 `tools/list` 枚举确认）。
- **`src/workflows/patch-fingerprint/`（新建，只读用例）**：`types.ts`、`ports.ts`（`PatchFingerprintPort.readFingerprint`）、`readPatchFingerprint.ts`（`runReadPatchFingerprint`，路径经 `createWorkspacePath` 校验，零写入、零宿主绝对路径）、`index.ts` 具名导出。
- **`src/composition/`**：`createWorkflowPorts.ts` 新增 `createPatchFingerprintPort()`，**复用 `platform/fs/atomicWrite.ts` 的 `readFileFingerprintInsideBoundary`（边界读取 + CRLF→LF + UTF-8 + SHA-256 小写 hex）**，与 patch 写入侧逐字节一致；`createApplication.ts` 暴露 `readPatchFingerprint`。
- **架构守卫落地（28.4）**：`tests/architecture/arch-guard.test.ts` 新增 1 项，含 **7 个命中具体规则名的非法依赖夹具**（`adapters-contracts-isolation` / `adapters-contracts-type-only` / `no-core-import-adapters-contracts` / `no-adapters-contracts-deep-import` / `adapters-no-platform` / `no-direct-write-module-runtime-import` / `adapters-cli-no-mcp`）+ 1 个合法装配正例。
- **文档**：`README.md`（16 工具、`schema patch`、`patch fingerprint`、`--entry-files`）、`ARCHITECTURE.md`（目录拓扑、`adapters/contracts/` 依赖表、16 工具）、`AGENTS.md`（目录拓扑 + 共享入口契约守卫条款）、`.agents/skills/monolith-refactor/SKILL.md`（16 工具 + 两条新只读工具 + `apply_verified_patch` 精确联合说明）。

### D-04 CLI 幽灵参数修复（本轮补完）

`ts-missing-entry-cli-phantom-option` 的 PublicApiGate 报错要求传 `entryFiles`，但 `refactor patch` 不接受 `--entry-files`（基线 `1c2a168` 退出码 2 + `error: unknown option '--entry-files'`）。本轮在 `patchCommand.ts` 新增可重复 `--entry-files <path>`，经 `createWorkspacePath` 校验（拒绝绝对路径 / `..` 穿越 / 空段）后注入既有 `ExecuteSafeRefactorStepInput.publicApiEntryFiles`，并把 `buildPatchStepInput` 拆出 `resolveIntent` / `buildBlastRadiusPolicy` / `buildExecutionAuthorization` 以守住复杂度 ≤ 15。

| 项 | 修复前 | 修复后 |
|---|---|---|
| `ts-missing-entry-cli-phantom-option` | `exitCode: 2`，`stderr: "error: unknown option '--entry-files'"`，`stdoutStatus: null` | `exitCode: 0`，`stderr: ""`，`stdoutStatus: "dry_run_ready"`，`stdoutChangedLines: 1` |

### 任务 01 回归用例提升（逐个 caseId）

| caseId | 原 role | 新 role | 依据 |
|---|---|---|---|
| `patch-invalid`（D-08） | `defect` | **`promoted`** | 缺字段时 stderr 现含精确 `/operations/0/content` 与 `/operations/0/expectedBeforeFingerprint` JSON Pointer |
| `ts-missing-entry-cli-phantom-option`（D-04） | `defect` | **`promoted`** | `--entry-files` 已真实可用，观测与 `expected` 完全一致 |

两条用例的 `pairCaseId` 反例（`patch-invalid-control` / `ts-missing-entry-control`）保持 `control` 且断言未削弱；`tests/regression/baseline/*.json` 冻结证据文件**零改动**；`promoted` 分支新增「观测键集必须与 `expected` 键集完全一致」+「`ciPromotion.mustMoveToRegularCi` 必须为 true」+「配对用例必须仍为 `control`」三条防降级断言。**未删除任何用例、未 skip、未弱化断言。**

### 续接修复（上一位 Agent 未完成项）

1. `npm run typecheck` 8 处失败全部修复：`readonly string[]` 改 `[...arr].sort()`（3 处）；`PatchContractExampleDocument` 改用 `public.ts` 具名类型导入替代索引访问（4 处），**零 `any` 强转**。
2. **真实 `tools/list` 枚举**确认 MCP 工具数为 **16**（`tests/e2e/mcp.e2e.test.ts` 全名列表断言通过）。上一位 Agent 已修 `mcp` / `deadCodeAssessment` / `externalToolingControlPlane` 三个套件，**本轮补修遗漏的第 4 个 `tests/e2e/sarifIntegration.e2e.test.ts`（14 → 16）**。
3. `npm run lint` 2 处复杂度超限修复：`buildPatchStepInput`（16 → ≤ 15，拆 3 个具名纯函数）与 `tests/adapters/contracts/patchContract.unit.test.ts` 的 `matchesSchema`（30 → 拆为 `matchesStringSchema` / `matchesArraySchema` / `matchesObjectSchema` / `hasAllRequiredKeys` / `matchesExactlyOneOf`）。**未放宽任何 ESLint / depcruise / TypeScript 规则。**
4. 删除上一位 Agent 的临时探针目录 `.fasc-scratch/`（`probe2..5.mjs` / `sdkprobe.mjs` / `zprobe.mjs`，已逐文件确认零用户内容）。

### 与计划草案的偏离（必须知悉，R1-05 登记）

`FASC-M28-M34-PLAN.md` 第 93 行冻结的入口签名为
`parsePatchOperations(value: unknown): Result<readonly PatchFileOperationInput[], readonly InputIssue[]>`。
落地实现为
`parsePatchOperations(value: unknown, basePointer: string): Result<readonly PatchFileOperationInput[], readonly PatchInputIssue[]>`（`src/adapters/contracts/patchOperations.ts`）。两处偏离及其理由：

1. **新增必填参数 `basePointer: string`**。CLI `--patch-file` 同时接受**对象外壳**（`{ operations: [...] }`，错误指针必须落在 `/operations/0/...`）与**数组短格式**（`[...]`，错误指针必须落在 `/0/...`）；MCP `describe_patch_contract` 的 `candidateOperations` 又是第三种调用形态。指针必须相对**调用方传入的原始文档**，因此解析器必须显式接收基准指针；靠内部猜测会重新制造「指针漂移」缺陷。数组短格式传 `""`、对象外壳传 `"/operations"`（见 `src/adapters/cli/patchFileLoader.ts` 与 `src/adapters/mcp/tools/patchContractTools.ts`）。
2. **错误项类型 `InputIssue` → `PatchInputIssue`**。计划草案的 `InputIssue` 未冻结字段集合；落地形态为 `{ pointer: string; code: PatchInputIssueCode; message: string }`，其中 `PatchInputIssueCode ∈ INVALID_TYPE | UNEXPECTED_FIELD | VALUE_TOO_SMALL | UNKNOWN_OPERATION_KIND | INVALID_VALUE`（由 `toPatchInputIssues` 从 Zod issue code 映射，`unrecognized_keys` 逐字段展开为独立 `UNEXPECTED_FIELD` 项）。改名是为了避免与 `languages/contracts/` 及 `modules/` 中既有的 `*Issue` 类型同名冲突，并让 `code` 成为可穷尽的字面量联合。

无运行期行为风险：两处偏离都只影响错误项的**定位基准**与**类型名**，解析判定逻辑与 `patchOperationsSchema` 完全一致（由 `tests/adapters/contracts/patchContract.unit.test.ts` 的 JSON Schema × 真实解析器交叉校验用例覆盖）。

### 门禁验证记录（真实输出）

| 命令 | 结果 | 退出码 | 说明 |
|---|---|---|---|
| `npm run lint:arch` | PASSED | 0 | `depcruise src`: `no dependency violations found (370 modules, 2312 dependencies cruised)`；`public.ts` `export *` 检查通过 |
| `npm run lint` | PASSED | 0 | `eslint .` 0 errors, 0 warnings（复杂度 ≤ 15、单函数 ≤ 70 行、单文件 ≤ 350 行全绿） |
| `npm run typecheck` | PASSED | 0 | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | 0 | `vitest run`: **98 files, 427 passed \| 1 skipped (428)** |
| `npm run build` | PASSED | 0 | `tsc -p tsconfig.build.json` + `copy-wasm-assets.mjs` |
| `npm run test:coverage` | PASSED | 0 | Statements 84.26% (13377/15875) / Branches 71.46% (8908/12465) / Functions 92.71% (2381/2568) / Lines 86.04% (12794/14869)；10 个核心目录门槛全绿 |

### 新增资源与释放者

无新增长生命周期资源。`describe_patch_contract` 为纯同步纯函数；`get_patch_fingerprint` 通过既有 `ctx.guard.acquireRead(signal)` 取得读租约并在 `finally` 中 `lease.release()`（与既有只读工具一致）。`createPatchFingerprintPort` 无状态、零句柄。

### 回退方法

`git revert <本任务提交>`。本任务不触碰任何用户仓库、不写目标仓缓存、不改客户端配置；`tests/regression/baseline/*.json` 未改动，回退不会丢失任务 01 冻结证据。

### 未完成项 / 风险

- `--entry-files` 仅落地 CLI 面（对应 `ts-missing-entry-cli-phantom-option` 的责任边界）。MCP `apply_verified_patch` 的 `entryFiles` / `publicApiMode` 按 `FASC-M28-M34-PLAN.md` **29.1** 归属 M29，本轮**未扩 scope**。
- `patch-fingerprint` 用例当前行覆盖 85.71%（未覆盖分支为 `createWorkspacePath` 失败路径在组合根外的边界）；覆盖率门槛未新增该目录。
- 本轮未运行 `npm pack --dry-run`（非本任务验收项）。

---

## R1 返修记录（独立审查 R1 登记的 6 条问题）

> 返修起点 `f46c645d4fc9d5f7c68868a6e5c738cea31fdea1`（R1 审查的冻结候选）。**只修 R1-01～R1-06，未重做任务 01 / 02**；未触碰 `tests/regression/baseline/*.json`（27 份冻结证据）、未改 `tests/regression/manifest.json` 的任何 `defect` / `control` `expected`、未放宽任何门禁或覆盖率阈值、未删除或弱化任何既有测试断言。

### R1-01 · P1 · MCP `apply_verified_patch` 错误面未接入共享结构化契约

**选择路线 (b)**（显式声明面限定），理由：SDK 1.32.2 的 `McpServer.setToolRequestHandlers` 用**同一份** `tool.inputSchema` 同时生成 `tools/list` 的 advertised JSON Schema 与 `tools/call` 的入参校验（`validateToolInput`），二者无法在不削弱 advertised Schema 的前提下解耦；要让 handler 接管就必须把 `inputSchema` 换成放行结构（`.catch()` / 非对象 schema → `EMPTY_OBJECT_JSON_SCHEMA`），这正是 R1 禁止的「丢失分支条件的宽松结构」，且会重新制造「advertised 与 enforced 漂移」缺陷。

**修复前可观察失败**（InMemoryTransport 实测）：`apply_verified_patch` 传入 `{ kind: "replace_full", path: "src/a.ts" }` 返回 `isError:true` 且文本为 `MCP error -32602: Input validation error: Invalid arguments for tool apply_verified_patch: Invalid input: expected string, received undefined at operations[0].expectedBeforeFingerprint`（**点分路径、无 `code`、无 `issues`**）；同时 `patchTool.ts` 的 `formatValidationError(parsed.error)` 路径对 `operations` 违规**不可达**（SDK 先拦截），却对 `workspacePath: ""` 这类「wire 放行 / 严格拒绝」的入参只产出点分路径字符串，与共享 `PatchInputIssue` 不同构 —— 属于「看起来已覆盖」的死代码。

**修复后结果**：
1. `src/adapters/mcp/tools/patchTool.ts`：删除 `formatValidationError` 依赖，新增内部 `formatArgsIssues(ZodError)`，把**可达**的严格 schema 拒绝映射为 `isError:true` 工具结果 `{ schemaVersion, ok:false, error:{code:"INVALID_ARGUMENTS", message}, issues:[{pointer,code,message}] }`，`issues` 直接由共享 `toPatchInputIssues(error, "")` 产出（与 `describe_patch_contract` 逐字同构），`message` 经 `sanitizeMcpMessage` 脱敏。**未改动 advertised `inputSchema`**（仍为含 `oneOf` / `required` / `additionalProperties:false` 的 `applyVerifiedPatchWireSchema`）。
2. 面限定声明四处落地：工具 description（`registerPatchTool`）、`README.md`「Structured JSON Pointer error surface (declared limit)」、本节、以及 `tests/regression/manifest.json` 的 `patch-invalid.notes`（**仅新增一条 notes，未改 `expected` / `baseline` / `role`**）。
3. 新增测试 `tests/adapters/entryPatchContract.e2e.test.ts`「pins the apply_verified_patch argument error surface without weakening the advertised schema」：
   - (1) `operations` 违规 → `isError:true` + 文本含 `MCP error -32602` 与 `operations[0].expectedBeforeFingerprint`，且**不含** `"issues"`（钉死 SDK 拦截面）；
   - (2) `workspacePath: ""` → `isError:true` + `issues[0].pointer === "/workspacePath"`、`code === "VALUE_TOO_SMALL"`；
   - 两条路径均断言零写入（仓库快照 / `git status --porcelain` / `HEAD` 三重不变）。

**对 D-08 的实际影响范围**：D-08（`patch-invalid`）的责任入口是 **CLI `--patch-file`**，其精确 JSON Pointer 能力**未受影响**；本次只是把 MCP `apply_verified_patch` 的 `operations` 错误面**如实声明为 SDK `-32602`**，并把 MCP 侧原本可达却用点分路径的那部分补齐为共享结构。**未宣称 MCP `apply_verified_patch` 具备与 `describe_patch_contract` 等价的 `operations` 结构化校验。**

### R1-02 · P2 · `describe_patch_contract` 无异常兜底

**修复前可观察失败**：`handleDescribePatchContract` 同步且无 `try/catch`；`patchContractDocument.ts` 的 `sampleForField` 在必填字段无样本时 `throw`，该异常会越过工具边界（与同文件 `handleGetPatchFingerprint` 的 `formatUnexpectedToolError` 兜底风格不一致）。

**修复后结果**：`handleDescribePatchContract(ctx, rawArgs)` 外层补 `try/catch → formatUnexpectedToolError(error, ctx.logger, "describe_patch_contract")`，注册回调改为传入 `ctx`。新增测试 `tests/adapters/mcp/describePatchContractError.unit.test.ts`：以 `vi.mock` 局部替换 `src/adapters/contracts/public.js` 的 `getPatchContractExample` 使其抛错，断言 `describe_patch_contract` 返回 `isError:true` 工具结果（**非协议错误**）且 `error.code === "UNEXPECTED_TOOL_ERROR"`、消息脱敏。

### R1-03 · P2 · 新增 Patch 操作的同步点缺乏编译期强制

**修复后结果**（未改变任何现有运行时行为）：
1. `src/adapters/contracts/patchOperations.ts`：`PATCH_OPERATION_KINDS` 改为 `as const satisfies readonly PatchFileOperationInput["kind"][]`。
2. `src/modules/patching/patchComputation.ts`：`edit_hunks` 由「末尾隐式 else」改为显式 `if (op.kind === "edit_hunks") { … }`，其后 `const unsupportedOperation: never = op;` + `throw`（原先「同时带 `expectedBeforeFingerprint` 与 `hunks` 的新 kind 会被静默当作 `edit_hunks`」的 fail-open 消失）。
3. `src/modules/patching/domain/patchPolicy.ts`：新增 `isDeleteOperation(op)` 穷尽 `switch`（`default: { const unsupportedOperation: never = op; throw … }`），`validateSingleOperationPolicy` 改用 `isDeleteOperation(op) && !policy.allowDeleteFiles`。
4. `src/workflows/execute-safe-step/projectBoundaryGuard.ts`：新增 `readExpectedBeforeFingerprint(op)` 穷尽 `switch`（`create → undefined`，其余三分支返回指纹，`default: { const unsupportedOperation: never = op; throw … }`），替换原先 `op.kind !== "create" && "expectedBeforeFingerprint" in op` 的 fail-open 表达式。
5. `ARCHITECTURE.md` 新增「### 3.1 新增 Patch 操作必改清单（R1-03 登记）」：16 项清单，逐项标注 **【编译期】** / **【约定】**，并写明不变式「新增 kind 时 `npm run typecheck` 必须失败，否则清单已过期」。

**运行时影响说明**：第 2 / 3 / 4 项的 `throw` 分支在类型层面**不可达**（入口 `patchOperationsSchema` 是 `strictObject` 判别联合，未知 kind 在入口即被拒绝）；它们把「新增 kind 忘记处理」从静默误判改为编译期失败 + 防御性 fail-closed。

### R1-04 · P2 · U-02 在任务 01 中被静默丢弃

**修复后结果**：见上文 M28.1 的「### 未采集项：U-02（并发 / 崩溃注入标注集与故障注入基线）— **NOT RUN**」小节（最小所需条件、归属任务 07 / 08 / 13、验收阈值 合法放行率 ≥95% / 非法拦截率 ≥99% / 故障恢复率 100%）。**未补做采集，未声称任何并发或崩溃安全结论。**

### R1-05 · P2 · `parsePatchOperations` 签名偏离冻结计划且未登记

**修复后结果**：见上文 M28.2 的「### 与计划草案的偏离（必须知悉，R1-05 登记）」小节（`basePointer` 参数与 `InputIssue` → `PatchInputIssue` 改名的理由与无风险论证）。**签名未改动。**

### R1-06 · P2 · `patchOperationSchema`（单数）无生产消费者却经 `public.ts` 导出

**修复后结果**：`src/adapters/contracts/public.ts` 移除 `patchOperationSchema` 导出（`patchOperationsSchema` 已足够；单数 schema 仅在 `patchOperations.ts` 内部被 `z.array(patchOperationSchema)` 组合）。移除后 `grep -rn "patchOperationSchema" src/` 仅剩定义（`patchOperations.ts:70`）与内部组合（`patchOperations.ts:96`）。

### 回退方法

`git revert <本轮返修提交>`。本轮不触碰任何用户仓库、不写目标仓缓存、不改客户端配置；`tests/regression/baseline/*.json` 零改动。

### R1v 复验返修（R1v-01 / R1v-02 / R1v-04 / R1v-05）

**R1v-01 · P2 · `.agents/skills/monolith-refactor/SKILL.md`**：`apply_verified_patch` 行原写「rejections carry exact RFC 6901 JSON Pointers」，与实测及 `README.md`、`patchTool.ts` 工具 description、`tests/regression/manifest.json` 的 `patch-invalid.notes` 四处声明矛盾。改为与该四处一致的限定表述（`operations` 违规由 MCP SDK 先拦为 `-32602`、点分路径、无 code；仅过 wire schema 但未过内部严格 schema 的入参返回 `issues[{pointer,code,message}]`；结构化 pointer 请用 `describe_patch_contract` / CLI `--patch-file`）。**仅文档**。

**R1v-02 · P3 · `src/adapters/mcp/tools/patchContractTools.ts`**：`describePatchContractArgsSchema` 与 `describePatchContractWireSchema` 是同一对象（`patchSchemas.ts:106`），SDK 的 `validateToolInput` 已先按 wire schema 校验并抛 `-32602`，原 `if (!parsed.success) return formatValidationError(...)` 不可达。删除该死分支，改为 `describePatchContractArgsSchema.parse(rawArgs)` + 注释说明；`formatValidationError` 导入保留（`get_patch_fingerprint` 仍在使用）。**无运行期行为变化**（有效入参路径逐字等价）。

**R1v-04 · P3 · `ARCHITECTURE.md` §3.1 第 2 项**：`PATCH_OPERATION_KINDS` 原标【编译期】，但 `as const satisfies readonly PatchFileOperationInput["kind"][]` 只保证可靠性、不保证完备性（注入第 5 种 kind 不会令 `src/adapters/contracts/patchOperations.ts` 报错）。改为「【约定】+ 测试断言（`tests/adapters/contracts/patchContract.unit.test.ts` 覆盖）」，并同步把「不变式」中的第 2 项移出编译期列表。**仅文档**。

**R1v-05 · P3 · 本文件 R1-06 段**：行号由 `patchOperations.ts:65` / `:91` 订正为实测的 `:70`（定义）/ `:96`（内部组合）。

#### R1v 复验返修回退方法

`git revert <本轮返修提交>`。本轮不触碰任何用户仓库、不写目标仓缓存、不改客户端配置；`tests/regression/baseline/*.json` 与 `tests/regression/manifest.json` 零改动。

---

## M28.1：冻结可复现基线与架构边界（任务 01）

> 基线提交 `1c2a1689308dddeba2ebdc7bca869a1f500161a8`（M27 / v2.2）。本任务**未修改任何生产 `src/` 文件**，默认门禁结论与语言支持范围均未变化。

### 交付范围

- **回归夹具（输入）`fixtures/regression/**`**（9 组、56 文件，全部为自建最小合成项目，**未复制任何隐藏评测真值**）：
  `ts-deep-export-delete`、`ts-union-reorder`、`go-same-package-move`、`ts-missing-entry`、`patch-invalid`、`patch-distant-two-lines`、`go-build-tag`（含 `control-project`）、`ts-side-effect-import`（含 `control-project`）、`ts-mixed-value-and-type-import`（含 `control-project`）。
  选择 `fixtures/` 而非计划草案的 `tests/regression/cases/`，因为 `tests/` 会被 `tsc --noEmit` / `eslint .` / `vitest` / `depcruise` 覆盖，最小合成夹具会污染类型检查与 lint（偏离理由已写入 `ADR-0004` 第 8 节）。
- **可复跑清单与责任（预期）`tests/regression/manifest.json`**：19 个用例，每个含 `caseId` / `role`（`defect` \| `control`）/ `pairCaseId` / `scenario` / `originalBenchmarkId` / `faultClassification` / `supportScope` / `ownerTask` / `entryPoint` / `fixtureDir` / `probe` / `expected` / `evidenceCommand` / `ciPromotion` / `notes`。
- **基线实测（历史证据，非预期）`tests/regression/baseline/*.json`**：19 份，与 `expected` 分栏存放（28.4「历史测量和期望结果分栏记录」）。
- **`tests/regression/regressionBaseline.test.ts`**（22 项）：沿真实入口（`Application.executeSafeRefactorStep` / `Application.analyzeWorkspace` / `runCli`）在**隔离临时 Git 仓**中复跑；缺陷用例同时断言「基线可复现」与「实测 ≠ 期望」，一旦缺陷被修复即**显式失败**，强制把正确预期提升为常规回归（禁止永久 skip）；另含 2 项可移植性断言（清单路径必须相对 POSIX、夹具不得含 `fasc-benchmark` / `[A-Za-z]:\` / `..\`）。
- **`tests/languages/portContract.test.ts`**（8 项）：独立语言端口契约测试 —— 12 项 `CAPABILITY_IDS`、4 种能力状态、3 种 `TYPECHECK_SOURCES`、13 个 `LanguagePortErrorCode`（编译期穷尽）、三语言状态真值表、适配器端口面、TS/Python/Go 快照结构、fail-closed 负例（`FILE_NOT_IN_PROJECT` + `causeCode: PUBLIC_API_ENTRY_NOT_FOUND`）。
- **`tests/regression/schemaDrift.test.ts`**（3 项）：旧模式 JSON 未漂移 —— 对真实入口产出的 `AnalyzeWorkspaceReport` / `VerifyWorkspaceReport` / `VerificationReport` / `SafeRefactorOutcome` / `VerifiedPatchPlan` / `RefactorEvidenceRecord` / `EvidenceSummaryItem` / `EvidenceSummaryPage` / 磁盘快照缓存 envelope 断言冻结键集，并断言全部版本常量；另含冷/热基线文件的可移植性与结构断言。
- **`scripts/measure-cold-hot.mjs` + `tests/regression/baseline/cold-hot-initial.json`**：U-03 冷/热测量方法与初始基线（完整 CLI 子进程计时；cold = 全新状态根，hot = 同一状态根且 revision 不变；固定 `--pairs`；仅 Tier 0 只读，不执行目标仓代码、不装依赖、不联网；不记录绝对路径 / 主机名 / 环境值）。
- **`docs/adr/ADR-0004-api-and-evidence.md`**：冻结逻辑身份（`projectId` + `scopeId` + `qualifiedName`，无歧义元组编码，入口路径 / 声明文件 / 再导出来源仅作定位信息）、保护范围（`auto` / `package-exports` / `all-exports` / `application` / `explicit-entries`，未全量枚举不计算覆盖率）、候选证据（关键证据缺失不得默认放行）、缓存边界（不跨 ProjectUnit / revision / 分析器版本 / 配置指纹；缓存值不得固化身份与范围结论）与 Evidence 版本边界（旧 `1.0` 快照不伪造新身份；新增类型不改变旧 JSON；跨大版本不自动迁移）。
- **`.dependency-cruiser.cjs` +4 条预冻结守卫**（28.4）：`adapters-contracts-isolation`、`adapters-contracts-type-only`、`no-core-import-adapters-contracts`、`no-adapters-contracts-deep-import`（目标目录 `src/adapters/contracts/` 由**任务 02** 创建，当前零违规）；`tests/architecture/arch-guard.test.ts` 新增 1 项正反双向验证。
- **`ARCHITECTURE.md`**：登记上述 4 条守卫与 `fixtures/regression/` 排除边界。

### 基线实测缺陷（证据，非长期预期）

| 用例 | 基线实测（`1c2a168`） | 期望语义 | 责任任务 |
|---|---|---|---|
| `ts-deep-export-delete`（D-01） | `committed` + `public_api: passed` | `rolled_back` + `BREAKING_PUBLIC_API_CHANGE` | 任务 04 |
| `ts-union-reorder`（D-02） | `rolled_back`（误拒） | `committed` + `public_api: passed` | 任务 04 |
| `go-same-package-move`（D-03） | `rolled_back`（误拒） | `committed` + `public_api: passed` | 任务 03（**已修复并提升为 `promoted`**，见「M28.3」） |
| `ts-missing-entry`（D-04） | `rolled_back` + `VERIFICATION_INCONCLUSIVE` | 显式入口时 `committed` | 任务 04 |
| `ts-missing-entry-cli-phantom-option`（D-04） | 退出码 2，`unknown option '--entry-files'` | 退出码 0，`dry_run_ready` | 任务 02 |
| `patch-invalid`（D-08） | 仅 `Invalid input`，无 JSON Pointer | 带 `/operations/0/...` 指针的稳定错误 | 任务 02 |
| `patch-distant-two-lines`（D-10） | `planChangedLines: 300` | `planChangedLines: 4` | 任务 09 |
| `go-build-tag`（D-13） | 收录 `//go:build ignore` 文件 | 排除该文件 | 任务 03（**已修复并提升为 `promoted`**，见「M28.3」） |
| `ts-mixed-value-and-type-import`（D-14） | 2 条边（`[runtime]` + `[type-only]`） | 1 条边 `[runtime]` | 任务 05 |

**诚实纠偏**：`ts-side-effect-import`（D-14 副作用导入）在基线**未复现**（`src/entry.ts -> src/poly.ts [runtime]` 正常产出），因此该用例被改判为 `control` + `faultClassification: not_reproduced_at_baseline`，不伪造缺陷；D-14 缺陷覆盖改由 `ts-mixed-value-and-type-import` 承担。

### 门禁验证记录

| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run lint:arch` | PASSED（退出码 0） | `✔ no dependency violations found (360 modules, 2258 dependencies cruised)`；`src/**/public.ts` 无 `export *` |
| `npm run lint` | PASSED（退出码 0） | `eslint .` 0 errors, 0 warnings |
| `npm run typecheck` | PASSED（退出码 0） | `tsc --noEmit` 0 errors |
| `npm test` | PASSED（退出码 0） | `vitest run`: **96 files, 397 passed \| 1 skipped (398)**（M27 基线 93 文件 363 passed \| 1 skipped；本次 +3 文件 +34 测试，1 skipped 仍为场景 4 本机无外部工具的诚实跳过） |
| `npm run build` | PASSED（退出码 0） | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` |
| `npm run test:coverage` | PASSED（退出码 0） | Statements 84.27% (13246/15717)、Branches 71.48% (8857/12390)、Functions 92.80% (2347/2529)、Lines 86.08% (12663/14710)；10 核心目录门槛全绿 |
| `git diff --check` | PASSED（退出码 0） | 仅 `ARCHITECTURE.md` 的 LF→CRLF 提示，无空白错误 |

### 未采集项：U-02（并发 / 崩溃注入标注集与故障注入基线）— **NOT RUN**（R1-04 登记）

`FASC-M28-M34-PLAN.md` M28 范围要求「启动 U-02、U-03 数据采集」，`FASC-AGENT-PROMPTS.md` 任务 01 覆盖 `U-02～U-03`。**U-03（冷/热测量脚本 + 初始基线）已完整交付**；**U-02 在任务 01 中未启动，零产物、零归属**，属于静默丢弃。本轮**不补做采集**（缺真实并发/崩溃注入能力，见下），改为如实登记，与 U-03 的处置对称。

- **状态**：`NOT RUN`（无标注集、无故障注入基线、无实测数据）。
- **最小所需条件（缺一不可）**：
  1. **真实并发能力**：跨进程文件写锁（`platform/storage` 的 repo write lock）与 MCP `WorkspaceConcurrencyGuard` 在**多进程**下可稳定复现竞争的隔离夹具（当前仓库只有进程内 guard 单测）。
  2. **崩溃注入能力**：可在任意事务阶段（取得写锁后 / 写入中 / 提交前 / 提交中）确定性 kill 进程或断电模拟的手段（例如可注入的 `SIGKILL` 时点钩子），且不依赖目标仓库自身脚本。
  3. **可判定真值**：合法/非法请求标注集（每条含期望放行/拦截结论）与「故障后仓库必须回到已知状态」的可机器校验不变量。
- **归属任务**：**任务 07**（`FASC-M28-M34-PLAN.md` 30.6 / 34.5 故障注入）为主责；**任务 08**（服务测试命中候选版本）与 **任务 13**（可回滚组合变更）为依赖方。
- **验收阈值**：合法请求放行率 **≥ 95%**、非法请求拦截率 **≥ 99%**、故障恢复率 **100%**（任一注入点崩溃后工作区必须 100% 回到事务前状态且零残留 worktree / 锁）。
- **本轮未声称**：任何并发正确性、崩溃安全性或恢复率的实测结论。

### 与计划草案的偏离（必须知悉）

1. **28.1 夹具目录**：`tests/regression/cases/` → `fixtures/regression/`（理由见上，ADR-0004 第 8 节）。
2. **28.2 契约类型未落地生产**：`PublicExportIdentity` / `ApiScopeRequest` / `ApiCoverage` **本次不引入 `src/`**。任务授权明确「仅引入已有消费者需要的类型，不新建无人使用的抽象」，而这三个类型在任务 01 结束时没有任何生产消费者（`publicApiDiff.ts` 仍是 v2.2 语义，`publicApiEntryFiles` 仍是唯一范围入口）。语义已在 `ADR-0004` 冻结，**引入时机为任务 04 / 任务 05**（真实消费者出现时）。

### 后续必须转入常规 CI 的用例

`tests/regression/manifest.json` 中每个用例的 `ciPromotion` 字段给出：`mustMoveToRegularCi` 与 `afterTask`。当前**全部 19 个用例已在本仓 `npm test` 中默认运行**（不 skip、不依赖外部工具）；下列用例在对应任务修复后，必须把 `expected` 提升为断言真值（届时 `observed !== expected` 的防固化断言会显式失败提醒）：

- 任务 02：`ts-missing-entry-cli-phantom-option`、`patch-invalid` 及其 control（**已完成**，见「M28.2」）
- 任务 03：`go-same-package-move`、`go-build-tag` 及其 control（**已完成**，见「M28.3」）
- 任务 04：`ts-union-reorder` 及其 control（**已完成**，见「M28.4」）；`ts-deep-export-delete` 与 `ts-missing-entry` 及其 control（**缺陷仍复现，保持 `defect`**，随切片 29.1 / 30.1 转由任务 05 承接）
- 任务 05：`ts-mixed-value-and-type-import` 及其 control
- 任务 09：`patch-distant-two-lines` 及其 control
- 任务 06：接手 `tests/regression/baseline/cold-hot-initial.json` 的趋势对照

### A-01 返修记录（任务 01 证据保真度：TS 夹具说明符形态）

> 返修起点 `2d68d980c4f08144c683c1fee5062c0ff5814b2c`（任务 01 提交），基线仍为 `1c2a1689308dddeba2ebdc7bca869a1f500161a8`。**未修改任何生产 `src/` 文件、未删除或弱化任何既有夹具 / 断言 / 基线**；本次只新增夹具、清单条目与基线实测。

**问题**：任务 01 的全部 TS 回归夹具都使用显式 `.ts` 扩展名导入（配 `allowImportingTsExtensions: true`），而原始审计 D-14 / D-12 的真实失败条件使用 NodeNext 的 **`.js` 说明符指向 `.ts` 源文件**（`import './poly0.js'`、`import { value } from './target.js'`）。因此任务 01「`ts-side-effect-import` 在基线未复现」的结论可能是夹具保真度不足造成的误诊。

**新增夹具（8 组，`fixtures/regression/`）**

| 夹具目录 | 说明符形态 | 目标形态 |
|---|---|---|
| `ts-side-effect-import/js-specifier-project` | `.js`（NodeNext，**无** `allowImportingTsExtensions`） | 1 条副作用导入，目标为 ES 模块 |
| `ts-side-effect-import/js-specifier-three-project` | `.js` | 3 条副作用导入，目标均为 ES 模块 |
| `ts-side-effect-import/js-specifier-control-project` | `.js` | 具名导入（反例） |
| `ts-side-effect-import/js-global-script-project` | `.js` | 1 条副作用导入，目标为**全局脚本**（无顶层 import/export） |
| `ts-side-effect-import/js-global-script-three-project` | `.js` | 3 条副作用导入，目标均为全局脚本 |
| `ts-side-effect-import/ts-global-script-project` | `.ts` | 同上全局脚本目标（说明符无关性证据） |
| `ts-mixed-value-and-type-import/js-specifier-project` | `.js` | 值导入 + `import type` 同源 |
| `ts-mixed-value-and-type-import/js-specifier-control-project` | `.js` | 仅值导入（反例） |

**新增清单条目（8 条）**：`ts-side-effect-import-js-specifier`（control）、`ts-side-effect-import-js-specifier-control`（control）、`ts-side-effect-import-js-specifier-three`（control）、`ts-side-effect-import-js-global-script`（**defect**）、`ts-side-effect-import-js-global-script-three`（**defect**）、`ts-side-effect-import-ts-global-script`（**defect**）、`ts-mixed-value-and-type-import-js-specifier`（**defect**）、`ts-mixed-value-and-type-import-js-specifier-control`（control）。清单用例数 19 → 27，`tests/regression/baseline/*.json` 19 → 27 份。

**实测结论（基线 `1c2a168`，真实入口 `composition.createApplication().analyzeWorkspace`，隔离临时 Git 仓）**

| 用例 | 基线实测 | 判定 |
|---|---|---|
| `ts-side-effect-import-js-specifier` | `edgeCount 1`，`src/entry.ts -> src/poly0.ts [runtime]` | 未复现 → control |
| `ts-side-effect-import-js-specifier-three` | `edgeCount 3`（`poly0/1/2`） | 未复现 → control |
| `ts-side-effect-import-js-specifier-control` | `edgeCount 1`，`src/entry.ts -> src/named.ts [runtime]` | control 通过 |
| `ts-side-effect-import-js-global-script` | **`edgeCount 0`，`edges []`** | **缺陷复现** → defect |
| `ts-side-effect-import-js-global-script-three` | **`edgeCount 0`，`edges []`** | **缺陷复现** → defect |
| `ts-side-effect-import-ts-global-script` | **`edgeCount 0`，`edges []`** | **缺陷复现** → defect |
| `ts-mixed-value-and-type-import-js-specifier` | `edgeCount 2`（`[runtime]` + `[type-only]`） | 缺陷复现 → defect |
| `ts-mixed-value-and-type-import-js-specifier-control` | `edgeCount 1` | control 通过 |

**A-01 核心结论（与原假设相反，必须知悉）**

1. **说明符形态不是原因**。`.js`（NodeNext）与 `.ts`（`allowImportingTsExtensions`）两种形态在所有对照中产出**完全一致**的边集；额外加测 `moduleResolution` 为 `NodeNext` / `bundler` / `node10` / `ESNext` 默认解析四种形态，`.js` 副作用导入同样全部产出 1 条边。任务 01 的 `.ts` 扩展名夹具**没有**因保真度不足而掩盖缺陷。
2. **D-14「副作用导入返回 0 边」的真实复现条件是：副作用导入的目标文件没有顶层 `import` / `export`，因而在 NodeNext 下被 TypeScript 归类为全局脚本（global script）而非 ES 模块。** 这正是真实 polyfill（`globalThis.x = ...`）的典型形态。基线 `1c2a168` 实测 `edgeCount 0` / `edges []`，与审计 D-14 症状完全一致。
3. 因此任务 01「副作用导入在基线未复现」的结论**需要修正但不是误诊**：它对「目标为 ES 模块」的夹具成立（现保留为强制 control 护栏），对「目标为全局脚本 polyfill」不成立。两者现在同时被夹具覆盖，缺陷未被写成永久正确预期。
4. `ts-mixed-value-and-type-import` 的 2 条边结论**不依赖说明符形态**：`.js` 与 `.ts` 两种形态实测同为 `edgeCount 2`（`[runtime]` + `[type-only]`）。

**可复跑命令与原始输出**

```bash
npx vitest run tests/regression/regressionBaseline.test.ts -t "ts-side-effect-import-js-global-script"
npx vitest run tests/regression/regressionBaseline.test.ts -t "ts-side-effect-import-ts-global-script"
npx vitest run tests/regression/regressionBaseline.test.ts -t "ts-side-effect-import-js-specifier"
npx vitest run tests/regression/regressionBaseline.test.ts -t "ts-mixed-value-and-type-import-js-specifier"
```

原始实测输出（隔离临时 Git 仓，`analyzeWorkspace`）：

```json
{"fixture":"fixtures/regression/ts-side-effect-import/js-specifier-project","graphGranularity":"file","edgeCount":1,"cycleCount":0,"edges":["src/entry.ts -> src/poly0.ts [runtime]"]}
{"fixture":"fixtures/regression/ts-side-effect-import/js-specifier-three-project","graphGranularity":"file","edgeCount":3,"cycleCount":0,"edges":["src/entry.ts -> src/poly0.ts [runtime]","src/entry.ts -> src/poly1.ts [runtime]","src/entry.ts -> src/poly2.ts [runtime]"]}
{"fixture":"fixtures/regression/ts-side-effect-import/js-specifier-control-project","graphGranularity":"file","edgeCount":1,"cycleCount":0,"edges":["src/entry.ts -> src/named.ts [runtime]"]}
{"fixture":"fixtures/regression/ts-side-effect-import/js-global-script-project","graphGranularity":"file","edgeCount":0,"cycleCount":0,"edges":[]}
{"fixture":"fixtures/regression/ts-side-effect-import/js-global-script-three-project","graphGranularity":"file","edgeCount":0,"cycleCount":0,"edges":[]}
{"fixture":"fixtures/regression/ts-side-effect-import/ts-global-script-project","graphGranularity":"file","edgeCount":0,"cycleCount":0,"edges":[]}
{"fixture":"fixtures/regression/ts-mixed-value-and-type-import/js-specifier-project","graphGranularity":"file","edgeCount":2,"cycleCount":0,"edges":["src/entry.ts -> src/target.ts [runtime]","src/entry.ts -> src/target.ts [type-only]"]}
{"fixture":"fixtures/regression/ts-mixed-value-and-type-import/js-specifier-control-project","graphGranularity":"file","edgeCount":1,"cycleCount":0,"edges":["src/entry.ts -> src/target.ts [runtime]"]}
```

**归属任务**：新增的 8 条 D-14 用例统一 `ownerTask: "10"`（FASC-M28-M34-PLAN 32.1 / 32.2 明确要求「对照 `ts-side-effect-1/3`，按文件纳入、AST、模块解析、工作区映射、投影五步定位」并「验证 NodeNext 的 .js 指向 .ts」）。既有 `.ts` 说明符条目 `ts-side-effect-import` / `ts-mixed-value-and-type-import` 的 `ownerTask: "05"` **本次未改动**（A-01 只新增、不改既有断言）；任务 10 实施时应一并复核该归属是否需要合并。

**遗留限制**：原始基准仓 `fasc-benchmark`（`results-v2.json`）不在本仓内，禁止依赖，因此无法逐字复刻 `ts-side-effect-1/3` 的原始文件内容；本次以「审计文字描述 + NodeNext `.js` 说明符 + 目标 `.ts` 文件真实存在」为忠实度上限，并把「目标是否为 ES 模块」这一关键维度显式建模为正反两组夹具。

---

## M27：v2.2 覆盖率门禁加固、全链路 E2E 验收与生产收口

### 交付范围
- **V8 覆盖率硬门槛扩展（`vitest.config.ts`）**：
  - 新增 `src/modules/sarif/**`、`src/integrations/**`、`src/modules/verification/**` 三项核心目录阈值（均 `lines: 78, statements: 78, branches: 65, functions: 85`），使核心覆盖率守卫目录扩展至 **10 个**；
  - 首次跑覆盖率暴露 `src/integrations/**` 分支覆盖率 `60.6%` 未达 `65%`，在 `tests/integrations/opengrep/opengrepCheck.test.ts` 补齐畸形 JSON、非对象根、各严重级别映射、输出截断、空 `targetFiles` 快路径与缺失工具/失败返回等真实边界与负向单测，将 `src/integrations/**` 提升至 `97.44% 行 / 95.56% 语句 / 87.88% 分支 / 100.00% 函数`。
- **v2.2 4 场景全链路 E2E 套件（`tests/e2e/externalToolingControlPlane.e2e.test.ts`）**：
  - **场景 1（SARIF → Assess → Plan 闭环）**：在 `fixtures/polyglot-ecommerce-sample` 临时 Git 仓验证跨语言告警融合、前置 `wo-lock-ext-*` 生成、越界/路径穿越 URI 丢弃且 0 宿主机路径泄漏、MCP 14 工具数不变及 `.gitignore` 内 SARIF 更新后 MCP `readCache` 旁路不返脏读；
  - **场景 2（统一 `external_checks` 净新增 + 安全授权闭环）**：验证旧债平移 +20 行与复杂度改善（`18 -> 16`）0 净新增提交成功、偷加 1 条新 lint 违例拦截并 0 字节回滚、`.dependency-cruiser.cjs` 未授权 0 spawn 拦截并透传顶层 `limitations`、拔除全部外部工具诚实降级 `TOOL_NOT_AVAILABLE` 优雅提交；
  - **场景 3（Opt-in 死代码闭环）**：验证默认 `assess` 0 死代码子进程、启用 `includeDeadCode: true` 产出 `dead_code_bloat` 且缺工具诚实记入 `limitations`；
  - **场景 4（条件真实工具只读冒烟）**：探活本机 `oxlint` / `ruff` / `golangci-lint` 均返回 `ENOENT`（未安装），经 `it.skipIf(INSTALLED_REAL_TOOLS.length === 0)` 诚实标记为 `1 skipped`（零空断言冒充通过）。
- **全仓静态结构与安全体检**：
  - 全仓 343 个 `src/**/*.ts`：0 文件 > 350 有效行；M22–M26 全部 36 个新增生产文件最大 230 有效行（0 文件 > 230）；0 同行多语句压缩劣化；0 模块级可变全局 `let`；0 `public.ts` `export *`；0 宿主机绝对路径泄漏；0 向目标仓写缓存。
- **文档、Skill 与 CI 同步**：
  - 同步 `AGENTS.md`（补齐 `src/integrations/` 拓扑与 4 条 `depcruise` 守卫）、`ARCHITECTURE.md`（Mermaid 依赖图与实测 `depcruise` 100% 对齐，含 `modules/sarif` 与 `integrations/opengrep`，同步 12 项能力矩阵与 10 目录覆盖率门禁）、`README.md`、`.agents/skills/monolith-refactor/SKILL.md`、`docs/security-and-limitations.md`、`docs/supported-transformations.md` 与 `.github/workflows/ci.yml`。

### 终版验收硬门禁记录
| 命令 | 结果 | 真实输出摘要 |
|---|---|---|
| `npm run clean` | PASSED | 清理 `dist/` 成功 |
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (360 modules, 2258 dependencies cruised)；`src/**/public.ts` 0 errors |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 0 errors |
| `npm test` | PASSED | `vitest run`: 93 files passed, `363 passed \| 1 skipped (364)`（66.07s；1 skipped 为场景 4 本机无 `oxlint`/`ruff`/`golangci-lint`） |
| `npm run test:coverage` | PASSED | 全局 `85.90%` Lines / `84.08%` Stmts / `71.20%` Branches / `92.60%` Funcs（85.47s），全部 10 核心目录门槛全绿 |
| `npm pack --dry-run --json` | PASSED | `fasc-0.1.0.tgz`：1383 文件，打包 `865,957 B`（845.7 KB），解压 `4,477,187 B`（4.27 MB），0 禁包文件，包含 `cliEntry.js` / `mcpEntry.js` / `tree-sitter-python.wasm` / `tree-sitter-go.wasm` |

### 10 核心目录 V8 覆盖率实测
| 目录 | Lines | Statements | Branches | Functions |
|---|---|---|---|---|
| `src/modules/sandbox/**` | 82.23% | 82.38% | 69.80% | 92.94% |
| `src/modules/patching/**` | 90.50% | 90.67% | 83.53% | 97.67% |
| `src/languages/typescript/transforms/**` | 84.37% | 84.46% | 74.17% | 96.59% |
| `src/workflows/execute-safe-step/**` | 88.63% | 87.56% | 77.96% | 94.55% |
| `src/languages/registry/**` | 100.00% | 100.00% | 100.00% | 100.00% |
| `src/languages/python/**` | 87.78% | 83.44% | 66.18% | 95.75% |
| `src/languages/go/**` | 89.49% | 84.63% | 67.20% | 95.36% |
| `src/modules/sarif/**` | 88.01% | 84.44% | 70.88% | 100.00% |
| `src/integrations/**` | 97.44% | 95.56% | 87.88% | 100.00% |
| `src/modules/verification/**` | 92.85% | 91.70% | 80.57% | 96.64% |

### 本仓 Dogfooding 结果（`--tsconfig tsconfig.build.json`）
- `doctor .`: `healthy`
- `analyze .`: `343 files`, `2036 edges`（`833` runtime + `1203` type-only）, **`0 cycles`**, **`0 unknowns`**
- `assess .`: `33 modules`, `159 cross-module edges`, **`0 module cycles`**, `29 analyzed commits`（`34 scanned` / `5 bulk skipped`）, `cyclic_architecture: 0`, `escape_hatch_erosion: 0`

---

## M26：Opt-in L2 只读死代码体检与第 7 类架构技术债 `dead_code_bloat`

### 交付范围
- **切片 1：第 7 类可选技术债 `dead_code_bloat` 与纯领域收集器（`src/modules/analysis/domain/`）**：
  - 在 `externalEvidenceTypes.ts`（33 有效行）新增 `DeadCodeAssessmentSummary`（消除环依赖并保持 `architectureAssessmentTypes.ts` 仅 218 有效行）；`OPTIONAL_ARCHITECTURE_DEBT_CATEGORIES` 追加 `"dead_code_bloat"`；`modules/analysis/public.ts` 仅增量具名导出 `DeadCodeAssessmentSummary`；
  - 新建 `assessment/deadCodeCollector.ts`（203 有效行，仅对 `languages/contracts/public.ts` 做 `type-only` 导入）：按文件聚合 `DeadCodeFinding[]`，量化结合 Git 演化窗口“0 提交长期静止”信号、静态 `fanIn=0` 与文件规模生成 `dead_code_bloat` 债务项与 `whyPrioritize`；接入 `architectureAssessment.ts`（120 有效行），无输入时既有 6 类输出逐键零变化；
  - 新增 `tests/modules/analysis/deadCodeCollector.test.ts`（2 项纯单测）。
- **切片 2：TS `knip` 与 Go `deadcode` 只读 L2 探测器（挂载至 `tier1Extensions.deadCode`）**：
  - **TS**：新建 `src/languages/typescript/verification/tsKnipParser.ts`（130 有效行）与 `tsDeadCodeProvider.ts`（222 有效行）：优先探测本地 `node_modules/knip/bin/knip.js` → `node_modules/.bin/knip` → `PATH`（严禁 `npx`/联网），主动拦截未授权可执行 `knip.{ts,js,mjs,cjs}` / `knip.config.{ts,js,mjs,cjs}` 配置（0 spawn 返 `EXECUTABLE_CONFIG_AUTH_REQUIRED`），正确处理 `knip --reporter json` 的 `exitCode === 0 || exitCode === 1` 正常发现输出与路径边界防逃逸脱敏；
  - **Go**：新建 `src/languages/go/verification/goDeadCodeProvider.ts`（226 有效行）：经 `deadcode -help` 探活（过滤 WindowsApps stub），透传 `GO_ALLOWED_ENV_KEYS` 执行 `deadcode -json ./...` 并做工作区路径边界脱敏；
  - 于 `src/languages/{typescript,go}/public.ts` 挂载 `tier1Extensions.deadCode`，新增 `tests/languages/typescript/deadCodeProvider.test.ts`（3 项）与 `tests/languages/go/deadCodeProvider.test.ts`（2 项）Mock CLI 正负向单测。
- **切片 3：工作流、组合根、薄 CLI / MCP 接线与 `readCache` 隔离**：
  - 新建 `src/workflows/assess-architecture/assessDeadCodeRunner.ts`（61 有效行，零 `platform/` 依赖），更新 `ports.ts` / `types.ts` / `assessArchitecture.ts`（222 有效行）与 `src/composition/createWorkflowPorts.ts`（170 有效行）：仅 `includeDeadCode === true` 时按子项目运行死代码探测，单项目缺工具/不支持/未授权局部降级记入 `limitations`（含 `TOOL_NOT_AVAILABLE` 标识）绝不中断整仓体检；
  - CLI 新增 `assess --include-dead-code` 与 `Dead Code:` 文本摘要；MCP `assess_architecture`（工具总数保持 **14 个**不变）新增可选 `includeDeadCode?: boolean`、更新诚实分级描述，并在 `buildCanonicalCacheScope` 中归一化写入 `includeDeadCode: includeDeadCode ? true : undefined`（使省略与 `false` 共享 Tier 0 缓存、与 `true` 严格隔离）；
  - 新增 `tests/e2e/deadCodeAssessment.e2e.test.ts`（真实 TS+Go 混合 Git 仓验证默认 0 子进程、开启后 TS 产出 `dead_code_bloat` + Go 缺工具局部降级、CLI 文本/JSON 与 MCP 14 工具 `readCache` 隔离闭环）。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (360 modules, 2258 dependencies)；`src/**/public.ts` 0 errors |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 92 files, 359 passed（+8 项 M26 新增测试，68.50s） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 0 errors |

---

## M25：统一 L2 `external_checks` 净新增门禁（Lint / Security / 团队原生架构规则）

### 交付范围
- **切片 1：防膨胀类型拆分、抗行号平移/去度量噪声 Diff 与统一 `external_checks` 门禁（`src/modules/verification/`）**：
  - 新建 `domain/externalChecksTypes.ts`（82 有效行）、`domain/externalDiagnosticDiff.ts`（194 有效行）与 `gates/externalChecksGate.ts`（177 有效行）；`ArchitectureFitnessGate`（`architectureFitnessGate.ts` / `architectureFitnessDiff.ts`）零改动保持 100% 纯 Tier 0；
  - `GATE_EXECUTION_ORDER` 将 `"external_checks"` 置于 `"architecture_fitness"` 之后、`"project_tests"` 之前；`DEFAULT_REFACTOR_VERIFICATION_POLICY.gates.external_checks = { enabled: true, required: false }`、`STANDALONE_VERIFY_POLICY.gates.external_checks = { enabled: false, required: false }`；`externalChecksProvider === undefined` 诚实返回 `skipped (TOOL_NOT_AVAILABLE)`（不返 `inconclusive`）；
  - `capabilityPolicy.ts` 对 `required: false` 的 `external_checks` 绝不因 `requireFullToolchain: true` 升级阻断，且零污染既有 4 门禁 `degradations`；`verificationPipeline.ts` 强制将 `external_checks` 中部分工具跳过/未授权的 `details.limitations` 透传至顶层 `VerificationReport.limitations`（即使门禁因其他工具通过而呈 `passed`）；同步 `verificationSanitizer.ts` 与 `patchExecutorAdapter.ts`；
  - 新增 `tests/modules/verification/externalChecksGate.test.ts`（6 项套件，验证 ±30 行平移、复杂度 `18 -> 16` 去数值噪声、净新增 1 条拦截并生成 `file:line:ruleId` `actionableFeedback`、缺省/全缺失不阻断、部分跳过顶层 `limitations` 透传与 `requireFullToolchain` 不误杀），既有 625 态矩阵与 `capabilityPolicy.test.ts` 零削弱全绿。
- **切片 2：6 个只读外部检查器适配器 + 纯技术 CLI 探活原语**：
  - 在 `src/platform/process/cliProbePrimitives.ts`（183 有效行，零业务规则）沉淀 `--version` 活体探测（过滤 WindowsApps / Microsoft Store stub）、有界子进程封装、工作区边界路径归一化与安全 JSON 解析；`src/languages/contracts/externalToolTypes.ts` 仅向 `RunExternalCheckInput` 增补可选 `readonlyLookupRoots` 保证检查器 100% 无状态；
  - **TS**：`tsExternalCheckParsers.ts`（149 有效行）、`tsExternalLintCheck.ts`（177 有效行，`oxlint --format json` / `biome check --reporter=json`）、`tsDepcruiseCheck.ts`（216 有效行，`--no-cache`，`.json` 静默只读执行，`.cjs`/`.js`/`.mjs` 未授权 0 spawn 拒执行返 `EXECUTABLE_CONFIG_AUTH_REQUIRED`）；
  - **Python**：`pythonRuffCheck.ts`（202 有效行，`ruff check --output-format json --no-fix --no-cache`）与 `pythonTachCheck.ts`（223 有效行，检测 `tach.toml`），复用 `pythonToolchainProbe.ts`；
  - **Go**：`goLintCheck.ts`（194 有效行，`golangci-lint run --output.json.path stdout`，透传 `GO_ALLOWED_ENV_KEYS` 并将 `GOLANGCI_LINT_CACHE` 指向 OS 临时目录防目标仓缓存污染）；
  - **跨语言安全**：`src/integrations/opengrep/{opengrepParser,opengrepCheck,public}.ts`（71 / 197 / 2 有效行，优先 `opengrep` 其次 `semgrep`，强制 `--json --metrics=off` 与仅跑本地规则，无本地规则即跳过严禁联网，缓存落 OS 临时目录）；
  - 经各语言 `public.ts` 的 `tier1Extensions.externalChecks` 注册，并新增 4 组 Mock CLI 正负向测试套件（9 项用例）。
- **切片 3：工作流采集器、双通道组合根接线与真实临时 Git 仓 E2E**：
  - 新建 `src/workflows/execute-safe-step/externalChecksCollector.ts`（230 有效行）：统一探活与 `isExecutableConfigAuthorized` 鉴权、零工具 0ms 快路径、按 `touchedFiles` 范围收敛并透传 `readonlyLookupRoots`；更新 `ports.ts`、`preflightCheck.ts`、`baselineCapture.ts`（228 有效行）、`verificationProviderFactory.ts`（223 有效行）；
  - `src/composition/createWorkflowPorts.ts`（167 有效行）合并语言级 `tier1Extensions?.externalChecks` 与跨语言 `src/integrations/opengrep/public.ts` 经单一窄函数 `getExternalCheckProviders(languageId)` 注入；
  - 新增 `tests/e2e/externalChecks.e2e.test.ts`（3 项真实临时 Git 仓集成用例：旧债平移 +30 行提交成功、偷加 1 条新 lint 违例拦截并 0 字节回滚、`.cjs` 未授权 0 调用并透传 `limitations` vs 显式授权拦截回滚、零工具 0ms 优雅降级提交）。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (355 modules, 2214 dependencies)；`src/**/public.ts` 0 errors |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 88 files, 351 passed（+18 项 M25 新增测试，62.78s） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 0 errors |

---

## M24：Tier 0 通用 SARIF 2.1 消费模块与零耦合体检/规划融合

### 交付范围
- **切片 1：第 7 个零跨模块耦合 Tier 0 业务模块 `src/modules/sarif/`**：
  - 新建 `domain/sarifTypes.ts`（63 有效行）、`domain/sarifRuleClassifier.ts`（158 有效行）、`domain/sarifParser.ts`（226 有效行）、`sarifLoader.ts`（221 有效行，无未使用的 `contentDigest` 死代码）与 `public.ts`（19 有效行，显式命名导出零 `export *`）；
  - 纯 Tier 0 零子进程解析 SARIF 2.1.0 多 `runs[]`、`rules` 元数据查表与 CWE 提取、非空 `suppressions` 跳过、确定性去重键与排序；经 `platform/fs/workspaceBoundary.ts` 强制工作区边界校验（单文件硬上限 16 MiB 防 OOM、严格 UTF-8 解码、`file://` 与相对 URI 安全归一化，越界/穿越/宿主机绝对路径/符号链接逃逸 URI 静默丢弃并仅在 `limitations` 报告脱敏计数，0 宿主机路径泄漏）；
  - 新增 `tests/modules/sarif/sarifLoader.test.ts`（3 项正负向套件，覆盖 CodeQL/SonarQube/Opengrep/Ruff 4 种结构、越界 0 泄漏、畸形 JSON、非法 UTF-8、不支持版本、超 16 MiB 与缺失文件 `SARIF_FILE_NOT_FOUND`）。
- **切片 2：格式无关外部发现体检融合与按文件去重工单生成（`src/modules/analysis/domain/`）**：
  - 新建 `externalEvidenceTypes.ts`（26 有效行）、`assessment/externalFindingCollector.ts`（153 有效行）与 `externalWorkOrderBuilder.ts`（136 有效行），零依赖 `modules/sarif`；
  - 将 `ArchitectureDebtCategory` 拆分为 `CoreArchitectureDebtCategory`（既有 6 类）与 `OptionalArchitectureDebtCategory`（`"external_finding"`），`summary.byCategory` 精确建模为 `Readonly<Record<CoreArchitectureDebtCategory, number> & Partial<Record<OptionalArchitectureDebtCategory, number>>>`，在 `exactOptionalPropertyTypes` 下仅存在外部债务项时写入 `external_finding` 键；`modules/analysis/public.ts` 保持最小公开面，仅增量导出 4 个只读 DTO 类型；`refactorPlan.ts` 仅 3 行透传；
  - 新增 `tests/modules/analysis/externalFindings.test.ts`（2 项套件，验证同严重度告警落在高频变更 0 测试高 fanIn 文件时严格优先于低变更已测叶文件、0 测试高危文件自动前置 `wo-lock-ext-*`、同文件多告警去重为单 `wo-ext-*`，以及无外部输入时输出与 M22 逐字节一致）。
- **切片 3：工作流窄端口、组合根、CLI/MCP 接线与混合仓 E2E**：
  - 新建 `src/workflows/shared/sarifIngestionPort.ts`（54 有效行）隔离 `modules/sarif` 与 `modules/analysis`；在 `assess-architecture` / `plan-refactor` 透传可选 `sarifPaths`（多项目按文件归属切分防跨项目重复），经 `composition/createWorkflowPorts.ts` 注入；
  - CLI `assess` 与 `plan` 新增可选 `--sarif <path...>`；MCP `assess_architecture` 与 `generate_refactor_plan` 新增可选 `sarifPaths?: string[]`（工具总数保持 14 个不变）；`executeCachedRead` 新增可选 `bypassCache?: boolean`，携带非空 `sarifPaths` 时直接调用 `ctx.readCache.recordBypass()`，同时持久化单项目静态快照缓存 `analysisSnapshotCache` 照常命中；
  - 新增 `tests/e2e/sarifIntegration.e2e.test.ts`（基于 `fixtures/polyglot-ecommerce-sample` 临时 Git 仓验证 CLI `assess`/`plan --sarif`、0 测试 `wo-lock-ext-*` vs 已测 `wo-ext-*`、MCP 14 工具数不变，以及修改 `.gitignore` 内 SARIF 文件后第二次 MCP 调用直接旁路 `readCache` 反映最新告警）；同步更新 `AGENTS.md` 与 `ARCHITECTURE.md`（登记 7 个零跨模块耦合业务模块）。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (341 modules, 2103 dependencies)；`src/**/public.ts` 0 errors |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 82 files, 333 passed（+6 项 M24 新增测试，60.91s） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 0 errors |

---

## M23：外部工具编排契约冻结（`ADR-0003`）、`integrations/` 隔离守卫与分组扩展端口

### 交付范围
- **切片 1：`ADR-0003` 契约冻结 + `src/integrations/` 强隔离架构守卫**：
  - 新建 `docs/adr/ADR-0003-external-tooling-orchestration.md`：冻结 Tier 0/1 严格分离、外部检查器安全信任分级（`static_binary_data_config` vs `executable_repo_config`）与显式授权防 RCE、单门禁 `external_checks` 抗平移/去数值 Diff、`src/integrations/` 隔离边界、`LanguageTier1Extensions` 单分组端口与 v2.3 按需受管 LSP 池单所有权原则；
  - 更新 `.dependency-cruiser.cjs`：新增 `integrations-isolation`、`integrations-root-isolation`（封口 `src/integrations/` 根目录散落文件）、`no-core-import-integrations` 与 `no-integrations-deep-import` 4 条 `error` 规则；
  - 更新 `tests/architecture/arch-guard.test.ts`：新增真实 `depcruise` 临时工作区正负向测试，锁死业务模块/语言包/工作流导入 `src/integrations/`、组合根 deep import / 根文件导入及子包/顶层文件越权依赖。
- **切片 2：外部检查/死代码/语义升级契约 + 12 项能力矩阵 + 严格作用域隔离授权校验**：
  - 新建 `src/languages/contracts/portErrorTypes.ts`（22 有效行，追加 `EXECUTABLE_CONFIG_AUTH_REQUIRED` 与 `EXTERNAL_CHECK_FAILED`）与 `src/languages/contracts/externalToolTypes.ts`（168 有效行，冻结 `ExternalCheckProviderPort`、`DeadCodeProviderPort`、精简无二级会话层的 `SemanticUpgradeProviderPort` 与 `LanguageTier1Extensions`）；
  - 更新 `src/languages/contracts/{capabilityTypes,languagePorts,public}.ts`：`CAPABILITY_IDS` 增量注册 `gate_external_checks` 与 `dead_code_analysis`（共 12 项）、`NativeTransformProviderPort.executionTier` 泛化为 `ExecutionTier`、`LanguageAdapter` 仅新增单个可选分组字段 `tier1Extensions?: LanguageTier1Extensions`、`languagePorts.ts` 瘦身至 195 有效行、`public.ts` 全量显式命名导出（零 `export *`）；
  - 更新 `src/languages/{typescript,python,go}/public.ts`：三套 `CAPABILITY_MATRIX` 诚实登记 `gate_external_checks`（`requires_toolchain`/`tier1_exec`）与 `dead_code_analysis`（TS/Go `requires_toolchain`，Python `unsupported`）；
  - 更新 `src/modules/verification/domain/{verificationTypes,aggregateDecision}.ts` 与 `src/modules/verification/public.ts`：扩展 `ExecutionAuthorizationScope`（`project_test_execution` / `executable_config_execution` / `project_test_and_executable_config`）与 `allowedExecutableConfigTools?`，实现严格防串权的 `isValidExecutionAuthorization` 与 `isExecutableConfigAuthorized`（`project_test_execution` 恒返回 `false`、空白名单 `[]` 恒 fail-closed）；补齐 `aggregateDecision.test.ts` 与 `languageRegistry.test.ts` 正负向测试，并同步 `ARCHITECTURE.md`。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (331 modules, 2047 dependencies)；`src/**/public.ts` 0 errors |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 79 files, 327 passed（+3 项 M23 新增测试，53.52s） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 0 errors |

---

## M22：纯结构整备、门禁调度/策略前瞻加固与全泛化变换契约

### 交付范围
- **切片 1：拆分 `architectureAssessment.ts`（零修改 `src/modules/analysis/public.ts`）**：
  - 新建 `src/modules/analysis/domain/assessment/assessmentContext.ts`（143 有效行）：沉淀 `AssessmentIndex`、`buildAssessmentIndex`、`readFileSignals`、`computeFileEvolutionBoost`、`toSeverity`、`resolveProjects`、`isTestLikeFile`、`round2` 与 `createDebtFinding`；
  - 新建 `src/modules/analysis/domain/assessment/structuralDebtCollectors.ts`（149 有效行）与 `debtCollectors.ts`（153 有效行）：声明 `ArchitectureDebtCollector` 策略接口与 6 类内置纯收集器，彻底消除原同行多语句/对象压缩写法；
  - 重构 `src/modules/analysis/domain/architectureAssessment.ts`（85 有效行 ≤ 110）：作为精简协调器遍历内置收集器与可选 `options.extraCollectors`，保持逐字段/逐顺序 100% 等价输出。
- **切片 2：拆分 `workOrderEnricher.ts`**：
  - 新建 `src/modules/analysis/domain/workOrderScoring.ts`（168 有效行 ≤ 170）：沉淀 `DraftWorkOrder`、`EvolutionIndex`、`ScoredOrderGroup`、`WorkOrderScoringContext`、`buildEvolutionIndex`、`computeCalibratedScore`、`resolveRelatedTests`、`flattenScoredGroups` 与 `makeLockOrder`；
  - 重构 `src/modules/analysis/domain/workOrderEnricher.ts`（189 有效行 ≤ 195）：精简为 cycle / safe / blocked 三类工单编排器并预留可选 `extraGroups?` 注入点。
- **切片 3：拆分 `candidateRunner.ts` 与 `verificationPipeline.ts` + 修复 `capabilityPolicy.ts` 可选门禁不变量**：
  - 新建 `src/workflows/execute-safe-step/verificationProviderFactory.ts`（209 有效行）负责有效 `VerificationPolicy`、诊断/测试端口与 `RunVerificationPipelineInput` 构造；`src/workflows/execute-safe-step/candidateRunner.ts` 瘦身至 168 有效行（≤ 170）；
  - 新建 `src/modules/verification/gateDispatcher.ts`（118 有效行）沉淀 `RunVerificationPipelineInput`、`executeSingleGate` 与 `runGateSafely`；`src/modules/verification/verificationPipeline.ts` 瘦身至 137 有效行（≤ 155）；
  - 修复 `src/modules/verification/domain/capabilityPolicy.ts`（180 有效行）：向 `resolveUnavailableOrUnsupportedRule` 传入 `baseRequired: effectiveBase.required`，返回 `{ enabled: true, required: params.baseRequired && strictFailClosed }`，当 `baseRequired === false` 时输出 `remains optional` 文案；于 `tests/modules/verification/capabilityPolicy.test.ts` 新增 1 项回归单测。
- **切片 4：全泛化变换契约、TS 5 类 rename 锁死与单所有权 `Application.dispose()`**：
  - `src/languages/contracts/transformTypes.ts`（254 有效行 ≤ 295）：`SUPPORTED_RENAME_SYMBOL_KINDS` 追加 `"struct" | "method" | "constant"`；`RefactoringErrorCode` 追加 `TOOLCHAIN_UNAVAILABLE` / `TRANSFORM_UNSUPPORTED` / `SYMLINK_ESCAPE` / `OUTSIDE_PROJECT_BOUNDARY` / `UNSAFE_DYNAMIC_USAGE`；4 处输入/计划载荷追加可选 `projectConfigPath?: WorkspacePath`（保留 `tsconfigPath` 兼容）；
  - `src/languages/typescript/transforms/supportMatrix.ts`：将 `SUPPORTED_RENAME_KIND_SET` 锁死于 TS 专属 5 类符号常量并新增 `tests/languages/typescript/supportMatrix.test.ts`；
  - `src/workflows/execute-safe-step/{ports,changeAdapter}.ts`：透传 `projectConfigPath` 并保留 `tsconfigPath` 兼容；
  - `src/composition/{createApplication,cliEntry,mcpEntry}.ts`：`Application` 新增实例级幂等非抛错 `dispose(): Promise<void>` 与 `withOwnedApplication`，仅在创建方 `cliEntry.ts`/`mcpEntry.ts` 的 `try ... finally` 中确定性释放（独立 `try/catch` 绝不吞主异常，零修改 `McpApplication` 与 `adapters/mcp/server.ts`），新增 `tests/composition/applicationLifecycle.test.ts`（3 项单测）。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (329 modules, 2035 dependencies)；`src/**/public.ts` 0 errors |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 0 errors |
| `npm test` | PASSED | `vitest run`: 79 files, 324 passed（+5 项新增单测，既有测试零削弱；首跑出现 1 次 Windows 既有 `projectTestGate.test.ts` 临时目录瞬时 `EPERM`，复跑 79/79 全绿，58.89s） |

---

## M21（P8）：Go 语言双粒度适配 + 持久化只读分析缓存 + v2.1 终版收口

### 交付范围
- **切片 1：持久化只读分析快照缓存（`src/platform/storage/analysisSnapshotCache.ts` + 薄工作流窄端口接线）**：
  - 扩展 `src/platform/storage/stateDirectory.ts` 新增 `resolveCacheRootDir` / `resolveRepoCacheDir`，严格落盘于 OS 状态根目录 `<stateRoot>/cache/<repoHash>/<keyHash>.json`（`storageMode: "memory"` 走内存实现，零触碰宿主机状态目录，绝不向客户目标仓库写任何缓存文件）；
  - 缓存键严格绑定 5 元组 `(workspaceId, projectId, revisionFingerprint, analyzerVersion, configFingerprintHash)`：脏 Git 工作树（`revision.kind === "git" && revision.dirty === true`）自动绕过；复用 `platform/fs/atomicWrite` 原子落盘并带确定性有界条目淘汰（默认 64 条）；损坏 JSON / 未知 `schemaVersion` / 键不匹配均 fail-closed 自动忽略并安全删除重建；
  - 新建 `src/workflows/shared/analysisSnapshotCachePort.ts`（零 `platform/` 直接导入）定义 `CachedProjectAnalysisSnapshot`（含可选 `builtinDiagnostics?: TypeDiagnosticsReport | null`：`undefined` 未采、`null` 无内置类型诊断、对象已采）：`analyze-workspace` 与 `assess-architecture` 可直接复用缓存；`plan-refactor` 严格仅在 `builtinDiagnostics !== undefined` 时命中（避免先 `analyze` 后 `plan` 静默丢失 TS 类型诊断），未采时补采并回写完整快照；写事务提交/回滚（`executeSafeRefactorStep`）与 `safeRollback --apply` 结束后立即失效 `<repoHash>` 缓存。
- **切片 2：语言无关 `graphGranularity: "file" | "package"` 通用扩展 + Go WASM 资产接入**：
  - `src/languages/contracts/rawAnalysisFacts.ts` 为 `RawAnalyzedFileFact` 新增可选 `packageId?: string`；`src/modules/analysis/domain/packageGraphMetrics.ts` + `metrics.ts` + `analysisEngine.ts` 实现 100% 语言无关的 `"package"` 粒度依赖图计算（自动过滤同包自边、在包图上运行既有 Tarjan SCC、展开包环成员文件、保持 `edges.length === summary.edgeCount`），使 P7 Git 演化、模块级聚合与 `assess_architecture` 零改动直接复用；
  - `src/platform/treesitter/wasmRuntime.ts` 与 `scripts/copy-wasm-assets.mjs` 复用既有 `@vscode/tree-sitter-wasm/wasm/tree-sitter-go.wasm`（零 `node-gyp`、零新增第三方依赖），打包至 `dist/platform/treesitter/wasm/`。
- **切片 3：第 3 语言包 `src/languages/go/`（严守 `no-language-subdomain-mesh`，零 Core 写/验证改动）**：
  - `runtime/`：`goModParser.ts`（`GO_LANGUAGE_ID = "go"`、解析 `go.mod` `module`/`go`）、`goFileScanner.ts`（有界扫描 `.go`，排除 `.git`/`vendor`/`testdata`、`SYMLINK_ESCAPE` fail-closed 与严格 UTF-8 解码）、`goProjectContext.ts`（集中幂等释放 `ManagedSyntaxTree`、包目录与外部测试包 `pkg#test` 索引）；
  - `detector/goProjectDetector.ts`：扫描 `go.mod`，声明 `ecosystem: "go"`、`graphGranularity: "package"`；
  - `analysis/`（L1 Tier 0 零执行）：`goImportFactExtractor.ts`（同模块跨包边、同包零边、未解析内部包记 `unresolved_import`）、`goComplexityAndEscapeHatches.ts`（按 `.go` 文件测复杂度并精准映射 `go_nolint -> linter_suppression`、`go_any_interface -> type_bypass`[排除泛型 `[T any]`]、`go_ignored_error -> swallowed_error`、`go_unsafe_pointer -> unsafe_cast`，零字符串误报）、`goUnknownScanner.ts`（捕获 `import "C"` cgo、`reflect` / `reflect.MethodByName`/`FieldByName`、`unsafe`、dot import 与语法错）、`goSymbolExtractor.ts` + `goSymbolAndSliceFacts.ts`（`func`/`method`[`Receiver.Method`]/`struct`/`interface`/`type`/`constant`/`variable`、L1 引用、文件级切片与可变包级 `var`）、`goTestDiscovery.ts`（同包 `*_test.go`）与 `goAnalysisSession.ts`；
  - `patchSupport/goPatchSupport.ts`：Tree-sitter Go 异步写后语法校验 + `*_test.go` 判定；
  - `verification/`：`goPublicApi.ts`（首字母大写导出声明 AST 规范化签名，抗空白/注释/接收者变量名噪声）、`goToolchainProbe.ts` + `goVerificationSupport.ts`（L2 `go vet ./...` 缺失诚实降级 `TOOLCHAIN_UNAVAILABLE` / `TOOL_NOT_AVAILABLE`；授权后 `go test -count=1 ./...` 绑定 `projectRoot`，`extraAllowedEnvKeys` 透传 `GOMODCACHE`/`GOPATH`/`GOCACHE`/`GOROOT`，`WorktreeDependencyProviderPort` 零污染目标仓）；
  - `public.ts` 导出 `GO_CAPABILITY_MATRIX`（`native_*: "unsupported"`）与 `createGoLanguageAdapter()`，仅在 `src/composition/createLanguageAdapters.ts` 注册。
- **切片 4：Go 夹具、测试与 v2.1 终版收口**：
  - 新建 `fixtures/messy-go-monolith/` 与 3 组测试套件：`tests/platform/storage/analysisSnapshotCache.test.ts`（5 项）、`tests/languages/go/goVerification.test.ts`（3 项）、`tests/e2e/goControlPlane.e2e.test.ts`（完整闭环：`discover` → `analyze` 0 环 → `assess_architecture` → `slice` → 3 连负向回滚[坏语法 / 新增 `//nolint` / 破坏大写导出函数] → 正向拆解提交+缓存失效 → `safeRollback --apply`）；`vitest.config.ts` 新增 `src/languages/go/**`（78/78/65/85）覆盖率硬门槛；
  - 同步更新 `AGENTS.md`、`ARCHITECTURE.md`、`README.md`、`.agents/skills/monolith-refactor/SKILL.md`（完整 8 步 SOP）、`docs/security-and-limitations.md`、`docs/supported-transformations.md`、`package.json` 与 3-OS `.github/workflows/ci.yml`（补全 14 MCP 工具、Go/混合仓 `discover`/`assess` 冒烟与双 `.wasm` `npm pack` 校验）。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `git diff --stat src/modules/patching/ src/modules/sandbox/ src/modules/verification/` | PASSED | 严格为空（零 Core 写/沙箱/验证模块改动） |
| `npm run clean` | PASSED | 清除 `dist/` |
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (322 modules, 2002 dependencies)；`src/**/public.ts` 0 errors |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（零 `any`、零空 `catch`、零 `@ts-ignore` 指令、全仓 306 个生产文件最大 341 有效行 ≤ 350） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 77 files, 317 passed（+9 项新增测试，既有 308 项零回归，51.04s） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 0 errors |
| `npm run test:coverage` | PASSED | `vitest run --coverage`: 77 files, 317 passed（74.77s）；全局 85.09% 行 / 83.62% 语句 / 70.70% 分支 / 91.77% 函数；`languages/go/analysis` 90.79% 行、`languages/go/verification` 91.93% 行、`languages/go/patchSupport` 88.88% 行、`languages/go/runtime` 83.59% 行、`languages/go/detector` 80.88% 行、`packageGraphMetrics.ts` 100% 行，全 7 目录阈值达标 |
| `npm pack --dry-run --json` | PASSED | 1235 文件（781 KB 压缩 / 4.05 MB 解压），精确携带 `dist/platform/treesitter/wasm/tree-sitter-python.wasm` 与 `dist/platform/treesitter/wasm/tree-sitter-go.wasm`，零 `tests/`/`fixtures/`/`scripts/`/`.git/` 泄漏 |
| 本仓 Dogfooding（`doctor` / `analyze` / `assess` `. --tsconfig tsconfig.build.json`） | PASSED | `healthy`，306 files，1794 edges，**0 cycles，0 unknowns**；`assess`：31 modules，**0 module cycles**，32 commits |
| 全仓静态安全架构自审 | PASSED | 306 生产文件最大 341 有效行（≤ 350）、0 模块级可变全局 `let`、0 `public.ts` `export *`、0 向目标仓写缓存/临时文件 |

---

## M20B（P7）：Git 演化真实证据 + 模块级依赖拓扑聚合 + 证据驱动的架构质量与技术债体检报告

### 交付范围
- **切片 1：纯只读 Git 演化采样原语（`src/platform/git-cli/gitEvolutionOps.ts`，217 有效行，零业务规则）**：
  - 在 `GitClient` 新增 `readCommitHistorySummary(repoRoot, options)`，复用 `execGitRaw(..., { readOnly: true })`（防卡死 `-c` 参数、`GIT_OPTIONAL_LOCKS=0`、超时与输出截断）；
  - 执行有界 `git log --no-merges --no-renames --numstat --format=... -n <maxCommits> --since=<iso>`（默认 `90` 天、硬上限 `maxCommits <= 500`、跳过超 `50` 文件的大格式化/迁移 commit 并统计 `skippedBulkCommitCount`）；
  - 二进制文件 `--numstat` 的 `-\t-\t<path>` 安全解析为 `0`（零 `NaN`，标注 `isBinary: true`）；`stdoutTruncated: true` 时安全丢弃末尾不完整残行并标注 `truncated: true` 透传至报告 `limitations`；
  - 全部路径校验归一化为相对工作区 POSIX `WorkspacePath`（自动剥离子目录前缀，零宿主机路径泄漏）；非 Git 仓、浅克隆（`rev-parse --is-shallow-repository`）与零提交历史优雅降级返回 `available: false` + 诚实 `degradedReason`。
- **切片 2：三项 100% 语言无关纯领域分析引擎与演化优先级校准（`src/modules/analysis/domain/`，零 I/O，严守 `domain-purity`）**：
  - `evolutionMetrics.ts`（224 有效行）：双重过滤 `> 50` 文件批量 commit，计算单文件 Code Churn（提交次数、增删/净行数、活跃度与 `churnScore`）与 Temporal Co-change Coupling（默认 `>= 3` 次且 `couplingRatio >= 0.5`，标注 `isCrossLanguage`/`isCrossDirectory`），直接暴露跨语言隐式耦合；
  - `moduleDependencyRollup.ts`（205 有效行）：优先基于 `sourceRoots`（或剥离外层 `src/` 前缀）再按 `moduleDepth`（默认 `2`）聚合模块键（避免 `src/modules/analysis/*` 与 `src/modules/patching/*` 折叠进同一桶），复用纯 `tarjan` 检跨模块环，计算模块 `Ca`/`Ce` 与 `instability = Ce / (Ca + Ce)`（`Ca + Ce === 0` 防除零返回 `0`）；
  - `architectureAssessmentTypes.ts`（183 有效行）+ `architectureAssessment.ts`（232 有效行）：零跨模块耦合融合静态图/循环、复杂度、逃生舱、测试盲区、共享契约与 Git 演化证据，产出 6 大技术债分类清单（`cyclic_architecture`、`complexity_hotspot`、`evolution_churn_coupling`、`untested_risk`、`escape_hatch_erosion`、`shared_contract_risk`），每条强制附带量化 `evidence` 与 `whyPrioritize`；
  - `workOrderEnricher.ts` + `refactorPlan.ts`（仅 1 行透传）：将演化权重平滑注入 `workOrders` 排序（同复杂度下高频修改 + 0 测试文件严格前置，无 Git 历史自动回退纯静态公式并写入 `limitations`）。
- **切片 3：薄工作流 + 组合根 + CLI `assess` & 第 14 个 MCP 工具 `assess_architecture`**：
  - 新建 `src/workflows/shared/gitEvolutionPort.ts` 与 `src/workflows/assess-architecture/{types,ports,assessSnapshotCollector,assessArchitecture,index}.ts`（零 `platform/` 直接导入，严守 `workflows-layer-isolation`），升级 `runPlanRefactor` 与多项目 `planReportMerger.ts` 透传演化校准分；
  - `createWorkflowPorts.ts` 注入只读 `GitEvolutionPort`；CLI 新增 `assess <workspace> [--project <id>] [--since-days <n>] [--module-depth <n>] [--json]`；MCP 新增第 14 个只读工具 `assess_architecture`（接入 `readCache` 与写后失效），同步更新 `tests/e2e/mcp.e2e.test.ts` 工具总数 `13 → 14` 与缓存闭环断言；
  - 新增 4 组测试套件：`evolutionMetrics.test.ts`、`moduleDependencyRollup.test.ts`、`architectureAssessment.test.ts`、`architectureAssessment.e2e.test.ts`（真实临时 Git 混合仓多轮共变 commit + 55 文件大格式化跳过 + 二进制文件零 NaN + 非 Git 仓与浅克隆降级）。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run clean` | PASSED | 清除 `dist/` |
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (303 modules, 1812 dependencies)；零新增跨业务模块依赖；`src/**/public.ts` 0 errors |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（零 `any`、零豁免、全部新生产文件 ≤ 232 有效行） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 74 files, 308 passed（+10 项新增测试，MCP 14 工具与缓存写失效闭环通过，59.66s） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 0 errors |
| `npm run test:coverage` | PASSED | `vitest run --coverage`: 74 files, 308 passed（101.60s）；全局 84.73% 行 / 83.49% 语句 / 70.81% 分支 / 91.71% 函数；`modules/analysis/domain` 98.25% 行（`moduleDependencyRollup.ts` 100%、`workOrderEnricher.ts` 100%、`architectureAssessment.ts` 96.87%、`evolutionMetrics.ts` 94.01%）、`workflows/assess-architecture` 88.13% 行，全 6 目录阈值达标 |
| 本仓 Dogfooding（`assess . --tsconfig tsconfig.build.json`） | PASSED | `Git Evolution: available (27 commits / 90d, 101 co-change pairs, skipped 4 bulk commits)`；`Module Topology (depth=2): 30 modules, 138 cross-module edges, 0 module cycles, avg instability=0.52` |

---

## M20A（P6）：全仓技术栈指纹盘点 + 多子项目混合仓聚合 + 确定性跨语言契约模块 + 跨子项目写边界防线

### 交付范围
- **切片 1：全仓 Tier 0 语言构成与声明式技术栈指纹盘点 + 多子项目探测器升级**：
  - 新建 `src/modules/workspace/{stackRules,stackFingerprints,stackInventory}.ts`：零执行、防符号链接逃逸（`SYMLINK_ESCAPE` fail-closed）、有界文件扫描（跳过 `.git`/`node_modules`/`.venv`/`dist`/`build`/`target`/`vendor` 等目录），产出 `WorkspaceStackInventory`（语言分布与占比、基于确定性清单的 React/Next/Express/Prisma/FastAPI/Django/SQLAlchemy/Gin/Maven/Gradle/Cargo/Docker 等栈指纹、诚实 `supportLevel: "full_control_plane" | "inventory_only"` 分级与 `unmanagedPaths`）；
  - 升级 `tsProjectDetector.ts`（无根 `tsconfig.json` 或声明 `workspaces` 时有界子目录发现，保留单根与 `--tsconfig` 100% 兼容）与 `tsPublicApiCollector.ts`（按子项目 `tsconfigPath` 目录前缀自动发现 `<projectRoot>/src/index.ts`）；
  - 升级 `pythonProjectDetector.ts`：单子项目 `INVALID_PYPROJECT_TOML` 不再中断整仓探测，保留该单元并在分析/规划期局部报错（`SYMLINK_ESCAPE` 仍 fail-closed）；
  - `src/languages/contracts/unifiedModelTypes.ts` 与 `src/modules/analysis/domain/{planTypes,unknowns}.ts` 增补 `"cross_language_boundary"` 与 `RefactorWorkOrder.projectId/language`。
- **切片 2：新建零跨模块耦合的确定性跨语言契约模块 `src/modules/contracts/`**：
  - `domain/contractTypes.ts`（纯净零 I/O，严守 `domain-purity`）、`parsers/{openApiParser,protobufParser,sqlSchemaParser}.ts`（零新增第三方依赖解析 OpenAPI YAML/JSON `paths`+methods+`components.schemas`、Protobuf `package`/`service`/`rpc`/`message`、SQL `CREATE TABLE [IF NOT EXISTS]`，忽略非 OpenAPI YAML/JSON）、`contractAssetDiscovery.ts`、`contractReferenceScanner.ts`（严格区分 `deterministic` 显式路径/生成客户端引用 vs `inferred` 端点/表/schema 字面量匹配，并为推断引用产出 `cross_language_boundary` `UnifiedResidualUnknown`）与 `public.ts`（零 `export *`）；严格遵守 `no-unregistered-cross-module-import`。
- **切片 3：多子项目容错聚合工作流**：
  - 新增只读工作流 `runDiscoverWorkspace`（同步接入 CLI `discover` 与 MCP `discover_workspace` + `readCache`），升级 `runDoctorWorkspace`（可选 `includeStackInventory`，缓存探测跳过以保持零开销）；
  - 升级 `runAnalyzeWorkspace`（`multiProjectAnalyzer.ts`）与 `runPlanRefactor`（`multiProjectPlanner.ts` + `planReportMerger.ts`）：单项目/指定 `projectId`/`tsconfigPath` 100% 保持既有输出；多项目未指定时产出聚合报告（`projectScope: "workspace"`、`workspaceSummary`、`byProject[]` 逐单元隔离容错、`contractSummary`），跨子项目 `workOrders` 附带 `projectId`/`language` 并在触碰共享契约时自动注入 `prerequisites` 顺序提示。
- **切片 4：写事务跨子项目与共享契约边界防线（`src/workflows/execute-safe-step/projectBoundaryGuard.ts` + `preflightCheck.ts`）**：
  - 多项目仓执行写事务先运行 `projectBoundaryGuard`：命中共享契约资产优先走 `CONTRACT_IMPACT_WARNING` 门禁（列出受影响 `ProjectUnitId[]`，未提供 `unknownId: "contract_impact:<assetPath>"` 对应指纹审批即 fail-closed 拦截，防止被子项目归属校验误拦）；
  - 跨越 ≥2 个 `ProjectUnit.rootPath` 或与显式 `projectId` 冲突时优先返回 `CROSS_PROJECT_PATCH_BLOCKED`（防被 `AMBIGUOUS_PROJECT_UNIT` 遮盖）；全部路径唯一落入单 `ProjectUnit` 时自动推导 `projectId`；仍无法消歧时交由 `resolveProjectUnit` 返 `AMBIGUOUS_PROJECT_UNIT`；非契约扩展名改动走零扫描快路径。
- **切片 5：薄 CLI & MCP 适配与混合仓 5 项硬断言 E2E**：
  - CLI 新增 `discover <workspace> [--json]` 与 `analyze`/`plan`/`slice`/`verify`/`refactor patch` 的 `--project <projectId>`；MCP 新增第 13 个工具 `discover_workspace`（接入 `readCache`）及全系列可选 `projectId`；
  - 新建夹具 `fixtures/polyglot-ecommerce-sample/` 与 4 组测试文件（`stackInventory.test.ts`、`contractsDiscovery.test.ts`、`projectBoundaryGuard.test.ts`、`polyglotWorkspace.e2e.test.ts` 共 +16 项测试），同步更新 `AGENTS.md` 与 `ARCHITECTURE.md` 为 **6 个高内聚业务模块**。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run clean` | PASSED | 清除 `dist/` |
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (289 modules, 1713 dependencies)；`modules/contracts` 零跨模块依赖；`src/**/public.ts` 0 errors |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（零 `any`、零豁免、全部生产文件 ≤ 350 有效行） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 70 files, 298 passed（+16 项新增测试，既有测试零回归） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 0 errors |
| `npm run test:coverage` | PASSED | `vitest run --coverage`: 70 files, 298 passed（98.19s）；全局 84.23% 行 / 83.19% 语句 / 70.63% 分支 / 91.48% 函数；`workflows/execute-safe-step` 88.56% 行 / 78.44% 分支 / 94.05% 函数（`projectBoundaryGuard.ts` 98.83% 行 / 84.88% 分支 / 100% 函数），全 6 目录阈值达标 |
| 本仓 Dogfooding（`doctor .` & `analyze . --json`） | PASSED | `tsconfig.build.json`：`healthy`，273 files，1524 edges，**0 cycles，0 unknowns** |

---

## M19B（P5）：Python 控制平面安全重构闭环 + L2 门禁 + v2.0 生产级收口

### 交付范围
- **切片 1：Python 写后语法与缩进校验 + 运行时路径/模块共享（`src/languages/python/{runtime,patchSupport}/`）**：
  - 将 `pythonModuleResolver.ts` 迁入 `runtime/` 供 `analysis/` 与 `verification/` 复用（严守 `no-language-subdomain-mesh`），删除 P4 桩文件 `pythonPhase4StubPorts.ts`；
  - `runtime/pythonFileScanner.ts` 增强 `isPythonTestFilePath(filePath, projectRoot)`，相对 `projectRootPath` 精准识别 `tests/`、`test/`、`test_*.py`、`*_test.py`、`conftest.py`；
  - 新建 `patchSupport/pythonPatchSupport.ts`：异步复用 `platform/treesitter` 扫描 `ERROR`/`MISSING` 节点并叠加 AST 块级缩进/Tab 混用校验，精确定位 `file:line:column` 触发 `POST_WRITE_PARSE_FAILED` 与本地逆序回滚。
- **切片 2：Python 4 门禁闭环与 Worktree 只读 `.venv` / `PYTHONPATH` 合并（`src/languages/python/verification/` + 最小核心接线）**：
  - 新建 `verification/pythonSignatureNormalizer.ts` + `verification/pythonPublicApi.ts`：Tier 0 格式无关 AST Public API 快照（优先 `__all__`，追踪跨模块重导出，AST 剥离注释/换行/多余空白/尾逗号免疫格式化误报，并在 `PYTHON_PUBLIC_API_LIMITATION` 诚实声明不解析运行时动态赋值与类型别名归约）；
  - 新建 `verification/pythonToolchainProbe.ts` + `verification/pythonTypeChecker.ts` + `verification/pythonTestRunner.ts` + `verification/pythonVerificationSupport.ts`：
    - 3-OS 安全探测 `.venv` / `PATH` 上的 Python / Pyright / Mypy / Pytest（`shell:false` + `--version` 活体校验过滤 WindowsApps `python3.exe` 商店占位 stub）；
    - L2 `pyright --outputjson`（优先）或 `mypy --no-error-summary --show-column-numbers --no-incremental --cache-dir=<NUL|/dev/null>` 无缓存污染执行，诊断路径脱敏为工作区相对 POSIX 路径，双缺失诚实返 `TOOLCHAIN_UNAVAILABLE`（`TOOL_NOT_AVAILABLE`）；
    - L2 测试执行按 `.venv` pytest → `pytest` → `python -m pytest`（`-p no:cacheprovider`）→ `python -m unittest discover` 探测，严格绑定 `ExecutionAuthorization` 与 `resolveProjectRoot`；实现 `WorktreeDependencyProviderPort` 只读透传主仓 `.venv`/`site-packages` 与 `PYTHONDONTWRITEBYTECODE=1`；
  - 最小核心扩展：`ProjectTestCommandSpec.envOverrides`、`ProbeToolchainInput`/`ResolveTestCommandInput.readonlyLookupRoots`、`capabilityPolicy.ts` 透传 `supported` 能力 `notes` 至 `VerificationReport.limitations` 与 `Evidence.limitations`，以及 `projectTestGate.ts`（保持 ≤ 245 有效行）按 `worktree sourceRoots` 优先 + 主仓只读 `site-packages` 在后以 `path.delimiter` 拼接 `PYTHONPATH`；更新 `PYTHON_CAPABILITY_MATRIX`（点亮 `verified_patch`/`gate_public_api`/`gate_architecture_fitness: "supported"`、`gate_typecheck`/`gate_project_tests: "requires_toolchain"`、`typecheckSource: "external_toolchain"`，保持 `native_*`: `"unsupported"`）。
- **切片 3：单测与真实 Python 屎山控制平面全链路 E2E + 覆盖率硬门槛 + Dogfooding 根治**：
  - 新增 `tests/languages/python/pythonVerification.test.ts`（4 项）与 `tests/e2e/pythonControlPlane.e2e.test.ts`（2 项完整套件：4 场景确定性 3-OS L2 工具矩阵 + 0 测试 Python 屎山 `lock_behavior` → 格式化零误报 → 4 连负向回滚[语法缩进、逃生舱、Public API 改参、循环导入] 0 字节变动 0 残留 Worktree → 正向拆解+`break_cycle` 消环 `cycles === 0` → `safeRollback --apply` 落盘 `rollback` Evidence）；
  - `vitest.config.ts` 新增 `"src/languages/python/**": { lines: 78, statements: 78, branches: 65, functions: 85 }` 覆盖率硬门槛；
  - Dogfooding 本仓发现并根治 `src/languages/typescript/analysis/tsUnknownScanner.ts` 对 `package.json#exports` 将 `"import"` 置于 `"types"` 前的外部依赖（如 `web-tree-sitter`）的 `unresolved_import` 误报，实现本仓 **0 cycles, 0 unknowns**。
- **切片 4：v2.0 生产可用收口**：
  - 升级 `.agents/skills/monolith-refactor/SKILL.md` 为 TS + Python 双语言能力矩阵、7 步控制平面 SOP 与 3 轮失败止损规则；
  - 同步更新 `README.md`、`ARCHITECTURE.md`、`docs/security-and-limitations.md`、`docs/supported-transformations.md` 与 3-OS `.github/workflows/ci.yml`（全平台 `npm ci && npm run clean && npm run check && npm run test:coverage` + TS/Python CLI & MCP 冒烟 + `npm pack` `.wasm` 校验）。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run clean` | PASSED | 清除 `dist/` |
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (274 modules, 1596 dependencies)；`src/**/public.ts` 0 errors |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（零 `any`、零豁免、全部生产文件 ≤ 350 有效行） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 66 files, 282 passed（+6 项新增单测与控制平面 E2E，43.65s） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 0 errors |
| `npm run test:coverage` | PASSED | `vitest run --coverage`: 66 files, 282 passed（70.42s）；全局 83.48% 行 / 82.63% 语句 / 70.14% 分支 / 90.98% 函数；`languages/python/patchSupport` 89.13% 行、`languages/python/verification` 86.61% 行、`languages/python/analysis` 89.12% 行，全 6 目录阈值一次达标 |
| `npm pack --dry-run --json` | PASSED | 1042 文件（614 KB 压缩 / 3.17 MB 解压），精确携带 `dist/platform/treesitter/wasm/tree-sitter-python.wasm` 与 CLI/MCP 入口，零 `tests/`/`fixtures/`/`scripts/`/`.git/` 泄漏 |
| 本仓 Dogfooding（`doctor .` & `analyze . --json`） | PASSED | `tsconfig.build.json`：`healthy`，258 files，1415 edges，**0 cycles，0 unknowns** |

---

## M19A（P4）：纯 JS/WASM Tree-sitter 底座 + Python L1 只读事实分析闭环

### 交付范围
- **切片 1：纯 JS/WASM 底座 `src/platform/treesitter/`（零原生编译、零模块级全局可变状态、≤ 207 有效行）**：
  - 引入纯 JS/WASM 运行时依赖 `web-tree-sitter@0.25.10`、`smol-toml@^1.9.1` 与开发依赖 `@vscode/tree-sitter-wasm@0.3.1`（零 `node-gyp`/C++ 编译器、零 `install` 脚本），新增 `scripts/copy-wasm-assets.mjs` 仅在 `npm run build`（与 `tests/globalSetup.ts`）按需复制单语言 `tree-sitter-python.wasm` 至 `dist/platform/treesitter/wasm/`（不入 `package.json#files` 亦不提交二进制至 Git）；
  - `wasmRuntime.ts`（207 有效行）：显式工厂 `createTreeSitterRuntime()` 隔离实例级不可变 `Language` 缓存，经 `createRequire(import.meta.url)` 精确定位 `web-tree-sitter/tree-sitter.wasm`（零依赖 `process.cwd()`），优先加载打包同级 `./wasm/` 并封装幂等 `dispose()` 的 `ManagedSyntaxTree`（自动 `tree.delete()` / `parser.delete()` 防 WASM 堆泄漏）；
  - `astUtils.ts`（183 有效行）+ `index.ts`（28 有效行）：基于迭代 `TreeCursor`（`finally` 确定性释放）提供只读遍历、1-based `SourcePosition`、注释提取、有效行数统计与 `ERROR`/`MISSING` 语法错扫描原语。
- **切片 2：新建 `src/languages/python/` L1 只读语言包（严守 `runtime/ ← {detector, analysis}/ ← public.ts`，全部 ≤ 234 有效行，零修改 `src/modules/`）**：
  - `runtime/`：`pythonConfigParser.ts`（231 有效行，基于 `smol-toml` 解析 `pyproject.toml` 的 `[project]`/`[tool.poetry]`/`[tool.setuptools]`/`[tool.pytest]`、`src/` 与扁平布局及 `setup.cfg`/`setup.py`/`requirements.txt` 探测）、`pythonFileScanner.ts`（190 有效行，有界防符号链接逃逸 `SYMLINK_ESCAPE` fail-closed + 严格 UTF-8 解码 fail-closed，强制跳过 `.venv`/`venv`/`__pycache__`/`.mypy_cache`/`.pytest_cache`/`.git`/`build`/`dist`/`*.egg-info`）、`pythonProjectContext.ts`（133 有效行，集中管理与幂等释放会话全部 `ManagedSyntaxTree`）、`pythonPhase4StubPorts.ts`（88 有效行，P4 诚实 fail-closed 写后语法与验证桩端口）；
  - `detector/pythonProjectDetector.ts`（232 有效行）：实现 `ProjectDetectorPort`（`pyproject.toml` > `setup.cfg` > `setup.py` > `requirements.txt` 按目录去重、忽略虚拟环境嵌套、非 Python `explicitConfigPath` 静默返回空数组）；
  - `analysis/`（严格 Tier 0 零执行、零子进程）：`pythonModuleResolver.ts`（81 有效行）+ `pythonImportFactExtractor.ts`（219 有效行，支持绝对/相对导入、`__init__.py`、`src/` 映射、`if TYPE_CHECKING:` 与未解析内部导入记入 `ResidualUnknown`）、`pythonComplexityAndEscapeHatches.ts`（234 有效行，有效行数、最大函数/方法行数与圈复杂度 + AST `comment`/类型注解/`except_clause` 精准扫描 5 类逃生舱：`py_any_annotation -> type_bypass`、`py_type_ignore -> checker_suppression`、`py_noqa`/`py_pylint_disable -> linter_suppression`、`py_bare_except_pass -> swallowed_error`，100% 免疫字符串与三引号 docstring 伪注释误报）、`pythonSymbolExtractor.ts`（196 有效行）+ `pythonReferenceFinder.ts`（131 有效行）+ `pythonSliceConsumers.ts`（117 有效行）+ `pythonSymbolAndSliceFacts.ts`（230 有效行，顶层符号与 `Owner.method` `SymbolId`、L1 AST 引用查找、模块级可变全局变量/顶层副作用/内部边/环内符号边/外部消费方与 `ProjectConfigSliceSummary`）、`pythonUnknownScanner.ts`（203 有效行，捕获 `exec`/`eval`/`__import__`/`importlib.import_module`/`getattr`/`setattr`/`delattr`/`from x import *` 与语法错误）、`pythonTestDiscovery.ts`（75 有效行）与 `pythonAnalysisSession.ts`（158 有效行）；
  - `public.ts`（99 有效行）：导出 `PYTHON_LANGUAGE_ID`、`PYTHON_CAPABILITY_MATRIX`（诚实标注 `symbols_and_references: "partial"`，`verified_patch`/`gate_typecheck`/`gate_public_api`/`gate_project_tests`/`native_*` 均为 `"unsupported"`）与 `createPythonLanguageAdapter()`。
- **切片 3：组合根接线 + `fixtures/messy-python-monolith/` + 正负向与编译产物 CLI/MCP 冒烟测试**：
  - `src/composition/createLanguageAdapters.ts` 仅 1 行注册 `createPythonLanguageAdapter()`；`git diff --stat src/modules/` 严格为空；
  - 新建 `fixtures/messy-python-monolith/`（`pyproject.toml`、`src/` 布局、`billing.py <-> ledger.py` 循环导入、200+ 行上帝函数 `process_enterprise_billing_cycle` 与上帝类 `BillingEngine`、可变全局 `INVOICE_CACHE`/`PENDING_QUEUE`、5 类逃生舱 + docstring/字符串伪注释防误报样本、`importlib`/`eval`/`exec`/`__import__`/`getattr`/`setattr`/`from .utils import *`/未解析内部导入、0 测试热点与带测试叶模块 `reporting.py`）；
  - 新增 `tests/platform/treesitter/wasmRuntime.test.ts`（4 项）与 `tests/languages/python/pythonAnalysis.integration.test.ts`（5 项，含正负向矩阵与从外部 `cwd` 执行 `dist/` CLI `doctor`/`analyze`/`plan`/`slice` 及 MCP stdio 冒烟测试）；同步更新 `tests/workflows/analyzeWorkspace.integration.test.ts` 覆盖多语言空工作区返回 `NO_SUPPORTED_PROJECT_UNIT` 及显式 `tsconfigPath` 返回 `TSCONFIG_NOT_FOUND`。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run clean` | PASSED | 清除 `dist/` |
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (268 modules, 1540 dependencies)；`src/**/public.ts` 0 errors；`git diff --stat src/modules/` 为空 |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（零 `any`、零豁免、全部新增生产文件 ≤ 234 有效行） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 64 files, 276 passed（+9 项新增测试，52.45s） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json && node scripts/copy-wasm-assets.mjs` 0 errors |
| `npm run test:coverage` | PASSED | `vitest run --coverage`: 64 files, 276 passed（74.87s）；全局 83.17% 行 / 82.48% 语句 / 70.34% 分支 / 90.43% 函数；`platform/treesitter` 83.12% 行 / 81.48% 分支、`languages/python/analysis` 88.94% 行 / 97.32% 函数，全目录阈值均达标 |
| `npm pack --dry-run --json` | PASSED | 1018 个文件（591 KB 压缩 / 3.05 MB 解压），精确携带 `dist/platform/treesitter/wasm/tree-sitter-python.wasm`，零 `tests/`/`fixtures/`/`scripts/`/`.git/` 泄漏 |

---

## M18（P3）：`analysis` 事实与算法彻底分离 + `refactoring` 去空壳收敛 + 全链路异步化 + 异步 `"toy"` E2E 验收

### 交付范围
- **切片 1：完整收口 `src/languages/typescript/`（严守 `no-language-subdomain-mesh`）**：
  - `src/languages/typescript/runtime/`：完整迁入原 `src/platform/ts-project/` 6 文件并删除原目录，`patchSupport/tsPatchSupport.ts` 切至 `../runtime/syntaxVerifier.js`；
  - `src/languages/typescript/analysis/`：迁入 10 个 TS 原始事实采集器（`tsDependencyFactExtractor.ts`、`tsEscapeHatchScanner.ts`、`tsComplexityCollector.ts`、`tsSymbolsCollector.ts`、`tsSliceSymbolsCollector.ts`、`tsSliceFactCollector.ts`、`tsUnknownScanner.ts`、`tsRelatedTestDiscovery.ts`、`tsPublicApiCollector.ts`、`tsDiagnosticsCollector.ts`）与异步 `tsAnalysisSession.ts`（实现 `StaticAnalysisProviderPort`），**仅提取原始事实与由 Core 传入 `knownCycles` 的环内符号边，零 Tarjan/热点/规划/切片聚类算法**；
  - `src/languages/typescript/transforms/`：完整迁入原 `src/modules/refactoring/` TS `moveSymbol`/`renameSymbol` 规划、重写、本地逆序回滚与异步 `tsNativeTransformProvider.ts`（实现 `NativeTransformProviderPort`），并将 `vitest.config.ts` 的 **80% 行 / 80% 语句 / 70% 分支 / 90% 函数** 覆盖率硬门槛原子平移至 `src/languages/typescript/transforms/**`；
  - `src/languages/typescript/public.ts`：导出完整 5 端口 `createTypeScriptLanguageAdapter(): LanguageAdapter`（零 `export *`，零泄漏 `ts-morph` 类型）。
- **切片 2：`src/modules/analysis/` 纯化 + `src/modules/refactoring/` 去空壳 + 依赖封口**：
  - `src/languages/contracts/transformTypes.ts` + `rawAnalysisFacts.ts` + `languagePorts.ts` + `public.ts`：收敛通用 `TransformPlan`/`TransformReceipt`/`RefactoringError` 契约，扩展 `ExtractSliceFactsInput.knownCycles`；
  - `src/modules/analysis/`：清空全部 13 个 TS 采集器文件，纯化 `domain/` 经 `type-only` 复用 `contracts/public.ts` 唯一 DTO；将 `RefactorSliceReport` 泛化为必填 `projectConfigSummary: ProjectConfigSliceSummary`（TS 扩展存 `languageMetadata` 并保留可选兼容投影 `tsconfigSummary?`）；新建纯组装器 `domain/refactorSliceAssembler.ts` 与异步编排器 `analysisEngine.ts`（先跑 Core Tarjan 再传 `knownCycles` 给 `extractSliceFacts`，幂等异步 `dispose()`）；
  - 删除空壳 `src/modules/refactoring/` 与已清空 `src/platform/ts-project/`；`.dependency-cruiser.cjs` 启用 `no-ts-morph-outside-ts-language`（同时匹配 `node_modules/(ts-morph|typescript)` 与裸包名）并收敛 `no-direct-write-module-runtime-import`；`tests/architecture/arch-guard.test.ts` 新增 `ts-morph`/`typescript` 负向/正向沙箱测试，同步 `AGENTS.md`/`ARCHITECTURE.md` 为 **5 个高内聚业务模块**。
- **切片 3：工作流全异步化、`projectUnitResolver` 统一消歧、MCP 缓存与组合根防膨胀拆分**：
  - 新建 `src/workflows/shared/projectUnitResolver.ts`（108 行）：统一处理 `projectId` 与兼容别名 `tsconfigPath`（单项目自动选中、多项目未指定 fail-closed 返 `AMBIGUOUS_PROJECT_UNIT` 并列候选）；
  - 全量异步化 `analyze-workspace`（`doctorWorkspace` 附带能力矩阵）、`inspect-symbols`、`plan-refactor`、`verify-workspace` 与 `execute-safe-step`（删除重复 `analysisSnapshotAdapter.ts`，支持 `builtin_session` 与 `external_toolchain` 类型检查、`requireFullToolchain` 与 `nativeTransform === null` fail-closed 返 `CAPABILITY_UNSUPPORTED`，所有会话在 `finally` 幂等异步释放）；
  - `src/adapters/mcp/readCache.ts` 与 `tools/readCacheHelper.ts`：`ReadCacheKey.tsconfigPath` 升级为 `projectKey`；`src/adapters/cli/sliceFormatter.ts` 适配 `projectConfigSummary`；
  - 拆分 `src/composition/`：`createLanguageAdapters.ts`（支持 `options.languageAdapters` 覆盖注入）+ `createWorkflowPorts.ts` + 薄门面 `createApplication.ts`（150 行）。
- **切片 4：异步 `FakeLanguageAdapter` (`"toy"`) 6 步端到端架构验收 + `projectUnitResolver` 单测**：
  - `tests/workflows/projectUnitResolver.test.ts`（3 项）：覆盖空项目、单项目自动选中、多项目 `projectId`/`tsconfigPath` 消歧与 `AMBIGUOUS_PROJECT_UNIT`/`PROJECT_UNIT_NOT_FOUND`；
  - `tests/e2e/multilanguageFramework.e2e.test.ts`（1 项 6 步真实 Git 闭环）：注入真异步 `"toy"` 适配器（无 `tsconfig.json`），全绿跑通 `doctorWorkspace` 发现与能力矩阵 → `analyzeWorkspace`/`planRefactor` 复用 Core Tarjan 检环并前置 `lock_behavior` → `verifiedPatch` 缺失 L2 工具时默认诚实降级（`typecheck: skipped(TOOL_NOT_AVAILABLE)` + `Evidence.limitations`）原子提交 / `requireFullToolchain: true` fail-closed 回滚 / 工具报错阻断 / 工具通过 → 坏语法异步校验逆序回滚 & 新增 `toy_ignore` 触发 `ArchitectureFitnessGate` 拦截回滚 → `moveSymbol` 返 `CAPABILITY_UNSUPPORTED` → `safeRollback --apply` 非破坏性 `git revert` 并写入 `rollback` Evidence。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run clean` | PASSED | 清除 `dist/` |
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (245 modules, 1388 dependencies)；`no-ts-morph-outside-ts-language` 生效；`src/**/public.ts` 0 errors |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（零 `any`、零豁免、全文件 ≤ 350 有效行） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 62 files, 267 passed（+5 项新增测试，既有 262 项零削弱全绿，48.71s） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json` 0 errors |
| `npm run test:coverage` | PASSED | `vitest run --coverage`: 62 files, 267 passed（84.92s）；全局 82.62% 行 / 82.27% 语句 / 70.26% 分支 / 90.28% 函数；`languages/typescript/transforms` 84.36% 行 / 74.16% 分支 / 96.59% 函数、`modules/analysis` 92.85% 行、`modules/patching` 87.44% 行、`modules/sandbox` 81.28% 行、`workflows/execute-safe-step` 86.06% 行 / 76.12% 分支、`composition` 91.89% 行，全目录阈值均达标 |

---

## M17B（P2）：零过渡债切净 Core 4 模块 + `src/languages/typescript/` 基础 4 端口

### 交付范围
- **切片 1：新建 `src/languages/typescript/` 基础 4 端口（严守 `no-language-subdomain-mesh`，零 `ts-morph` 类型泄漏）**：
  - `src/languages/typescript/detector/tsProjectDetector.ts`（146 有效行）：实现 `ProjectDetectorPort`，识别 `tsconfig.json` 与显式 `explicitConfigPath` 边界校验，生成确定性 `ProjectUnitDescriptor`（`ecosystem: "node"`、`graphGranularity: "file"`、自动探测 `package.json`）；
  - `src/languages/typescript/patchSupport/tsPatchSupport.ts`（70 有效行）：实现异步 `SyntaxAndPatchSupportPort`，封装 `.ts/.tsx/.mts/.cts` 源码与 TS 测试路径判定，委托 `platform/ts-project/syntaxVerifier.ts` 做写后语法校验；
  - `src/languages/typescript/verification/tsVerificationSupport.ts`（246 有效行）：迁入原 `modules/verification/gates/projectTestScriptInspector.ts` 的 `package.json#scripts.test` 探测与无 shell `npm-cli.js` 解析，实现 `VerificationProviderPort`（显式标注 `projectTestsTier: "tier1_exec"`，支持工厂可选参数 `resolveNpmCommand` 覆盖）；
  - `src/languages/typescript/public.ts`（77 有效行）：最小化唯一出口，导出 `TYPESCRIPT_LANGUAGE_ID`、`TYPESCRIPT_CAPABILITY_MATRIX` 及 3 个基础端口工厂（零 `export *`）。
- **切片 2：双路径坐标系与 `workspace` / `sandbox` 升级（零隐式 TS 回退）**：
  - `src/platform/fs/projectRootResolver.ts`（64 有效行）：对齐 ADR-0002 §4.2，在 `platform/fs` 提供共享边界校验函数 `resolveProjectRoot(workspaceRootAbs, projectRootPath)`，防路径穿越、绝对路径越界、符号链接逃逸与非目录路径，供 `sandbox`/`verification` 与后续语言包统一复用；
  - `src/modules/workspace/`（`types.ts` 57 有效行、`inspectWorkspace.ts` 222 有效行）：`WorkspaceDescriptor` 新增 `projects` 与 `unmanagedPaths`（保留 `tsconfigPath` 为纯投影）；彻底删除 `probeTsConfig`，`projectDetectors` 未传或为空时严格返回 `projects: []`，有 ≥1 个有效 `ProjectUnit` 即不为 `unhealthy`；
  - `src/modules/sandbox/`（`dependencyStrategy.ts` 120 有效行、`worktreeDependencyResolver.ts` 185 有效行、`transactionTypes.ts` 251 有效行、`sandboxManager.ts` 190 有效行）：泛化 `ecosystem` 与 `projectRootPath`；`node-path-readonly` 按 `projectRoot/node_modules -> repoRoot/node_modules -> monorepo 祖先` 优先级收集，不动 11 态事务状态机。
- **切片 3：`src/modules/patching/` 彻底移除 `platform/ts-project` 与 TS 正则硬编码**：
  - `patchTypes.ts`（188 有效行）、`patchPolicy.ts`（217 有效行）、`patchPlanner.ts`（167 有效行）、`patchApplier.ts`（279 → **251** 有效行）、`public.ts`（28 有效行）：接收 `projectId` / `projectRootPath` 与必需窄端口 `syntaxSupport: SyntaxAndPatchSupportPort`，全异步 `await syntaxSupport.verifyWrittenSyntax(...)` 校验失败触发逆序本地回滚，彻底清零 `modules/patching -> platform/ts-project` 依赖。
- **切片 4：`src/modules/verification/` 彻底瘦身、消灭平行 DTO 与能力感知策略**：
  - 消灭平行 DTO：`architectureFitnessTypes.ts`（69 有效行）与 `verificationTypes.ts`（**241** 有效行）改为 `type-only` 引用 `src/languages/contracts/public.ts` 唯一规范 DTO，删除 TS 7 键 `createZeroEscapeHatchDeltas()` 与写死 `LOCK_BEHAVIOR_FORBIDDEN_HATCHES`，`architectureFitnessDiff.ts`（239 有效行）改为按 `StandardEscapeHatchCategory`（`lock_behavior` 禁 `checker_suppression`/`linter_suppression`）与 `category:rawKind` 净增比对；
  - 新建 `src/modules/verification/domain/capabilityPolicy.ts`（171 有效行）：纯函数 `resolveEffectiveVerificationPolicy` 实现 ADR-0002 §7.2 真值表，补充 `TOOL_NOT_AVAILABLE` / `UNSUPPORTED_BY_LANGUAGE` / `NO_TEST_RUNNER` / `DEFAULT_PLACEHOLDER` / `INVALID_PROJECT_MANIFEST` 原因码；
  - 删除 `src/modules/verification/gates/projectTestScriptInspector.ts`；`projectTestGate.ts` 从 329 有效行瘦身至 **225 有效行**，改为经 `resolveProjectRoot` + `testCommandResolver` 在子项目 `cwd` 安全执行；`typeCheckGate.ts`（162 有效行）与 `publicApiGate.ts`（179 有效行）去 TS 文案硬编码；
  - 最小接线点：`workflows/execute-safe-step/{analysisSnapshotAdapter.ts(98 有效行),patchExecutorAdapter,transactionFinalizer,candidateRunner,ports,executeSafeRefactorStep}.ts`、`workflows/verify-workspace/{ports,verifyWorkspace}.ts` 与 `composition/createApplication.ts`（258 有效行）去除 `LOCK_BEHAVIOR_TSCONFIG_LIMITATION` 与 `"package.json#scripts.test"` 硬编码并由组合根统一注入 TS 基础端口。
- **新增测试矩阵（+11 项，4 个新测试文件）**：
  - `tests/modules/verification/capabilityPolicy.test.ts`（3 项）：`requires_toolchain` 工具缺失默认降级为 `optional` + 写入 `limitations`（诚实 `skipped(TOOL_NOT_AVAILABLE)` 绝非 `passed`、`safe_to_commit`）vs `requireFullToolchain: true` 严格 `inconclusive` 阻断、`lock_behavior` 永不降级 `project_tests` 与 `unsupported` 处理；
  - `tests/modules/patching/multilanguagePatching.test.ts`（2 项）：注入 Python 风格异步 `SyntaxAndPatchSupportPort` 验证 `lock_behavior` 放行 `tests/test_x.py`、拦截 `app.py`，以及异步语法校验失败触发逆序本地回滚；
  - `tests/modules/verification/multilanguageFitnessAndTestGate.test.ts`（2 项）：验证 `py_type_ignore` / `py_noqa` 在 `refactor` 与 `lock_behavior` 触发 `ANTI_CHEAT_ESCAPE_HATCH_ADDED`，以及自定义 `projectRootPath` + `testCommandResolver` 在子项目 `cwd` 下安全执行并阻断越界路径；
  - `tests/modules/sandbox/projectRootResolver.test.ts`（4 项）：验证 `resolveProjectRoot` 正常解析与穿越/缺失/非目录/符号链接逃逸拦截、子项目 `node_modules` 优先收集与 `inspectWorkspace` 零检测器返 `projects: []`。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run clean` | PASSED | 清除 `dist/` |
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (243 modules, 1348 dependencies)；`modules/patching` 零依赖 `platform/ts-project`；`src/**/public.ts` 0 errors |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（所有新建/改造生产文件 ≤ 258 有效行，`projectTestGate.ts` 225 行、`verificationTypes.ts` 241 行、`patchApplier.ts` 251 行） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 60 files, 262 passed（+11 项新增测试，既有 251 项零削弱全绿，39.31s） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json` 0 errors |
| `npm run test:coverage` | PASSED | `vitest run --coverage`: 60 files, 262 passed（74.01s）；全局 82.23% 行 / 82.02% 语句 / 70.04% 分支 / 89.31% 函数；`modules/patching` 87.44% 行、`modules/sandbox` 81.28% 行、`modules/verification` 98.18% 行、`capabilityPolicy.ts` 97.36% 行、`workflows/execute-safe-step` 84.81% 行、`platform/fs/projectRootResolver.ts` 84.00% 行，全目录阈值均达标 |

---

## M17A（P1）：多语言纯增量底座——`shared/` 泛化、唯一契约真相源与架构守卫

### 交付范围
- **零依赖共享值对象扩展（`src/shared/`）**：
  - 新建 `src/shared/languageId.ts`（199 有效行）：定义品牌值对象 `LanguageId`（`/^[a-z][a-z0-9-]{0,31}$/`）、`ProjectRootPath`（`WorkspacePath | "."`）、确定性格式校验 `ProjectUnitId`（`<languageId>:<rootPath>[#<variant>]`）、`ExecutionTier`（`"tier0_static" | "tier1_exec"`）、`GraphGranularity`（`"file" | "package"`）及纯 POSIX 路径坐标辅助 `joinProjectRelativePath` / `isPathInsideProjectRoot`（零 `node:path`、零外部依赖）；
  - 演进 `src/shared/symbolId.ts`（193 有效行）：100% 向后兼容 `sym:v1` 与既有 5 类 `SYMBOL_KINDS`，增量扩展 `method | module | struct | enum | trait | constant`。
- **全仓唯一跨语言契约真相源（新建 `src/languages/contracts/`，严格仅依赖 `src/shared/`）**：
  - `capabilityTypes.ts`（70 有效行）：`CapabilityId`、`CapabilityStatus`、`TypeCheckSource`、`CapabilityEntry`、`LanguageCapabilityMatrix` 及纯查询辅助函数；
  - `projectUnitTypes.ts`（39 有效行）：`ProjectEcosystemKind`、`ProjectUnitDescriptor`、`ProjectDiscoveryWarning`、`WorkspaceDiscoveryResult`；
  - `unifiedModelTypes.ts`（118 有效行）：全仓唯一跨语言共享只读 DTO——5 类 `StandardEscapeHatchCategory`（`type_bypass | checker_suppression | linter_suppression | unsafe_cast | swallowed_error`，附 `rawKind`）、`UnifiedEscapeHatchFinding`、`UnifiedFileComplexityMetrics`、`UnifiedDiagnostic`（`code: string | number`）、`UnifiedDiagnosticsSnapshot`、`UnifiedPublicApiSnapshot`（`analyzer: { name, version }` + `configFingerprint`）、`UnifiedUnknownCategory`、`UnifiedResidualUnknown`、`ProjectConfigSliceSummary`；
  - `rawAnalysisFacts.ts`（141 有效行）：落实「语言出事实、Core 算算法」——`RawFileDependencyFact`、`RawProjectAnalysisFacts`、`RawSliceFacts`、`RawSymbolSummary`、`RawSymbolReferenceLocation`、`SyntaxCheckFileInput`、`SyntaxCheckResult`、`ProjectTestCommandResolution`；
  - `languagePorts.ts`（235 有效行）：5 个全异步正交窄端口（`ProjectDetectorPort`、`StaticAnalysisProviderPort`/`LanguageAnalysisFactsSession`（含幂等 `dispose` 与 `capturePublicApi` 唯一归口）、`SyntaxAndPatchSupportPort`、`VerificationProviderPort`（显式 `ExecutionTier` 标注、含 `probeToolchain` 与 `describeLockBehaviorTestRequirement`）、`NativeTransformProviderPort`）+ 独立窄端口 `WorktreeDependencyProviderPort` 与 `LanguageAdapter` 聚合接口；
  - `public.ts`（101 有效行）：唯一出口，显式具名导出，零 `export *`。
- **零全局状态语言注册表（新建 `src/languages/registry/`，严格仅依赖 `src/shared/` 与 `contracts/public.ts`）**：
  - `languageRegistry.ts`（148 有效行）+ `public.ts`（6 有效行）：纯工厂 `createLanguageRegistry(adapters)`，对重复 `LanguageId`（`DUPLICATE_LANGUAGE_ID`）及端口归属不一致（`ADAPTER_LANGUAGE_MISMATCH`）fail-closed 拒绝，提供只读确定性排序 `getAdapter`/`listAdapters`/`listCapabilityMatrices` 与结构化 `requireCapability`（`LANGUAGE_NOT_REGISTERED`、`CAPABILITY_UNSUPPORTED`、`CAPABILITY_REQUIRES_TOOLCHAIN`）；在 `vitest.config.ts` 新增 `src/languages/registry/**` 覆盖率防退化阈值（`lines/statements: 80, branches: 70, functions: 85`）。
- **依赖架构守卫强化与文档同步（`.dependency-cruiser.cjs` + `tests/architecture/arch-guard.test.ts` + `AGENTS.md` + `ARCHITECTURE.md`）**：
  - 新增 `languages-contracts-purity`、`languages-registry-isolation`、`no-languages-deep-import`、`no-languages-cross-pkg-deep-import`、`no-core-import-concrete-language`、`no-language-import-modules`、`no-cross-language-import`、通用目录匹配的 `no-language-runtime-upward-import` 与 `no-language-subdomain-mesh`（覆盖任意非 `runtime/` 子域含 `patchSupport/`）；扩展 `no-direct-write-module-runtime-import` 覆盖 `src/languages/*/transforms/`；更新 `domain-purity` + `domain-contracts-type-only` 放行 `modules/*/domain/` 对 `contracts/public.ts` 的 `type-only` 导入并阻断运行期值导入；
  - 新增 `tests/shared/languageId.test.ts`（6 项）、`tests/languages/registry/languageRegistry.test.ts`（5 项）及 `tests/architecture/arch-guard.test.ts` 新增 4 组全套正负向沙箱测试并扩展 `src/languages/*` 目录防漂移检查；
  - 严格零修改 `src/modules/`、`src/workflows/`、`src/adapters/`、`src/composition/` 与 `package.json`。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run clean` | PASSED | 清除 `dist/` |
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (237 modules, 1278 dependencies)；`src/**/public.ts` 0 errors |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（所有新增/修改生产文件 ≤ 235 有效行，零 `any`、零 `export *`） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 56 files, 251 passed（+15 项新增测试，既有 236 项零改动全绿，44.67s） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json` 0 errors |
| `npm run test:coverage` | PASSED | `vitest run --coverage`: 56 files, 251 passed（69.77s）；全局 82.17% 行 / 81.96% 语句 / 70.03% 分支 / 89.41% 函数；`src/languages/registry/languageRegistry.ts` 100% 全维度、`src/shared/languageId.ts` 95.45% 行 |

---

## M16（P0）：v2 多语言高内聚架构 RFC 冻结与宪章更新

### 交付范围
- **深度只读源码审计与冻结 RFC（新建 `docs/adr/ADR-0002-multilanguage-architecture.md`）**：
  - 逐文件核实真实行号并记录现有 10 大耦合面（同步 `AnalysisSession`、平行重复 DTO、`aggregateDecision` 死锁、`refactorSliceTypes.tsconfigSummary`、`architectureFitnessDiff` 硬编码枚举与测试正则、`transactionFinalizer`/`patchExecutorAdapter` 硬编码 npm/tsconfig、`projectTestGate` 351 行上限压力、`sandbox` 根级 `node_modules` 假设、`patching` TS 语法与扩展名、`composition` 装配膨胀与 `SymbolId` 扩展边界）；
  - 冻结目标目录拓扑、对 `domain-purity` 的 `type-only` 最小放行更新、`no-direct-write-module-runtime-import` 扩展覆盖 `src/languages/*/transforms/` 以及 7 条新 `.dependency-cruiser.cjs` 规则精确草案；
  - 冻结两级模型 `Workspace → ProjectUnit[]`、双路径坐标系 `resolveProjectRoot`、`AMBIGUOUS_PROJECT_UNIT` fail-closed 规则、5 个正交全异步窄端口（含 TS 活跃会话复用 `collectBuiltinTypeDiagnostics` 零二次冷启动）+ 独立 `WorktreeDependencyProviderPort` 解耦沙箱依赖解析；
  - 冻结单一共享 DTO 真相源（`src/languages/contracts/public.ts`、`SymbolId` 兼容 `sym:v1` 与 `Owner.method` 唯一方法/接收者编码、`StandardEscapeHatchCategory` + `rawKind`、`Diagnostic.code: string | number`、`UnifiedPublicApiSnapshot`、去 TS 化 `RefactorSliceReport` 与 `graphGranularity: "file" | "package"` 预留）；
  - 冻结 `CapabilityMatrix` 与 `resolveEffectiveVerificationPolicy` 全真值表、`modules/refactoring/` 零空壳收敛与 `vitest.config.ts` 覆盖率阈值原子平移策略、WASM/子进程资源唯一所有权与幂等异步释放规范，以及 Wave 1（P1–P5：TS+Python v2.0 + 实战验货）与 Wave 2（P6–P7：混合仓契约 + Go + 分层缓存 + 3 项语言无关项目理解增强：`StackInventory` / 有界只读 Git 演化信号 / 目录级依赖矩阵与体检摘要）验收矩阵。
- **审慎更新工程宪章（`AGENTS.md` 第 1 节）**：
  - 仅更新第 1 节产品定位与分级执行/诚实边界说明并索引 `ADR-0002`，完整保留第 2 节目录树与“6 个高内聚业务模块”字样，确保与当前真实目录及 `tests/architecture/arch-guard.test.ts` 100% 同步。
- **边界核验**：本阶段严格零修改 `src/`、`tests/`、`package.json`、`.dependency-cruiser.cjs`、`vitest.config.ts`、`ARCHITECTURE.md`。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (228 modules, 1241 dependencies)；`src/**/public.ts` 0 errors |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 54 files, 236 passed（41.69s，含 `arch-guard.test.ts` 目录同步校验） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json` 0 errors |
| `npm run test:coverage` | NOT RUN | 本里程碑纯文档交付，零修改 `src/` 与 `tests/` |

---

## M15.1：工程硬化——文档同步防漂移、写模块防绕过与本地回滚、覆盖率门禁

### 交付范围
- **活文档单一真相与自动防漂移（`AGENTS.md` + `ARCHITECTURE.md` + `tests/architecture/arch-guard.test.ts`）**：
  - 同步 `AGENTS.md` 拓扑为 6 个高内聚业务模块（补齐 `modules/patching/` 与 `platform/storage/`），并登记 `no-direct-write-module-runtime-import` 写模块防绕过约束；
  - 将 `AGENTS.md` 与 `ARCHITECTURE.md` 中的“不做文件持久化 Evidence 迁移”明确为“不做跨大版本 Evidence 文件格式自动迁移”；
  - 在 `tests/architecture/arch-guard.test.ts` 新增自动防漂移校验，确保存量 `src/modules/*` 与 `src/platform/*` 目录清单与两份文档一致。
- **写模块双层防绕过与底层本地逆序回滚（`.dependency-cruiser.cjs` + `src/platform/fs/` + `src/modules/{refactoring,patching}/`，零跨业务模块耦合）**：
  - `.dependency-cruiser.cjs` 新增 `no-direct-write-module-runtime-import`，禁止 `src/` 下除 `composition/` 与写模块自身外对 `modules/(refactoring|patching)/` 做非 `type-only` 运行期导入；
  - `src/platform/fs/atomicWrite.ts`（219 有效行）：新增同步版 `deleteFileInBoundarySync`（二次边界校验、错误消息仅含相对路径与错误码、零宿主机绝对路径泄漏）；
  - `src/modules/refactoring/`：新增 `planLocalRollback.ts`（104 有效行），配合 `planExecutionHelpers.ts`（250 有效行）与 `planApplier.ts`（269 有效行）保持 `applyTransformPlan` 同步签名不变，在写前捕获内存快照，中途 `FS_WRITE_FAILED` 或写后 `POST_WRITE_PARSE_FAILED` 时逆序还原已改文件并删除已新建文件（不删父目录），在 `RefactoringErrorEvidence.localRollbackWarnings` 记录脱敏告警；
  - `src/modules/patching/`：在内部 `ComputedPatchOperation`（`patchComputation.ts` 124 有效行，绝不进入 Plan/Receipt）保存 `beforeContent`，新增 `patchLocalRollback.ts`（60 有效行）并在 `patchApplier.ts`（279 有效行）统一接入中途写/删失败与 `POST_WRITE_PARSE_FAILED` 逆序本地回滚与 `PatchingError.localRollbackWarnings` 脱敏告警。
- **V8 测试覆盖率报告与防退化阈值门禁（`package.json` + `vitest.config.ts` + `.github/workflows/ci.yml`）**：
  - 新增开发依赖 `@vitest/coverage-v8@^5.1.2` 与 `npm run test:coverage`（保持本地 `npm test` 纯速跑）；
  - 基于实测基线（全局 81.96% 行 / 81.75% 语句 / 69.64% 分支 / 89.21% 函数；`sandbox` 82.09%、`patching` 90.46%、`refactoring` 84.33%、`execute-safe-step` 84.40% 行覆盖率）配置全局保守底线与四核心目录严格底线阈值，并将 `npm run test:coverage` 接入 CI（`ubuntu-latest`）。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run clean` | PASSED | 清除 `dist/` |
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (228 modules, 1241 dependencies)；含新规则 `no-direct-write-module-runtime-import` |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（全部新增/修改生产文件 ≤ 279 有效行，全仓零豁免） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 54 files, 236 passed（+4 项新增测试，49.67s） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json` 0 errors |
| `npm run test:coverage` | PASSED | `vitest run --coverage`: 54 files, 236 passed（91.37s），全局与 4 个核心目录覆盖率阈值全部通过 |

---

## M15：生产运维闭环——无共享索引原子持久化、跨进程锁、自愈恢复与非破坏性回滚

### 交付范围
- **异步 Evidence 端口与原子写底座（`src/platform/fs/` + `src/workflows/evidence/` + `src/workflows/execute-safe-step/`）**：
  - `src/platform/fs/atomicWrite.ts`（190 有效行）：新增异步 `writeFileAtomicallyInsideBoundaryAsync`（`wx` 临时文件 + `retryFsAsync` rename），防磁盘 I/O 阻塞 MCP 事件循环；
  - `src/workflows/evidence/`：`EvidenceStorePort` 全量升级为 `Promise` 异步接口，新增 `CORRUPT_EVIDENCE_FILE` fail-closed 错误码，导出 `toEvidenceSummaryItem` 与 `isValidEvidenceRecord`；`runGetEvidence`/`runListEvidenceSummaries`、`evidenceRecorder.ts`、`outcomeAssembler.ts` 与 `createApplication.ts` 同步异步化。
- **零业务依赖独立原子持久化与跨进程锁（新建 `src/platform/storage/`，严守 `platform-isolation`）**：
  - `stateDirectory.ts`（84 有效行）：按 OS 规范解析状态根目录（显式 `stateRoot` > `FASC_STATE_DIR` > Linux `$XDG_STATE_HOME`/`~/.local/state`、macOS `~/Library/Application Support`、Windows `%LOCALAPPDATA%`），按 `sha256(canonicalRepoRoot).slice(0, 16)` 物理分仓，严禁向用户目标仓写入任何状态文件；
  - `recordFileCodec.ts`（102 有效行）+ `fileEvidenceStore.ts`（183 有效行）：零业务依赖泛型 `FileAtomicRecordStore<TRecord, TSummary>`，每条记录独立原子落盘 `<stateRoot>/evidence/<repoHash>/<15位补零EpochMs>_<evidenceId>.json`，**零共享 `index.json`**，严格安全文件名防穿越，并发淘汰忽略 `ENOENT`，损坏或未知 JSON 文件一律 fail-closed 抛出 `CORRUPT_EVIDENCE_FILE`；
  - `lockRecordClassifier.ts`（62 有效行）+ `fileRepoWriteLock.ts`（229 有效行）：物理分目录 `<stateRoot>/locks/<repoHash>.lock.json`，原子 `fs.openSync(lockPath, "wx")` 抢锁、`.unref()` 捕错降级心跳、`release()` 先标记 `released = true` + `clearInterval` + 等待在途心跳结束再校验 `txId` 归属并经 `retryFsAsync` 删除（绝不重创建锁文件）；`classifyLockRecord` 严格将 `process.kill(pid, 0)` 正常返回及 `EPERM` 均判定为存活，仅 `ESRCH` 判死，结合心跳 TTL 防 OS PID 复用误删。
- **Git 非破坏性回滚原语与沙箱运维能力（`src/platform/git-cli/` + `src/modules/sandbox/`）**：
  - `src/platform/git-cli/`：新增只读 `isAncestor`（`git merge-base --is-ancestor`）、`pruneWorktrees`（`git worktree prune`）与非破坏性 `revertCommit`（`-c commit.gpgsign=false revert --no-edit <sha>`，冲突自动 `git revert --abort` 恢复洁净工作树并返回 `REVERT_CONFLICT`）；
  - `src/modules/sandbox/`：抽象窄端口 `RepoWriteLockPort` 与 `safeReleaseLock`（`repoWriteLock.ts` 76 有效行，所有 `finally` 块安全 `await` 释放且绝不覆盖原始业务异常）；拆分 `sandboxInventory.ts`（72 有效行，带跨进程锁状态诊断）、`sandboxMaintenanceOps.ts`（237 有效行，三重确认孤儿清理 + `git worktree prune`，零触碰用户分支与非受管目录）、`sandboxRevertOps.ts`（94 有效行，写锁互斥保护 + 洁净/非 detached/祖先校验 + 非破坏性 `git revert`）。
- **生产运维工作流、薄 CLI / MCP（12 工具）与组合根装配**：
  - 新建 `src/workflows/sandbox-maintenance/`（零 `platform/`/`node:fs` 依赖：`types.ts`、`ports.ts`、`sandboxMaintenance.ts`、`safeRollback.ts`、`index.ts`，全部 ≤ 210 有效行）：编排 `runSandboxStatus`、`runSandboxRecover`（默认 `dryRun: true`）与 `runSafeRollback`（默认 `dryRun: true`，`apply: true` 执行非破坏性 `git revert` 并写入新 `operation: "rollback"` 脱敏 Evidence）；
  - CLI（`maintenanceCommands.ts` 169 有效行 + `maintenanceFormatter.ts` 66 有效行）：新增 `sandbox status <workspace>`、`sandbox recover <workspace> [--apply]`、`rollback <workspace> --evidence <id> [--apply]`；
  - MCP（`maintenanceSchemas.ts` 32 有效行 + `maintenanceTools.ts` 177 有效行）：新增 `sandbox_maintenance` 与 `rollback_evidence`（总工具数 **12**，写操作走 `concurrencyGuard` 写互斥，回滚提交后立即失效 `readCache`）；
  - 组合根（`createStorageBackends.ts` 101 有效行 + `createApplication.ts` 191 有效行）：默认 `storageMode: "file"` 启用原子持久化与跨进程锁，支持 `"memory"` 与 `stateRoot` 注入；`tests/globalSetup.ts` 统一将 `FASC_STATE_DIR` 重定向至 `os.tmpdir()` 确保 `npm test` 零污染宿主机状态目录。
- **跨平台 CI、活文档与新增测试（+8 项，3 个新测试文件 + 同步扩展 `mcp.e2e.test.ts`）**：
  - `.github/workflows/ci.yml`：扩展至 `ubuntu-latest` + `windows-latest` + `macos-latest`（Node 22），执行 `npm ci` + `npm run clean && npm run check` + 构建产物 CLI（含 `slice`、`sandbox status`）与 MCP 12 工具 stdio 冒烟 + `npm pack --dry-run` 白名单校验；同步刷新 `ARCHITECTURE.md`、`README.md`、`docs/worktree-recovery.md`、`docs/security-and-limitations.md`、`.agents/skills/monolith-refactor/SKILL.md`；
  - `tests/platform/storage/fileEvidenceStore.test.ts`（3 项）：OS 状态目录优先级、20 并发写入零丢失/零 `index.json`/确定性淘汰、穿越 ID 拦截与损坏 JSON fail-closed 返 `CORRUPT_EVIDENCE_FILE`；
  - `tests/platform/storage/fileRepoWriteLock.test.ts`（2 项）：`classifyLockRecord` 存活/`EPERM` 存活/`ESRCH` 死锁/心跳 TTL 防 PID 复用矩阵、真实子进程持锁阻塞 + `release()` 零重写 + `SIGKILL` 后检出 `stale_dead_pid` 释放；
  - `tests/workflows/sandbox-maintenance/maintenanceAndRollback.e2e.test.ts`（3 项）：实例 A 经 MCP `apply_verified_patch` 提交并销毁 → 实例 B 同 `stateRoot` 跨重启读回脱敏 Evidence → CLI `rollback` dry-run 与 `--apply` 非破坏性 `git revert` 并写入 `rollback` Evidence；真实子进程活锁阻断与 `SIGKILL` 后 `sandbox status`/`recover`（默认零删、`--apply` 精准清理孤儿并零误删用户分支与非受管 Worktree）；全量回滚负向矩阵（未知 ID、非 `committed`、`WORKSPACE_MISMATCH`、`DIRTY_WORKSPACE`、`DETACHED_HEAD_UNSUPPORTED`、`COMMIT_NOT_IN_HISTORY` 与 revert 冲突自动 `git revert --abort` 保持主仓洁净）。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run clean` | PASSED | 清除 `dist/` |
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (226 modules, 1226 dependencies)；业务模块间继续 0 直接耦合；`platform-isolation` 与 `public.ts` `export *` 检查通过 |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（全部 M15 新增/重构生产文件 ≤ 237 有效行，全仓零豁免） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 54 files, 232 passed（+8 项新增 M15 测试 + 扩展 MCP 12 工具闭环，零删除、零削弱断言） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json` 0 errors |
| `npm run check` | PASSED | 全量门禁串联通过（退出码 0） |
| `npm pack --dry-run --json` | PASSED | 865 个文件白名单洁净，含 `dist/composition/{cliEntry,mcpEntry}.js` 且零 `tests/`/`fixtures/`/`.git/` |

---

## M14：控制平面核心 #3——外科手术只读切片、工单升级、SOP 闭环与 5 类真实复杂 TS 屎山 E2E 验收

### 交付范围
- **Platform `tsconfig` 路径配置脱敏暴露（`src/platform/ts-project/`）**：
  - `pathSanitizer.ts`（200 有效行）+ `managedTsProject.ts`：新增 `getModuleResolutionConfig()`，将 `compilerOptions.baseUrl`（根目录显式映射 `"."`、子目录映射相对 POSIX 路径、越界脱敏为 `"<outside-workspace>"`）与 `paths`/`module`/`moduleResolution`/`verbatimModuleSyntax`/`allowImportingTsExtensions` 零绝对路径泄漏暴露给分析模块。
- **外科手术只读切片引擎与覆盖感知工单升级（`src/modules/analysis/`，零新增跨模块依赖）**：
  - 纯领域层（零 I/O、零 `ts-morph`）：
    - `domain/refactorSliceTypes.ts`（129 有效行）：定义 `RefactorSliceReport`、`CohesiveCluster`、`SharedStateBottleneck`、`CycleBreakHint`、`ExternalConsumersSlice`、`TsconfigSliceSummary`、`DEFAULT_SLICE_MAX_CONSUMERS = 50`、`MAX_SLICE_MAX_CONSUMERS = 200`；
    - `domain/refactorSliceAdvisor.ts`（211 有效行）：确定性计算高内聚拆解簇（含独享私有 helper 归属）、模块级可变状态与多簇共享私有 helper 瓶颈，以及循环依赖最小破环切入点（优先 `type-only` 契约抽离）；
    - `domain/planTypes.ts`（102 有效行）+ `domain/workOrderEnricher.ts`（176 有效行）+ `domain/refactorPlan.ts`（299 有效行，极小委托）：100% 向后兼容保留 `RefactorPlanReport` 既有字段，新增有序 `workOrders: readonly RefactorWorkOrder[]`；对 0 关联测试的热点文件与循环自动前置 `lock_behavior` 特征测试工单并写入 `prerequisites`，对含 `blocking` unknown 标注 `requiresHumanApproval: true` 与量化验收标准。
  - AST 采集与单会话组装：
    - `discoverRelatedTests.ts`（228 有效行）：结合依赖图 2 跳反向边与符号链接安全、跳过 `node_modules/.git/dist/build/coverage` 且有界（5000 项 / 300 文件）的工作区测试扫描（支持相对路径、`tsconfig paths` 与同域 stem 启发式）；
    - `sliceAstCollector.ts`（209 有效行）：复用 M13 复杂度与行数测量原语，提取顶层符号行数/复杂度、可变模块状态与顶层副作用标记、文件内语义引用边及环内符号级依赖边；
    - `extractRefactorSlice.ts`（225 有效行）+ `analysisSession.ts` / `public.ts`：单次只读 `AnalysisSession` 聚合文件复杂度、逃生舱概要、内部符号与切片建议、带 `export_star` 与 `maxConsumers` 截断的外部消费方、`tsconfigSummary`、关联测试与单文件 `unknowns`，严禁附带大段源码与本机绝对路径；`AnalysisErrorCode` 新增 `FILE_NOT_IN_PROJECT`、`INVALID_SLICE_LIMIT`。
- **薄工作流、薄入口与 Agent Skill 控制平面 SOP 固化**：
  - `src/workflows/plan-refactor/`：在同一次只读 `AnalysisSession` 内顺采 `architectureFitness` 与 `discoverRelatedTests`（零额外 TS Project 冷启动）；
  - `src/workflows/inspect-symbols/`（`inspectSymbolsWorkflow.ts` 179 有效行）+ `src/composition/createApplication.ts`：新增 `runGetRefactorSlice` 并统一装配 `app.getRefactorSlice`；
  - CLI：新建 `sliceCommand.ts`（104 有效行）+ `sliceFormatter.ts`（66 有效行），注册 `fasc slice <workspace> --file <path> [--symbol <id>] [--max-consumers <n>] [--json]`；升级 `planFormatter.ts`（67 有效行）展示工单摘要；
  - MCP：仅新增 1 个只读工具 `get_refactor_slice`（总计 10 工具，`planAndEvidenceTools.ts` 190 有效行），接入 `readCache` 并将 `(file, symbolId, maxConsumers)` 规范化纳入 `scope` 防串键、提交后自动失效；`generate_refactor_plan` 自然返回升级后的 `workOrders`；
  - `.agents/skills/monolith-refactor/SKILL.md`：更新 10 工具精确契约，固化 6 步控制平面 SOP（含 3 轮修复上限与特征测试覆盖局限诚实声明）。
- **新增测试与 5 类真实复杂 TS 屎山全链路 E2E 验收（+6 项，4 个新测试文件 + 同步扩展 `mcp.e2e.test.ts`）**：
  - `tests/modules/analysis/refactorSliceAdvisor.test.ts`（2 项）：多簇聚类、独享私有 helper、可变状态/共享 helper 瓶颈与 `type-only` 优先破环提示；
  - `tests/modules/analysis/workOrderEnricher.test.ts`（1 项）：无测试热点与循环自动前置 `lock_behavior` 工单、已有测试热点直排 `refactor` 与 `blocking` unknown 标注人工审批；
  - `tests/modules/analysis/extractRefactorSlice.test.ts`（2 项）：单文件切片完整采集、`export_star` 与 `maxConsumers` 截断、仓外测试 2 跳发现、零绝对路径/源码泄漏与 3 类 fail-closed 负向错误码；
  - `tests/e2e/mcp.e2e.test.ts`：更新 10 工具注册校验，补 `get_refactor_slice` 缓存命中、参数 `scope` 隔离、提交后自动失效与零泄漏断言；
  - `tests/e2e/controlPlaneMonolith.e2e.test.ts`（1 项全链路端到端验收）：在 `os.tmpdir()` 动态构建含空格+中文目录、本地 `commit.gpgsign=true`、CRLF 行尾、初始 0 测试、200+ 行上帝函数、共享 `this` 上帝类、模块级全局可变状态、`tsconfig paths` `@/*` + `export *` 桶 + 跨文件循环依赖的真实 TS Git 仓库，全绿跑通：`generate_refactor_plan` 前置 `lock_behavior` → `get_refactor_slice` 零源码/零路径泄漏诊断 → `lock_behavior` 负向阻断源码改动 + 正向提交 `tests/characterization.test.ts`（commit #1）→ 三连安全网负向拦截回滚（`ArchitectureFitnessGate` 逃生舱反作弊 + `actionableFeedback`、`PublicApiGate`、`ProjectTestGate`，主干字节零变化、0 残留 Worktree）→ Step A 拆解上帝函数与类协作者（commit #2）→ Step B `intent="break_cycle"` 抽离共享契约破环（commit #3），复检 `cycles === 0`、复杂度与行数单调下降、CRLF 逐字节保留及 CLI `slice`/`plan` 输出验证。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run clean` | PASSED | 清除 `dist/` |
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (207 modules, 1114 dependencies)；业务模块间继续 0 直接耦合；`public.ts` `export *` 检查通过 |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（全部新增生产文件 ≤ 228 有效行，全仓零豁免） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 51 files, 224 passed（+6 项新增 M14 测试 + 扩展 MCP 10 工具缓存闭环，零删除、零削弱断言） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json` 0 errors |
| `npm run check` | PASSED | 全量门禁串联通过（退出码 0） |

---

## M13：控制平面核心 #2——防作弊架构适应度门禁 `ArchitectureFitnessGate` 与结构化修复反馈

### 交付范围
- **分析侧统一静态质量与逃生舱快照（`src/modules/analysis/`，零新增跨模块依赖）**：
  - `domain/fitnessTypes.ts`（41 有效行）：纯静态 DTO `EscapeHatchKind`（7 类：`explicit_any`、`ts_ignore`、`ts_nocheck`、`ts_expect_error`、`eslint_disable`、`double_cast_unknown`、`empty_catch`）、`EscapeHatchFinding`、`FileComplexityMetrics` 与 `ArchitectureFitnessSnapshot`；
  - `astEscapeHatchScanner.ts`（210 有效行）：基于 TS AST 叶子 token 词法 trivia（`ts.createScanner(..., skipTrivia: false)`）精准扫描 7 类逃生舱，彻底免疫字符串/模板字面量中的 `"// @ts-ignore"` 误报；`scanUnknowns.ts` 复用同一 `scanExplicitAnyPositions` 原语，保证 `list_unknowns` 与 `ArchitectureFitnessGate` 对 `explicit_any` 100% 同口径；
  - `measureFileComplexity.ts`（172 有效行）：纯 TS AST + 词法叶子 token 统计 `effectiveLines`、`maxFunctionLines`、`maxCyclomaticComplexity` 及最复杂函数名称/行号（零外部 `eslint` 子进程、零源码外泄）；
  - `captureArchitectureFitness.ts`（43 有效行）+ `analysisSession.ts` / `public.ts`：复用 `extractDependencyGraph` Tarjan 环结果并挂载至 `AnalysisSession.captureArchitectureFitness()`，显式具名导出，零 `export *`。
- **验证侧纯领域适应度比对、第 4 门禁与结构化修复反馈（`src/modules/verification/`，0 跨业务模块耦合）**：
  - `domain/architectureFitnessTypes.ts`（109 有效行）+ `domain/architectureFitnessDiff.ts`（218 有效行）+ `domain/complexityFitnessDiff.ts`（184 有效行）：100% 零 I/O 纯领域规则引擎，内置独立测试路径判定 `isVerificationTestFilePath`（零依赖 `modules/patching`）：
    - 反作弊（`ANTI_CHEAT_ESCAPE_HATCH_ADDED`）：按 `touchedFiles` 非测试生产文件集合对比 `kind` 净增量（允许旧 `any` 在触达文件间合法迁移，封死“删无关文件 `any` 冲抵本次新增 `any`”）；`lock_behavior` 模式下对 `tsconfig` 之外的新测试文件平滑处理且不误判 `inconclusive`，对 `tsconfig` 内测试文件仍阻断新增 `ts_nocheck`/`eslint_disable`；
    - 循环单调：`candidate.cycleCount > baseline.cycleCount` → `CYCLE_REGRESSION`；`requireCycleReduction`（`patchIntent === "break_cycle"` 自动启用）且未严格减环 → `CYCLE_NOT_REDUCED`；
    - 复杂度单调 + 两步拆分过渡豁免（`COMPLEXITY_REGRESSION`）：已有超标生产文件严格恶化即阻断；新建超标生产文件默认阻断，仅同时满足 3 条过渡条件（原超标触达文件严格缩行、新文件 `< max(原超标基线行数) * 0.75`、触达集合 `maxEffectiveLines`/`maxFunctionLines` 不增且圈复杂度未新增恶化）时放行并记录 `warning`；
  - `domain/actionableFeedback.ts`（147 有效行）：纯函数 `buildActionableFeedback(gates, maxItems=20)` 统一从 4 道失败门禁提取精简无源码/无宿主机绝对路径的 `VerificationFeedbackItem`；
  - `gates/architectureFitnessGate.ts`（125 有效行）+ `gateFallbacks.ts`（79 有效行）+ `verificationPipeline.ts`（204 有效行）+ `verificationTypes.ts` / `aggregateDecision.ts` / `ports.ts` / `public.ts`：扩展 4 门禁顺序 `typecheck -> public_api -> architecture_fitness -> project_tests`、`DEFAULT_REFACTOR_VERIFICATION_POLICY` 默认启用且必过、`STANDALONE_VERIFY_POLICY` 诚实关闭/无基线返 `skipped`，`VerificationReport` 输出 `actionableFeedback`。
- **工作流与脱敏证据薄接线（零新增 TS Project 冷启动、零修改 `modules/refactoring/` 与 `modules/patching/`）**：
  - `baselineCapture.ts`：在原有单次主仓只读 `AnalysisSession` 内，仅非 `dryRun` 且审批通过后顺采 `baseline.architectureFitness`；
  - `candidateRunner.ts`（230 有效行）+ `patchExecutorAdapter.ts` + `ports.ts`：统一从 `step.affectedFiles` 透传 `touchedFiles`（同时覆盖 `moveSymbol` / `renameSymbol` / `verifiedPatch`）、`break_cycle` 自动开启 `requireCycleReduction`、`lock_behavior` 4 门禁全开必过，保持 `DEFAULT_REFACTOR_VERIFICATION_POLICY` 为纯静态不可变常量；
  - `workflows/evidence/verificationSanitizer.ts`（152 有效行）：白名单脱敏 `architecture_fitness` 门禁详情与 `actionableFeedback`。
- **新增测试（+13 项，3 个新测试文件 + 同步扩展既有门禁/证据/E2E 断言）**：
  - `tests/modules/analysis/architectureFitness.test.ts`（3 项）：7 类逃生舱真实捕获 vs 字符串/模板字面量零误报、解释性注释 `catch` 不误报、`scanUnknowns` 与 `captureArchitectureFitness` `explicit_any` 100% 一致性及 `messy-monolith` 校验、文件/函数行数与圈复杂度精确校验；
  - `tests/modules/verification/architectureFitnessDiff.test.ts`（7 项）：触达生产文件净增逃生舱阻断、跨触达文件迁移旧 `any` 放行与无关文件冲抵拦截、`lock_behavior` 仓外测试文件平滑放行与仓内 `ts_nocheck`/`eslint_disable` 拦截、`CYCLE_REGRESSION` / `CYCLE_NOT_REDUCED`、无依据新建 400 行文件拦截与 900 → 480 + 420 两步过渡拆分放行带 warning、无基线 `skipped` 与 4 门禁 `buildActionableFeedback` 提取/截断；同步扩展 `aggregateDecision.test.ts` 至 4 门禁 `5^4 = 625` 全矩阵；
  - `tests/workflows/execute-safe-step/architectureFitness.e2e.test.ts`（3 项真实临时 Git 仓库 + MCP E2E）：经 MCP `apply_verified_patch` 提交 `as unknown as any` + `// @ts-ignore` 触发 `ANTI_CHEAT_ESCAPE_HATCH_ADDED` 回滚并输出脱敏 `actionableFeedback`（主分支字节级零变化）、引入 `A <-> B` 循环触发 `CYCLE_REGRESSION` 回滚、`intent: "break_cycle"` 未消环返 `CYCLE_NOT_REDUCED` 回滚及干净抽离 `constants.ts` 消环 4 门禁全绿提交 `+1 commit`；此外，新门禁真实捕获并推动修复了 M12 `verifiedPatch.e2e.test.ts` 夹具中 `orderLedger.ts <-> ledgerCalculator.ts` 的 `type-only` 循环依赖。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run clean` | PASSED | 清除 `dist/` |
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (199 modules, 1034 dependencies)；`modules/analysis` 与 `modules/verification` 0 直接耦合；`public.ts` `export *` 检查通过 |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（全部新增/改造生产文件 ≤ 230 有效行，全仓零豁免） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 47 files, 218 passed（+13 项新增 M13 测试，零删除、零削弱断言） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json` 0 errors |
| `npm run check` | PASSED | 全量门禁串联通过（退出码 0） |

---

## M12：控制平面核心 #1——通用受控补丁模块 `src/modules/patching/` 与「先锁后改」模式

### 交付范围
- **新建独立高内聚模块 `src/modules/patching/`（零跨业务模块耦合、零修改 `src/modules/refactoring/`、全部文件 ≤ 216 有效行）**：
  - 纯领域层（零 I/O、零第三方依赖）：
    - `domain/patchTypes.ts`（179 有效行）：定义 `PatchExecutionMode`（`refactor` / `lock_behavior`）、7 类 `PatchIntent`、4 种判别联合文件操作（`create` / `replace_full` / `edit_hunks` / `delete`）、`PatchBlastRadiusPolicy`（默认 12 文件 / 600 行，硬上限 30 文件 / 2000 行，`refactor` 默认禁止改测试与删文件，`lock_behavior` 强制仅允许测试文件与 `add_characterization_tests`）、严格无源码 `VerifiedPatchPlan` / `VerifiedPatchReceipt` 与 18 个稳定错误码；
    - `domain/patchPolicy.ts`（216 有效行）：确定性测试路径判定 `isTestFilePath`、去重与大小写冲突检测、爆炸半径/删除/测试编辑规则引擎，以及覆盖规范化完整 `operations` 载荷（含 `content` / 每个 hunk 的 `oldText` & `newText`、`mode`、`intent`、`effectivePolicy`、`tsconfigPath`）的 `serializePatchPlanForFingerprint`；
    - `domain/hunkApplier.ts`（147 有效行）：LF 归一化唯一精确匹配（`EMPTY_HUNK_ANCHOR`、`HUNK_NOT_FOUND`、`HUNK_AMBIGUOUS_MATCH`、`HUNK_OVERLAP`）、倒序应用、原文件 LF/CRLF 行尾还原与去上下文前后缀的精确增删行数统计。
  - 规划、落盘与出口：
    - `patchPathResolver.ts`（118 有效行）：经 `platform/fs/workspaceBoundary.ts` 执行越界/符号链接校验与跨平台磁盘大小写冲突检测（`PATCH_PATH_OUTSIDE_WORKSPACE`、`CASE_CONFLICT_PATH`）；
    - `patchComputation.ts`（119 有效行）：只读存在性与 SHA-256 指纹校验（`CREATE_TARGET_ALREADY_EXISTS`、`TARGET_FILE_NOT_FOUND`、`STALE_FILE_FINGERPRINT`）、内存预演与 `preserveLineEndings` 行尾保真；
    - `patchPlanner.ts`（162 有效行）：零落盘只读规划并生成无源码 `VerifiedPatchPlan`；
    - `patchApplier.ts`（210 有效行）：落盘前重算全载荷 `planFingerprint` 防止等行数内容漂移（`STALE_PLAN_FINGERPRINT`）、经 `platform/fs/atomicWrite.ts` 原子写入与 `deleteFileInBoundary` 安全删除并记录 `writtenFilesBeforeFailure`、读回 `.ts/.tsx/.mts/.cts` 经 `platform/ts-project/syntaxVerifier.ts` 做 AST 语法校验（`POST_WRITE_PARSE_FAILED`）、输出无源码 `VerifiedPatchReceipt`；
    - `public.ts`（29 有效行）：唯一跨模块出口，显式具名导出，零 `export *`，零底层类型泄漏。
- **薄接入安全重构事务闭环（复用 M10 `PreparedChangeExecution`，零复制管线）**：
  - 新建 `src/workflows/execute-safe-step/patchExecutorAdapter.ts`（144 有效行）：闭包持有不可变 `operations` 并在 Worktree 落盘时二次核验指纹；扩展 `UnknownApprovalScope` 的 `verifiedPatch` 精确作用域（绑定 `planFingerprint` 或受影响文件集）；`lock_behavior` 强制三道门禁全部 `enabled + required` 并披露 `tsconfig include` 限制；
  - `ports.ts` / `types.ts` / `changeAdapter.ts` / `candidateRunner.ts` / `transactionFinalizer.ts` / `executeSafeRefactorStep.ts` 最小扩展：`applyInWorktree` 支持异步，`lock_behavior` 缺少有效 `package.json#scripts.test` 时诚实回滚返回 `LOCK_BEHAVIOR_REQUIRES_TEST_SCRIPT`；
  - `src/composition/createApplication.ts` 注入 `planVerifiedPatch` 与 `applyVerifiedPatch`。
- **薄 CLI 与 MCP 入口**：
  - CLI：新建 `src/adapters/cli/patchFileLoader.ts`（148 有效行）+ `src/adapters/cli/patchCommand.ts`（165 有效行），注册 `fasc refactor patch <workspace> --patch-file <jsonPath> [--mode ...] [--intent ...] [--allow-delete] [--allow-test-edits] [--dry-run] [--allow-exec] [--dependency-strategy ...] [--json]`，同步扩展 `refactorFormatter.ts` 与 `schemas.ts`；
  - MCP：新建 `src/adapters/mcp/schemas/patchSchemas.ts`（162 有效行，扁平 `z.strictObject` `applyVerifiedPatchWireSchema` 无 `oneOf/anyOf` + 严格判别校验 `applyVerifiedPatchArgsSchema`）+ `src/adapters/mcp/tools/patchTool.ts`（229 有效行），注册第 9 个工具 `apply_verified_patch`（复用 `concurrencyGuard` 同工作区写互斥与提交后 `readCache` 失效）。
- **新增测试（+21 项，4 个新测试文件 + 同步更新 `tests/e2e/mcp.e2e.test.ts` 注册工具断言）**：
  - `tests/modules/patching/hunkApplier.test.ts`（8 项）：唯一精确匹配、多 hunk 倒序、CRLF 保留、行统计与 4 类负向错误码；
  - `tests/modules/patching/patchPolicy.test.ts`（6 项）：测试路径分类、爆炸半径文件数/行数/绝对上限、`lock_behavior` 非测试文件/非法意图、`refactor` 默认禁改测试/禁删文件、大小写重复路径与等行数内容指纹差异；
  - `tests/modules/patching/patching.integration.test.ts`（4 项）：4 类文件操作原子落盘与 CRLF 保真、越界/大小写冲突、过期文件/等行数篡改 `planFingerprint`、`POST_WRITE_PARSE_FAILED` 与模拟 `FS_WRITE_FAILED`；
  - `tests/workflows/execute-safe-step/verifiedPatch.e2e.test.ts`（3 项真实临时 Git 仓库 + CLI + MCP E2E）：`lock_behavior` 阻断 `src/*.ts` 零写盘、无 `scripts.test` 返 `LOCK_BEHAVIOR_REQUIRES_TEST_SCRIPT`、补齐特征测试真跑提交 +1 commit；`refactor` 拆解 ~100 行含私有状态 `OrderLedger` 类并安全删除旧文件、故意破坏 `PublicApiGate` 与引入 `TS2322` 自动回滚（主分支字节级零变化且脱敏 Evidence 零源码/零本机绝对路径）；MCP `apply_verified_patch`（`dryRun` + 提交后缓存失效）与 CLI `refactor patch` 全链路。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run clean` | PASSED | 清除 `dist/` |
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (189 modules, 987 dependencies)；`modules/patching` 零跨业务模块耦合；`public.ts` `export *` 检查通过 |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（全部新增/重构生产文件 ≤ 235 有效行，全仓零豁免） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 44 files, 205 passed（+21 项新增 M12 测试，零删除、零削弱断言） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json` 0 errors |
| `npm run check` | PASSED | 全量门禁串联通过（退出码 0） |

---

## M11：真实环境底座加固与 Worktree 依赖闭环

### 交付范围
- **文件系统韧性与行尾保真（`src/platform/fs/` + `src/modules/refactoring/planExecutionHelpers.ts`）**：
  - 新建 `retryFs.ts`（73 有效行）：仅对瞬态文件锁错误码（`EBUSY`、`EPERM`、`ENOTEMPTY`、`EMFILE`，支持自定义谓词）做 5 次指数退避重试（50/100/250/500/1000ms），非瞬态错误（如 `ENOENT`）立即抛出，支持注入 `sleep` 与 `AbortSignal`；
  - 扩展 `atomicWrite.ts`（156 有效行）：新增 `detectLineEnding`、`preserveLineEndings` 与 `deleteFileInBoundary`（`resolveInside` 二次校验 + `retryFs`）；
  - 最小修复 `planExecutionHelpers.ts`（185 有效行）：`moveSymbol` 写回已有文件前调用 `preserveLineEndings` 保留原 CRLF 行尾，不改动 `modules/refactoring/` 其余结构。
- **Git 自动化加固与大 Worktree 清理超时（`src/platform/git-cli/`）**：
  - 拆分原 262 行 `gitClient.ts` 为 `gitReadOps.ts`（161 有效行）、`gitWriteOps.ts`（144 有效行）与薄门面 `gitClient.ts`（41 有效行）；
  - `gitCommandRunner.ts`（139 有效行）与 `readGitRevision.ts`（78 有效行）统一前置 `-c core.fsmonitor=false -c core.longpaths=true -c core.quotepath=false -c advice.detachedHead=false`，只读命令注入 `GIT_OPTIONAL_LOCKS=0`，支持单次 `timeoutMs` 覆写；
  - `commit` 前置 `-c commit.gpgsign=false -c tag.gpgsign=false` 并显式返回 `signed: false`；`listWorktrees` 优先 `git worktree list --porcelain -z`（兼容空格/换行/中文路径）并安全回退 `--porcelain`；`addWorktree` 追加 `-c submodule.recurse=false`（兼容 Git 2.54.0）；`removeWorktree` 采用独立 60s 默认清理超时（`DEFAULT_GIT_CLEANUP_TIMEOUT_MS = 60_000`）；`stagePaths` 验证显式删除跟踪文件暂存；新增只读 `listSubmodules`（优先原生 C 内建 `submodule--helper status --recursive` 避免 Windows 下 MSYS2 `sh.exe` 依赖，并安全回退 `submodule status --recursive`）。
- **Submodule 边界正确归位与受管临时目录加固（`src/modules/workspace/` + `src/modules/sandbox/` + `src/workflows/execute-safe-step/preflightCheck.ts`）**：
  - `WorkspaceDescriptor` 暴露只读 `submodulePaths: readonly WorkspacePath[]`；
  - 从 `sandboxManager.ts` 拆出 `repoPreflight.ts`（79 有效行），`verifyMainRepoReadyForBegin` 检出任何 `modified`/`uninitialized`/`conflict` submodule 立即 fail-closed 返回 `DIRTY_SUBMODULE`；
  - `managedTempRoot.ts`（236 有效行）将受管临时路径缩短为 `fasc/t_<shortId>` 并保持完整二次归属校验，清理路径（`safeRemoveManagedWorktreeDir` 与 `removeWorktreeWithRetry`）接入 `retryFs`；
  - `preflightCheck.ts`（208 有效行）在通用 `PreparedChangeStep.affectedFiles` 上拦截落入 `submodulePaths` 的目标并返回 `SUBMODULE_BOUNDARY_UNSUPPORTED`（`modules/refactoring/` 零依赖 `platform/git-cli`）。
- **Worktree 依赖闭环（静态只读回退 + `explicit-install` 受控执行）**：
  - 新建 `src/platform/ts-project/readonlyDependencyFsHost.ts`（203 有效行）并更新 `managedTsProject.ts`、`pathSanitizer.ts`、`analysisSession.ts` 与 `planApplier.ts`（最小透传运行期字段 `readonlyDependencyLookupRoots`，绝不进入 Plan/Receipt/Evidence DTO）：严格守住 4 条隔离铁律（仅 `/node_modules` 回退、严禁源码/已删文件回退主仓、`realpathSync`/`readDirSync` 虚拟化与全写拒绝、`sanitizeText` 兼容 Windows 正反斜杠与盘符大小写全量脱敏依赖根）；
  - `worktreeDependencyResolver.ts`（144 有效行）在 `node-path-readonly` 下收集主仓及 Monorepo 祖先可读 `node_modules`，并在 `limitations` 诚实声明静态只读回退不替代运行依赖原生 ESM 的真实项目测试；
  - 新建 `src/platform/process/packageManagerRunner.ts`（94 有效行）并由 `composition/createApplication.ts` 注入受控 `processRunner`：Windows 下严禁 `shell: true`，`npm` 经 `process.execPath + npm-cli.js` 启动，`pnpm`/`yarn` 无原生安全 `.exe` 入口即 fail-closed；`candidateRunner.ts`（198 有效行）在 `applyInWorktree` 前执行 `explicit-install`（默认 120s 超时、失败/超时/取消返 `WORKTREE_DEPENDENCY_INSTALL_FAILED` 并完整回滚）；
  - CLI（拆分 `refactorArgs.ts` 140 行 + `refactorCommand.ts` 177 行）与 MCP（`refactorSchemas.ts`、`refactorTool.ts`）显式暴露可选 `dependencyStrategy`（默认 `none`，`explicit-install` 缺授权 fail-closed 返 `EXECUTION_AUTHORIZATION_REQUIRED`）；同步更新 `docs/adr/ADR-0001-worktree-dependencies.md` 与 `ARCHITECTURE.md`。
- **新增测试（+24 项，6 个新测试文件）**：
  - `tests/platform/fs/retryFs.test.ts`（6 项）：3 次 `EBUSY` 重试成功、超限失败、`ENOENT` 零重试、`AbortSignal` 中断、行尾检测保真与 `deleteFileInBoundary`；
  - `tests/platform/git-cli/gitClient.hardening.test.ts`（4 项）：`commit.gpgsign=true` + 无效 `gpg.program` 成功提交且 `signed: false`、`stagePaths` 显式暂存已删除跟踪文件、空格/中文路径 Worktree `-z` 列举、`-z` 与 `submodule status` 解析；
  - `tests/platform/ts-project/readonlyDependencyFsHost.test.ts`（3 项）：`fake-pkg` + `tsconfig extends` 零 `TS2307` 与 `TS2345` 检出、Worktree 删除源码不回退主仓、全写拒绝与 `realpathSync` 保护、Windows 正反斜杠与盘符大小写多根脱敏；
  - `tests/modules/sandbox/sandboxHardening.test.ts`（4 项）：`fasc/t_` 归属边界校验、Mock 与真实 Git submodule 触发 `DIRTY_SUBMODULE`、主仓 + Monorepo 祖先 `node_modules` 收集；
  - `tests/workflows/execute-safe-step/m11Hardening.unit.test.ts`（5 项）：`SUBMODULE_BOUNDARY_UNSUPPORTED`、`explicit-install` 离线无脚本命令顺序验证、安装失败/超时返 `WORKTREE_DEPENDENCY_INSTALL_FAILED` 并回滚、Windows 无原生 `pnpm`/`yarn` 入口零 `shell: true` 拒绝、CLI/MCP 参数校验；
  - `tests/workflows/execute-safe-step/m11Hardening.e2e.test.ts`（2 项）：中文/空格路径 + GPG 开启 + CRLF `moveSymbol` 真实事务保真 CRLF；`node-path-readonly` + `fake-pkg` + `tsconfig extends` 正向提交（0 `TS2307`、主仓 `node_modules` 零写入、零路径泄漏）+ `TS2345` 拦截回滚 + 未授权 `explicit-install` 返 `EXECUTION_AUTHORIZATION_REQUIRED`。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run clean` | PASSED | 清除 `dist/` |
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (176 modules, 885 dependencies)；`modules/refactoring` 零依赖 `platform/git-cli`；`public.ts` `export *` 检查通过 |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（所有新建/重构生产文件 ≤ 240 有效行，全仓零豁免） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 40 files, 184 passed（+24 项新增 M11 测试，零删除、零削弱断言） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json` 0 errors |
| `npm run check` | PASSED | 全量门禁串联通过（退出码 0） |

---

## M10：纯结构整备——事务/证据层解耦、主仓会话合并与高压入口预防性拆分

### 交付范围
- **零新增业务功能 / CLI 子命令 / MCP 工具**，零修改 `src/modules/refactoring/`、`.dependency-cruiser.cjs`、`eslint.config.js`、`tsconfig.json`。
- **`src/workflows/evidence/` 彻底解耦 `modules/refactoring` 与脱敏器拆分**：
  - `types.ts` 移除 `TransformReceipt` 导入，定义自包含 `EvidenceOperationKind`（`"moveSymbol" | "renameSymbol" | "verifiedPatch" | "rollback"`）、`EvidenceAppliedFileSummary`、`EvidenceReceiptSummary` 与多文件兼容 `EvidenceTargetSummary`（`symbolId: string | null`、`touchedFiles`、`summaryLabel`），`EvidenceSummaryItem.symbolId` 放宽为 `string | null`；
  - 将原 305 行 `evidenceSanitizer.ts` 拆分为 `pathRedactor.ts`（42 有效行，专注 `worktreePath`/`workspaceRoot` 与 Windows/UNC/POSIX 绝对路径脱敏）、`verificationSanitizer.ts`（114 有效行，专注 `VerificationReport` 白名单投影与脱敏）与 `evidenceSanitizer.ts`（145 有效行，覆盖 `EvidenceReceiptSummary.details` 与 `EvidenceTargetSummary.summaryLabel` 字符串脱敏及非法字段剥离）。
- **`src/workflows/execute-safe-step/` OCP 变换抽象与单会话合并**：
  - 新建 `changeAdapter.ts`（204 有效行）：定义 `PreparedChangeStep` / `PreparedChangeExecution` 与 `createRefactoringChangeAdapter(ports)`，将 `moveSymbol`/`renameSymbol` 规划、审批匹配、默认提交信息、回执投影与 Worktree 应用收口隔离；
  - `approvalVerifier.ts`、`baselineCapture.ts`、`preflightCheck.ts`、`candidateRunner.ts`、`transactionFinalizer.ts`、`evidenceRecorder.ts`、`outcomeAssembler.ts` 与 `executeSafeRefactorStep.ts` 均零直接导入 `modules/refactoring/public.ts` 且移除全部变换类型分支；
  - `baselineCapture.ts` 合并主工作区 `scanUnknowns` + `verifyBlockingUnknownApprovals` + 基线采集为单次只读 `AnalysisSession`：审批阻断与 `dryRun: true` 严格短路（0 次调用 `collectTypeDiagnostics`/`capturePublicApi`），保持预检失败 `blocked` 与基线采集失败 `failed` 原语义，且在 `finally` 释放后再进入 `sandboxManager.begin()`。
- **TS 内存卫生与高压入口预防性拆分**：
  - `src/platform/ts-project/managedTsProject.ts`：`releaseProjectResources` 对每个 `sourceFile` 先 `forget()` 再 `removeSourceFile()`；
  - `src/adapters/mcp/schemas.ts`（原 247 行）删除并拆分为 `src/adapters/mcp/schemas/{common,workspaceSchemas,symbolSchemas,planAndEvidenceSchemas,refactorSchemas,index}.ts`（显式具名重导出，更新全部 MCP tools 为 NodeNext 合法路径 `../schemas/index.js`）；
  - `src/adapters/cli/runCli.ts`（原 309 行）抽离 `src/adapters/cli/analysisCommands.ts`（210 有效行），`runCli.ts` 回归 81 有效行纯命令装配器。
- **新增测试**：
  - `tests/workflows/execute-safe-step/executeSafeRefactorStep.unit.test.ts` 新增 3 项行为型 Fake 测试（非 `dryRun` 主仓会话严格 1 次且先于 `sandbox.begin` 释放；`dryRun` 与 `BLOCKING_UNKNOWN_REQUIRES_APPROVAL` 严格 0 次调用诊断与 Public API 采集；基线采集异常保持 `failed` 语义并释放会话）；
  - `tests/workflows/evidence/inMemoryEvidenceStore.test.ts` 新增 1 项自包含 `EvidenceReceiptSummary`（含 `details` 字符串脱敏与非法字段剔除）及多文件 `symbolId: null` 目标摘要测试。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run clean` | PASSED | 清除 `dist/` |
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (169 modules, 847 dependencies)；`workflows/evidence` 零依赖 `modules/refactoring`；`public.ts` `export *` 检查通过 |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（所有新建/改造生产文件均 ≤ 240 有效行，全仓零豁免） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 34 files, 160 passed（零删除、零削弱断言） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json` 0 errors |
| `npm run check` | PASSED | 全量门禁串联通过（退出码 0） |

---

## M9：客户端 Setup、Agent Skill、跨平台 CI、Dogfooding 与发布收口

### 交付范围
- 清理无用占位文件：删除空壳 `src/index.ts`（`PACKAGE_NAME`），`package.json` 明确仅作为 CLI + MCP 二进制包（`"exports": { "./package.json": "./package.json" }`），移除 `"private": true`，补齐 `license: "MIT"`、`repository`/`homepage`/`bugs` 与精确 `files` 白名单。
- 安全客户端配置安装（`src/platform/config/` + `src/workflows/setup/` + CLI `setup`）：
  - `src/platform/config/`（`types.ts`、`clientPaths.ts`、`fileClientConfigStore.ts`、`index.ts`）：核实 `claude`（`win32`/`darwin`，`linux` fail-closed 返 `DEFAULT_PATH_UNAVAILABLE`）与 `cursor`（全平台 `~/.cursor/mcp.json`）默认路径，提供时间戳防撞备份复制与同目录临时文件原子替换；
  - `src/workflows/setup/`（`types.ts`、`ports.ts`、`jsonMerge.ts`、`setupClient.ts`、`index.ts`）：仅依赖窄端口 `ClientConfigStorePort`（零 `node:fs`/零 `platform/` 导入）；字符串感知 JSONC 检测（严格忽略双引号字符串内 URL 如 `"https://example.com/mcp"`，真实 `//`、`/* */` 或尾逗号一律拒绝返 `JSONC_UNSUPPORTED`）；完整保留其他 `mcpServers` 与无关顶层字段；已有不同 `mcpServers["fasc"]` 默认拒绝返 `EXISTING_ENTRY_CONFLICT`（附差异提示，仅显式 `--overwrite-existing` 时覆写），一致则 `skipped`；`--dry-run` 严格零写、零建目录、零建备份；多目标逐项报告 `planned/written/skipped/failed` 与 `partial_failure` 绝不掩盖部分失败；
  - `src/composition/createApplication.ts` + `src/adapters/cli/`（`setupCommand.ts`、`setupFormatter.ts`、`schemas.ts`、`types.ts`、`runCli.ts`）：装配 `setupClient`，CLI 新增 `setup --client <name> [--dry-run] [--config-path <path>] [--overwrite-existing] [--json]`。
- 诚实 Agent Skill 与开源文档：
  - `.agents/skills/monolith-refactor/SKILL.md`：工具名与参数名与 M8 8 个真实 MCP 工具 100% 一致，强制只读分析 -> 最小安全步 -> `dryRun` 预览 -> 单步原子执行 -> 诚实汇报与 `get_evidence` 排查，不夸大安全边界；
  - `README.md`、`docs/security-and-limitations.md`、`docs/worktree-recovery.md`、`LICENSE`（MIT）、`SECURITY.md`、`.gitignore`、`ARCHITECTURE.md`（M9 真实拓扑图）。
- 跨平台 CI（`.github/workflows/ci.yml`）：`ubuntu-latest` × `windows-latest`、Node 22，覆盖 `npm ci`、`lint:arch`、`lint`、`typecheck`、`test`、`build`、构建产物 CLI & MCP stdio 冒烟测试及 `npm pack --dry-run` 白名单校验。
- 新增测试：`tests/workflows/setup/setupClient.unit.test.ts`（6 项，含 `"https://example.com/mcp"` 不误报 JSONC、已有冲突防静默覆写与多目标 `partial_failure`）、`tests/platform/config/fileClientConfigStore.test.ts`（3 项）与 `tests/cli/setup.e2e.test.ts`（3 项）。

### 自身仓库 Dogfooding 与最终架构总审记录
- **自分析（编译产物对本仓库 `tsconfig.build.json`）**：148 个生产源码文件、710 条边（runtime 277 / type-only 433）、**0 循环依赖**、**0 静态盲区（blocking: 0, warning: 0, info: 0）**、0 类型诊断错误；最高热点为 `src/shared/result.ts`（score=170.1, fanIn=56）与 `src/shared/workspacePath.ts`（score=155.3, fanIn=48）。
- **临时副本真实微重构演练（`os.tmpdir()` 隔离 Git 副本）**：
  - 正向演练：跨文件重命名内部符号 `computeWorkspaceRevision -> resolveWorkspaceRevision`（`publicApiEntryFiles: ["src/modules/workspace/public.ts"]` + 显式测试授权）→ 三道门禁全部 `passed`，`status: "committed"`，主分支 `+1 commit`，0 残留 Worktree/分支；
  - 负向演练（真实破坏 Public API）：重命名真实入口 `src/modules/workspace/inspectWorkspace.ts` 导出的 `inspectWorkspace -> inspectWorkspaceBreaking`（`publicApiEntryFiles: ["src/modules/workspace/inspectWorkspace.ts"]`）→ `PublicApiGate` 真实拦截（`1 removed, 0 changed, 1 added`），返回 `VERIFICATION_BLOCKED` / `status: "rolled_back"`，主分支 HEAD 与原文件字节级零变化、0 残留 Worktree/分支且已写入脱敏 Evidence；
  - 附加观测：当以重导出桶 `src/modules/workspace/public.ts` 作为入口重命名底层 `inspectWorkspace` 时，M7 `renameSymbol` 自动产出 `export { inspectWorkspaceBreaking as inspectWorkspace }` 保真公共导出，`PublicApiGate` 如实通过，同时 `ProjectTestGate` 捕获源码断言变化并安全回滚；且无 `node_modules` 的隔离 Worktree 中 `TypeCheckGate` 如实披露 307 条基线缺包诊断而非掩盖（印证 ADR-0001）。
- **`src/modules/refactoring/` 21 文件人工架构审查结论**：
  - 全部 21 文件均满足 `<= 350` 有效行、0 架构违规、0 ESLint 豁免；
  - **命名与贴限观察**：`astImportHelpers.ts`（302 行）实为 `importRewriter.ts`（341 行）专属的底层 AST 导入/导出变更原语，`planExecutionHelpers.ts`（168 行）实为 `moveSymbol`/`renameSymbol` 共享的执行底座，功能内聚无“垃圾桶 `utils`”问题，但 `*Helpers.ts` 命名偏泛化，且有 5 个文件有效行数高于 320 行（`importRewriter.ts` 341、`renamePlanner.ts` 337、`movePlanner.ts` 336、`renameSupportChecker.ts` 331、`semanticGuards.ts` 325）；
  - **轻微重复与错位**：`runtimePurityGuards.ts` 与 `renameSupportChecker.ts` 对动态 `import(expr)`/`eval`/`Function` 的 AST 检测存在轻微重复，`computeTransformPlanFingerprint` 位于 `movePlanner.ts` 却被 `renamePlanner.ts` 与 `planExecutionHelpers.ts` 复用；上述均属可记录的 v2 演进技术债（若 v2 新增第三类变换，应拆出 `move/`、`rename/` 子目录与共享 `planFingerprint.ts`）。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm ci` | PASSED | 按 `package-lock.json` 洁净安装 257 个包 |
| `npm run clean` | PASSED | 清除旧 `dist/`（含原占位 `dist/index.*`） |
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (160 modules, 811 dependencies)；`public.ts` `export *` 检查通过 |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（全仓零豁免） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 34 files, 151 passed（含 12 项新增 M9 setup 单测/FS/CLI E2E） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json` 0 errors |
| `npm run check` | PASSED | 全量门禁串联通过（退出码 0） |
| `npm pack --dry-run --json` | PASSED | 601 个文件，仅含 `dist/`、公开文档、Skill、`LICENSE`/`SECURITY.md`/`README.md`/`package.json`，零 `tests/`、`fixtures/`、`DEVELOPMENT_PLAYBOOK.md`、本机路径或密钥 |
| `node dist/composition/cliEntry.js doctor/analyze/plan . --tsconfig tsconfig.build.json` | PASSED | 本仓库自分析 148 文件、0 环、0 unknown、0 类型错误 |
| 临时副本正/负向 Dogfooding 脚本 | PASSED | 正向跨文件重命名提交 +1 commit；负向破坏 `inspectWorkspace` 导出被 `PublicApiGate` 拦截并零残留回滚 |

---

## M8：薄 MCP Server 适配器与协议 E2E 闭环

### 交付范围
- 生产依赖与入口：安装 `@modelcontextprotocol/sdk`（`^1.32.2`，原生兼容 `zod@^4.6.7`）；`package.json` 保留 `fasc`（新增 `fasc serve` 子命令）并新增独立 bin `fasc-server`（`./dist/composition/mcpEntry.js`），与 CLI 共享 `createApplication()` 且 `adapters/cli` 与 `adapters/mcp` 零相互导入。
- `src/workflows/inspect-symbols/` + `src/composition/createApplication.ts`：新增薄符号/引用查询工作流（`runListSymbols`、`runFindReferences`，单会话独占并在 `finally` 幂等释放且不覆盖主异常，显式具名导出 `index.ts`），零修改 `modules/*/public.ts`。
- `src/adapters/mcp/`（按职责拆分，零模块级全局状态、全文件 `<= 247` 行、函数 `<= 70` 行、复杂度 `<= 15`）：
  - `readCache.ts`：显式实例化有界 LRU 只读分析缓存（默认 64 条），严格绑定 `(workspaceKey, revisionFingerprint, tsconfigPath, scope)`，脏 Git 工作树强制绕过缓存，`get_dependency_summary` 与 `list_unknowns` 共享 `analyzeWorkspace` 快照并内存过滤，`list_symbols` / `find_references` 将全量过滤与分页参数规范化纳入 `scope` 防串键；写提交后立即按 `workspaceKey` 失效，`shutdown()` 时清空；
  - `concurrencyGuard.ts`：显式实例化并发与取消控制器（同工作区非 `dryRun` 写请求快失败返回 `WORKSPACE_BUSY`，跨工作区受全球并发上限保护 `MAX_CONCURRENCY_EXCEEDED`，组合客户端取消与停机 `AbortSignal` 并支持优雅 drain）；
  - `responseFormatter.ts` + `schemas.ts`：精简 JSON 输出与错误脱敏（剥离堆栈、环境变量及 Windows/POSIX 本机绝对路径），`stderr` 独立日志；MCP 注册层使用扁平 `z.strictObject(...)` 保障客户端 JSON Schema 兼容性，handler 边界执行完整跨字段 Zod 严格校验并返回 `INVALID_ARGUMENTS`；
  - `tools/`（`readCacheHelper.ts`、`workspaceTools.ts`、`symbolTools.ts`、`planAndEvidenceTools.ts`、`refactorTool.ts`）+ `server.ts` + `index.ts`：注册全部 8 个工具（`open_workspace`、`get_dependency_summary`、`list_symbols`、`find_references`、`list_unknowns`、`get_evidence`、`generate_refactor_plan`、`apply_safe_refactor_step`），诚实标注只读/写与测试执行风险边界，连接 `StdioServerTransport` 并响应 `SIGINT`/`SIGTERM` 幂等退出。
- 测试：
  - `tests/adapters/mcp/readCacheAndGuard.test.ts`（6 项）：LRU 淘汰、按工作区精准失效、脏 Git 绕过与规范化 `scope` 防串键、`WORKSPACE_BUSY`、全局并发上限、请求取消、停机 drain 与路径脱敏；
  - `tests/e2e/mcp.e2e.test.ts`（2 项综合协议 E2E，兼容 `npm run clean && npm run check`）：覆盖 `InMemoryTransport` 8 工具注册与完整只读链路、安全重构提交、提交后缓存自动失效刷新、破坏 Public API 自动阻断回滚、`get_evidence` 审计读回、同工作区并发写 `WORKSPACE_BUSY` 无踩踏、Zod 非法参数拒绝、`shutdown()` 清理，以及 `StdioClientTransport` 拉起编译产物 `dist/composition/mcpEntry.js`（目标项目测试打印 60 行噪声 `console.log` 验证 `stdout` 零协议污染）与 `dist/composition/cliEntry.js serve`。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run clean` | PASSED | 清空 `dist/` 后验证构建自洽 |
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (150 modules, 765 dependencies)；`public.ts` `export *` 检查通过 |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（全仓满足 `max-lines <= 350`、`max-lines-per-function <= 70`、`complexity <= 15`，零豁免） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 31 files, 139 passed（含 6 项 MCP 单测与 2 项真实 MCP SDK InMemory/Stdio 协议 E2E） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json` 编译输出至 `dist/`（含 `dist/composition/mcpEntry.js` 与 `dist/composition/cliEntry.js`） |
| `npm run check` | PASSED | 全量门禁串联通过（退出码 0） |

---

## M7：语义重命名（`renameSymbol`）与重构闭环补全

### 交付范围
- `src/modules/refactoring/`（零新增跨模块依赖、全文件 `<= 350` 有效行、零 ESLint 豁免）：
  - 领域层：`domain/refactoringTypes.ts` 将 `TransformPlanPayload`/`TransformPlan`/`TransformReceipt` 演进为 `moveSymbol | renameSymbol` 判别联合，新增 `INVALID_NEW_NAME`、`SAME_SYMBOL_NAME`、`SYMBOL_NAME_CONFLICT`、`PUBLIC_API_RENAME_BLOCKED`、`PublicExportRenamePolicy` 与 `PlannedRenameEdit`；新增纯领域模块 `domain/renameValidation.ts`（合法 TS 标识符与保留字/基础类型关键字校验）；`domain/supportMatrix.ts` 补齐 `V1_RENAME_SYMBOL_REJECTION_MATRIX`、`V1_RENAME_SYMBOL_LIMITATIONS` 与 `renameSymbol` 规范化指纹序列化；
  - 检查、规划与共享执行管线：`supportChecker.ts` 抽离共享顶层符号解析与合并/重载/默认导出检查；新增 `renameSupportChecker.ts`（支持顶层 `function`/`class`/`interface`/`type`/单标识符变量，fail-closed 拒绝动态 `eval`/`Function`/`import(expr)`、`Reflect.*`、命名空间动态索引/逃逸与 `import=require`）、`renameScopeChecker.ts`（声明文件顶层、无别名消费方顶层、内层词法捕获与外层/全局遮蔽四类作用域冲突检测）、`renamePublicApiCheck.ts`（入口文件直接导出/无别名导出/`export *` 影响检测）、`renamePlanner.ts`（基于 TS Language Service `findRenameLocations(..., false, false, { providePrefixAndSuffixTextForRename: true })` 计算语义编辑，保留导入/导出别名、属性简写 `{ foo } -> { foo: newName }` 与命名空间解构 `const { foo } = ns -> const { newName: foo } = ns`）、`renameApplier.ts`（跨平台 LF 坐标归一化、span 无重叠与 `oldText` 校验、按 `start` 倒序内存应用并保留目标文件 LF/CRLF 行尾）及 `planExecutionHelpers.ts`（共享项目生命周期、计划/磁盘指纹校验、原子落盘与读回验证），由 `planApplier.ts` 统一分派并经 `public.ts` 显式具名导出。
- 统一工作流、证据与 CLI（零复制工作流）：
  - `src/workflows/evidence/`：`EvidenceOperationKind` 扩为 `"moveSymbol" | "renameSymbol"`，`EvidenceTargetSummary` 补可选 `newName`，`evidenceSanitizer.ts` 适配双形态 `TransformReceipt` 白名单脱敏；
  - `src/workflows/execute-safe-step/`：判别联合 `SafeRefactorTransformRequest` (`moveSymbol | renameSymbol`) 与 `UnknownApprovalScope` 复用同一套 Preflight / Blocking Unknown 审批 / Baseline / Worktree Sandbox / Verification / Evidence 管线；Public API 双层策略（独立 `planRenameSymbol` 默认 `"block"`；工作流在 `public_api` 门禁启用且 required 时默认 `"defer_to_gate"` 交由 `PublicApiGate` 真实拦截回滚，关闭门禁时自动退回 `"block"` 防绕过）；抽离 `evidenceRecorder.ts` 保持 `outcomeAssembler.ts` 精简；
  - `src/composition/createApplication.ts` + `src/adapters/cli/`：装配 `planRenameSymbol`，CLI 新增 `refactor rename <workspace> --symbol <id> --new-name <name> [--dry-run] [--allow-exec] [--expected-revision <sha>] [--commit-message <msg>] [--approve-unknown <json>] [--json]` 并共享选项/审批/格式化逻辑。
- 文档与测试：
  - 更新 `docs/supported-transformations.md`（新增第 3 节 `renameSymbol` 支持/拒绝矩阵与语义保真规则）与 `ARCHITECTURE.md`；
  - 新增 `tests/modules/refactoring/renameSymbol.positive.test.ts`（2 项）、`tests/modules/refactoring/renameSymbol.negative.test.ts`（5 项）与 `tests/workflows/execute-safe-step/renameSymbol.e2e.test.ts`（4 项真实临时 Git 仓库 E2E：成功提交、PublicApiGate 破坏拦截回滚与门禁关闭防绕过、关联 `dynamic_import` blocking unknown 阻断、CLI `refactor rename` `--dry-run` 与提交）。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (129 modules, 672 dependencies)；`public.ts` `export *` 检查通过 |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（全仓满足 `max-lines <= 350`、`max-lines-per-function <= 70`、`complexity <= 15`，零豁免） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 29 files, 131 passed（含 11 项新增 M7 正向、负向与真实临时 Git 仓库 E2E 测试） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json` 编译输出至 `dist/` |
| `npm run check` | PASSED | 全量门禁串联通过（退出码 0） |
| `node dist/composition/cliEntry.js refactor rename fixtures/messy-monolith --symbol "sym:v1|src/godService.ts|function|buildCustomerNotice" --new-name formatCustomerNotice --dry-run` | PASSED | 退出码 0，输出 `Status: dry_run_ready`、`Plan: rename buildCustomerNotice -> formatCustomerNotice (src/godService.ts, 2 edits)`，无绝对路径泄漏 |

---

## M6：安全重构事务闭环与轻量证据系统

### 交付范围
- `src/workflows/evidence/`（零 `platform/` / `node:fs` 依赖，实例级零全局状态）：
  - `types.ts` + `ports.ts`：定义窄接口 `EvidenceStorePort`（`save` / `getById` / `listSummary`）、`RefactorEvidenceRecord`（显式 `schemaVersion: "1.0"`）、分页边界与清理诊断模型；
  - `evidenceSanitizer.ts`：白名单结构投影（严禁保存完整源码、环境变量值或密钥）+ 双路径脱敏（同时对 `workspaceRoot` 与 `worktreePath` 兼容 Windows 反斜杠/盘符大小写以及通用本机绝对路径进行脱敏）；
  - `inMemoryEvidenceStore.ts` + `getEvidence.ts` + `index.ts`：可配置 `maxEntries` 与 `fifo`/`lru` 淘汰策略的有界内存存储，及 `runGetEvidence` / `runListEvidenceSummaries` 边界校验。
- `src/workflows/execute-safe-step/`（薄协调器 + 高内聚协作者，无上帝函数，全函数 `<= 70` 行、复杂度 `<= 15`）：
  - `types.ts` + `ports.ts`：判别联合 `transform: { kind: "moveSymbol", ... }`（为 M7 `renameSymbol` 预留无缝扩展）、`UnknownApprovalRecord`、`SafeRefactorOutcome` 判别联合与稳定错误码；
  - `approvalVerifier.ts`：关联 `blocking` unknown 默认阻断，审批严格绑定 `unknownId + sourceFingerprint + scope`（源码改动即失效、兼容新建目标文件 `null` 指纹边界、无万能 `force: true` 绕过）；
  - `preflightCheck.ts`：校验工作区健康、tsconfig、Git 洁净状态、可选 `expectedRevision`、规划 `TransformPlan` 并执行 unknown 审批检查；
  - `baselineCapture.ts`：在主工作区以独立只读 `AnalysisSession` 采集基线诊断与 Public API 快照并在 `finally` 立即释放；
  - `candidateRunner.ts`：严格先执行 `tx.markExecuting()`（遵循 M3 状态机 `prepared -> executing -> verified -> committing`），在 Worktree 内应用变换并**新建独立 candidate TS Project** 执行多证据门禁，在 `finally` 优先 `dispose(candidateProject)`；
  - `transactionFinalizer.ts` + `outcomeAssembler.ts` + `executeSafeRefactorStep.ts`：严格保证释放顺序 `dispose(candidateProject) -> commit/rollback(sandbox) -> saveEvidence`；原始异常不被 `finally`/rollback 异常覆盖（合并记入 `cleanupDiagnostics`）；合并成功但清理失败严格返回 `committed_with_cleanup_warning`（绝不误报 `rolled_back`），每次执行均持久化 Evidence 并返回 `evidenceId`。
- `src/platform/fs/atomicWrite.ts`：`computeContentFingerprint` 归一化 `\r\n -> \n`，修复 Windows `core.autocrlf=true` 下主仓库与临时 Worktree 检出换行符差异引发的误报 `STALE_PLAN_FINGERPRINT`。
- `src/composition/createApplication.ts` + `src/adapters/cli/`：
  - 组合根按应用实例装配 `SandboxManager`、`InMemoryEvidenceStore`、`executeSafeRefactorStep`、`getEvidence` 与 `listEvidenceSummaries`；
  - CLI 新增 `refactor move <workspace> --symbol <id> --to <path> [--dry-run] [--allow-exec] [--no-reexport] [--expected-revision <sha>] [--approve-unknown <json>] [--commit-message <msg>] [--json]`（新增 `types.ts`、`refactorCommand.ts`、`refactorFormatter.ts`，保持 `runCli.ts` 无环且 `< 350` 行，`committed_with_cleanup_warning` 返回退出码 `0` 并醒目输出清理告警与 `manualRecovery`）。
- 测试：
  - `tests/workflows/evidence/inMemoryEvidenceStore.test.ts`（4 项：FIFO/LRU 淘汰、分页边界校验、双路径与敏感字段脱敏）；
  - `tests/workflows/execute-safe-step/executeSafeRefactorStep.unit.test.ts`（9 项行为型 Fake Ports 单测：全绿闭环、`dryRun`、`blocking` unknown 拦截/审批放行/指纹失效/范围不匹配/新建文件空指纹边界、门禁 `failed`/`inconclusive`/`needs_approval` 绝不提交并回滚、顺序断言 `tx.markExecuting -> applyTransformPlan -> candidateProject.dispose -> commit/rollback -> evidenceStore.save`、原始异常 + rollback 异常双保留、`committed_with_cleanup_warning`、`merge_conflict` 与脏工作区/锁冲突）；
  - `tests/workflows/execute-safe-step/executeSafeRefactorStep.e2e.test.ts`（4 项真实临时 Git 仓库 E2E：成功移动 `godService.ts` 的 `buildCustomerNotice` 合并 +1 commit 且离线 `node --test` 5/5 通过、破坏 Public API 自动回滚且主分支 HEAD 与原文件字节级零变化、Worktree 引入真实 TS2322 类型错误自动回滚且主分支零变化、CLI `refactor move` `--dry-run` / 未授权阻断 / `--allow-exec` 提交全流程）。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (121 modules, 596 dependencies)；`public.ts` `export *` 检查通过 |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（全仓满足 `max-lines <= 350`、`max-lines-per-function <= 70`、`complexity <= 15`） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 26 files, 120 passed（含 17 项新增 M6 Evidence、行为型 Fake 与真实临时 Git 仓库 E2E 测试） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json` 编译输出至 `dist/` |
| `npm run check` | PASSED | 全量门禁串联通过（退出码 0） |
| `node dist/composition/cliEntry.js refactor move fixtures/messy-monolith --symbol "sym:v1|src/godService.ts|function|buildCustomerNotice" --to src/customerNotice.ts --dry-run` | PASSED | 退出码 0，输出 `Status: dry_run_ready`、`Evidence ID` 与规范化计划摘要，无绝对路径泄漏 |

---

## M5：保守式 AST 原子变换引擎——`moveSymbol`

### 交付范围
- `docs/supported-transformations.md`：明确固化 v1 `moveSymbol` 支持范围、原文件自引用与导出保真规则、全量 fail-closed 拒绝矩阵与稳定错误码。
- `src/platform/` 底座扩展：
  - `fs/atomicWrite.ts`：`WorkspaceBoundary` 内安全建目录与二次逃逸校验、临时文件原子写入与失败清理、UTF-8 SHA-256 指纹与可注入 `WorkspaceFileWriter`；
  - `ts-project/syntaxVerifier.ts`：一次性内存 `ts-morph` Project 对写后内容执行 TypeScript 语法诊断并确保释放（零 `ts-morph` 类型外泄）。
- `src/modules/refactoring/`（零跨业务模块耦合，全文件 `<= 338` 行、函数 `<= 70` 行、复杂度 `<= 15`）：
  - `domain/refactoringTypes.ts` + `domain/supportMatrix.ts`（零 I/O）：稳定 DTO、错误码、`TransformPlan`/`TransformReceipt`、支持/拒绝矩阵元数据与规范化 `planFingerprint` 序列化器；
  - **单元 1（只读检查）**：`supportChecker.ts` + `targetPathValidator.ts` + `semanticGuards.ts` + `runtimePurityGuards.ts` + `localBindings.ts`（按 `SymbolId` 定位、校验 `sourceFingerprint`、支持矩阵、传递私有依赖链追踪且绝不自动加 `export`、模块可变状态读写/集合变更检测、位置敏感语义/顶层副作用检测、越界/大小写冲突/同名冲突拦截）；
  - **单元 2（纯规划，零落盘）**：`movePlanner.ts` + `consumerReferenceScanner.ts` + `cycleGuard.ts`（遵循目标项目真实 `tsconfig` `moduleResolution`/`allowImportingTsExtensions` 与既有导入约定、模拟完整新边集（含 `source -> target`、`target -> source`/全部迁移依赖边与消费者边）检测新静态循环依赖、`preserveReExport: true` 默认保真且绝不导出原未导出符号、输出含 `planFingerprint` 的不可变 `TransformPlan`）；
  - **单元 3（AST 导入/导出重写）**：`importRewriter.ts` + `astImportHelpers.ts`（纯 TypeScript AST 迁移声明与附着 JSDoc/注释，正确处理 `import type`/值导入/别名导入/命名空间导入/re-export、原文件自引用导入补齐与孤立导入精准清理）；
  - **单元 4（执行与回执）**：`planApplier.ts` + 唯一公开出口 `public.ts`（校验 `planFingerprint` 与落盘前文件指纹、先完成全量内存 AST 计算后再经 `platform/fs` 原子落盘并记录 `writtenFilesBeforeFailure`、落盘后读回并调用 `syntaxVerifier` 重解析校验、输出不含源码的 `TransformReceipt`）。
- 测试：`tests/modules/refactoring/moveSymbol.positive.test.ts`（5 项：临时复制 `fixtures/messy-monolith` 移动 `buildCustomerNotice` 保持 Public API 一致/`tsc --noEmit`/`node --test` 全过且未受影响文件字节级零变动；NodeNext `.js` 跨文件全形态引用更新；`verbatimModuleSyntax` 下 `interface`/`type` 迁移至已有目标文件；Bundler 无扩展名 `const` 迁移与原未导出纯符号不意外导出；原已导出自引用符号同时补齐本地 import 与 re-export）与 `tests/modules/refactoring/moveSymbol.negative.test.ts`（7 项：私有依赖与多跳依赖链、模块可变状态、9 类语法不支持、位置敏感语义与顶层副作用、越界/大小写/同名/直接与传递循环依赖/不安全命名空间与 `export *`、过期 `sourceFingerprint`/`planFingerprint`、模拟写异常 `FS_WRITE_FAILED` 与写后语法损坏 `POST_WRITE_PARSE_FAILED`）。

### 门禁验证记录
| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run lint:arch` | PASSED | `depcruise`: 0 violations (102 modules, 467 dependencies)；`public.ts` `export *` 检查通过 |
| `npm run lint` | PASSED | `eslint .` 0 errors, 0 warnings（`refactoring/` 最大文件 338 行，全仓无复杂度/行数豁免滥用） |
| `npm run typecheck` | PASSED | `tsc --noEmit` 0 errors |
| `npm test` | PASSED | `vitest run`: 23 files, 103 passed（含全部 12 项 M5 `moveSymbol` 正向/负向测试、临时复制 `fixtures/messy-monolith` 的 `tsc --noEmit` 与 `node --test`） |
| `npm run build` | PASSED | `tsc -p tsconfig.build.json` 编译输出至 `dist/` |
| `npm run check` | PASSED | 全量门禁串联通过（退出码 0） |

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
- 生产依赖：`ts-morph`、`commander`、`zod`（仅限 CLI 入口边界）与 `package.json` `bin`（`fasc -> ./dist/composition/cliEntry.js`）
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

## R4.1 · 锁内基点复核

两个真实 Git 竞态先失败（进入验证后才回滚），修复后跨进程锁套件 5/5 通过。typecheck 与 lint:arch 通过。lint 首次报告复杂度 17，提取基点映射后受影响文件 ESLint 通过。R4 各切片执行定向验证，全量门禁集中在最终集成阶段。

## R4.2 · 组合审批

新增回归初跑 6 失败、1 通过。引入独立 scope 和规范化操作记录后 8/8 通过，包括源请求变异、旧审批、错误项目及版本。typecheck 和定向 ESLint 通过，未对外输出操作正文。

## R4.3 · 真实差分计量

真实 Git 反例在改前 2 失败、1 通过（预算 1、12 均误提交）。修复后 3/3 通过；计量与 splitModule 套件 10/10 通过。typecheck、lint、lint:arch 通过（523 模块，3525 依赖）。

## R4.4 · 循环成员校验

新增回归在修复前 7 项失败。修复后差分与端到端适应度套件 24/24 通过，typecheck 和定向 ESLint 通过。

## R4.5 · 严格工具链与策略披露

CLI、MCP、预检、能力策略套件先有 9 项失败，修复后 15/15 通过。首次定向 lint 指出函数超长，提取策略披露后定向 ESLint 和 typecheck 通过。

## R4.6 · 执行计数证据

首轮回归 26 失败、1 通过，包括真实 Node 跳过场景。扩展文本格式后另复现 5 项失败。最终计数、项目测试、Go、应用替代验证、补丁套件 49/49 通过，typecheck 与定向 ESLint 通过。应用夹具改由 node --test 运行同一脚本，新增执行数断言，保留原服务命中与失败回滚断言。

## R4.7 · MCP 读缓存输入覆盖

8 项新增 MCP 回归修复前全部失败，修复后连同守卫、多语言仓库、死代码套件 21/21 通过。全仓 lint:arch（525 模块，3532 依赖）、lint、typecheck 通过。

## R4 集成返修 · 2026-12-27

上一次全量 CI 参数运行：146 个测试文件、790 项（771 passed / 18 failed / 1 skipped），未达到发布条件。14 个架构负例/正例失败的诊断显示 Windows 沙箱重定向 TEMP 的物理路径与规则 baseDir 不一致；使用真实物理路径执行同一依赖门禁，不改变任何规则。R4.6 后 God Class 旧手写脚本不产生可靠计数，改为显式 node:test（原断言全部保留，四组定价与结账共 5 个测试），并断言真实计数。R4.5 的 policyDisclosure 纳入严格新报告契约，R4 门禁语义与缓存身份变化对应 analyzerVersion 2.3.0，历史 Evidence 的 1.0 格式保留。未降低任何覆盖率或架构限制。

本机 Windows / Node v24.19.0：lint:arch（525 modules / 3532 dependencies，0 violations）、lint、typecheck、build 均通过；arch-guard、schemaDrift、productVersionAndPack、decoupleClass 四套定向共 32/32 通过。最终全量覆盖率和 CLI/MCP/pack 冒烟在独立复核阶段执行。

### R4 最终发布复核 · 2026-12-27

验证版本 `45107f00c42d9cbfe5a3c9d311bb6315fc1f966d`（Windows、Node v24.19.0、npm 11.17.0）。首次完整复核 145/146 套件、788 passed / 1 failed / 1 skipped；唯一失败发生在 Go buildSelectionCache 临时 Git 夹具的 `git commit` 初始化，非业务断言失败。单独复跑 3/3 通过，未修改代码、测试或门禁。第二次完整复核（CI 同等参数 `--coverage --maxWorkers=2 --testTimeout=90000`，仅加 verbose reporter）于 14:18:53 完成，146/146 套件、789 passed / 1 skipped / 0 failed；跳过项是条件式真实外部工具只读 smoke。原 coverage 全局和各关键模块阈值全部通过：Statements 84.36% (23697/28087)，Branches 72.71% (17039/23434)，Functions 92.98% (4093/4402)，Lines 86.62% (22297/25741)。clean、lint:arch（525 modules / 3532 dependencies，无违规）、lint、typecheck、build、CI CLI/demos、MCP stdio、npm pack manifest（2039 文件，Python/Go WASM 资产齐全）全部通过。`git diff --check` 通过；GitHub Actions 的 Node 22 三平台矩阵不等同于本机验证，待远端运行结果确认。保留原 7 份未跟踪文档，不纳入提交。

## R4 复核与真实仓库试评 · 2026-12-27

在 `6b93d0a` 上继续。已核实 `d846942` 的锁内基点校验、`b324f35` 的组合审批、`938b9c4` 的真实差分计量及 `7edde70` 的严格工具链入口，沿用原实现。循环成员、测试计数和缓存的既有修复随全量套件复测。

### 实施与验收顺序

1. **基点与审批**。复查从工作流预检到 sandbox 持锁分配工作树的分支与 SHA 传递。切换分支或推进 HEAD 必须使预检失效，不能创建候选提交。重放不同内容、顺序、预算或项目的组合审批必须被拒绝。
2. **预算与提交**。净行差分按增加行数加删除行数计费。12 行替换成 1 行，预算 1 和 12 均应回滚，13 应允许提交。针对验证完成后到合并之间的窗口，新增 Git 暂存树、内容指纹和提交父节点复核。真实仓库覆盖额外暂存文件、同路径内容漂移、检查后改索引、正常修改、创建与删除。失败要求原 HEAD 不变、无遗留工作树。无效 UTF-8 和含 NUL 的内容必须拒绝计量。
3. **入口一致性**。CLI 和 MCP 同用 standard / strict 契约并兼容原布尔开关。错误值与参数冲突必须在执行前被拒绝，严格度不能代替执行授权。真实 CLI 的两种错误输入均返回 `INVALID_ARGUMENTS`、退出码 2。
4. **真实仓库试评**。用独立 Track 3 OSS 样本库 `67d015c` 中固定的三语言各两个项目建立只读对照。下一阶段应先冻结人工核验的依赖边与预期拒绝样本，再在获得目标执行授权的隔离副本上比较可提交、应拦截和回滚任务。逐项记录误放行、误拦截、残留文件、环境不可用和耗时，任何误放行或回滚污染都应先补回归并修复。本轮未进行外部仓库写入评测。

### 只读试评复现

`benchmarks/pilot.lock.json` 固定 6 个上游 SHA。将各项目按 repo 字段放在同一目录下，使用干净、无额外依赖的独立检出。基线为 `89d9896`，候选为 Git 树 `8528743ba6d90c6d68870e37328c638fe108ca27`。分别使用两个版本已构建的 CLI，报告必须是检出目录之外的新文件。命令中的构建标识由调用者提供，报告中的 cliSha256 只标识入口文件。

```sh
node benchmarks/pilot.mjs "$CHECKOUTS" "$BASE_CLI" baseline.json 89d9896
node benchmarks/pilot.mjs "$CHECKOUTS" "$CANDIDATE_CLI" candidate.json "$BUILD_ID" baseline.json
```

每项调用前后核对 SHA 和 Git 状态，独立临时状态目录，单次超时 120 秒。discover 必须找到预期语言，analyze 必须给出非空文件图与非负边数。退出码 1 表示执行或输入异常，2 表示成功观测但摘要出现差异，需人工复核。未安装目标依赖或运行目标测试与配置脚本。

| 样本 | discover 项目数 | analyze 文件数 | 依赖边数 | analyze 限制项数 |
| --- | ---: | ---: | ---: | ---: |
| pmndrs/zustand | 4 | 43 | 53 | 9 |
| typestack/class-validator | 2 | 138 | 420 | 9 |
| go-chi/chi | 3 | 79 | 33 | 9 |
| spf13/cobra | 1 | 35 | 12 | 4 |
| psf/requests | 1 | 37 | 106 | 4 |
| tiangolo/typer | 2 | 677 | 864 | 11 |

Windows x64、Node v24.19.0。基线复跑与候选均为 12/12 OBSERVED，状态、项目、文件、边、限制项数量的差异为 0，未发现 Git 状态漂移。仅比较计数，未核对每条边、忽略文件或行为等价性。该结果不能估计真实改写成功率，也不用于比较性能。

### 集成验收 · `877de7b`

- 修复前在隔离副本的两套定向用例中有 8 项失败，包括 3 项真实 Git 暂存内容或提交树偏移。补齐校验后首轮 6 套定向用例 57/57 通过，随后增加增删文件、无效 UTF-8、NUL 回归。最终集成共比 `6b93d0a` 增加 12 项测试。
- `npm run lint:arch` 通过，527 个模块、3543 条依赖、0 违规。`npm run lint`、`npm run typecheck`、`npm run build`、`git diff --check` 均通过。
- `npm test -- --maxWorkers=4 --testTimeout=90000 --reporter=verbose` 首轮 787 通过、14 失败、1 跳过。14 项失败均来自 arch-guard。在普通临时路径和含 `#` 的路径放置同一份跨模块深导入夹具，前者触发 `no-cross-module-deep-import`，后者的依赖目标变成带 `../` 的路径，未命中规则。现有 realpath 处理仍未覆盖这种路径。复跑时仅给进程的 TEMP 与 TMP 指定无 `#` 的独立目录，未修改系统设置、测试断言或依赖规则。若仓库或临时路径含此字符，应额外核查架构门禁是否正确命中。
- `npm test -- --coverage --maxWorkers=4 --testTimeout=90000 --reporter=verbose` 复跑 146/146 个测试文件通过，801 通过、0 失败、1 条件跳过（真实外部工具只读 smoke），架构用例 20/20 通过。全局和关键模块覆盖率门槛均通过。语句 84.30%，分支 72.70%，函数 92.86%，行 86.58%。未执行其他操作系统的 CI 矩阵。
