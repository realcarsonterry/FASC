# Supported Transformations (v1)

> 本文档定义 `refact-mcp` v1 保守式 AST 原子变换引擎（`src/modules/refactoring/`）的**支持/拒绝矩阵**与稳定错误码。所有不确定场景一律 **fail-closed 拒绝**，严禁“尽力改写”或隐式改变语义。

---

## 1. `moveSymbol` 支持范围（v1）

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

### 2.1 语法与声明形态拒绝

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
| 读写模块级 `let`/`var`，或修改模块级 `const` 可变集合/对象（属性/下标赋值、`delete`、`++`/`--`、`.push`/`.pop`/`.splice`/`.set`/`.add`/`.delete`/`.clear`/`.sort`/`.reverse`/`Object.assign` 等） | `MODULE_MUTABLE_STATE_BLOCKED` | `symbolId`, `file`, `position`, `dependencyChain` |

### 2.3 位置/运行时敏感语义与顶层副作用拒绝

| 场景 | 错误码 | 证据字段 |
|---|---|---|
| `import.meta`、`__dirname`、`__filename`、动态 `import()`、`require()`、`eval`、`new Function`、顶层 `await` | `POSITION_SENSITIVE_SEMANTICS_BLOCKED` | `symbolId`, `file`, `position` |
| 被移动 `const` 初始化器包含顶层副作用表达式（如函数调用、`new`、赋值），或源文件包含顶层副作用语句（移除依赖后可能改变求值副作用） | `TOP_LEVEL_SIDE_EFFECT_BLOCKED` | `symbolId`, `file`, `position` |

### 2.4 目标路径、重名冲突与静态循环依赖拒绝

| 场景 | 错误码 | 证据字段 |
|---|---|---|
| 目标路径越出工作区边界或经由符号链接逃逸 | `TARGET_OUTSIDE_WORKSPACE` | `symbolId`, `file` |
| 目标路径非法或非 TypeScript 源码扩展名（支持 `.ts`/`.tsx`/`.mts`/`.cts`，排除 `.d.ts`） | `INVALID_TARGET_PATH` | `symbolId`, `file` |
| 目标路径与源文件相同 | `SAME_SOURCE_AND_TARGET` | `symbolId`, `file` |
| 目标路径与工作区现有文件存在大小写冲突（如 `src/Foo.ts` vs `src/foo.ts`） | `CASE_CONFLICT_PATH` | `symbolId`, `file`, `conflictingPath` |
| 目标文件已存在同名顶层声明或导入绑定 | `TARGET_SYMBOL_CONFLICT` | `symbolId`, `file`, `position` |
| 迁移后在静态模块依赖图中新引入循环依赖（含 `preserveReExport: true` 产生的 `source -> target` 边、原文件自引用边、目标文件新增全部导入边（含 `target -> source`）及消费者更新边） | `CYCLE_INTRODUCED` | `symbolId`, `file`, `dependencyChain` |

### 2.5 引用形态、指纹与执行安全拒绝

| 场景 | 错误码 | 证据字段 |
|---|---|---|
| `preserveReExport: false` 时，消费者对原文件命名空间整对象传递/动态索引，或存在 `export * from` / `import x = require(...)` 无法安全重写 | `UNSAFE_REFERENCE_PATTERN` | `symbolId`, `file`, `position` |
| 传入的 `expectedSourceFingerprint` 与当前源文件 SHA-256 不一致 | `STALE_SOURCE_FINGERPRINT` | `symbolId`, `file` |
| `planFingerprint` 校验失败，或落盘前任意受影响文件磁盘指纹与计划不一致 | `STALE_PLAN_FINGERPRINT` | `symbolId`, `file` |
| 经 `platform/fs` 原子写入失败（先完成全部内存 AST 计算后再落盘，失败时上报已写文件列表，绝不伪报成功） | `FS_WRITE_FAILED` | `symbolId`, `file`, `writtenFilesBeforeFailure` |
| 落盘后重读并重新解析受影响文件 AST 发现语法诊断错误 | `POST_WRITE_PARSE_FAILED` | `symbolId`, `syntaxErrors` |

---

## 3. `renameSymbol` 支持范围（v1）

| 声明类型 | 支持条件 | 重命名后语义说明 |
|---|---|---|
| 顶层具名函数声明 (`function foo(...) {}`) | 无重载签名、无 `default` 导出、无 `declare`、无同名声明合并 | 严格通过 TypeScript Language Service 语义符号位置重命名（`findInStrings: false`, `findInComments: false`, `providePrefixAndSuffixTextForRename: true`），更新声明与全部跨文件语义引用 |
| 顶层具名类声明 (`class Foo {}`) | 无 `default` 导出、无 `declare`、无同名声明合并 | 同步更新类型位置与值位置引用及导入/导出 |
| 顶层接口声明 (`interface Foo {}`) | 同文件无声明合并、无 `declare` | 同步更新 `import type` / `export type` 及类型引用 |
| 顶层类型别名 (`type Foo = ...`) | 同文件无声明合并、无 `declare` | 同步更新 `import type` / `export type` 及类型引用 |
| 顶层单标识符变量声明 (`const`/`let`/`var foo = ...`) | 单声明（排除 `const a = 1, b = 2`）、单标识符绑定（排除解构）、非 `default` 导出、无 `declare` | 同步更新跨文件值引用与导入/导出 |

