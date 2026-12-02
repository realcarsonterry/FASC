# `refact-mcp` 精细化分阶段 Agent 开发提示词手册

> **版本：v5 · 真正纵向切片 + 耦合/内聚双门禁 + 两步契约评审 + 10 个高聚焦里程碑**  
> **设计原则：**
> 1. **小粒度聚焦**：每个里程碑只攻克 1~2 个高内聚子域（单次改动控制在合理文件数内），杜绝上下文过载导致的“烂尾式堆代码”。
> 2. **尽早端到端打通**：从 **M1** 就打通 `CLI -> Composition -> Workflow -> Module -> Platform` 全链路，让消费者接口从第一天起就是真实的，彻底告别“横向瀑布 + 后期大胶水”。
> 3. **耦合与内聚双卡死**：用 `dependency-cruiser` 卡跨模块耦合，用 ESLint 复杂度/行数硬阈值卡模块内部巨石，用两步评审法卡死设计腐化。
> 4. **v1 聚焦核心闭环**：把 Golden Master Worker、文件持久化 Evidence 迁移、Cursor 指纹分页移入 v2 附录，确保 v1 架构极其干净、稳定、可维护。

---

## 0. 使用指南（如何正确喂给 Agent）

### 0.1 准备工作
1. 将配套的 [AGENTS.md](./AGENTS.md) 放在仓库根目录，本文件放在 `docs/DEVELOPMENT_PLAYBOOK.md`（或仓库外）。
2. 初始化空仓库后，先提交一次初始 commit（包含 `AGENTS.md`）。

### 0.2 每个里程碑的标准执行节奏（两步门禁法）
**强烈建议每个里程碑新开一次会话**，按以下节奏推进：
1. **发送指令**：把当前里程碑的「Agent 执行提示词」直接发给 Agent（它会先读根目录 `AGENTS.md`、`ARCHITECTURE.md`、`PROGRESS.md`）。
2. **Step 1 契约评审（你花 2 分钟把关）**：Agent 必须先输出本阶段的 **文件职责表 + `public.ts` 接口签名 + 新增依赖箭头 + 测试清单**，停下来等你确认。
   - **重点看 4 件事**：有没有 `utils/manager/context` 万能垃圾桶？`public.ts` 有没有泄漏 `ts-morph`/Node 类型？有没有跨层直接调用？接口是不是消费者真正需要的最小集合？
   - 没问题就回复：“契约通过，请按 Step 2 实现并运行全部门禁。”
3. **Step 2 实现与抽查**：Agent 实现、跑完 5 项门禁并提交后，你只抽查两件事：
   - `git diff --stat`（确认无异常大文件、无越界改动）；
   - 当前里程碑末尾的「人工验收清单」。

### 0.3 全景路线图（10 个精细化里程碑）

| 里程碑 | 聚焦范围 | 端到端交付状态 |
|---|---|---|
| **M0** | 工程脚手架、耦合/内聚双门禁、负向测试、巨石夹具 | 门禁全活、夹具可独立测试 |
| **M1** | **切片 1**：`shared` + `platform/fs` + `platform/ts-project` + `workspace` + `analysis`（依赖图/环/指标/unknown）+ `workflows/analyze` + `composition` + **CLI `doctor`/`analyze`** | **第 1 条纵向切片跑通** |
| **M2** | **切片 2**：`analysis` 纵深（稳定 `SymbolId`/引用/Public API 快照/类型诊断/重构计划）+ `workflows/plan` + **CLI `plan`** | 只读分析与安全规划全闭环 |
| **M3** | **切片 3**：`platform/process` + `platform/git-cli` + `modules/sandbox`（事务状态机/写锁/Worktree/依赖解析策略 ADR） | 隔离写事务引擎就绪 |
| **M4** | **切片 4**：`modules/verification`（Typecheck diff / Public API / Project Test 门禁与显式授权）+ **CLI `verify`** | 诚实的多证据验证引擎就绪 |
| **M5** | **切片 5**：`modules/refactoring`（`moveSymbol` 保守支持矩阵、计划/导入重写/执行分离） | 高安全 AST 移动引擎就绪 |
| **M6** | **切片 6**：轻量 `evidence` + `workflows/execute-safe-step`（完整事务闭环 + 回滚 + 资源释放顺序）+ **CLI 安全重构 E2E** | **核心安全微重构端到端打通** |
| **M7** | **切片 7**：`renameSymbol` 语义重命名 + 接入安全重构闭环 | 支持移动 + 重命名双核心能力 |
| **M8** | **切片 8**：薄 `adapters/mcp`（9 工具 + 按 revision 短缓存 + 并发锁 + 真实 SDK E2E） | CLI + MCP 双入口完备 |
| **M9** | **交付收口**：`platform/config` + `workflows/setup` + Agent Skill + 文档 + 跨平台 CI + 自身仓库 Dogfooding | 开源可发布状态 |

---

## M0：工程脚手架、耦合/内聚双门禁与迷你巨石夹具

> **目标：** 一天内建立能自动拦截“高耦合”与“低内聚”的工程底座和真实测试夹具。  
> **明确不做：** 不写业务 DTO、不建空模块壳、不提前安装 `ts-morph`/`commander`/`@modelcontextprotocol/sdk`。

### Agent 执行提示词（M0）

