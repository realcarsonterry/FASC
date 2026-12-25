# Supported Transformations & Patching (v2.2)

> 本文档定义 `fasc` v2.2（TypeScript + Python + Go）的**通用受控补丁引擎（`src/modules/patching/`）**、**TypeScript 保守式原生 AST 原子变换引擎（`src/languages/typescript/transforms/`）**、**Python 保守式 Tier 0 原生 AST 变换引擎（`src/languages/python/transforms/`）**与 **Go 保守式 Tier 0 原生 AST 变换引擎（`src/languages/go/transforms/`）**的支持/拒绝矩阵与稳定错误码。所有不确定场景一律 **fail-closed 拒绝**，严禁“尽力改写”或隐式改变语义。

---

## 0. 三语言能力总览（TypeScript / Python / Go）

| 能力 | TypeScript | Python | Go | 说明 |
|---|---|---|---|---|
| `apply_verified_patch`（`refactor` / `lock_behavior`） | `supported` | `supported` | `supported` | 受控多文件补丁 + 爆炸半径/指纹校验 + 写后语法校验（TS 语法解析 / Python Tree-sitter WASM + AST 块级缩进校验 / Go Tree-sitter WASM 语法校验）+ 失败本地逆序回滚 + 4 门禁 Worktree 事务 |
| `moveSymbol`（原生原子 AST 移动） | `supported` | `partial` | `partial` | TS 支持顶层函数/接口/类型/单 `const` 变量及 opt-in 独占私有闭包/普通类；Python 支持同项目静态可解析模块间的独立顶层函数搬迁（保持导入顺序/缩进/注释/BOM/CRLF，自动更新相对/绝对/别名导入、包再导出与静态 `__all__`，可变状态/私有依赖/装饰器/循环导入/星号/动态反射/非顶层或未决消费者 fail-closed 提示回退 `verified_patch`）；Go 支持同包同构建约束的独立顶层函数搬迁（自动迁入/清理 import 并保留 `//go:build` 与注释，跨包/构建标签不兼容/`init()` 顺序风险/方法/反射等 fail-closed） |
| `renameSymbol`（原生语义重命名） | `supported` | `partial` | `partial` | TS 基于 Language Service 跨文件语义重命名；Python 支持 Tier 0 静态可绑定的顶层符号重命名（相对/绝对导入、别名保留、`__init__.py` 再导出、静态 `__all__`、LEGB 遮蔽保护；星号导入/动态属性/反射/装饰器/未解析或非顶层导入 fail-closed）；Go 支持 Tier 0 静态可证明的同包/跨包/测试/别名/接收者区分重命名（未决接收者/接口隐式实现/反射/cgo/dot-import/未决构建标签 fail-closed） |
| `extractFunction`（受限原生语句块提取） | `supported` | `unsupported` | `unsupported` | 仅支持单入口连续语句、显式输入、0 或 1 个可表达输出、无 `this`/`super`/装饰器/动态反射/跨块跳转/闭包写回；支持 `--verify-complexity-drop` |
| `compositeChangeset`（单 Worktree 原子组合重构：`extract_function` / `split_module` / `decouple_class`） | `supported` | `supported`（`verifiedPatch` / `moveSymbol` / `renameSymbol` 子步） | `supported`（`verifiedPatch` / `moveSymbol` / `renameSymbol` 子步） | 在单一受锁 Worktree 内按 DAG 顺序组合 `extractFunction` / `moveSymbol` / `renameSymbol` / `verifiedPatch` 并配对基线驱动 `StructuralGoal`；严禁与 `lock_behavior` / 测试文件编辑混批（`CHANGESET_CONFLICT`） |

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
| 对不支持原生变换的语言/操作（如非 TS 的 `extractFunction`、JS 的任何原生变换，或对 Python/Go 传入 TS 专用 `closure`/`allowPlainClass` 选项） | `CAPABILITY_UNSUPPORTED` / `TRANSFORM_UNSUPPORTED` | `languageId` / `symbolId` |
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

