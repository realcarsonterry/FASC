# ADR-0003: `fasc` v2.2 / v2.3 外部工具编排、安全授权与分组扩展架构规范

- **状态**：已冻结（M23，v2.2/v2.3 分波次实施）
- **决策日期**：2026-12-08
- **适用范围**：`src/integrations/`（M24+ 按需创建）、`src/languages/contracts/`、`src/languages/{typescript,python,go}/public.ts`、`src/modules/verification/`、`.dependency-cruiser.cjs`
- **关联文档**：[AGENTS.md](../../AGENTS.md)、[ARCHITECTURE.md](../../ARCHITECTURE.md)、[ADR-0001](./ADR-0001-worktree-dependencies.md)、[ADR-0002](./ADR-0002-multilanguage-architecture.md)

---

## 1. 背景与双轨演进目标

`fasc` v2.1 已交付 TypeScript / Python / Go 三语言控制平面、跨语言契约解析、Git 演化证据与持久化只读快照缓存。进入 v2.2 / v2.3 阶段，工程实践需要对接成熟的高性能外部静态分析器、安全扫描器、架构规则检查器、死代码扫描器以及可选的语义升级能力（如 `oxlint`、`ruff`、`golangci-lint`、`opengrep`、`dependency-cruiser`、`knip`、`deadcode` 与受管 LSP），同时必须坚决守住 `fasc` 的核心架构底线：

- **绝不破坏 Tier 0 零执行只读保证**；
- **绝不因加载目标仓库可执行配置文件而引入静默 RCE**；
- **绝不因接入十余个外部工具而导致 `LanguageAdapter` 或 `VerificationPolicy` 爆炸膨胀**；
- **保持 MCP 工具总数固定为 14 个**，新能力全部通过既有工具的可选参数与结构化 DTO 表达。

双轨演进边界如下：

- **v2.2（外部只读/验证 CLI 编排）**：统一经 `src/integrations/` 封装外部检查器与死代码扫描器，经单门禁 `external_checks` 与既有分析/验证管线协同。
- **v2.3（可选语义升级与受管 LSP 池）**：按需创建 `src/platform/lsp/`（M23 严禁提前建立空目录或悬空死代码），由 `Application` 组合根统一持有 `LspSessionPool` 并在 `Application.dispose()` 中确定性回收，外部适配层经 `SemanticUpgradeProviderPort` 直接暴露 `probe` / `findReferences` 而不暴露中间会话层。

---

## 2. 六大冻结架构原则

### 原则 1：Tier 0 与 Tier 1 严格隔离 + 诚实降级

| 执行分级 | 契约标记 | 允许行为 | 不可逾越红线 |
|---|---|---|---|
| **Tier 0** | `"tier0_static"` | 仅限主进程内只读文件/AST/配置解析 | **严禁**暗中拉起任何外部子进程、解释器、LSP 或包管理器 |
| **Tier 1** | `"tier1_exec"` | 显式经 `platform/process` 拉起外部只读 CLI / LSP / 测试进程 | 强制 `shell: false`、env 白名单（`envSanitizer`）、进程树强杀（`killProcessTree`）、stdout/stderr 字节截断、超时与 `AbortSignal`；绝不向目标仓库写入任何缓存或临时文件 |

- 缺失外部工具时，适配层必须诚实返回 `TOOLCHAIN_UNAVAILABLE`（门禁映射为 `skipped(TOOL_NOT_AVAILABLE)`）或回退 Tier 0 并在报告 `limitations` 中显式披露；**严禁崩溃或将 `skipped` 伪报为 `passed`**。
- 所有输出路径必须归一化为工作区相对 POSIX `WorkspacePath`，严禁泄漏宿主机绝对路径。

### 原则 2：外部检查器安全信任分级与显式授权防 RCE

并非所有“静态检查器”都具有相同安全边界：部分工具仅解析数据配置（JSON/TOML/YAML），而另一类工具（例如加载 `.dependency-cruiser.cjs`、`.eslintrc.js`、`eslint.config.mjs` 或自定义 JS 插件）会在子进程中**直接执行目标仓库代码**。

因此，契约层强制引入二元安全信任分级：

```ts
export type ExternalCheckTrustLevel =
  | "static_binary_data_config"
  | "executable_repo_config";
```

1. 每个 `ExternalCheckProviderPort` 必须声明静态默认 `trustLevel`，并在 `probe()` 返回的 `ExternalCheckProbeResult` 中**动态判定** `requiresExecutableConfigAuth: boolean`（例如 `dependency-cruiser` 仅检测到 `.json` 配置时为 `false`，检测到 `.cjs`/`.js`/`.mjs` 时必须为 `true`）。
2. 当 `requiresExecutableConfigAuth === true` 且未获显式授权时，调用方不得静默执行，必须 fail-closed 返回 `EXECUTABLE_CONFIG_AUTH_REQUIRED`（或门禁 `needs_approval(EXECUTION_AUTHORIZATION_REQUIRED)`）。
3. `ExecutionAuthorization` 扩展为严格隔离的细粒度 `ExecutionAuthorizationScope`：
   - `"project_test_execution"`：仅授权项目测试执行；`isExecutableConfigAuthorized` **恒返回 `false`**（即使附带 `allowedExecutableConfigTools` 亦绝不串权）。
   - `"executable_config_execution"`：仅授权可执行配置外部工具；`isValidExecutionAuthorization`（测试执行校验）**恒返回 `false`**。
   - `"project_test_and_executable_config"`：同时授权测试执行与可执行配置外部工具。
   - 当提供 `allowedExecutableConfigTools` 时，严格按 `toolId` 精确白名单放行；空数组 `[]` 恒 fail-closed 返回 `false`。

