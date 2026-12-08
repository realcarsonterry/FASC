# Supported Transformations & Patching (v2.0)

> 本文档定义 `fasc` v2.0（TypeScript + Python）的**通用受控补丁引擎（`src/modules/patching/`）**与 **TypeScript 保守式原生 AST 原子变换引擎（`src/languages/typescript/transforms/`）**的支持/拒绝矩阵与稳定错误码。所有不确定场景一律 **fail-closed 拒绝**，严禁“尽力改写”或隐式改变语义。

---

## 0. 语言维度总览（TypeScript vs Python）

| 能力 | TypeScript | Python | 说明 |
|---|---|---|---|
| `apply_verified_patch`（`refactor` / `lock_behavior`） | `supported` | `supported` | 受控多文件补丁 + 爆炸半径/指纹校验 + 写后语法校验（TS 语法解析 / Python Tree-sitter WASM + AST 块级缩进校验）+ 失败本地逆序回滚 + 4 门禁 Worktree 事务 |
| `moveSymbol`（原生原子 AST 移动） | `supported` | `unsupported` | Python 调用直接 fail-closed 返回 `CAPABILITY_UNSUPPORTED`，请统一使用 `apply_verified_patch` |
| `renameSymbol`（原生语义重命名） | `supported` | `unsupported` | Python 调用直接 fail-closed 返回 `CAPABILITY_UNSUPPORTED`，请统一使用 `apply_verified_patch` |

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
| 迁移后在静态模块依赖图中新引入循环依赖（含 `preserveReExport: true` 产生的 `source -> target` 边、原文件自引用边、目标文件新增全部导入边及消费者更新边） | `CYCLE_INTRODUCED` | `symbolId`, `file`, `dependencyChain` |

### 2.5 引用形态、指纹、语言能力与执行安全拒绝

| 场景 | 错误码 | 证据字段 |
|---|---|---|
| 对不支持原生变换的语言（如 Python）调用 `moveSymbol`/`renameSymbol` | `CAPABILITY_UNSUPPORTED` | `languageId` |
| `preserveReExport: false` 时，消费者对原文件命名空间整对象传递/动态索引，或存在 `export * from` / `import x = require(...)` 无法安全重写 | `UNSAFE_REFERENCE_PATTERN` | `symbolId`, `file`, `position` |
| 传入的 `expectedSourceFingerprint` / `expectedBeforeFingerprint` 与当前源文件 SHA-256 不一致 | `STALE_SOURCE_FINGERPRINT` / `STALE_FILE_FINGERPRINT` | `file` |
| `planFingerprint` 校验失败，或落盘前任意受影响文件磁盘指纹与计划不一致 | `STALE_PLAN_FINGERPRINT` | `file` |
| `lock_behavior` 模式下试图修改非测试文件（TS 非 `*.test.*`/`tests/`；Python 非 `tests/`/`test_*.py`/`*_test.py`/`conftest.py`） | `LOCK_BEHAVIOR_NON_TEST_FILE_FORBIDDEN` | `file` |
| 经 `platform/fs` 原子写入失败（先完成全部内存计算后再落盘，失败自动逆序本地回滚，绝不伪报成功） | `FS_WRITE_FAILED` | `file`, `writtenFilesBeforeFailure`, `localRollbackWarnings?` |
| 落盘后重读并重新解析受影响文件 AST 发现语法或 Python 缩进错误（自动逆序本地回滚） | `POST_WRITE_PARSE_FAILED` | `syntaxErrors` / `syntaxDiagnostics` (`file:line:column`) |

---

## 3. TypeScript `renameSymbol` 支持范围

| 声明类型 | 支持条件 | 重命名后语义说明 |
|---|---|---|
| 顶层具名函数声明 (`function foo(...) {}`) | 无重载签名、无 `default` 导出、无 `declare`、无同名声明合并 | 严格通过 TypeScript Language Service 语义符号位置重命名（`findInStrings: false`, `findInComments: false`, `providePrefixAndSuffixTextForRename: true`），更新声明与全部跨文件语义引用 |
| 顶层具名类声明 (`class Foo {}`) | 无 `default` 导出、无 `declare`、无同名声明合并 | 同步更新类型位置与值位置引用及导入/导出 |
| 顶层接口声明 (`interface Foo {}`) | 同文件无声明合并、无 `declare` | 同步更新 `import type` / `export type` 及类型引用 |
| 顶层类型别名 (`type Foo = ...`) | 同文件无声明合并、无 `declare` | 同步更新 `import type` / `export type` 及类型引用 |
| 顶层单标识符变量声明 (`const`/`let`/`var foo = ...`) | 单声明、单标识符绑定、非 `default` 导出、无 `declare` | 同步更新跨文件值引用与导入/导出 |

### 语义精确性与保真规则

- **保留别名与属性简写**：导入别名、导出别名、间接重导出、对象字面量属性简写（`{ foo }` → `{ foo: newName }`）与命名空间解构均保真重写。
- **绝不误改非语义位置**：普通字符串、模板字符串文本、注释与无关同名局部变量绝不被修改。
- **跨平台行尾确定性**：span 统一按 LF 坐标序列化并保留目标文件原有 LF/CRLF 行尾风格。
- **Public API 入口双层保护**：独立调用默认 `publicExportPolicy: "block"`（返回 `PUBLIC_API_RENAME_BLOCKED`）；经 `executeSafeRefactorStep` 执行且 `public_api` 门禁启用为 `required` 时交由 `PublicApiGate` 在 Worktree 中实测拦截回滚。

---

## 4. 诚实边界说明

- `src/languages/typescript/transforms/` 仅覆盖上述显式列出的 TypeScript 顶层声明与静态可证明安全场景；其他复杂 TS 重构与全部 Python 重构均通过 `apply_verified_patch` 在 4 门禁 Worktree 事务保护下执行。
- 写模块严禁被业务/入口层直接运行期导入（`no-direct-write-module-runtime-import`），所有落盘能力只能经 `composition/` 注入到受 Sandbox 保护的事务工作流中。
