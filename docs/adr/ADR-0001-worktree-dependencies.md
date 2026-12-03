# ADR-0001: Git Worktree 事务沙箱的依赖解析策略与安全边界

- **状态**：已采纳（M3；M11 扩展单内核只读静态依赖回退层与 `explicit-install` 受控执行闭环）
- **决策日期**：2026-12-02（M11 更新：2026-12-03）
- **适用范围**：`src/modules/sandbox/`、`src/platform/ts-project/readonlyDependencyFsHost.ts`、`src/workflows/execute-safe-step/candidateRunner.ts` 及 CLI/MCP 入口

---

## 1. 背景与问题

`refact-mcp` 使用 `git worktree add` 在受管临时目录中隔离微重构修改，确保验证失败或中途取消时主工作区零污染。

但 Git Worktree 仅检出受版本控制的文件，**不会自动包含 `.gitignore` 中的 `node_modules/`**。在 Worktree 内执行 `tsc` 类型检查或（经用户显式授权的）项目测试时，需要明确且安全的依赖解析策略：

1. **禁止默认运行 `npm install` / `pnpm install`**：违反“未经显式授权绝不执行目标仓库依赖安装与 lifecycle scripts”的工程红线，且引入网络副作用与漫长等待。
2. **禁止在 Worktree 内创建指向主仓库 `node_modules` 的 symlink / junction**：一旦被执行的工具、构建缓存或测试写入 `node_modules/.cache` 或修改依赖文件，将直接穿透污染主工作区，破坏事务隔离保证。

---

## 2. 决策：`WorktreeDependencyStrategy` 三级显式策略

在 `src/modules/sandbox/domain/transactionTypes.ts` 中以严格判别联合定义三种策略，默认为最小权限的 `none`：

### 2.1 `none`（默认）

- **适用场景**：零外部依赖、仅使用 Node.js 内置模块或完全自包含的项目与夹具（如 `fixtures/messy-monolith`）。
- **行为**：不注入 `NODE_PATH`，不传递 `typeRoots`，不创建任何依赖挂载。
- **失败模式**：若目标代码依赖外部第三方包，验证门禁将诚实报缺包错误（fail-closed），不静默降级。

### 2.2 `node-path-readonly`

- **适用场景**：主仓库（或同 Monorepo 祖先目录）已存在可读 `node_modules/`，且需要在不拷贝依赖、不创建 symlink 的前提下，为隔离 Worktree 提供静态 TypeScript 解析（`tsconfig extends`、第三方 `.d.ts` 与 `@types`）。
- **行为**：
  1. 通过 `createWorkspaceBoundary(canonicalRepoRoot).resolveInside("node_modules")` 校验主仓库 `node_modules` 边界安全（防止符号链接逃逸），并按序收集主仓及含 Monorepo 标记的祖先可读 `node_modules` 作为内部运行期字段 `readonlyDependencyLookupRoots`（**绝不经对外 DTO / Evidence 泄漏原始绝对路径**）；若无任何可读 `node_modules` 则返回 `DEPENDENCY_RESOLUTION_UNAVAILABLE`（fail-closed）。
  2. 在 `src/platform/ts-project/readonlyDependencyFsHost.ts` 中包装 `ts-morph` 文件系统宿主，严格执行 4 条隔离铁律：
     - **仅 `/node_modules` 回退**：仅对包含 `/node_modules/`（或末尾 `/node_modules`）且无 `..` 穿越的只读查询在 Worktree 不存在时按序回退；
     - **严禁源码回退**：任何非 `node_modules` 路径（项目源码、`tsconfig.json`、根目录 `package.json`、Worktree 内已删除文件）绝不回退读主仓；
     - **`realpathSync` / `readDirSync` 虚拟化与全写拒绝**：回退命中的条目返回虚拟 Worktree 路径，校验符号链接不得逃出 `lookupRoot`，且全部写方法直接抛出只读异常；
     - **全量路径脱敏**：`ManagedTsProject.sanitizeText()` 同步按 Windows 正反斜杠与盘符大小写兼容规则脱敏全部 `readonlyDependencyLookupRoots`。
  3. 仅向受控子进程 `envOverrides` 注入 `NODE_PATH`（不修改主仓库任何文件，绝不在 Worktree 内创建 symlink / junction）。