### 语义精确性与保真规则

- **保留别名与属性简写**：
  - 导入别名：`import { foo as myFoo }` → `import { newName as myFoo }`（局部别名 `myFoo` 保持不变）；
  - 导出别名：`export { foo as pubFoo }` → `export { newName as pubFoo }`；
  - 间接重导出：`export { foo } from "./mod"` → `export { newName as foo } from "./mod"`（保持重导出模块对外导出名与消费者兼容）；
  - 对象字面量属性简写：`{ foo }` → `{ foo: newName }`（运行时属性键 `"foo"` 保持不变）；
  - 命名空间解构：`const { foo } = ns` → `const { newName: foo } = ns`（读取新成员名且局部绑定名不变）。
- **绝不误改非语义位置**：严禁全局正则/文本替换；普通字符串字面量、模板字符串文本、注释内容及无关同名局部变量绝不会被修改。
- **跨平台行尾确定性**：计划内文本 span 统一以 LF 坐标序列化，落盘前验证每个 span 文本精确匹配且无重叠、按 `start` 倒序应用，并保留目标文件原有 LF/CRLF 行尾风格。
- **Public API 入口双层保护**：
  - 独立调用 `planRenameSymbol` 默认 `publicExportPolicy: "block"`：若目标符号经由入口文件（显式 `publicApiEntryFiles` 或自动发现 `src/index.ts`/`index.ts`）无别名公开导出（或经 `export *` 暴露），直接 fail-closed 拒绝并返回 `PUBLIC_API_RENAME_BLOCKED`；
  - 经由 `executeSafeRefactorStep` 执行时，当 `public_api` 门禁启用且为 `required`（默认策略）且未显式覆写为 `"block"` 时，使用 `publicExportPolicy: "defer_to_gate"` 在隔离 Worktree 中交由 `PublicApiGate` 真实对比并拦截回滚；若 `public_api` 门禁被关闭则自动退回 `"block"`，防止绕过。

### 3.1 `renameSymbol` 专属 Fail-Closed 拒绝矩阵

| 场景 | 错误码 | 证据字段 |
|---|---|---|
| 新标识符为空、含首尾空白、非法 TS 标识符、JS/TS 保留字、严格模式保留字或内建基础类型关键字 | `INVALID_NEW_NAME` | `symbolId` |
| 新名称与当前符号名相同（拒绝空操作） | `SAME_SYMBOL_NAME` | `symbolId`, `file`, `position` |
| 新名称与声明文件顶层声明/导入冲突、与无别名导入消费方顶层绑定冲突、引用点被内层词法作用域同名绑定捕获（shadow/capture），或引入新顶层名遮蔽现有外层/全局引用 | `SYMBOL_NAME_CONFLICT` | `symbolId`, `file`, `position` |
| 目标符号为入口文件无别名公开导出（或经 `export *` 公开）且策略为 `"block"` | `PUBLIC_API_RENAME_BLOCKED` | `symbolId`, `file`, `position` |
| 目标声明体包含 `eval()`、`Function()`、`new Function()` 或非字面量动态 `import(expr)` | `POSITION_SENSITIVE_SEMANTICS_BLOCKED` | `symbolId`, `file`, `position` |
| 目标声明使用 `Reflect.*`，消费方对源模块命名空间进行动态索引（`ns[expr]`）/整对象逃逸/CommonJS `import = require(...)`，或任一重命名位置越出工作区/发生 span 重叠 | `UNSAFE_REFERENCE_PATTERN` | `symbolId`, `file`, `position` |
| 默认导出、函数重载、声明合并、多变量/解构声明、`.d.ts`/ambient 声明、指纹漂移、写异常与写后语法破坏 | 复用第 2 节全部稳定错误码 | 同第 2 节 |
| 受影响文件（声明文件或任一消费方文件）存在关联的 `dynamic_import`/`eval_call`/`new_function` `blocking` unknown | `BLOCKING_UNKNOWN_REQUIRES_APPROVAL`（Workflow Preflight） | `approvals` 评估明细 |

---

## 4. 诚实边界说明

- v1 仅覆盖上述显式列出的顶层声明与静态可证明安全场景；未列出的复杂 TypeScript 特性（成员方法/局部变量级重命名、声明合并、重载、动态反射等）默认拒绝。
- 本模块仅负责只读检查、纯规划与受控 AST 落盘；不直接调用 Git、验证门禁或外部测试命令。