```text
请先完整阅读仓库根目录的 AGENTS.md，并检查当前目录、Git 状态与 Node/npm 版本。
你正在执行【M0：工程脚手架、耦合/内聚双门禁与迷你巨石夹具】。
请严格遵守 AGENTS.md 的「两步门禁法」：先输出 Step 1 方案并等待我确认，确认后再开始编码。

### 本里程碑任务

1. 初始化最小 TypeScript ESM 工程
   - Node.js >= 22，package.json 设置 "type": "module"。
   - tsconfig.json（严格模式：strict、noUncheckedIndexedAccess、exactOptionalPropertyTypes、noImplicitOverride、useUnknownInCatchVariables、verbatimModuleSyntax，module/moduleResolution 为 NodeNext）。
   - 分离 tsconfig.build.json：生产构建仅包含 src/，严格排除 tests/、fixtures/、scripts/，产物输出到 dist/。
   - 仅安装本阶段必要 devDependencies：typescript、vitest、eslint、typescript-eslint、dependency-cruiser、@types/node。不要提前安装未使用的生产依赖。
   - 配置脚本：build、typecheck、lint、lint:arch、test、check（顺序执行 5 项）及安全的 clean（只删 dist）。
   - 生成并保留 package-lock.json。

2. 建立最小目录与两份核心活文档
   - 仅创建顶级结构目录：src/、tests/architecture/、fixtures/messy-monolith/、docs/adr/。不要提前创建一堆空的子模块文件夹。
   - 创建 ARCHITECTURE.md：写入 AGENTS.md 定义的模块拓扑、单向依赖规则表、公开 API 规则（public.ts 禁止 export *）、v1 明确非目标。
   - 创建 PROGRESS.md：记录里程碑进度模板。

3. 配置「耦合 + 内聚」双硬门禁（最关键）
   - 耦合门禁（.dependency-cruiser.cjs）：
     a) 全局禁止循环依赖（no-circular）。
     b) shared/ 零对外依赖，禁止 Node I/O。
     c) modules/*/domain/ 禁止导入 node:fs、node:child_process、ts-morph、zod、commander、@modelcontextprotocol/sdk、platform/、adapters/、composition/。
     d) platform/ 禁止依赖 modules/、workflows/、adapters/、composition/。
     e) 跨 modules/<x> 导入只允许命中 modules/<x>/public.ts（或对应 .js 扩展名导入），严禁 deep import。
     f) adapters/cli 与 adapters/mcp 严禁互相导入。
     g) 禁止 composition/ 之外的生产代码导入 composition/。
     h) 规则必须排除 fixtures/ 与 tests/，并注明排除原因。
   - 入口防泄漏检查（ESLint 规则或轻量脚本纳入 lint:arch）：
     - 禁止任何 public.ts 出现 `export *`。
   - 内聚与复杂度门禁（eslint.config.js）：
     - @typescript-eslint/no-explicit-any: "error"
     - @typescript-eslint/ban-ts-comment: "error"（禁止 @ts-ignore / @ts-nocheck）
     - no-empty: "error"（禁止空 catch）
     - complexity: ["error", 15]
     - max-lines-per-function: ["error", { max: 70, skipBlankLines: true, skipComments: true }]
     - max-lines: ["error", { max: 350, skipBlankLines: true, skipComments: true }]
     - 仅为 tests/** 与 *.test.ts 放宽行数/函数长度上限；生产代码默认严控。

4. 编写「架构门禁负向测试」（tests/architecture/arch-guard.test.ts）
   - 在临时目录或隔离验证样例中，故意构造以下 5 种违规并运行 dependency-cruiser / lint 断言**必须失败**：
     1) 两个文件循环依赖；
     2) 模块 A deep-import 模块 B 内部文件（绕过 public.ts）；
     3) domain 文件导入 node:fs；
     4) cli 导入 mcp；
     5) public.ts 中使用 export *。
   - 测试结束后清理临时文件，确保正常 src 全部通过。

5. 创建真实迷你巨石夹具（fixtures/messy-monolith/）
   - 自包含最小 TypeScript 项目（独立 package.json、tsconfig.json、可离线运行的 vitest 或 node --test 测试，零网络依赖）。
   - 包含真实问题场景：
     - src/godService.ts：职责混杂（纯计算函数含边界条件、私有 helper、模块级可变状态、不同业务职责）；
     - src/orderFlow.ts 与 src/billingFlow.ts：真实静态循环依赖；
     - src/dynamicLoader.ts：包含动态 import(expr)；
     - src/legacyTypes.ts：包含显式 any；
     - src/index.ts：显式公开 API 重导出入口；
     - 独立测试覆盖纯函数的正常/边界/异常路径。

6. 验收与提交
   - 运行 npm run check，全部通过；独立运行 fixture 测试通过。
   - 更新 PROGRESS.md，提交：chore: establish dual architecture guardrails and fixture。
```

### M0 人工验收清单
- [ ] `tests/architecture/arch-guard.test.ts` 确实以“构造违规 → 断言失败”的方式跑通，而非空壳配置。
- [ ] `eslint.config.js` 中 `complexity`、`max-lines-per-function`、`max-lines`、`no-explicit-any` 均为 `error`。
- [ ] `dist/` 中不包含 `tests/` 和 `fixtures/`。
- [ ] 仓库里没有提前生成一堆空的业务模块文件或全局 `types.ts`。

---

## M1：第 1 条纵向切片——只读工作区、依赖图/盲区分析与 CLI `doctor`/`analyze`

> **目标：** 尽早打通端到端真实调用链 `CLI -> Composition -> Workflow -> Module(public.ts) -> Platform`，同时统一 `ts-morph` 基础设施归属。  
> **明确不做：** 本阶段不做符号分页、不做引用查找、不做 Public API 快照、不做重构计划、不做 AST 修改。

### Agent 执行提示词（M1）

```text
请先阅读 AGENTS.md、ARCHITECTURE.md、PROGRESS.md 和现有配置。
你正在执行【M1：第 1 条纵向切片——只读工作区、依赖图/盲区分析与 CLI doctor/analyze】。
请严格执行「两步门禁法」：先输出 Step 1（文件职责表、各模块 public.ts 签名、依赖图、测试清单），等我确认后再写代码。

### 本里程碑任务

按需安装本阶段真实依赖：ts-morph、commander、zod（仅在边界使用）。

1. 共享基础值对象（src/shared/）
   - WorkspacePath（品牌/规范化工作区相对 POSIX 路径类型与构造校验）
   - Result<T, E> 或清晰判别联合辅助类型（极简，不造重型 Monad 库）
   - 保持零外部依赖。

2. 底层技术底座（src/platform/）
   - src/platform/fs/：
     - 路径边界安全校验（resolve + 真实路径/symlink 逃逸检测 + 跨平台大小写/分隔符安全判断，严禁只靠字符串 startsWith）；
     - 绝对路径与工作区相对 POSIX 路径双向转换。
   - src/platform/ts-project/：
     - 封装 ts-morph Project 创建与 tsconfig 定位/加载（隔离实例，禁止模块级单例 Project）；
     - 显式 dispose() 且幂等；初始化中途失败自动清理；
     - 忽略 node_modules、dist、build、coverage 及 tsconfig 排除目录；
     - 暴露给上层 adapter 的受控句柄，**绝不穿透到模块 public.ts**。

3. Workspace 模块（src/modules/workspace/）
   - 职责：工作区身份（workspaceId）、规范化根目录、tsconfig 定位、工作区健康检查、工作区 revision 指纹（如 git HEAD 或文件哈希摘要，缺失 git 时可降级标注）。
   - 明确不负责：不挂载分析/重构/Git 写能力，不建立万能 WorkspaceSession。
   - public.ts 只导出不可变 WorkspaceDescriptor、健康检查用例与结果类型。

4. Analysis 模块·切片 1（src/modules/analysis/）
   - domain/（纯 TypeScript，零外部依赖）：
     - 确定性 Tarjan 强连通分量算法（识别多节点环与自环，结果稳定排序，不依赖文件系统遍历顺序）；
     - 文件基础指标（fanIn、fanOut、有效行数、可解释的热点排序辅助值，文档写明公式并同时输出原始指标）；
     - ResidualUnknown 领域模型（稳定 ID、category、severity: blocking/warning/info、相对路径、位置、reason、impact、suggestedAction）。
   - 适配器/服务（内部调用 platform/ts-project）：
     - 静态依赖边提取（区分 runtime 与 type-only 边，仅计入解析到工作区内的内部文件，不使用正则解析 import）；
     - 盲区扫描（至少准确识别 dynamic import(expr)、eval、new Function、无法解析的导入、显式 any；诚实声明不覆盖所有动态行为）。
   - public.ts 导出窄用例（如 analyzeDependencyGraph / scanUnknowns）和纯序列化 DTO，绝不导出 ts-morph 类型和本机绝对路径。

5. Workflow + Composition + 薄 CLI（首次端到端贯通）
   - src/workflows/analyze-workspace/：
     - 定义调用方所需的最小端口/接口，编排 workspace 健康检查 + 依赖图分析 + unknown 扫描，输出结构化报告；
     - 单次请求内确保 TS Project 用完即释（finally 幂等 dispose，不覆盖原异常）。
   - src/composition/createApplication.ts：唯一装配点，把 platform 与模块具体实现注入 workflows，向 CLI 暴露最小 Application API。
   - src/adapters/cli/：
     - 实现 `doctor <workspace>` 与 `analyze <workspace> [--json]`；
     - 只做参数解析、边界 Zod 校验、调用 Application API、格式化输出与稳定退出码；
     - stdout 只写命令结果/JSON，诊断日志写 stderr。
   - 配置 package.json bin 入口，并验证 build 后 `node dist/...` 能直接运行。

6. 测试（必须覆盖正负向与构建产物）
   - domain 纯单测：Tarjan（空图、单节点、自环、多环、DAG、稳定排序）、指标计算。
   - platform/fs 测试：路径穿越（../）、符号链接逃逸、Windows 分隔符归一化。
   - 集成测试：对 fixtures/messy-monolith 运行分析，断言精准检出 orderFlow<->billingFlow 环、dynamicLoader 动态 import、legacyTypes 的 any，且目标目录文件零修改。
   - CLI E2E 测试：实际执行编译后的 dist 入口跑 `doctor` 与 `analyze --json`，校验 JSON 结构、退出码、无绝对路径泄漏。

7. 验收与提交
   - 运行 npm run check 全部通过（含 lint:arch 与复杂度检查）。
   - 更新 ARCHITECTURE.md（真实依赖图）与 PROGRESS.md。
   - 提交：feat: deliver vertical slice 1 for workspace and dependency analysis。
```