### 原则 3：单门禁 `external_checks` 与抗平移/去数值 Diff

- 在验证门禁层面，将外部 `lint`、`security`、`architecture_rule` 统一聚合为单一门禁能力 `gate_external_checks`（不在 `VerificationGateId` 中为每个外部工具平铺新门禁，避免聚合状态空间爆炸）。
- 所有外部诊断统一映射为 `ExternalDiagnosticItem`（含 `tool`、`category`、`ruleId`、`severity`、`file: WorkspacePath`、`line`、`column?`、`message`、`fingerprintSeed?`）。
- 为抵抗重构带来的行号平移与局部计数变化导致的误报，外部检查 Diff 优先基于 `fingerprintSeed`（剥离行号与变动数值后的稳定语义指纹）进行基线/候选对比，仅拦截**净新增**违规项。

### 原则 4：`src/integrations/` 强隔离层（由 `depcruise` 永久锁死）

所有具体外部 CLI / SARIF / LSP 协议适配代码必须收敛于 `src/integrations/<pkg>/`，并由 `.dependency-cruiser.cjs` 4 条 `error` 规则强制隔离：

| 规则名 | 约束内容 |
|---|---|
| `integrations-isolation` | `src/integrations/<pkg>/` 内部文件导入 `src/` 时，仅允许同子包 `src/integrations/<pkg>/`、`src/shared/`、`src/platform/`、`src/languages/contracts/public.(ts\|js)`；严禁跨子包互导、严禁导入 `modules/`/`workflows/`/`adapters/`/`composition/` 或具体语言包 |
| `integrations-root-isolation` | 直接位于 `src/integrations/` 根目录的文件同样仅允许导入 `src/shared/`、`src/platform/`、`src/languages/contracts/public.(ts\|js)` |
| `no-core-import-integrations` | 除 `src/composition/` 与 `src/integrations/` 自身外，全仓任何层（`shared/`、`platform/`、`languages/`、`modules/`、`workflows/`、`adapters/`）严禁导入 `src/integrations/` |
| `no-integrations-deep-import` | `src/integrations/` 外部（即 `src/composition/`）仅允许导入 `src/integrations/<pkg>/public.(ts\|js)`；禁止 deep import 与导入顶层散落文件 |

### 原则 5：`LanguageTier1Extensions` 单分组端口（杜绝上帝接口）

- 禁止向 `LanguageAdapter` 平铺追加多个外部工具方法或字段；仅新增 **1 个**可选分组字段：

```ts
export interface LanguageTier1Extensions {
  readonly externalChecks?: readonly ExternalCheckProviderPort[];
  readonly deadCode?: DeadCodeProviderPort | null;
  readonly semanticUpgrade?: SemanticUpgradeProviderPort | null;
}
```

- `NativeTransformProviderPort.executionTier` 泛化为 `ExecutionTier`（允许 TS 保持 `"tier0_static"`，同时为 v2.3 Python/Go 基于 LSP 的 `"tier1_exec"` 语义重命名留出零破坏契约通道）。
- `CAPABILITY_IDS` 增量扩展为 **12 项**：新增 `"gate_external_checks"` 与 `"dead_code_analysis"`；三语言能力矩阵诚实声明各工具前提（Python `dead_code_analysis` 当前标为 `"unsupported"`）。

### 原则 6：语义精度显式分级与 v2.3 单所有权 LSP 池边界

- 契约显式声明 `SemanticPrecisionLevel = "ast_static" | "compiler_exact" | "lsp_enhanced"`，使消费者与报告可诚实区分静态 AST 近似与编译器/LSP 精确语义。
- `SemanticUpgradeProviderPort` 刻意不暴露二级 `Session` 生命周期对象，直接提供带 `timeoutMs` 与可选 `signal?: AbortSignal` 的 `probe(input)` 与 `findReferences(input)`；未来 v2.3 适配层在内部复用由 `composition/` 创建并经 `Application.dispose()` 确定性释放的 `LspSessionPool`，确保单所有权、零全局可变状态、零资源泄漏。

---

## 3. 诚实边界与非目标（v2.2 / v2.3）

- **绝不**在 M23 提前创建 `src/platform/lsp/` 或空壳 `src/integrations/` 目录。
- **绝不**在未经显式 `ExecutionAuthorization` 下运行目标仓库测试、依赖安装或含可执行配置的外部检查器。
- **绝不**声称引入外部静态检查器或 LSP 即可数学证明“100% 零行为变化”或替代 OS 级安全沙箱。
- 始终维持 14 个 MCP 工具总数不变，不通过增加工具数量稀释 Agent 上下文窗口。
