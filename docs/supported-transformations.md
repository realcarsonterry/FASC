# Supported Transformations & Patching (v2.2)

> 本文档定义 `fasc` v2.2（TypeScript + Python + Go）的**通用受控补丁引擎（`src/modules/patching/`）**与 **TypeScript 保守式原生 AST 原子变换引擎（`src/languages/typescript/transforms/`）**的支持/拒绝矩阵与稳定错误码。所有不确定场景一律 **fail-closed 拒绝**，严禁“尽力改写”或隐式改变语义。

---

## 0. 三语言能力总览（TypeScript / Python / Go）

| 能力 | TypeScript | Python | Go | 说明 |
|---|---|---|---|---|
| `apply_verified_patch`（`refactor` / `lock_behavior`） | `supported` | `supported` | `supported` | 受控多文件补丁 + 爆炸半径/指纹校验 + 写后语法校验（TS 语法解析 / Python Tree-sitter WASM + AST 块级缩进校验 / Go Tree-sitter WASM 语法校验）+ 失败本地逆序回滚 + 4 门禁 Worktree 事务 |
| `moveSymbol`（原生原子 AST 移动） | `supported` | `unsupported` | `unsupported` | 支持顶层函数/接口/类型/单 `const` 变量，及 opt-in 独占私有闭包（`closure`）与普通类迁移（`allowPlainClass`）；Python / Go 调用直接 fail-closed 返回 `CAPABILITY_UNSUPPORTED` |
| `renameSymbol`（原生语义重命名） | `supported` | `unsupported` | `unsupported` | Python / Go 调用直接 fail-closed 返回 `CAPABILITY_UNSUPPORTED`，请统一使用 `apply_verified_patch` |
| `extractFunction`（受限原生语句块提取） | `supported` | `unsupported` | `unsupported` | 仅支持单入口连续语句、显式输入、0 或 1 个可表达输出、无 `this`/`super`/装饰器/动态反射/跨块跳转/闭包写回；支持 `--verify-complexity-drop` |
| `compositeChangeset`（单 Worktree 原子组合重构：`extract_function` / `split_module` / `decouple_class`） | `supported` | `supported`（仅 `verifiedPatch` 子步） | `supported`（仅 `verifiedPatch` 子步） | 在单一受锁 Worktree 内按 DAG 顺序组合 `extractFunction` / `moveSymbol` / `renameSymbol` / `verifiedPatch` 并配对基线驱动 `StructuralGoal`；严禁与 `lock_behavior` / 测试文件编辑混批（`CHANGESET_CONFLICT`） |

---

## 1. TypeScript `moveSymbol` 支持范围

| 声明类型 | 支持条件 | 迁移后语义说明 |
|---|---|---|
| 顶层具名函数声明 (`function foo(...) {}`) | 无重载签名、无 `default` 导出、无 `declare`、无装饰器、无同名声明合并 | 完整保留前置 JSDoc/紧邻注释；目标文件导出该函数；若 `preserveReExport: true` 且原符号已导出，原文件通过 `export { foo } from "..."` 保持公共入口不变 |
| 顶层接口声明 (`interface Foo { ... }`) | 同文件无声明合并、无 `declare` | 迁移为 `export interface Foo`；重导出与跨文件引用强制保留 `export type` / `import type` 语义 |
| 顶层类型别名 (`type Foo = ...`) | 同文件无声明合并、无 `declare` | 迁移为 `export type Foo`；重导出与跨文件引用强制保留 `export type` / `import type` 语义 |
| 顶层单个 `const` 变量声明 (`const foo = ...` / `export const foo = ...`) | 必须为 `const`、单声明（排除 `const a = 1, b = 2`）、单标识符绑定（排除解构）、非 `default` 导出、纯初始化表达式（不含顶层副作用调用） | 保留类型注解、JSDoc/注释与初始化器；目标文件导出；未导出纯符号在 `preserveReExport: true` 下**绝不会**被意外新增公开导出 |