### M1 人工验收清单
- [ ] `node dist/... analyze fixtures/messy-monolith --json` 能直接跑出合法 JSON，且不含本机绝对路径。
- [ ] `src/modules/analysis/public.ts` 与 `src/modules/workspace/public.ts` 里零 `ts-morph` 引用、零 `export *`。
- [ ] 检查 `git diff --stat`：没有任何超过 350 行的巨型文件。
- [ ] `npm run lint:arch` 真实验证了 `CLI -> Composition -> Workflow -> Module -> Platform` 的单向约束。

---

## M2：分析纵深切片——符号索引、语义引用、公共 API 快照、类型诊断与安全规划

> **目标：** 在已打通的垂直骨架上补全只读分析的剩余 4 项核心能力，并接通 CLI `plan`。  
> **明确不做：** 不做 Cursor 分页（v2）、不做任何 AST 写入。

### Agent 执行提示词（M2）

```text
请先阅读 AGENTS.md、ARCHITECTURE.md、PROGRESS.md 以及 M1 已实现的 analysis/、platform/ts-project/、workflows/ 和 cli/。
你正在执行【M2：分析纵深切片——符号索引、语义引用、Public API 快照、类型诊断与安全规划】。
先完成 Step 1 契约评审并等待确认，确认后再实施。

### 本里程碑任务

1. 统一稳定 SymbolId 方案（src/shared/ + src/platform/ts-project/）
   - 定义稳定、可序列化的 SymbolId 规则：基于 `相对 POSIX 路径 + 声明 kind + 名称 + 消歧序号/签名哈希`，**绝不以行号作为唯一身份**。
   - 明确处理函数重载、同文件合并声明与匿名导出；在 platform/ts-project 中提供统一的“提取 SymbolId”与“按 SymbolId 反查声明”能力，确保后续 M5/M7 重构与分析使用 100% 同一套定位标准。

2. Analysis 模块扩展（保持每个文件单一职责、严守复杂度红线）
   - Symbol & Reference 检查：
     - 支持顶层函数、类、接口、类型别名、变量声明；listSymbols 支持简单 offset/limit 与上限保护。
     - findReferences 严格使用 TypeScript 语义服务，返回相对路径、1-based 行列、引用类别（import/type/value/export）和短预览。
   - Public API Snapshot：
     - 显式指定入口文件（支持自动发现 index.ts 或由调用方传入，绝不把所有内部文件导出都算作公共 API）。
     - 记录导出名、值/类型类别、规范化类型签名、re-export 来源、TypeScript 版本与关键 compilerOptions 指纹。
     - 路径全部规范化为工作区相对 POSIX 路径，确保同一项目复制到不同临时根目录下生成**逐字节一致**的快照。
   - Type Diagnostics：
     - 直接读取 TypeScript Compiler API 结构化诊断（绝不正则解析 tsc 文本），转为中立 DTO（code、category、message、相对路径、1-based 行列）。
   - 纯领域重构规划算法（src/modules/analysis/domain/）：
     - 基于依赖图、循环组和 ResidualUnknown 生成自底向上的微重构建议列表（RefactorPlan）。
     - 硬规则：带 `blocking` unknown 的文件必须标记为 blocked，绝不可列入“可自动安全重构”；处于循环依赖中的文件必须先标为“需先解环”。

3. Workflow 与 CLI 接入
   - 新增 src/workflows/plan-refactor/，编排分析与规划并输出稳定结果。
   - CLI 新增 `plan <workspace> [--json]`，复用同一 Application API。

4. 测试
   - SymbolId 稳定性测试：移动行号（插入空行/注释）后 SymbolId 保持不变；重载和同名声明不碰撞。
   - findReferences 测试：区分同名局部变量/字符串注释，只命中真实语义引用。
   - Public API Snapshot 跨目录稳定性测试：把 fixture 复制到两个不同临时路径，快照 JSON 完全相等。
   - Type Diagnostics 测试：正常项目 0 错误；注入类型错误后精确捕获 TS error code 与相对行列。
   - Plan 领域纯单测：验证 blocking unknown 与循环依赖文件不会被排入安全步骤。
   - CLI `plan --json` E2E 测试。

5. 验收与提交
   - 运行 npm run check 全通过，更新 ARCHITECTURE.md 与 PROGRESS.md。
   - 提交：feat: add symbol indexing, public api snapshot, diagnostics and refactor planning。
```

### M2 人工验收清单
- [ ] `SymbolId` 的“提取”和“反查”统一在 `platform/ts-project/` 内实现，未在多处重复。
- [ ] Public API 快照跨不同临时根目录的稳定性测试真实存在并通过。
- [ ] `modules/analysis/` 下各子能力拆分为清晰小文件，无单文件超过 350 行或高复杂度豁免滥用。

---

## M3：受控子进程与 Git Worktree 事务状态机（含 Worktree 依赖策略 ADR）

