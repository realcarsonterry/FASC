# ADR-0004: 公开 API 逻辑身份、保护范围、候选证据、缓存与 Evidence 版本边界

- **状态**：已冻结（语义契约层）。生产类型**尚未落地**——见第 8 节「与 M28 计划草案的偏离」。
- **决策日期**：2026-12-19
- **基线提交**：`1c2a1689308dddeba2ebdc7bca869a1f500161a8`（M27 / v2.2）
- **适用范围**：`src/languages/contracts/`、`src/modules/verification/`、`src/modules/analysis/`、`src/modules/patching/`、`src/workflows/shared/analysisSnapshotCachePort.ts`、`src/workflows/evidence/`、`src/platform/storage/`
- **关联文档**：[AGENTS.md](../../AGENTS.md)、[ARCHITECTURE.md](../../ARCHITECTURE.md)、[ADR-0001](./ADR-0001-worktree-dependencies.md)、[ADR-0002](./ADR-0002-multilanguage-architecture.md)、[ADR-0003](./ADR-0003-external-tooling-orchestration.md)

---

## 1. 背景

M28 任务 01 在基线提交 `1c2a168` 上，沿真实入口（`Application.executeSafeRefactorStep` / `Application.analyzeWorkspace` / `runCli`）用自建最小合成夹具复现了 8 类语义场景，并逐一配对反例。实测结论（详见 `tests/regression/manifest.json` 与 `tests/regression/baseline/*.json`）：

| 场景 | 基线实测 | 期望语义 |
|---|---|---|
| TS 深层导出删除 | `committed` + `public_api: passed` | `rolled_back` + `BREAKING_PUBLIC_API_CHANGE` |
| TS 联合成员重排 | `rolled_back`（误拒） | `committed` + `public_api: passed` |
| Go 同包符号移动 | `rolled_back`（误拒） | `committed` + `public_api: passed` |
| 缺入口项目 | `rolled_back` + `VERIFICATION_INCONCLUSIVE` | `committed`（显式入口时） |
| 错误 Patch 文件 | 仅输出 `Invalid input`，无 JSON Pointer | 带 `/operations/0/...` 指针的稳定错误 |
| 相隔很远的双行修改 | `planChangedLines: 300` | `planChangedLines: 4` |
| Go 构建标签 | 收录 `//go:build ignore` 文件 | 排除该文件 |
| TS 值 + 类型混合导入 | 2 条边（`[runtime]` + `[type-only]`） | 1 条边 `[runtime]` |

这些现象的共同根因是：**fasc v2.2 的「公开 API 身份」实际上被绑定到了物理定位信息（入口文件路径 + 声明文件路径 + 导出名），而不是逻辑身份；「保护范围」实际上被绑定到了四个硬编码入口候选，而不是可声明的范围请求；「缓存」与「Evidence」都按 `schemaVersion 1.0` 冻结，但两者与身份语义之间没有任何显式边界声明。**

本 ADR 只冻结**语义契约**（身份、范围、证据、缓存、版本），不改变默认门禁结论，不发布新语言支持，不引入任何尚无消费者的生产类型。

---

## 2. 决策一：公开 API 的逻辑身份（Logical Identity）

### 2.1 身份三元组

一个「受保护的公开导出」的**逻辑身份**由且仅由下列三元组决定：

```ts
interface PublicExportIdentity {
  readonly projectId: ProjectUnitId;   // 单次事务不跨 ProjectUnit
  readonly scopeId: string;            // 可导入的逻辑范围（见 3.1）
  readonly qualifiedName: string;      // 包含必要的接收者与对外别名
}
```

- `scopeId` 是**可导入的逻辑范围标识**（例如 TS 的公开子路径、Go 的模块导入路径、Python 的公开导入路径），不是文件路径。
- `qualifiedName` 必须包含**区分同名导出所必需的接收者与对外别名**（例如 Go 的值接收者 / 指针接收者差异、TS 的 `export { x as y }` 对外别名）。缺少接收者会导致同名方法在身份上碰撞；缺少别名会把「同一声明的多个公开入口」压成一条，从而漏保护。