### 原文件自引用与导出保真规则

- 若原文件内其他保留声明仍引用被移动符号，引擎自动在原文件补齐 `import { sym } from "<target>"`（类型符号使用 `import type`）。
- 若被移动符号原本未导出（`wasExported: false`），即使 `preserveReExport: true` 也**绝不**在原文件新增 `export { sym }`，仅通过目标文件导出并由原文件本地导入以维持对外 API 不变。

---

## 2. Fail-Closed 拒绝矩阵与稳定错误码

### 2.1 语法与声明形态拒绝（TS `moveSymbol` / `renameSymbol`）

| 场景 | 错误码 | 证据字段 |
|---|---|---|
| 类声明 (`class`) | `UNSUPPORTED_SYMBOL_KIND` | `symbolId`, `file`, `position` |
| 默认导出 (`export default ...`、`export { x as default }`) | `UNSUPPORTED_DEFAULT_EXPORT` | `symbolId`, `file`, `position` |
| 多变量声明 (`const a = 1, b = 2`) 或解构绑定 (`const { a } = obj`) | `UNSUPPORTED_MULTI_DECLARATOR` | `symbolId`, `file`, `position` |
| 顶层可变变量声明 (`let` / `var`) | `UNSUPPORTED_VARIABLE_KIND` | `symbolId`, `file`, `position` |
| 函数重载（含多个签名或无实现体） | `UNSUPPORTED_FUNCTION_OVERLOAD` | `symbolId`, `file`, `position` |
| 声明合并（同文件同名多声明，如合并 `interface` 或同名值/类型双重声明） | `UNSUPPORTED_DECLARATION_MERGING` | `symbolId`, `file`, `position` |
| 装饰器 (`@decorator`) | `UNSUPPORTED_DECORATOR` | `symbolId`, `file`, `position` |
| `namespace` / `module` 声明或对本地 `namespace` 的引用 | `UNSUPPORTED_NAMESPACE` | `symbolId`, `file`, `position` |
| 环境声明 (`declare ...`) 或 `.d.ts` 文件 | `UNSUPPORTED_AMBIENT_DECLARATION` | `symbolId`, `file`, `position` |

### 2.2 私有依赖与模块可变状态拒绝

| 场景 | 错误码 | 证据字段 |
|---|---|---|
| 被移动符号直接或传递依赖原文件未导出的私有符号/helper（**严禁自动给私有符号加 `export`**） | `PRIVATE_DEPENDENCY_BLOCKED` | `symbolId`, `file`, `position`, `dependencyChain` |
| 读写模块级 `let`/`var`，或修改模块级 `const` 可变集合/对象 | `MODULE_MUTABLE_STATE_BLOCKED` | `symbolId`, `file`, `position`, `dependencyChain` |

### 2.3 位置/运行时敏感语义与顶层副作用拒绝

| 场景 | 错误码 | 证据字段 |
|---|---|---|
| `import.meta`、`__dirname`、`__filename`、动态 `import()`、`require()`、`eval`、`new Function`、顶层 `await` | `POSITION_SENSITIVE_SEMANTICS_BLOCKED` | `symbolId`, `file`, `position` |
| 被移动 `const` 初始化器包含顶层副作用表达式，或源文件包含顶层副作用语句 | `TOP_LEVEL_SIDE_EFFECT_BLOCKED` | `symbolId`, `file`, `position` |

### 2.4 目标路径、重名冲突与静态循环依赖拒绝