> **目标：** 在写任何一行修改用户代码的 AST 引擎之前，先把绝对可信的隔离写事务和子进程边界立起来，并正面解决 Worktree 依赖解析问题。  
> **明确不做：** 不做 AST 修改、不做验证门禁、不做 MCP 接入。

### Agent 执行提示词（M3）

```text
请先阅读 AGENTS.md、ARCHITECTURE.md、PROGRESS.md 和现有 platform/ 代码。
你正在执行【M3：受控子进程与 Git Worktree 事务状态机】。
先输出 Step 1（包含 Worktree 依赖解析策略 ADR 草案、状态机转移表、接口签名与文件职责表），等我确认后再编码。

### 本里程碑任务

1. 受控子进程底座（src/platform/process/）
   - 使用 spawn(command, args, { shell: false })；严禁拼接 shell 字符串。
   - 支持 cwd、timeoutMs、AbortSignal、stdout/stderr 独立字节上限（超限截断并标记 outputTruncated）。
   - 默认不继承全量 process.env，采用显式最小环境变量白名单 + 可选覆盖；日志与错误绝不泄漏敏感变量。
   - 超时或取消时终止整个进程树（兼容 Linux/macOS 进程组与 Windows taskkill/等效方案，注明实测平台）。

2. 纯 Git 命令底座（src/platform/git-cli/）
   - 仅通过 platform/process 参数数组调用 git，不含业务状态机。
   - 封装：仓库根识别、status（含 `--untracked-files=all`）、当前分支与 HEAD SHA、detached HEAD 检测、worktree add/remove/list、仅暂存指定文件路径（严禁无脑 `git add -A`）、commit、fast-forward-only 合并、安全删临时分支。

3. Sandbox 事务模块（src/modules/sandbox/）
   - domain/transactionStateMachine.ts（纯领域状态机，零 I/O）：
     - 使用严格判别联合（Discriminated Union）定义事务状态：
       `created` -> `prepared` -> `executing` -> `verified` -> `committing` -> `committed` / `committed_with_cleanup_pending` / `merge_conflict` / `rolling_back` -> `rolled_back` / `failed`。
     - 显式定义合法转移矩阵，非法转移直接抛出结构化 InvalidTransitionError；绝不用多个布尔值拼状态。
   - 仓库写锁与并发控制：
     - 同一仓库在本进程内强制写事务串行互斥（锁在异常/取消路径必释放）；
     - 跨进程并发依靠提交前校验 `当前主分支 HEAD === begin 时记录的 baseSha` + fast-forward-only 兜底，发现漂移返回 `merge_conflict`，绝不自动 rebase/覆盖。
   - 事务生命周期保证：
     - begin 前强制主工作区干净（含未跟踪文件），脏仓库返回 DirtyWorkspaceError，严禁自动 stash/reset/clean。
     - 临时目录严格限定在受管临时根路径下，删除前二次校验路径归属；唯一事务 ID 与安全分支名。
     - 合并成功但清理 Worktree/分支失败，必须返回 `committed_with_cleanup_pending` + 手动恢复信息，绝不能误报为 `rolled_back`。
     - rollback 幂等；提供只读盘点接口列出陈旧 worktree/分支（未经授权不自动删除）。
   - **正面解决 Worktree 依赖解析问题（写进 docs/adr/ADR-0001-worktree-dependencies.md）**：
     - 明确定义 `WorktreeDependencyStrategy`：
       - `none`：适用于零外部依赖/自包含项目；
       - `node-path-readonly`：在受控子进程环境变量中以只读解析指向主仓库 `node_modules`（配合 TS `typeRoots`/解析配置验证，不修改主仓库任何文件，不向 Worktree 创建可能被误写入的危险 symlink）；
       - `explicit-install`：仅在用户显式授予 `ExecutionAuthorization` 时才允许在 Worktree 内执行离线/受控依赖安装；默认关闭。
     - 在文档中诚实说明 Git Worktree 仅隔离工作目录与分支，**不是操作系统级安全沙箱**。

4. 测试（全部在临时真实 Git 仓库中运行，绝不碰当前开发仓库）
   - 状态机纯单测：覆盖所有合法与非法状态转移。
   - ProcessRunner 测试：非零退出、超时杀进程、AbortSignal、大输出截断、shell 元字符参数安全、最小 env 隔离。
   - Git 事务集成测试：
     1) 非 Git 目录与脏工作区（含 untracked）拦截；
     2) 创建 Worktree 后修改文件不影响主工作区，rollback 幂等且主仓库零变化；
     3) 正常提交并 fast-forward 合并；
     4) 事务期间外部推进主分支 HEAD，提交必须返回 `merge_conflict`；
     5) 模拟合并成功后清理失败，断言返回 `committed_with_cleanup_pending`；
     6) 同一仓库并发两次 begin，断言互斥生效且锁在异常时释放。

5. 验收与提交
   - 运行 npm run check 全通过，更新 ARCHITECTURE.md、docs/adr/ADR-0001-worktree-dependencies.md 与 PROGRESS.md。
   - 提交：feat: add controlled process runner and git worktree transaction sandbox。
```

### M3 人工验收清单
- [ ] `docs/adr/ADR-0001-worktree-dependencies.md` 真实解决了 Worktree 跑 `tsc`/测试时的依赖解析问题，不是含糊带过。
- [ ] 事务状态机在 `modules/sandbox/domain/` 中有独立纯单测，所有非法转移均有测试拦截。
- [ ] 代码中搜索 `shell: true` 和 `git add -A` 均为 0 命中。

---

## M4：多证据验证引擎（`modules/verification`）与 CLI `verify`

> **目标：** 建立诚实、可扩展、职责分离的验证流水线；明确区分每道门禁的证据效力，绝不把 `skipped` 或未经授权伪装成 `passed`。  
> **明确不做：** 本阶段不做 Golden Master Worker（归入 v2），不做 AST 修改。

### Agent 执行提示词（M4）