### 3.1 Go 保守式 Tier 0 原生变换（`renameSymbol` / `moveSymbol`）

- **Go `renameSymbol`（`partial`，Tier 0 纯 Tree-sitter + 唯一 `GoBuildSelection`）**：
  - 支持静态可证明的同包多文件、`_test.go`/`pkg_test`、import 别名、接收者类型区分方法、局部同名遮蔽与 CRLF/BOM/UTF-8 保真；导出符号受 `publicExportPolicy` 与 `PublicApiGate` 保护。
  - **Fail-Closed 拒绝**：未决构建标签（`UNSAFE_REFERENCE_PATTERN` / `BUILD_CONTEXT_UNRESOLVED`）、未决接收者/接口隐式实现/匿名嵌入/dot-import（`UNSAFE_REFERENCE_PATTERN`）、`reflect`/`import "C"`/`//go:linkname`/`//export`（`UNSAFE_DYNAMIC_USAGE`）、包级/方法/字段/局部变量捕获冲突（`SYMBOL_NAME_CONFLICT`）、`init`/`main`（`UNSUPPORTED_SYMBOL_KIND`）。
- **Go `moveSymbol`（`partial`，Tier 0 纯 Tree-sitter + 唯一 `GoBuildSelection`）**：
  - 首批仅支持**同包内独立顶层函数**（`func Foo(...)`）在同目录、同包且构建约束兼容的有效构建文件（已有或新建）间移动；自动迁入目标文件所需 imports、清理源文件不再使用的 imports，保持 `//go:build`、文件注释与 CRLF/BOM 原样；同包导出函数搬迁保持 Go 逻辑包 API 身份，合法通过 `PublicApiGate`。
  - **Fail-Closed 拒绝**：跨包目录/跨 `package`/`*_test.go` 与生产 `.go` 互移（`INVALID_TARGET_PATH`）、越出项目根（`OUTSIDE_PROJECT_BOUNDARY`）、源/目标构建标签或文件名平台后缀不兼容或 `runtime.Caller`（`POSITION_SENSITIVE_SEMANTICS_BLOCKED`）、未决构建标签/dot-import（`UNSAFE_REFERENCE_PATTERN`）、目标文件同名声明或 import 别名/包级符号遮蔽冲突（`TARGET_SYMBOL_CONFLICT`）、`init()`/包级 `var` 初始化顺序风险/blank import（`TOP_LEVEL_SIDE_EFFECT_BLOCKED`）、方法接收者/类型/常量/变量/`main()`（`UNSUPPORTED_SYMBOL_KIND`）、`reflect`/`import "C"`/`//go:embed`/`//go:linkname`/`//export`/无函数体桩声明（`UNSAFE_DYNAMIC_USAGE`）、归属不明注释（`COMMENT_OWNERSHIP_UNCLEAR`）、TS 专用选项 `closure`/`allowPlainClass`（`TRANSFORM_UNSUPPORTED`）。

### 3.2 Python 保守式 Tier 0 原生变换（`renameSymbol` / `moveSymbol`）

- **Python `renameSymbol`（`partial`，Tier 0 纯 Tree-sitter + `pythonModuleResolver`）**：
  - 仅支持静态可绑定的顶层符号（`function`/`class`/`constant`/`variable`），覆盖模块内定义与调用、相对导入（`from .mod import fn`）、绝对导入（`from pkg.mod import fn`/`import pkg.mod [as m]`/`from pkg import mod`）、导入别名保留（`from .mod import fn as alias` 仅改原导出名不改本地别名）、包 `__init__.py` 再导出、静态 `__all__` 字符串列表同步更新、LEGB 局部同名遮蔽保护及 BOM/CRLF 保真；导出符号受 `publicExportPolicy` 与 `PublicApiGate` 保护。
  - **Fail-Closed 拒绝**：星号导入 `from ... import *` / 未解析内部导入 / 非顶层延迟或条件导入 / 模块别名作为值逃逸 / 语法错误或扫描截断（`UNSAFE_REFERENCE_PATTERN`）、动态属性与反射（`getattr`/`setattr`/`delattr`/`hasattr`/`globals`/`locals`/`vars`/`__dict__`/`inspect`/`sys.modules`/`importlib.import_module`/`eval`/`exec`/PEP 562 `__getattr__`/自定义 `metaclass`/动态 `__all__` → `UNSAFE_DYNAMIC_USAGE`）、装饰器（`UNSUPPORTED_DECORATOR`）、类方法与 dunder 符号（`UNSUPPORTED_SYMBOL_KIND`）、重复或条件重定义（`UNSUPPORTED_DECLARATION_MERGING`）、顶层/消费者/`__all__`/局部捕获/内建名冲突（`SYMBOL_NAME_CONFLICT`）。
