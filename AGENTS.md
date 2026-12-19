# AGENTS.md — `fasc` 永久工程宪章

> 本文件是 `fasc` 仓库的最高优先级工程规则。任何编程 Agent（Claude Code / Codex / Cursor / Antigravity）在每次会话开始时必须先阅读本文件、`ARCHITECTURE.md` 和 `PROGRESS.md`。
>
> **核心铁律：** 凡是能靠编译器、Linter、架构检查和测试卡死的规则，必须用工具强制执行；不靠口头承诺保证代码质量。

---

## 1. 产品定位与诚实边界

- **目标：** 面向工程项目的只读架构分析与保守式、可回滚微重构控制平面，提供 CLI 和 MCP 两种薄入口。当前 v2.2 已按 [ADR-0002](./docs/adr/ADR-0002-multilanguage-architecture.md) 与 [ADR-0003](./docs/adr/ADR-0003-external-tooling-orchestration.md) 完整交付多语言高内聚控制平面与外部工具编排闭环（TypeScript + Python + Go 三语言、多项目混合仓聚合、Git 演化证据与 `assess_architecture`、持久化只读分析快照缓存、Tier 0 通用 SARIF 2.1 消费融合、统一 L2 `external_checks` 净新增门禁与 Opt-in 只读死代码体检）。
- **分级执行与诚实边界（禁止私自扩 scope）：**
  - **L1（Tier 0）零执行静态分析**与 **L2（Tier 1）受控子进程执行**严格分离；仅对声明支持的语言提供控制平面能力（不支持的语言/语法不确定即 fail-closed 拒绝或仅作只读栈盘点，严禁虚报支持）。
  - 不声称子进程/Git Worktree 是操作系统级安全沙箱。
  - 不声称有限测试/API 对比能数学证明“100% 零行为变化”。
  - 不做 Golden Master 独立 Worker、不做跨大版本 Evidence 文件格式自动迁移、不做带指纹的 Cursor 分页（暂不纳入当前 v2 范围）。
  - 未经显式授权，绝不运行目标仓库的测试套件、依赖安装、lifecycle scripts 或任何会加载执行目标仓库 `.js`/`.cjs`/`.mjs`/`.ts` 配置文件的外部工具（如 `.dependency-cruiser.{cjs,js,mjs}`、`knip.{ts,js,mjs,cjs}`），绝不自动 `git push` 或破坏性清理用户仓库。
  - 多语言与外部工具编排的所有端口、DTO 单一真相源、依赖门禁扩展与目录收敛细则以 [ADR-0002](./docs/adr/ADR-0002-multilanguage-architecture.md) 和 [ADR-0003](./docs/adr/ADR-0003-external-tooling-orchestration.md) 为冻结契约，保持下方第 2 节当前真实目录拓扑与门禁完全同步。

---

## 2. 模块拓扑与唯一职责边界