- **已知限制（诚实声明）**：
  - **只读回退仅用于静态类型检查（`tsconfig extends` 与 `.d.ts` 解析），不能替代运行依赖原生 ESM 的项目测试**；Node.js 原生 ESM `import` 不读取 `NODE_PATH`。
  - 需要运行依赖外部 ESM 包或严格嵌套布局（如 pnpm）的真实项目测试时，必须显式授权切换为 `explicit-install`，不得伪造验证通过。

### 2.3 `explicit-install`（默认关闭）

- **适用场景**：项目强依赖 ESM 外部包或 pnpm/monorepo 布局，且用户明确授权在 Worktree 内独立安装依赖。
- **行为**：
  1. 必须携带显式 `ExecutionAuthorization`（`scope: "worktree_dependency_install"` 且 `grantedBy` 非空）；CLI（`--dependency-strategy explicit-install --package-manager <pm>` 缺 `--allow-install`）与 MCP（缺 `authorization`）均在 `validateDependencyStrategy()` 中直接 fail-closed 返回 `EXECUTION_AUTHORIZATION_REQUIRED`。
  2. 生成禁用生命周期脚本（`--ignore-scripts`）且默认离线（`--offline`，当 `allowOfflineInstallOnly: true`）的安装命令描述（`npm ci` / `pnpm install --frozen-lockfile` / `yarn install --immutable`），由 `workflows/execute-safe-step/candidateRunner.ts` 在 `tx.markExecuting()` 之后、`applyInWorktree` 与验证之前经受控 `ProcessRunnerPort`（`platform/process`、`shell: false`、白名单 env、默认 120s 超时、进程树强杀、`AbortSignal`）在 `tx.worktreePath` 内执行。
  3. **Windows 零 `shell: true` 约束**：`npm` 经 `process.execPath + npm-cli.js` 无 shell 启动；`pnpm`/`yarn` 若在 Windows PATH 中不存在原生 `.exe` 入口则直接 fail-closed 返回 `WORKTREE_DEPENDENCY_INSTALL_FAILED`（绝不退化为 `shell: true` 调用 `.cmd`）。
  4. 失败、超时或被取消立即返回 `WORKTREE_DEPENDENCY_INSTALL_FAILED` 并触发完整事务回滚；清理含大量依赖文件的 Worktree 采用独立 60s 清理超时（`DEFAULT_GIT_CLEANUP_TIMEOUT_MS`）并接入 `retryFs` 瞬态锁重试。

---

## 3. 诚实安全边界声明

> **Git Worktree 不是操作系统级安全沙箱。**

- Git Worktree + 仓库写锁 + 受管临时目录校验仅提供 **工作目录与 Git 分支引用级隔离**，用于保证重构流程可审计、可回滚、抗主分支 HEAD 漂移。
- 即使配合 `platform/process` 的 `shell: false`、最小环境变量白名单、字节截断与进程树强杀，**也无法阻止被执行的恶意或失控目标代码读写主机其他文件、发起网络请求或耗尽 CPU/内存**。
- 若需强安全隔离，必须在外部操作系统容器、VM 或受限沙箱用户中运行 `refact-mcp`（v1 非目标）。

---

## 4. 平台实测说明

- **进程树终止机制（`src/platform/process/killProcessTree.ts`）**：
  - **Windows（`win32`，本机实测平台）**：优先调用 `taskkill.exe /PID <pid> /T /F`；在受限 Windows 令牌/沙箱环境中若 `taskkill` 因 WMI/鉴权失败，自动降级至 `pwsh` 调用 `.NET [System.Diagnostics.Process]::GetProcessById(<pid>).Kill($true)` 原生终止整棵进程树（已通过含孙进程的真实超时测试验证）。
  - **Linux / macOS（POSIX）**：子进程以 `detached: true` 启动，终止时向进程组 `-pid` 发送 `SIGTERM`，宽限期后升级为 `SIGKILL`（按 POSIX 标准实现，尚未在 Linux/macOS 实机执行回归）。
