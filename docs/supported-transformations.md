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

## 3. 诚实边界说明

- v1 仅覆盖上述显式列出的声明与静态可证明安全场景；未列出的复杂 TypeScript 特性默认拒绝。
- 本模块仅负责只读检查、纯规划与受控 AST 落盘；不直接调用 Git、验证门禁或外部测试命令。