```text
src/
├── shared/                 # 极小值对象（WorkspacePath, SymbolId, LanguageId, ProjectUnitId, Result），零外部依赖
├── platform/               # 纯技术底座（无业务规则，可被多模块 adapter 复用）
│   ├── fs/                 # 路径边界校验、防穿越/防符号链接逃逸、双路径坐标系、原子写入
│   ├── process/            # 受控 spawn（shell:false、超时杀进程树、输出截断、env白名单、CLI 探活原语）
│   ├── git-cli/            # 纯 git 命令封装（不含事务状态机与业务策略）
│   ├── config/             # 客户端配置文件读写与备份
│   ├── storage/            # OS 状态根目录、无共享索引原子持久化、持久化分析快照缓存与跨进程文件写锁
│   └── treesitter/         # 纯 JS/WASM Tree-sitter 运行时（无模块级全局可变状态、幂等 dispose）与通用 AST 遍历原语
├── languages/              # 多语言契约真相源、显式注册表与语言包（仅经 public.ts 访问）
│   ├── contracts/          # 唯一跨语言只读 DTO、12 项能力矩阵、原始事实、外部工具/变换契约与 5+1 异步窄端口（仅依赖 shared/）
│   ├── registry/           # 零全局状态语言注册表工厂与能力查询校验（仅依赖 shared/ 与 contracts/public.ts）
│   ├── typescript/         # TypeScript 完整语言包（runtime/ + detector/ + analysis/ + patchSupport/ + verification/ + transforms/）
│   ├── python/             # Python 完整语言包（runtime/ + detector/ + analysis/ + patchSupport/ + verification/）
│   └── go/                 # Go 双粒度语言包（runtime/ + detector/ + analysis/ + patchSupport/ + verification/）
├── integrations/           # 跨语言只读外部工具集成子包（仅经 <pkg>/public.ts 由 composition/ 装配）
│   └── opengrep/           # Opengrep / Semgrep 本地安全规则只读检查器（零联网、零目标仓缓存污染）
├── modules/                # 7 个高内聚业务模块（仅允许通过 public.ts 跨模块访问；全语言无关）
│   ├── workspace/          # 工作区身份、多语言项目发现聚合、全仓语言/技术栈指纹盘点、健康检查、revision 指纹
│   ├── contracts/          # Tier 0 确定性跨语言契约解析（OpenAPI / Protobuf / SQL DDL）与影响链接扫描（零跨模块耦合）
│   ├── sarif/              # Tier 0 通用 SARIF 2.1.0 报告消费与工作区路径脱敏（零跨模块耦合）
│   ├── analysis/           # 语言无关异步分析引擎（Tarjan SCC、指标/热点、规划/工单、外部发现与死代码融合、切片聚类建议）
│   ├── patching/           # 语言无关受控多文件补丁引擎（refactor / lock_behavior 双模式与异步语法校验）
│   ├── sandbox/            # Git Worktree 事务状态机、仓库写锁、提交/回滚/盘点
│   └── verification/       # 能力感知验证策略、Typecheck / Public API / Fitness / External Checks / Project Test 门禁与报告
├── workflows/              # 跨模块用例编排 + 轻量 Evidence 记录（消费者，拥有窄端口）
│   └── patch-fingerprint/  # 只读补丁指纹用例（经窄端口复用 platform 边界读取与 SHA-256 归一化，零写入）
├── adapters/
│   ├── contracts/          # CLI 与 MCP 共享的唯一入口契约真相源（patch 操作联合、结构化 JSON Pointer 错误、派生 Schema/示例/帮助；仅经 public.ts 访问）
│   ├── cli/                # 薄 CLI 入口（只做参数校验、调 workflows、格式化、退出码）
│   └── mcp/                # 薄 MCP 入口（只做 Zod 校验、调 workflows、协议输出、stderr 日志）
└── composition/            # 唯一组合根（装配所有具体实现，不含业务逻辑）
```

### 模块内部约定（拒绝空壳四层）
- 仅在模块**确实存在纯算法/状态机**时创建 `domain/`；不要为追求目录对称制造空目录或 10 行透传文件。
- 跨模块唯一入口固定命名为 **`public.ts`**，**严格禁止 `export *`**，且**严禁在 `public.ts` 中导出 `ts-morph`、`node:fs`、Git CLI 或 MCP SDK 类型**。

---

## 3. 硬性架构与内聚约束（全部由工具强制）