### 2.2 身份键的无歧义编码

身份键**必须**用无歧义元组编码，禁止用 `::`、`/`、`#` 等可能出现在名字本身中的分隔符做字符串拼接。当前 v2.2 的 `publicApiDiff.ts` 使用 `${entryFile}::${name}`，该编码同时把物理路径写进了身份，并且在 `qualifiedName` 含 `::` 时存在歧义。

冻结规则：

1. 身份键由 `(projectId, scopeId, qualifiedName)` 三元组经**长度前缀或 JSON 数组**编码得到，编码结果对任意合法字符集无歧义；
2. **建索引前必须先拒绝重复身份**（同一三元组出现两次即 fail-closed），而不是在比较阶段静默取其一；
3. 身份先判「兼容/不兼容」，再判「新增/删除/变更」，禁止把身份不兼容直接降级为「变更」。

### 2.3 定位信息不参与身份

下列字段**保留为定位信息**，用于报告、证据与人工复核，**不得**参与身份计算，也**不得**因为它们变化而被判定为契约破坏：

- 入口路径（`entryFile`）
- 声明文件路径（declaration file）
- 再导出来源（`reExportSource`）

推论：**同一逻辑 API 换文件不是破坏性变更**；受保护契约**消失**才是破坏性变更。

### 2.4 与 `UnifiedPublicApiSnapshot` 的关系

`UnifiedPublicApiSnapshot`（`schemaVersion: "1.0"`，键集 `analyzer / configFingerprint / entryFiles / exportCount / exports / languageId / schemaVersion`；导出项键集 `category / entryFile / name / reExportSource / signature`）**保持不变**。逻辑身份是**快照之上的解释层**，不是快照字段。

> **旧快照不伪造新身份**：对 `schemaVersion 1.0` 的既有快照与 Evidence，**禁止**在读取时补算或回填逻辑身份；缺失身份必须以显式限制（`limitations`）披露，由 M29 引入新字段后再行产生。

---

## 3. 决策二：保护范围（Protection Scope）

### 3.1 范围请求

保护范围由**显式范围请求**决定，而不是由硬编码入口候选隐式决定：

```ts
type ApiScopeRequest =
  | { readonly mode: "auto" | "package-exports" | "all-exports" | "application" }
  | { readonly mode: "explicit-entries"; readonly entries: readonly WorkspacePath[] };
```

| 模式 | 语义 | 允许的降级 |
|---|---|---|
| `auto` | 按语言包**确定性**规则解析：显式入口 → 可静态确认的包子路径 → 语言包既有入口候选 | 不可确定时必须 fail-closed 或要求 `explicit-entries`，**禁止猜测** |
| `package-exports` | 仅保护包 `exports` / `main` / `types` 可静态确认的公开子路径 | 条件导出、通配符、dist→源码映射不可静态确认时输出限制 |
| `all-exports` | 保护项目内全部导出 | 必须披露这是「项目内可见导出」，不等于外部消费者可见 |
| `application` | 保护应用入口可达的导出集合 | 必须披露遍历边界 |
| `explicit-entries` | 仅保护调用方显式给出的入口文件集合 | 入口不存在时 fail-closed（`PUBLIC_API_ENTRY_NOT_FOUND`） |

**`auto` 必须是确定性的**：同样的工作区与配置必须解析出同样的范围；禁止依赖运行时顺序、文件系统遍历顺序或时间。

### 3.2 覆盖率

```ts
interface ApiCoverage {
  readonly protectedCount: number;
  readonly discoveredCount?: number;
  readonly limitations: readonly string[];
}
```

- **未做全量枚举时不计算覆盖率**：`discoveredCount` 缺失即表示未枚举，`protectedCount / discoveredCount` 不得被推导或展示为百分比。
- 覆盖率是**披露**，不是门禁通过条件；禁止用「覆盖率 100%」替代契约等价证明。