```text
请先阅读 AGENTS.md、ARCHITECTURE.md、PROGRESS.md 以及 analysis/public.ts、sandbox/public.ts、platform/process/。
你正在执行【M4：多证据验证引擎与 CLI verify】。
先完成 Step 1 契约评审（门禁状态模型、VerificationPolicy、ExecutionAuthorization、端口归属），等我确认后再实施。

### 本里程碑任务

1. 验证领域模型（src/modules/verification/domain/）
   - 门禁状态严格区分：`passed` | `failed` | `skipped` | `needs_approval` | `inconclusive`。
   - 汇总决策严格区分：`safe_to_commit` | `blocked` | `requires_human_approval` | `inconclusive`。
   - 显式 `VerificationPolicy` 与 `ExecutionAuthorization`（执行任何目标项目脚本必须显式授权，默认未授权）。
   - 纯聚合规则（零 I/O）：
     - 任一 gate `failed` -> `blocked`；
     - 任一必需 gate `needs_approval` -> `requires_human_approval`；
     - 任一必需 gate `skipped` 或 `inconclusive` -> 绝不得输出 `safe_to_commit`；
     - 所有必需 gate 均实际运行且 `passed` -> `safe_to_commit`。

2. 三道独立核心门禁（每道门禁独立文件、窄输入输出、互不直接调用）
   - Gate 1：TypeCheckGate
     - 复用 analysis 的结构化类型诊断能力（通过窄端口注入）；
     - 对比 baseline 与 candidate 诊断 diff：区分“原有错误”与“新增错误”；
     - 若 baseline 本身有错误，必须在报告中明确披露基线错误数，新增错误 > 0 时必须 `failed`。
   - Gate 2：PublicApiGate
     - 对比 baseline 与 candidate 的 PublicApiSnapshot；
     - 分类 `added` / `removed` / `changed`；默认 `removed`/`changed` 阻断，`added` 明确报告（按策略决定是否阻断）；
     - 若两端 TypeScript 版本或关键 compilerOptions 指纹不一致，返回 `inconclusive`，绝不做虚假等价判定。
   - Gate 3：ProjectTestGate
     - 读取目标 package.json 的 test script；
     - 无测试脚本 -> 返回 `skipped`（带原因，不伪造 passed）；
     - 未获 `ExecutionAuthorization` -> 返回 `needs_approval`（不执行脚本）；
     - 已授权 -> 通过 `platform/process` 在目标工作区受控执行（超时、输出截断、最小 env、不污染 stdout），记录命令、退出码、耗时、环境指纹与截断摘要。

3. 验证流水线编排（VerificationPipeline）
   - 按策略顺序执行已启用门禁，支持失败短路配置，将任何门禁未预期异常捕获为结构化 `inconclusive`/`failed` 报告（保留诊断原因）。

4. CLI 接入
   - 接入 `workflows/verify-workspace/` 与 CLI `verify <workspace> [--allow-exec] [--json]`。
   - 默认不加 `--allow-exec` 时，ProjectTestGate 返回 `needs_approval`，向用户清晰说明原因。

5. 测试
   - 纯领域聚合单测：覆盖 passed/failed/skipped/needs_approval/inconclusive 全组合矩阵。
   - TypeCheckGate 测试：baseline 已有错误 + candidate 新增错误 / 未新增错误。
   - PublicApiGate 测试：签名变更、删除导出、新增导出、编译器指纹不一致。
   - ProjectTestGate 测试：无脚本、未授权、已授权通过、已授权失败、超时、目标代码大量打印不污染主进程 stdout。
   - CLI `verify --json` 集成测试。

6. 验收与提交
   - 运行 npm run check 全通过，更新 ARCHITECTURE.md 与 PROGRESS.md。
   - 提交：feat: add honest multi-evidence verification gates and CLI verify。
```

### M4 人工验收清单
- [ ] `ProjectTestGate` 在未传授权时**绝对不会**运行目标仓库的任何测试命令。
- [ ] 缺失测试脚本或指纹不一致时，汇总决策绝对不是 `safe_to_commit`。
- [ ] 三道 Gate 文件各自短小精悍、互不耦合，聚合逻辑在纯 `domain/` 内独立测试。

---

## M5：保守式 AST 原子变换引擎——`moveSymbol`（`modules/refactoring`）

> **目标：** 专门用一个独立里程碑把最复杂、最容易长成巨石的 `moveSymbol` 拆得清清楚楚、测试打满、fail-closed 做到位。  
> **明确不做：** 本阶段先不做 `renameSymbol`（放 M7），不在主工作区直接写文件（只在临时副本测试），不调 Git/Evidence/MCP。

### Agent 执行提示词（M5）

```text
请先阅读 AGENTS.md、ARCHITECTURE.md、PROGRESS.md 以及 platform/ts-project/ 和 analysis/public.ts。
你正在执行【M5：保守式 AST 原子变换引擎——moveSymbol】。
先输出 Step 1（v1 AST 支持/拒绝矩阵、内部组件职责切分、TransformPlan/Receipt 类型签名），等我确认后再编码。

### 本里程碑任务

1. 明确 v1 支持/拒绝矩阵（写入 docs/supported-transformations.md 并固化为领域规则）
   - v1 `moveSymbol` 仅支持：顶层函数声明、顶层接口、顶层类型别名、顶层单个变量声明（`export const foo = ...`，排除多变量声明 `const a = 1, b = 2`）。
   - 以下情况必须 **fail-closed 拒绝**并返回带精确 error code 与符号/位置证据的结构化错误（禁止“尽力改写”）：
     - 私有依赖：被移动符号依赖原文件未导出的私有符号/helper -> 返回 `PRIVATE_DEPENDENCY_BLOCKED` 并列出依赖链（**严禁自动给私有符号加 export**）；
     - 模块级可变状态读写（如读写顶层 `let` 或修改模块级可变集合）；
     - 复杂语法：类、装饰器、namespace、声明合并、函数重载（若 v1 未完整验证则显式拒绝）、default export；
     - 位置/运行时敏感语义：`import.meta`、`__dirname`、`__filename`、动态 `import()`、`require()`、`eval`、`new Function`、顶层 `await`、顶层副作用语句；
     - 目标路径冲突：越出工作区、目标文件已存在同名符号、大小写路径冲突、会新引入静态循环依赖。

2. 严格的内部职责切分（严禁写成一个巨大的 moveSymbol.ts！）
   将 `src/modules/refactoring/` 内部清晰拆分为 4 个高内聚协作单元（每个文件严守复杂度 <= 15、有效行数 <= 350）：
   1) `supportChecker`（只读检查）：通过 `platform/ts-project` 按 `SymbolId` 定位声明，校验 source fingerprint 与支持/拒绝矩阵、私有依赖、位置敏感语义。
   2) `movePlanner`（纯规划，零落盘）：计算目标路径、导入路径（遵循目标项目真实 tsconfig moduleResolution 与扩展名策略，不硬编码 `.js`）、re-export 策略（默认 `preserveReExport: true`）、所有引用点更新方案，输出不可变 `TransformPlan`（含 planFingerprint）。
   3) `importRewriter`（AST 导入/导出重写）：基于 TypeScript AST 语义处理 `import type`、值导入、别名导入、命名空间导入、re-export，绝不用正则猜测替换；保留注释、JSDoc 与无关文件格式。
   4) `planApplier`（执行与回执）：只执行已通过校验的 `TransformPlan`；通过 `platform/fs` 安全写入受影响文件；写入后**重新解析受影响文件 AST** 校验语法完整性；输出 `TransformReceipt`（不含完整源码）。

3. 公开契约（src/modules/refactoring/public.ts）
   - 只导出 `planMoveSymbol`、`applyTransformPlan`（或组合用例）与稳定 DTO/错误码。
   - 不暴露 `ts-morph` 任何节点或 `Project`；不在本模块调用 Git、验证门禁或 Evidence 存储。

4. 测试（每条支持与拒绝规则都必须有专属用例）
   - 正向测试（在临时复制的 fixture 上运行）：
     - 移动纯函数（`preserveReExport: true`）：原入口 API 保持不变，类型检查通过，fixture 原有测试通过；
     - 移动纯函数（`preserveReExport: false`）：所有跨文件语义引用（含别名、相对路径、扩展名）全部正确更新；
     - 移动 interface / type alias：正确保留 `import type` 语义；
     - 未受影响文件字节级零变动。
   - 负向测试（逐项断言精确错误码与原因）：
     - 私有依赖拒绝并输出依赖链；
     - 多变量声明、模块级可变状态、装饰器、`import.meta`、动态 import、同名冲突、越界路径、过期的 `sourceFingerprint`/`planFingerprint` 全部拒绝；
     - 模拟写入异常，验证错误准确上报且不伪报成功。

5. 验收与提交
   - 运行 npm run check 全通过，确认 refactoring 下所有文件无超长、无复杂度豁免滥用。
   - 更新 ARCHITECTURE.md、docs/supported-transformations.md 与 PROGRESS.md。
   - 提交：feat: add conservative AST moveSymbol planner and applier。
```