### 3.1 耦合门禁（`npm run lint:arch` — `dependency-cruiser`）
1. **全局零循环依赖**（含通过 `public.ts` 形成的隐式环）。
2. **`shared/`** 零依赖（不得依赖 `platform/`、`modules/`、`workflows/`、`adapters/`、`composition/` 及 Node I/O）。
3. **`modules/*/domain/`** 纯净：仅允许导入 `src/shared/`、同模块 `domain/`，以及对 `src/languages/contracts/public.ts` 做 `type-only` 导入；禁止导入 `node:fs`、`node:child_process`、`ts-morph`、`zod`、`commander`、`@modelcontextprotocol/sdk`、`platform/`、`adapters/`、`composition/` 及任何运行期契约值。
4. **跨模块、语言包与集成子包封装**：任何外部访问 `modules/<x>`、`languages/<x>` 或 `integrations/<x>` 只能导入对应 `public.ts`；禁止 deep import。
5. **层间隔离**：
   - `platform/` 不得依赖 `modules/`、`workflows/`、`adapters/`、`composition/`、`integrations/` 或具体语言包。
   - `languages/contracts/` 仅允许依赖 `shared/` 与自身；`languages/registry/` 仅允许依赖 `shared/`、`languages/contracts/public.ts` 与自身；具体语言包严禁导入 `modules/`/`workflows/`/`adapters/`/`composition/`/`integrations/` 及其他具体语言包；单语言包内部强制 `runtime/` 垫底、任意非 `runtime/` 子域互不网状互导；仅 `composition/` 允许导入具体语言包。
   - **`integrations/` 强隔离守卫**（`integrations-isolation`、`integrations-root-isolation`、`no-core-import-integrations`、`no-integrations-deep-import`）：`src/integrations/<pkg>/` 仅允许依赖自身、`shared/`、`platform/` 与 `languages/contracts/public.ts`；禁止跨集成子包互导或导入业务层；除 `composition/` 外全仓严禁导入 `src/integrations/`，且外部仅允许导入 `src/integrations/<pkg>/public.ts`。
   - **`adapters/contracts/` 共享入口契约守卫**（`adapters-contracts-isolation`、`adapters-contracts-type-only`、`no-core-import-adapters-contracts`、`no-adapters-contracts-deep-import`）：`src/adapters/contracts/` 仅允许依赖自身、`src/shared/`，以及对 `src/languages/contracts/public.ts` 与 `src/modules/patching/public.ts` 的 **`type-only`** 导入；除 `src/adapters/` 外全仓禁止导入该目录，且外部仅允许导入 `src/adapters/contracts/public.ts`。该目录是 CLI 与 MCP 入口契约的唯一真相源，禁止任何入口再各自声明一份操作联合。
   - `modules/` 之间优先通过 `workflows/` 协调；如确需依赖 `workspace/public.ts`，必须在 `ARCHITECTURE.md` 登记为单向依赖。
   - `adapters/cli` 与 `adapters/mcp` 严禁互相导入，均只能调用 `workflows/` 公开用例或 `composition/` 注入的应用接口。
   - `composition/` 是唯一允许装配具体基础设施实现的位置；任何业务模块禁止导入 `composition/`。
   - **写模块防绕过**：除 `composition/`、对应写模块/变换子域及所属语言 `public.ts` 外，禁止对 `modules/patching/` 与 `languages/*/transforms/` 做非 `type-only` 运行期导入，确保落盘能力只能经组合根注入到受 Sandbox 保护的事务工作流中。
   - **编译器依赖封口**：`no-ts-morph-outside-ts-language` 禁止除 `src/languages/typescript/` 外的全仓任意文件导入 `ts-morph` 或 `typescript`。

### 3.2 内聚与代码复杂度门禁（`npm run lint` — ESLint `error` 级别）
> 防止出现“外壳六边形，Adapter 内部塞 1000 行巨石”的盲区：
- **禁止 `any`**（`@typescript-eslint/no-explicit-any: error`）、禁止 `@ts-ignore` / `@ts-nocheck`、禁止空 `catch`。
- **圈复杂度硬上限**：`complexity: ["error", 15]`（单个函数分支不得失控）。
- **单函数有效行数硬上限**：`max-lines-per-function: ["error", { max: 70, skipBlankLines: true, skipComments: true }]`。
- **单文件有效行数硬上限**：`max-lines: ["error", { max: 350, skipBlankLines: true, skipComments: true }]`。
- **豁免规则**：仅测试文件（`tests/**`、`*.test.ts`）和明确标注理由的纯声明映射表允许单文件局部放宽；**禁止为了凑行数而把高内聚逻辑拆成无意义的 `utils.ts`/`helpers.ts`/`manager.ts`**，拆分必须产出有独立语义的概念或测试边界。