### 3.3 与既有 `publicApiEntryFiles` 的兼容

M29 切换前继续走既有 `publicApiEntryFiles` 读写路径。本 ADR 冻结的迁移约束：

- 新旧范围参数**冲突时必须报错**（例如同时给出 `mode` 与不兼容的 `publicApiEntryFiles`），禁止静默择一；
- `explicit-entries` 与 `publicApiEntryFiles` 语义等价，迁移期两者必须映射到同一实现，不得出现双份真相源。

---

## 4. 决策三：候选证据（Candidate Evidence）

### 4.1 候选变更必须携带的证据

一次受控变更的**候选**在进入验证前必须具备下列证据；缺一项即不得进入提交路径：

1. **计划指纹**（`planFingerprint`）与**有效爆炸半径策略**（`effectivePolicy`）；
2. **基线快照与候选快照**（同一 `analyzer` / 同一 `configFingerprint` / 同一范围请求）；
3. **身份集合**（基线身份集合、候选身份集合），以及身份键编码方式；
4. **范围请求**本身（写入证据，供复核）；
5. **未覆盖声明**（`limitations`）：未枚举的范围、不可静态确认的条件导出、未解析的构建约束等。

### 4.2 关键证据缺失不得默认放行

- **缓存缺失可重算；关键证据缺失不得默认放行。**
- 证据缺失必须落到稳定结论：`skipped` / `inconclusive` / `needs_approval`，**严禁**报告为 `passed`（见 AGENTS.md 第 6 节）。
- 门禁 `public_api` 在 `baseline_missing` 模式下不得因为「没有基线」而通过。

### 4.3 证据与身份的一致性

- 证据中的身份集合必须来自**同一份范围解析结果**；API、引用、依赖图、缓存必须共用同一份文件/范围选择结果（否则会出现「图里排除了构建约束文件，API 却收录了它」这类自相矛盾）。
- 证据落盘前必须脱敏为**工作区相对 POSIX 路径**，严禁泄漏宿主机绝对路径。

---

## 5. 决策四：缓存边界（Cache Boundaries）

### 5.1 缓存键与不可跨边界条件

分析快照缓存键（当前实现，见 `src/workflows/shared/analysisSnapshotCachePort.ts` 与 `src/platform/storage/analysisSnapshotCache.ts`）：

```ts
interface ProjectSnapshotCacheKey {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly revisionFingerprint: string;
  readonly analyzerVersion: string;
  readonly configFingerprintHash: string;
}
```

冻结约束：

1. **不跨 ProjectUnit**：单次事务与单份缓存条目都不跨 `projectId`；
2. **不跨 revision**：`revisionFingerprint` 变化即视为不同条目；写事务提交后**立刻失效**该工作区条目；
3. **不跨分析器版本**：`ANALYSIS_SNAPSHOT_ANALYZER_VERSION`（R4 当前 `"2.3.0"`）变化即整体失效，禁止跨版本复用；
4. **不跨配置指纹**：`configFingerprintHash` 变化即视为不同条目；
5. **缓存缺失可重算**：缓存是纯加速手段，任何读取失败、schema 不匹配、校验失败都必须**丢弃并重算**，不得把「缓存读不到」当作结论。

### 5.2 缓存值不得固化身份与范围结论

缓存值（`CachedProjectAnalysisSnapshot`：必含 `dependencyGraph` / `unknowns`，可选 `architectureFitness` / `relatedTestsByFile` / `builtinDiagnostics`）**只存只读分析事实**，不得存入：

- 逻辑身份集合或身份键编码结果；
- 保护范围请求或范围解析结果；
- 门禁结论、判定原因或任何「已通过 / 已拦截」状态。

理由：身份与范围语义在 M29 会变更；把它们写进 `analyzerVersion 2.1.0` 的缓存会让旧身份被静默固化，并在切换时产生「旧缓存 + 新范围」的错配。

### 5.3 冷 / 热测量方法（U-03）