### M5 人工验收清单
- [ ] `src/modules/refactoring/` 确实清晰分开了“检查 / 规划 / 导入重写 / 执行”，没有任何一个巨型 `moveSymbol.ts`。
- [ ] `git diff --stat` 检查所有新增生产文件均遵守行数和复杂度红线。
- [ ] 私有依赖测试确认工具选择拒绝而非偷偷 `export` 私有函数。

---

## M6：安全重构事务闭环与轻量证据系统（`workflows/execute-safe-step`）

> **目标：** 把 M1–M5 装配成核心闭环 `executeSafeRefactorStep`，确保事务、回滚、审批指纹、资源释放顺序和证据记录全部无懈可击。  
> **明确不做：** 本阶段先不做文件持久化 Evidence 迁移（v1 用带容量上限的内存 Store 即可，保持接口窄小可替换），不做 MCP Server。

### Agent 执行提示词（M6）

```text
请先阅读 AGENTS.md、ARCHITECTURE.md、PROGRESS.md 以及各模块 public.ts。
你正在执行【M6：安全重构事务闭环与轻量证据系统】。
先完成 Step 1 契约评审（状态流转图、协作者拆分、EvidenceStorePort、Approval 模型），等我确认后再编码。

### 本里程碑任务

1. 轻量 Evidence 子域（src/workflows/evidence/）
   - 定义窄接口 `EvidenceStorePort`（save / getById / listSummary，支持简单分页上限）。
   - 实现有界内存版 `InMemoryEvidenceStore`（可配置 maxEntries 与淘汰策略，显式标明 schemaVersion）。
   - 脱敏规则：Evidence 仅保存结构化摘要、相对路径、planFingerprint、baseSha、TransformReceipt、GateReport、事务终态与清理诊断；**严禁保存完整源码、环境变量、密钥或本机绝对路径**。

2. 安全重构工作流（src/workflows/execute-safe-step/）
   - **严禁写成一个 300 行的上帝函数！** 将 `executeSafeRefactorStep` 设计为极薄的流程协调器，把具体步骤委托给内聚协作者：
     1) `preflightCheck`：校验工作区健康、目标 revision、关联的 `blocking` unknown 与审批有效性；
     2) `approvalVerifier`：`blocking` unknown 默认阻断；若人工传入审批记录，必须同时校验 `unknownId + sourceFingerprint + 操作范围`，源码变化即失效；绝不提供万能 `force: true` 绕过；
     3) `baselineCapture`：在主工作区只读采集 baseline 类型诊断与 Public API 快照；
     4) `candidateRunner`：在 Sandbox 创建的独立 Worktree 中**新建独立 TS Project** 执行变换与验证（严禁复用主工作区 Project）；
     5) `transactionFinalizer`：依据 GateReport 决策执行 commit 或 rollback，并在**删除 Worktree 之前**优先释放所有 candidate AST 资源。
   - 错误与资源硬保证：
     - 释放顺序固定：`dispose(candidateProject)` -> `commit/rollback(sandbox)` -> `saveEvidence`；
     - `finally` 中的清理/回滚异常**绝不能覆盖**原始业务异常，必须合并记录为附带清理诊断；
     - 事务已合并但 Worktree 清理失败 -> 必须返回 `committed_with_cleanup_warning`，绝不报告 `rolled_back`；
     - 每次执行都持久化 Evidence 并返回 `evidenceId`。

3. Composition 与 CLI 接入
   - 在 `src/composition/createApplication.ts` 装配 `executeSafeRefactorStep` 与 `getEvidence`。
   - CLI 增加受控调试/执行子命令（例如 `refactor move` 含 `--dry-run` 预览计划与显式 `--allow-exec` 授权开关），便于真实端到端验证。

4. 测试（行为型 Fake + 真实临时 Git 仓库 E2E 双重覆盖）
   - 工作流单测（使用行为型 Fake Ports，不 mock 内部私有函数）：
     - 正常全绿闭环；
     - `blocking` unknown 拦截 -> 提供有效指纹审批放行 -> 源码变动后旧审批失效；
     - 门禁失败（`failed` / `inconclusive` / `needs_approval`）绝不提交，触发回滚；
     - **顺序断言测试**：断言 candidate AST Project 的 `dispose()` 严格早于 sandbox Worktree 清理调用；
     - 原始异常 + rollback 异常并存时，原始异常完整保留；
     - commit 成功 + cleanup 失败 -> 返回 `committed_with_cleanup_warning`。
   - 真实端到端集成测试（在临时 Git 仓库中复制 fixture 并初始化 git）：
     - 成功移动 `godService.ts` 中的纯函数并合并到主分支，验证 git log 新增 1 个 commit 且测试通过；
     - 人为构造破坏公共 API 或引入类型错误的场景，断言自动阻断合并、回滚干净、主分支 HEAD 与原文件字节级零变化。

5. 验收与提交
   - 运行 npm run check 全通过，更新 ARCHITECTURE.md 与 PROGRESS.md。
   - 提交：feat: wire end-to-end safe refactor workflow with evidence and rollback。
```

### M6 人工验收清单
- [ ] `executeSafeRefactorStep` 主入口本身不超过 60~70 行，逻辑清晰可读，不是胶水巨石。
- [ ] 存在专门的测试用调用顺序断言验证了“先 dispose AST，再清理 Worktree”。
- [ ] 在临时 Git 仓库跑通了“成功提交”与“门禁红灯自动回滚”两条真实 E2E 路径。

---

## M7：语义重命名（`renameSymbol`）与重构闭环补全

> **目标：** 单独一个轻量里程碑实现高质量的 TypeScript 语义重命名，并与既有 `executeSafeRefactorStep` 事务闭环无缝复用。

### Agent 执行提示词（M7）