| 场景 | 错误码 | 证据字段 |
|---|---|---|
| 目标路径越出工作区边界或经由符号链接逃逸 | `TARGET_OUTSIDE_WORKSPACE` | `symbolId`, `file` |
| 目标路径非法或非 TypeScript 源码扩展名（支持 `.ts`/`.tsx`/`.mts`/`.cts`，排除 `.d.ts`） | `INVALID_TARGET_PATH` | `symbolId`, `file` |
| 目标路径与源文件相同 | `SAME_SOURCE_AND_TARGET` | `symbolId`, `file` |
| 目标路径与工作区现有文件存在大小写冲突（如 `src/Foo.ts` vs `src/foo.ts`） | `CASE_CONFLICT_PATH` | `symbolId`, `file`, `conflictingPath` |
| 目标文件已存在同名顶层声明或导入绑定 | `TARGET_SYMBOL_CONFLICT` | `symbolId`, `file`, `position` |
| 迁移后在静态模块依赖图中新引入循环依赖 | `CYCLE_INTRODUCED` | `symbolId`, `file`, `dependencyChain` |

### 2.5 跨项目边界、契约保护、语言能力与执行安全拒绝

| 场景 | 错误码 | 证据字段 |
|---|---|---|
| 对不支持原生变换的语言（Python、Go）调用 `moveSymbol`/`renameSymbol` | `CAPABILITY_UNSUPPORTED` | `languageId` |
| 单次补丁跨越 ≥ 2 个 `ProjectUnit.rootPath` 或与显式 `projectId` 冲突 | `CROSS_PROJECT_PATCH_BLOCKED` | `projectIds`, `files` |
| 修改跨项目共享契约（OpenAPI / Protobuf / SQL DDL）且未携带 `contract_impact:<assetPath>` 人工审批 | `CONTRACT_IMPACT_WARNING` | `assetPath`, `impactedProjectIds` |
| `preserveReExport: false` 时，消费者存在无法安全重写的引用模式 | `UNSAFE_REFERENCE_PATTERN` | `symbolId`, `file`, `position` |
| 传入的文件/计划指纹与磁盘实际 SHA-256 不一致 | `STALE_SOURCE_FINGERPRINT` / `STALE_FILE_FINGERPRINT` / `STALE_PLAN_FINGERPRINT` | `file` |
| `lock_behavior` 模式下试图修改非测试文件（TS 非 `*.test.*`/`tests/`；Python 非 `tests/`/`test_*.py`/`*_test.py`/`conftest.py`；Go 非 `*_test.go`） | `LOCK_BEHAVIOR_NON_TEST_FILE_FORBIDDEN` | `file` |
| 经 `platform/fs` 原子写入失败（自动逆序本地回滚） | `FS_WRITE_FAILED` | `file`, `writtenFilesBeforeFailure`, `localRollbackWarnings?` |
| 落盘后重读并重新解析受影响文件 AST 发现语法或 Python 缩进错误（自动逆序本地回滚） | `POST_WRITE_PARSE_FAILED` | `syntaxErrors` / `syntaxDiagnostics` (`file:line:column`) |
| 外部工具需加载目标仓库可执行配置文件（`.dependency-cruiser.{cjs,js,mjs}` / `knip.{ts,js,mjs,cjs}`）且未携带显式 `ExecutionAuthorization` | `EXECUTABLE_CONFIG_AUTH_REQUIRED` | `toolId`, `limitations`（0 spawn 拦截并透传顶层报告） |

---

## 3. TypeScript `renameSymbol` 支持范围

| 声明类型 | 支持条件 | 重命名后语义说明 |
|---|---|---|
| 顶层具名函数声明 (`function foo(...) {}`) | 无重载签名、无 `default` 导出、无 `declare`、无同名声明合并 | 严格通过 TypeScript Language Service 语义符号位置重命名（`findInStrings: false`, `findInComments: false`, `providePrefixAndSuffixTextForRename: true`），更新声明与全部跨文件语义引用 |
| 顶层具名类声明 (`class Foo {}`) | 无 `default` 导出、无 `declare`、无同名声明合并 | 同步更新类型位置与值位置引用及导入/导出 |
| 顶层接口声明 (`interface Foo {}`) | 同文件无声明合并、无 `declare` | 同步更新 `import type` / `export type` 及类型引用 |
| 顶层类型别名 (`type Foo = ...`) | 同文件无声明合并、无 `declare` | 同步更新 `import type` / `export type` 及类型引用 |
| 顶层单标识符变量声明 (`const`/`let`/`var foo = ...`) | 单声明、单标识符绑定、非 `default` 导出、无 `declare` | 同步更新跨文件值引用与导入/导出 |