- 方法：`scripts/measure-cold-hot.mjs`，对 `fasc analyze <fixture> --json` 做**完整 CLI 子进程**计时。
- **cold**：每一对使用全新状态根（无持久化快照缓存条目）。
- **hot**：紧随其后、同一状态根、工作区 revision 不变（持久化快照缓存条目存在）。
- 固定参数：`--pairs`（默认 3）；样本规模与机器参数写入 `tests/regression/baseline/cold-hot-initial.json`。
- 记录内容只含仓库相对夹具 ID、毫秒样本、缓存文件计数与 `coldHotOutputIdentical`；**不记录绝对路径、主机名或环境变量值**。
- 测量仅执行 Tier 0 只读分析：**不执行目标仓库代码、不安装依赖、不联网**。
- 初始基线（提交 `1c2a168`）：`coldMedianMs = 2706`、`hotMedianMs = 2135`、`speedupRatio = 1.27`、`coldHotOutputIdentical = true`、每对缓存文件数 `2 → 2`（证明命中而非重复写入）。**耗时是机器相关量**，只作趋势对照，不作门禁阈值。

---

## 6. 决策五：Evidence 与快照版本边界（Version Boundaries）

### 6.1 已冻结版本常量

| 常量 | 冻结值 | 位置 |
|---|---|---|
| `UnifiedPublicApiSnapshot.schemaVersion` | `"1.0"` | `src/languages/contracts/` |
| `AnalyzeWorkspaceReport.schemaVersion` | `"1.0"` | `src/workflows/analyze-workspace/types.ts` |
| `VerifyWorkspaceReport.schemaVersion` | `"1.0"` | `src/workflows/verify-workspace/types.ts` |
| `VerificationReport.schemaVersion` | `"1.0"` | `src/modules/verification/domain/verificationTypes.ts` |
| `SafeRefactorOutcome.schemaVersion` | `"1.0"` | `src/workflows/execute-safe-step/types.ts` |
| `VerifiedPatchPlan.schemaVersion` / `VerifiedPatchReceipt.schemaVersion` | `"1.0"` | `src/modules/patching/domain/patchTypes.ts` |
| `EVIDENCE_SCHEMA_VERSION` | `"1.0"` | `src/workflows/evidence/types.ts` |
| `ANALYSIS_SNAPSHOT_CACHE_SCHEMA_VERSION` | `"1.0"` | `src/platform/storage/analysisSnapshotCache.ts` |
| `ANALYSIS_SNAPSHOT_ANALYZER_VERSION` | `"2.3.0"` | `src/workflows/shared/analysisSnapshotCachePort.ts` |

> R4：门禁语义修正后分析器版本递增至 `2.3.0`，旧快照失效。`VerificationReport.policyDisclosure`、`ProjectTestGateDetails.executionEvidence` 和 `ProjectTestsPolicy.requireTestEvidence` 为 1.0 的显式可选扩展，旧 Evidence 不伪造缺失字段；新实测报告必须含策略披露，执行过的测试须如实记录计数或无法验证计数。

### 6.2 兼容规则

1. **新增类型不改变旧 JSON**：在 M29 引入逻辑身份 / 范围 / 覆盖率字段时，既有 `1.0` 产出物的键集与取值**不得漂移**；新字段只能以**新增可选字段**方式出现。
2. **旧快照不伪造新身份**（见 2.4）。
3. **不跨大版本自动迁移 Evidence 文件格式**（AGENTS.md 第 1 节）：`1.0` → 未来大版本必须显式迁移或拒绝读取，禁止静默改写。
4. **版本不符即 fail-closed**：缓存 envelope 的 `schemaVersion` 不匹配必须丢弃条目并重算；Evidence 记录 `schemaVersion` 不匹配必须按 `CORRUPT_EVIDENCE_FILE` / `EVIDENCE_NOT_FOUND` 处理，不得半读。
5. 门禁结论、身份语义、范围语义的任何变更都**必须**伴随 `ANALYSIS_SNAPSHOT_ANALYZER_VERSION` 或对应 `schemaVersion` 的显式变更，不允许「语义变了版本号没变」。