```text
请先阅读 AGENTS.md、ARCHITECTURE.md、PROGRESS.md 以及 refactoring/ 与 workflows/execute-safe-step/。
你正在执行【M7：语义重命名（renameSymbol）与重构闭环补全】。
先输出 Step 1 契约评审（支持/拒绝矩阵补充、RenamePlan 签名、复用关系），等我确认后再编码。

### 本里程碑任务

1. 扩展 Refactoring 模块支持 `renameSymbol`
   - 严格使用 TypeScript 语义符号重命名能力，严禁全局文本替换。
   - 支持/拒绝边界（写入 docs/supported-transformations.md）：
     - 校验新标识符为合法 TypeScript 标识符且不与目标作用域已有符号冲突；
     - 正确处理导入/导出别名、属性简写（`{ foo }` -> `{ foo: newName }` 或语义安全处理）、跨文件引用；
     - 绝不误改普通字符串字面量、注释内容或同名局部变量；
     - 若目标符号是入口文件公开导出，按策略（默认阻止未授权破坏 Public API，需显式配置或经过 PublicApiGate 把关）；
     - 若文件存在关联的反射/动态访问 `blocking` unknown，fail-closed 拒绝。
   - 与 `moveSymbol` 一致遵循“检查 -> 生成不可变 TransformPlan -> 校验并应用 -> AST 重解析 -> 输出 TransformReceipt”，不复制通用执行代码。

2. 接入安全重构工作流与 CLI
   - 让 `executeSafeRefactorStep` 通过判别联合请求（`kind: "move" | "rename"`）统一复用同一套 Preflight / Sandbox / Verification / Evidence 事务管线，**严禁为 rename 复制一套独立工作流**。
   - CLI 增加 `refactor rename`（支持 `--dry-run`）。

3. 测试
   - 正向测试：跨文件语义重命名、保留别名/属性简写、不误改注释与字符串。
   - 负向测试：非法新名称、作用域命名冲突、公开导出重命名被 PublicApiGate 拦截回滚、关联动态访问 unknown 被阻断。
   - 真实临时 Git 仓库 E2E 测试（成功提交 + API 破坏回滚）。

4. 验收与提交
   - 运行 npm run check 全通过，更新 docs/supported-transformations.md 与 PROGRESS.md。
   - 提交：feat: add semantic renameSymbol transformation to safe refactor pipeline。
```

### M7 人工验收清单
- [ ] `executeSafeRefactorStep` 通过多态/判别联合复用事务闭环，没有为 `rename` 复制工作流代码。
- [ ] 字符串、注释和同名局部变量不会被重命名误伤。

---

## M8：薄 MCP Server 适配器、按 Revision 短缓存与协议 E2E（`adapters/mcp`）

> **目标：** 在稳定内核上套上一层极薄、并发安全、stdout 绝对纯净的 MCP stdio 服务。  
> **核心架构决定：** 不做容易泄漏状态的巨型长驻 `WorkspaceSession`，改用 **按 `(workspaceRoot, revisionFingerprint)` 索引的有界只读短缓存 + 仓库写锁**。

### Agent 执行提示词（M8）

```text
请先阅读 AGENTS.md、ARCHITECTURE.md、PROGRESS.md 以及 workflows/ 与 composition/。
你正在执行【M8：薄 MCP Server 适配器与协议 E2E 闭环】。
先输出 Step 1 契约评审（Tool 清单与 Schema、缓存与并发策略、文件切分），等我确认后再编码。

### 本里程碑任务

按需安装生产依赖：`@modelcontextprotocol/sdk`。

1. 按工具粒度拆分薄 MCP Adapter（src/adapters/mcp/）
   - 严禁把所有 Tool 定义和逻辑塞进一个 server.ts！拆分为：
     - `server.ts`：注册工具、连接 stdio transport、统一错误映射、优雅 shutdown 清理；
     - `readCache.ts`：显式实例化的有界 LRU 只读分析缓存（禁止模块级全局变量），key 严格绑定 `(normalizedWorkspaceRoot, revisionFingerprint)`；写事务提交成功后立即按 workspaceRoot 失效对应缓存，shutdown 时清空；
     - `tools/`：按功能拆成精简的 Tool handler（每个文件只负责 Zod 输入校验 -> 调用 Application API -> 格式化精简 JSON 响应，零业务逻辑）。
   - 工具清单：
     1) `open_workspace`（校验路径、返回 WorkspaceDescriptor、健康状态与当前 revision，不暴露可变内部句柄）
     2) `get_dependency_summary`
     3) `list_symbols`
     4) `find_references`
     5) `list_unknowns`
     6) `get_evidence`
     7) `generate_refactor_plan`
     8) `apply_safe_refactor_step`（同时支持 move / rename，显式暴露 `allowProjectTestExecution` 授权参数与 `approvedUnknowns` 审批结构）

2. 协议纯净与安全红线
   - MCP 模式下 `stdout` 100% 保留给 JSON-RPC 协议帧；一切诊断日志强制输出 `stderr`。
   - 所有返回数据不含整份源码文件、不含本机敏感绝对路径、不含原始堆栈和环境变量。
   - 每个 Tool 的 description 诚实标明：只读还是写操作、风险边界、是否可能执行目标项目脚本。
   - 同一工作区的并发写请求串行化或返回明确 `WORKSPACE_BUSY`；不同工作区可并发但有上限保护。
   - 正确处理客户端取消信号、工具执行异常与 SIGINT/SIGTERM 优雅退出。

3. 统一启动入口与边界隔离
   - CLI 与 MCP 共享同一 `createApplication()`，但 `adapters/cli` 与 `adapters/mcp` 零相互导入（由 lint:arch 验证）。
   - 提供清晰的 MCP 启动命令（如 `refact-mcp serve` 或独立 bin 入口），确保打包后可直接被客户端拉起。

4. 真实 MCP SDK 端到端测试（tests/e2e/mcp.e2e.test.ts）
   使用官方 MCP SDK Client + InMemory/Stdio Transport 在临时 Git 仓库中跑通真实协议闭环：
   1) `open_workspace` -> `get_dependency_summary` -> `list_symbols` -> `find_references` -> `list_unknowns` -> `generate_refactor_plan`；
   2) `apply_safe_refactor_step` 执行一次安全重构并验证通过提交；
   3) 提交后再次查询摘要，断言缓存已刷新反映最新状态；
   4) 构造破坏 API 的重构请求，断言自动阻断合并并回滚；
   5) `get_evidence` 读回审计记录；
   6) 目标项目测试打印大量 `console.log`，断言 MCP 协议 `stdout` 零污染；
   7) 同一工作区并发发起两次 `apply_safe_refactor_step`，断言无并发踩踏；
   8) 测试非法参数被 Zod 拒绝、server shutdown 清理所有资源。

5. 验收与提交
   - 运行 npm run check 全通过，更新 ARCHITECTURE.md 与 PROGRESS.md。
   - 提交：feat: add thin MCP server adapter with revision-keyed cache and protocol E2E tests。
```

### M8 人工验收清单
- [ ] `adapters/cli` 与 `adapters/mcp` 无互相导入（`lint:arch` 证明）。
- [ ] `adapters/mcp/` 下没有任何模块级可变全局状态，每个 Tool handler 短小纯粹。
- [ ] 真实 MCP Transport E2E 测试覆盖了“stdout 零污染”“提交后缓存刷新”“并发写保护”和“红灯回滚”。