---

## 4. 受限结构拆分与组合式微重构（`extract_function` / `split_module` / `decouple_class`）

> 所有结构拆分与组合变更均在单一受锁 Git Worktree 事务内执行，最终统一跑完完整必需门禁并配对基线驱动 `StructuralGoal` 验证（严格忽略调用方自报 baseline）。任何行为测试锁定（`lock_behavior`）必须作为**独立前置事务**完成，严禁与生产重构混在同一 `compositeChangeset`（否则预检直接返回 `CHANGESET_CONFLICT`）。

### 4.1 `extract_function`（受限原生函数提取）

- **支持范围**：顶层函数、单初始化器箭头/函数表达式、或非装饰/非重载类方法内的**单入口连续顶层语句**；显式输入参数由 TS 类型检查器推导（拒绝隐式 `any` / 不可表达类型 / 捕获外层泛型参数）；支持 `void`、单一活输出变量（`const`/`let`/既有局部变量）或尾部 `single_return`；完整保留局部风格（BOM/CRLF/引号/分号/缩进）与归属明确的注释。
- **真实 CLI 示例**：
  ```bash
  fasc refactor extract . \
    --symbol "sym:v1|src/pricing.ts|function|calculateOrderTotal" \
    --name computeDiscount \
    --start-line 9 --end-line 16 \
    --verify-complexity-drop \
    --allow-exec --json
  ```
- **Fail-Closed 不支持边界**：
  - 跨块 `break`/`continue`、非尾部早返回或裸 `return;`、`yield`、`await`、多于 1 个活输出、嵌套闭包写外层变量、写模块级变量、`this`/`super`/`arguments`/`new.target` → `UNSAFE_CONTROL_FLOW`
  - 动态 `this[key]`、`Reflect.*`、`new Proxy(...)`、`new Function(...)`、动态 `import()`、`Object.defineProperty` / `Object.setPrototypeOf` → `UNSAFE_DYNAMIC_USAGE`
  - 装饰类/装饰方法/装饰参数 → `UNSUPPORTED_DECORATOR`；方法或函数重载 → `UNSUPPORTED_FUNCTION_OVERLOAD`
  - 非连续/跨语句半截行范围 → `INVALID_EXTRACT_RANGE`；不可表达或退化为 `any` 的类型 → `EXTRACT_TYPE_INFERENCE_FAILED`；归属不明注释 → `COMMENT_OWNERSHIP_UNCLEAR`

### 4.2 `split_module`（高内聚模块拆分与破环）

- **推荐工作流**：先只读调用 `fasc slice` / MCP `get_refactor_slice` 获取 `advice.cohesiveClusters`、`cycleBreakHints` 与 `closureCandidates`（零写入），再用单 Worktree `compositeChangeset`（`intent: "split_module"`）组合 `moveSymbol`（可选 `closure: { includePrivateDependencies: true, maxSymbols }`）与兼容重导出补丁，并附加 `StructuralGoal(metric: "cycle_count" | "cross_boundary_edges")`。
- **真实 CLI / MCP 计划文件示例（`fasc refactor composite . --plan-file split.json --allow-exec --json` 或 MCP `apply_safe_refactor_step` 传入 `operation: "compositeChangeset"`）**：
  ```json
  {
    "intent": "split_module",
    "steps": [
      {
        "stepId": "extract-label-module",
        "transform": {
          "kind": "moveSymbol",
          "symbolId": "sym:v1|src/billing/monolith.ts|function|formatShipmentLabel",
          "targetFile": "src/billing/shipmentLabel.ts",
          "preserveReExport": false,
          "closure": { "includePrivateDependencies": true, "maxSymbols": 5 }
        }
      }
    ],
    "structuralGoal": {
      "intent": "split_module",
      "target": "sym:v1|src/billing/monolith.ts|function|formatShipmentLabel",
      "metric": "cycle_count"
    }
  }
  ```