### 3.3 严格 TypeScript 与运行时边界
- `Node.js >= 22`，ESM + `module/moduleResolution: NodeNext`。
- 必开：`strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、`noImplicitOverride`、`useUnknownInCatchVariables`、`verbatimModuleSyntax`。
- Zod 仅用于入口边界校验（CLI 参数、MCP Tool 输入、配置文件读取），**禁止侵入 Domain**。
- 内部路径运算用 `node:path` + 边界防穿越检查；跨模块与对外输出统一使用**工作区相对 POSIX 路径**（`/`），绝不泄漏本机绝对路径。
- 预期业务失败必须返回**判别联合结果（Discriminated Union）或带稳定 `code` 的领域错误**，严禁靠 `null`、空数组或静默降级伪装成功。

---

## 4. 状态、资源与并发红线

1. **禁止模块级可变全局状态**（不得用模块级 `let currentSession` / 全局单例容器管理工作区或事务）。
2. **资源释放确定性**：每个 `ts-morph Project`、Worktree、子进程必须有唯一所有者；`dispose()` 必须幂等；释放资源不得覆盖原始业务异常。
3. **写操作串行化**：同一工作区的写事务必须串行化；MCP 读缓存仅按 `(workspaceRoot, revisionFingerprint)` 做短生命周期只读缓存，写事务提交后立刻失效。
4. **通道纯净**：MCP 模式下 `stdout` 100% 保留给 JSON-RPC 协议；一切日志写 `stderr`；目标代码只能在独立子进程执行，严禁在主进程 `import()`。

---

## 5. 强制工作流：两步门禁法（所有里程碑通用）

每个里程碑严格分 **两步** 执行，**未经用户确认 Step 1 契约前，禁止批量写业务实现代码**：

### Step 1：契约与设计评审（只看现状 + 出接口方案）
1. 读取 `ARCHITECTURE.md`、`PROGRESS.md`、`git status`、`git log -5 --oneline` 与相关源码（文档与代码冲突时以代码为准）。
2. 输出精简方案（控制在 1 屏内）：
   - 本里程碑目标 & 明确**不做**的内容；
   - 新增/修改文件清单 + 每个文件的**一句话唯一职责**；
   - 新增/修改的 `public.ts` 接口签名与错误码；
   - 新增的跨模块依赖箭头；
   - 状态/资源所有权与测试清单（含负向测试）。
3. **停下来等待用户确认契约**（若用户授权直接实施，再进入 Step 2）。

### Step 2：分片实现 + 硬门禁验证 + 如实汇报
1. 按小切片实现，每完成一个可独立验证切片即运行对应测试。
2. 全量执行并如实记录真实输出（未运行写 `NOT RUN`，严禁造假）：
   ```bash
   npm run lint:arch
   npm run lint
   npm run typecheck
   npm test
   npm run build
   ```
3. 自审 `git diff --stat`：检查是否有超长单文件、胖接口、泄漏第三方类型、重复逻辑或未释放资源。
4. 仅更新 `ARCHITECTURE.md`（若边界变化）与 `PROGRESS.md`（实际结果），提交清晰 commit（**禁止自动 `git push`**）。

---

## 6. 绝对禁止的捷径

- 放宽或关闭 `dependency-cruiser` / ESLint / TypeScript 规则以换取绿灯。
- 删除失败测试、削弱断言、用固定假返回值冒充实现。
- 把 `skipped` / `inconclusive` / `needs_approval` 报告成 `passed`。
- 用“编译通过”或“Mock 测试通过”宣称端到端功能已完成。