---

## M9：客户端 Setup、Agent Skill、跨平台 CI、Dogfooding 与发布收口

> **目标：** 完成开源工具的最后一公里——安全的配置安装、诚实的 Agent Skill、跨平台 CI，并用 `refact-mcp` 分析并微重构自身仓库作为最终架构压力测试。

### Agent 执行提示词（M9）

```text
请先阅读 AGENTS.md、ARCHITECTURE.md、PROGRESS.md 以及 CLI/MCP 真实工具清单。
你正在执行【M9：客户端 Setup、Agent Skill、跨平台 CI、Dogfooding 与发布收口】。
先输出 Step 1 契约评审（Setup 端口与安全合并策略、文档清单、CI 矩阵、Dogfooding 计划），等我确认后再实施。

### 本里程碑任务

1. 安全客户端配置安装（src/platform/config/ + src/workflows/setup/ + CLI `setup`）
   - `workflows/setup/` 仅依赖窄接口 `ClientConfigStorePort`，不直接导入 `node:fs`。
   - 仅支持已核实格式与路径的客户端（如 `claude`、`cursor`）并支持 `--config-path <path>` 显式指定；不确定格式或遇到含注释的 JSONC 时**拒绝盲目 JSON.parse 覆写**并返回明确人工指引。
   - 实现 `setup --client <name> [--dry-run] [--config-path <path>]`：
     - `--dry-run` 严格零写入、零建目录、零建备份，只输出变更计划；
     - 写入前读取并校验原文件，完整保留用户其他 MCP Server 与无关字段；
     - 写入采用“先备份原文件 + 临时文件原子替换”，多目标操作准确逐项报告 `planned/written/skipped/failed`，绝不掩盖部分失败。

2. 诚实的 Agent Skill（.agents/skills/monolith-refactor/SKILL.md）
   - 工具名、参数名必须与 M8 实际实现 100% 一致。
   - 规定标准工作流：先 `open_workspace` & `get_dependency_summary` & `list_unknowns` -> 读 plan 选最小安全步 -> 确认无 blocking unknown 与私有依赖 -> 每次只执行 1 步原子重构 -> 任何 `skipped`/`needs_approval`/`inconclusive` 必须如实告知用户 -> 失败查 evidence，绝不绕过门禁手改主工作区。
   - 不夸大安全隔离能力，不宣称零行为变化数学证明，不宣称单一路径自动兼容所有未验证客户端。

3. 精简、高信噪比开源文档
   - README.md：定位与非目标、安装与快速开始、CLI/MCP 示例与工具表、模块架构图、AST 支持范围、验证状态解释、Worktree 依赖与执行风险说明、故障恢复。
   - docs/security-and-limitations.md：诚实说明子进程权限边界、执行授权机制、静态分析盲区。
   - docs/worktree-recovery.md：陈旧 Worktree/分支与 `committed_with_cleanup_warning` 手动恢复步骤。
   - LICENSE（MIT）、SECURITY.md、.gitignore，核查 package.json 的 `name/version/bin/files/engines/exports`，确保 npm pack 产物不含 tests/fixtures/本机路径/密钥。

4. 跨平台 GitHub Actions CI（.github/workflows/ci.yml）
   - 矩阵覆盖 `ubuntu-latest` 与 `windows-latest`，Node 22。
   - 步骤：`npm ci` -> `npm run lint:arch` -> `npm run lint` -> `npm run typecheck` -> `npm test` -> `npm run build` -> 构建产物 CLI & MCP 冒烟测试。

5. 自身仓库 Dogfooding 与最终架构总审
   - 使用构建后的 `refact-mcp` 分析**本仓库自身**：
     - 确认 0 循环依赖、0 架构违规、检查热点与 unknown 并如实记录；
     - 在本仓库的**临时副本**中真实演练 1 次受支持的低风险微重构（成功提交）+ 1 次人为破坏 API 的微重构（自动阻断并回滚）。
   - 执行最终架构自审，输出完整报告；不要自动 `git push` 或 `npm publish`。

6. 验收与提交
   - 运行 `npm ci && npm run check` 全绿，更新 PROGRESS.md。
   - 提交：docs: add safe setup, agent skill, CI and release readiness。
```

### M9 人工验收清单
- [ ] `setup --dry-run` 有单测断言零文件写入、零备份生成。
- [ ] `npm pack --dry-run` 输出清单干净，无 `tests/`、`fixtures/`、`.env` 或临时产物。
- [ ] 对自身仓库的 Dogfooding 报告有真实命令输出，且包含 1 次成功路径 + 1 次阻断回滚路径。
- [ ] 全仓审查：没有任何上帝类、万能 Context、无意义 `utils.ts`、跨模块 deep import 或无解释的规则关闭。

---

## 附录 A：每阶段强制汇报模板

Agent 在每个里程碑 Step 2 完成后，必须在回复和 `PROGRESS.md` 中如实填写：

```text
## Milestone <N> Report

### 1. Delivered Slice
- 本阶段打通的端到端/业务能力：
- 新增/修改文件及各自唯一职责（附 `git diff --stat` 摘要）：

### 2. Architecture & Cohesion Check
- 新增/变更的 `public.ts` 契约：
- 新增的跨模块依赖箭头：
- 是否有任何文件触发复杂度/行数豁免？（若有，逐条说明理由）
- 资源/状态所有权与释放路径：

### 3. Verification (Real Execution Evidence)
| Command | Status | Real Output Summary |
|---|---|---|
| npm run lint:arch | PASS / FAIL / NOT RUN | ... |
| npm run lint | PASS / FAIL / NOT RUN | ... |
| npm run typecheck | PASS / FAIL / NOT RUN | ... |
| npm test | PASS / FAIL / NOT RUN | passed / failed counts |
| npm run build | PASS / FAIL / NOT RUN | ... |

### 4. Known Limitations & Risks
- 本阶段明确未覆盖场景或平台限制：

### 5. Git
- Branch / Commit Hash / Working Tree Status:

### 6. Next Milestone Entry Point
- 下一步前置条件：
```

---

## 附录 B：v2 演进路线（明确移出 v1，避免前期过载）

当 v1（M0–M9）全部稳定并在真实开源项目验证后，再按同样两步门禁法增量迭代以下独立能力，**切忌在 v1 提前塞入**：

- **v2-A（Golden Master 独立 Worker 门禁）**：在 `modules/verification/` 新增独立 Gate，通过受控子进程 Worker + 临时文件结果通道录制/回放纯函数基线，严格限定 JSON-safe 序列化边界并披露非确定性限制。
- **v2-B（持久化 File Evidence Store）**：为既有 `EvidenceStorePort` 增加原子写文件实现（schemaVersion、损坏文件隔离、防路径穿越），无需改动任何工作流或业务模块。
- **v2-C（超大型仓库 Cursor 分页）**：在 `analysis` 与 MCP `list_symbols` 上增加绑定 `revisionFingerprint` 的稳定 cursor 分页。