- **Python `moveSymbol`（`partial`，Tier 0 纯 Tree-sitter + `pythonModuleResolver`）**：
  - 首批仅支持静态可解析模块内的**独立顶层函数**（`def fn(...):`）移动到同项目目标 `.py` 模块（已有或新建），完整保持导入执行顺序、缩进、BOM/CRLF、归属明确的前置注释与 `from __future__ import annotations` 语义；自动迁入所需依赖导入（跨子包自动重算相对导入路径）、清理源文件不再使用导入、按 `preserveReExport` 控制源模块兼容再导出、自动更新显式消费者（相对/绝对导入、别名、多符号导入拆分、包 `__init__.py` 再导出、静态 `__all__` 增删），落盘后执行 Tree-sitter 无 `ERROR`/`MISSING` 与块级缩进/Tab 混用校验（任一失败本地逆序回滚含删除新建目标文件）。
  - **Fail-Closed 拒绝（全部提示可回退 `verified_patch`）**：模块级可变状态依赖与 `global`（`MODULE_MUTABLE_STATE_BLOCKED`）、源文件私有未导出依赖（`PRIVATE_DEPENDENCY_BLOCKED`）、装饰器（`UNSUPPORTED_DECORATOR`）、迁移后引入静态循环导入（`CYCLE_INTRODUCED`）、星号导入/未解析内部导入/非顶层导入/字符串前向注解/模块别名逃逸或 `preserveReExport: false` 下的模块属性消费（`UNSAFE_REFERENCE_PATTERN`）、动态属性与反射/`inspect`/`importlib`/`sys.modules`/`__dict__`/PEP 562 `__getattr__`/动态 `__all__`（`UNSAFE_DYNAMIC_USAGE`）、非顶层函数/类/方法/变量/常量/dunder（`UNSUPPORTED_SYMBOL_KIND`）、目标同名/内建遮蔽/导入绑定冲突（`TARGET_SYMBOL_CONFLICT`）、`__file__`/`__name__` 等位置敏感属性或 `from __future__ import annotations` 语义失配（`POSITION_SENSITIVE_SEMANTICS_BLOCKED`）、顶层可执行副作用语句（`TOP_LEVEL_SIDE_EFFECT_BLOCKED`）、归属不明注释/指令或含注释导入与 `__all__` 拆分（`COMMENT_OWNERSHIP_UNCLEAR`）、跨项目或生产↔测试越界/非法路径/大小写冲突（`OUTSIDE_PROJECT_BOUNDARY` / `INVALID_TARGET_PATH` / `CASE_CONFLICT_PATH` / `SAME_SOURCE_AND_TARGET`）、TS 专用 `closure`/`allowPlainClass`（`TRANSFORM_UNSUPPORTED`）。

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

- `src/languages/typescript/transforms/`、`src/languages/python/transforms/` 与 `src/languages/go/transforms/` 仅覆盖上述显式列出的保守式原生变换与静态可证明安全场景；超出上述边界的复杂 TS/Python/Go 重构均通过 `apply_verified_patch` 或 `compositeChangeset` 在 4 门禁 Worktree 事务保护下执行。
- 写模块严禁被业务/入口层直接运行期导入（`no-direct-write-module-runtime-import`），所有落盘能力只能经 `composition/` 注入到受 Sandbox 保护的事务工作流中。