### 6.3 漂移验证

`tests/regression/schemaDrift.test.ts` 对真实入口产出的 `AnalyzeWorkspaceReport` / `VerifyWorkspaceReport` / `VerificationReport` / `SafeRefactorOutcome` / `VerifiedPatchPlan` / `RefactorEvidenceRecord` / `EvidenceSummaryItem` / `EvidenceSummaryPage` / 磁盘上的快照缓存 envelope 逐一断言**冻结键集**（必需键缺失或出现未知键即失败），并断言全部版本常量取值。任何新增字段都会在该测试中显式暴露，必须同步更新本 ADR 第 6.1 节。

---

## 7. 明确不做的事

- 不改变默认门禁结论（`public_api` 仍然按 v2.2 语义判定，直到 M29 切换）。
- 不发布新语言支持；不扩大 Tier 0 / Tier 1 边界。
- 不做完整类型等价证明；不自动猜测全部外部消费者。
- 不做跨大版本 Evidence 文件格式自动迁移。
- 不声称有限测试 / API 对比能数学证明「100% 零行为变化」。
- 不把 M28 基线中**已实测的错误结果**固化成长期正确预期：缺陷用例在 `tests/regression/manifest.json` 中标记 `role: "defect"`，测试同时断言「基线可复现」与「实测 ≠ 期望」；一旦缺陷被修复，该断言会**显式失败**，强制把正确预期提升为常规回归，而不是永久跳过。

---

## 8. 与 M28 计划草案的偏离（必须知悉）

| 计划条目 | 计划原文 | 本次实际 | 理由 |
|---|---|---|---|
| 28.1 | 夹具放 `tests/regression/cases/` | 放在 `fixtures/regression/` | `tests/` 会被 `tsc --noEmit`、`eslint .`、`vitest`、`depcruise` 覆盖；最小合成夹具故意含不完整/非常规 TS，放进 `tests/` 会污染类型检查与 lint。`fixtures/` 已被 tsconfig / eslint / vitest / depcruise 四处排除，是唯一干净位置。输入（`fixtures/regression/**`）、预期与责任（`tests/regression/manifest.json`）、基线实测（`tests/regression/baseline/*.json`）三栏分离，符合 28.4「历史测量和期望结果分栏记录」。 |
| 28.2 | 扩展 `languages/contracts/unifiedModelTypes.ts` 并由 `languages/contracts/public.ts` 导出 `PublicExportIdentity` / `ApiScopeRequest` / `ApiCoverage` | **本次不落地生产类型** | 任务授权明确要求「仅引入已有消费者需要的类型，不新建无人使用的抽象」。这三个类型在 M28 任务 01 结束时**没有任何生产消费者**（`publicApiDiff.ts` 仍是 v2.2 语义，`publicApiEntryFiles` 仍是唯一范围入口）。落地即制造悬空死代码，且会触发「写模块防绕过」「编译器依赖封口」之外的额外门禁面。**引入时机**：任务 04（29.2 / 29.4 / 29.5）与任务 05（29.1 / 29.5 / 30.1）出现真实消费者时，由对应任务按本 ADR 第 2–4 节落地。 |
| 28.4 | 「在 `.dependency-cruiser.cjs` 添加共享入口目录的依赖白名单、禁止反向依赖和深导入规则」 | 已添加 4 条规则：`adapters-contracts-isolation`、`adapters-contracts-type-only`、`no-core-import-adapters-contracts`、`no-adapters-contracts-deep-import` | 规则对应 `src/adapters/contracts/`（28.3 由**任务 02** 创建）。当前树上零违规（目录尚未存在），规则已由 `tests/architecture/arch-guard.test.ts` 用临时夹具正反双向验证。 |
| A-01（返修） | 任务 01 的 TS 夹具全部使用显式 `.ts` 扩展名导入（配 `allowImportingTsExtensions`），未覆盖原始审计 D-14 / D-12 的 NodeNext `.js` → `.ts` 说明符形态 | **两种说明符形态现在都有夹具覆盖**：新增 8 组夹具与 8 条清单用例（`*-js-specifier*`、`*-js-global-script*`、`ts-global-script-project`），`.js` 说明符夹具使用 NodeNext 且**不启用** `allowImportingTsExtensions` | 任务 01 的 `.ts` 扩展名夹具**未**因保真度不足而掩盖缺陷（两种形态实测边集完全一致）；但 D-14「副作用导入 0 边」的真实复现条件被定位为**目标文件无顶层 import/export（NodeNext 下为全局脚本）**，已作为 `defect` 用例入表，归属任务 10。详见 `PROGRESS.md` M28.1「A-01 返修记录」。 |