- **Fail-Closed 不支持边界**：新引入静态依赖环 → `CYCLE_INTRODUCED`；共享私有依赖 → `SHARED_PRIVATE_DEPENDENCY`；模块级可变状态 → `MODULE_MUTABLE_STATE_BLOCKED`；未真正降环或纯改名/纯搬迁 → `STRUCTURAL_GOAL_UNMET`；删除行为致生产有效行数骤降（<25%）→ `STRUCTURAL_GOAL_UNMET`。

### 4.3 `decouple_class`（保守式无状态类职责提取）

- **支持范围（严格保守）**：首批**仅提取类中的无状态职责**（不读写 `this.<field>`、不调用 `super`、无装饰器/反射/隐式副作用的方法或纯计算子逻辑）到纯辅助函数/独立模块；原类方法保留为极薄委托或保持原公共签名，外部调用方与 Public API 零破坏。
- **强制两事务纪律**：当行为测试不足时，必须先独立执行 `mode: "lock_behavior"` 事务锁定表征测试，再执行独立的 `decouple_class` 生产变更事务；将两者混在同一 `compositeChangeset` 将被直接拒绝（`CHANGESET_CONFLICT`）。
- **真实 CLI / MCP 计划文件示例**：
  ```json
  {
    "intent": "decouple_class",
    "steps": [
      {
        "stepId": "extract-stateless-discount",
        "transform": {
          "kind": "extractFunction",
          "symbolId": "sym:v1|src/billing/orderBillingEngine.ts|class|OrderBillingEngine",
          "methodName": "evaluatePricing",
          "newFunctionName": "computeOrderDiscount",
          "startLine": 18,
          "endLine": 32
        }
      },
      {
        "stepId": "move-stateless-discount-module",
        "dependsOn": ["extract-stateless-discount"],
        "transform": {
          "kind": "moveSymbol",
          "symbolId": "sym:v1|src/billing/orderBillingEngine.ts|function|computeOrderDiscount",
          "targetFile": "src/billing/pricingPolicy.ts",
          "preserveReExport": false
        }
      }
    ],
    "structuralGoal": {
      "intent": "decouple_class",
      "target": "sym:v1|src/billing/orderBillingEngine.ts|class|OrderBillingEngine",
      "metric": "max_complexity",
      "extractedSymbols": [
        "sym:v1|src/billing/pricingPolicy.ts|function|computeOrderDiscount"
      ]
    }
  }
  ```
- **Fail-Closed 不支持边界**：
  - 读写 `this.<field>` 或调用 `super` 的有状态/继承方法 → `UNSAFE_CONTROL_FLOW`
  - 装饰类/装饰方法/装饰参数 → `UNSUPPORTED_DECORATOR`；动态 `this[key]` / `Reflect.*` / `new Proxy(...)` / `Object.defineProperty` → `UNSAFE_DYNAMIC_USAGE`
  - 仅把整个类换文件名（纯搬迁）却声明 `decouple_class` 降复杂度 → `STRUCTURAL_GOAL_UNMET` 拦截回滚
  - 破坏类公开方法签名或收窄可见性 → `PublicApiGate`（`BREAKING_PUBLIC_API_CHANGE`）拦截回滚

---

## 5. 诚实边界说明

- `src/languages/typescript/transforms/` 仅覆盖上述显式列出的 TypeScript 顶层声明、受限语句提取与静态可证明安全场景；其他复杂 TS 重构与全部 Python / Go 重构均通过 `apply_verified_patch` 或 `compositeChangeset` 在 4 门禁 Worktree 事务保护下执行。
- 写模块严禁被业务/入口层直接运行期导入（`no-direct-write-module-runtime-import`），所有落盘能力只能经 `composition/` 注入到受 Sandbox 保护的事务工作流中。