---

## 9. 后续责任任务映射

| 缺陷 / 缺口 | 夹具用例 | 责任任务 |
|---|---|---|
| D-01 深层导出删除未被拦截 | `ts-deep-export-delete` | 任务 04（29.2 / 29.4 / 29.5） |
| D-02 联合成员重排被误拒 | `ts-union-reorder` | 任务 04 |
| D-03 Go 同包移动被误拒 | `go-same-package-move` | 任务 03（29.3 / 32.6） |
| D-04 缺入口被误判为 inconclusive | `ts-missing-entry` | 任务 04 |
| D-04 CLI 不存在 `--entry-files` 选项 | `ts-missing-entry-cli-phantom-option` | 任务 02（28.3 / 28.4 / 31.1 / 31.2） |
| D-08 错误 Patch 无 JSON Pointer | `patch-invalid` | 任务 02 |
| D-10 远距离双行修改行数虚高 | `patch-distant-two-lines` | 任务 09（31.3 / 31.4） |
| D-13 Go 构建标签未解析 | `go-build-tag` | 任务 03 |
| D-14 值 + 类型混合导入重复成边 | `ts-mixed-value-and-type-import` | 任务 05（29.1 / 29.5 / 30.1） |
| D-14 副作用导入（目标为 ES 模块时**基线未复现**） | `ts-side-effect-import`（control）、`ts-side-effect-import-js-specifier`（control）、`ts-side-effect-import-js-specifier-three`（control） | 无需修复；保留为回归护栏 |
| D-14 副作用导入（目标为全局脚本 polyfill 时**基线复现 0 边**） | `ts-side-effect-import-js-global-script`、`ts-side-effect-import-js-global-script-three`、`ts-side-effect-import-ts-global-script` | 任务 10（32.1 / 32.2） |
| D-14 值 + 类型混合导入重复成边（`.js` 说明符形态，与 `.ts` 形态结论一致） | `ts-mixed-value-and-type-import-js-specifier` | 任务 10（32.1 / 32.2 图投影按端点去重） |
| 冷 / 热测量基线 | `tests/regression/baseline/cold-hot-initial.json` | 任务 06（30.1–30.3）接手趋势对照 |
| `src/adapters/contracts/` 实际创建 | — | 任务 02 |

---

## 10. 验收

- 每个夹具可单独运行并带正反对照（`tests/regression/manifest.json` 中 `pairCaseId` 双向配对）。
- 缺陷先在隔离复现命令中留证（每个用例的 `evidenceCommand` 字段），不把错误结果固化成长期正确预期。
- 语言端口契约独立测试：`tests/languages/portContract.test.ts`（12 项能力、4 种能力状态、3 种 typecheck 来源、13 个端口错误码、快照键集、fail-closed 负例）。
- 旧模式 JSON 未漂移：`tests/regression/schemaDrift.test.ts`。
- 复现不依赖相邻私有仓或机器路径：`tests/regression/regressionBaseline.test.ts` 与 `schemaDrift.test.ts` 中的可移植性断言（禁止 `fasc-benchmark`、禁止 `[A-Za-z]:\`、禁止 `..\`、清单路径必须是相对 POSIX）。
