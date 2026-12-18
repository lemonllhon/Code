# LSP 语义可靠性与诊断证据一致性修复规范

关联规格：[离线取证周期](lsp-evidence-cycle.md)、[LSP 增强执行方案](lsp-agent-enhancements-2026-12-15.md)、[LSP 依赖监视的复用边界](lsp-dependency-coverage.md)。

## 1. 背景与目标

针对 `6.6.11` 的复测识别出四类影响 AI 判断与代码修改安全性的语义缺陷：

1. **跨文件与跨语言诊断一致性与证据定级**：多文件扫描中途发生前序文件或工作区依赖变更时未做整次扫描级复核，或跨语言槽位逐个异步 `verifySource()` 期间前序语言槽位被外部写入触发 `fs.watch` 失效却未在全部异步复核结束后做全量租约同步复查，导致过期结果建立错误基线并输出 A 级 `verified-delta` 证据；Windows 同文件大小写异名路径重复统计；单文件超过 50 条诊断时跨文件汇总分页丢失后续条目。
2. **语义重命名与补丁落盘正确性**：
   - TypeScript / JavaScript / Vue 重命名未校验作用域遮蔽、引用绑定漂移、类/接口继承体系成员意外覆盖（如 `Derived.other` 改为 `Base.calcValue` 或反之）、类型声明改成内置关键字类型（如 `type Pending` 改为 `string`）及保留字语法合法性；
   - Vue SFC 非脚本区掩码替换使用 `/u` 正则将代理对字符（如 Emoji `😀`、生僻字 `𠮷`）折叠为单个空格，造成后续 `<script>` UTF-16 偏移漂移并静默跳过安全检查；
   - 对象解构属性简写（`{ value }: Options` 展开为 `{ count: value }: Options`）与导入/导出简写展开时混淆属性符号与局部变量符号，导致合法重构被误拒；
   - Python（`basedpyright`）重命名仅拦截硬保留字，缺少词法作用域（LEGB）遮蔽与闭包变量捕获校验；
   - 单行上下文 hunk 在同文件重复代码块中命中错误位置；`workingDirectory` 位于子目录时 `ApplyPatch` 按当前子目录解析基于 `workspaceRoot` 生成的语义补丁路径。
3. **依赖监视完整性**：随包 `css` 服务反向索引读取 Vue 组件自 `node_modules` 导入的类型声明，但未启用 `watchNodeModulesTypes`；Python 快照与监视器跳过 `__pycache__` 目录，遗漏显式导入的 `.py` / `.pyi` 源码修改。
4. **查询输出完整性**：`signatureHelp` 对签名标签执行 512 字符静默截断且未标记 `partial` / `truncated: true`。

## 2. 状态所有者与时序边界

| 领域                         | 唯一状态所有者                                                                                                  | 职责与不变量                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 槽位代次、监视修订与源码复核 | `LspManager` / `ServerSlot`（`adapters/src/lsp`）                                                               | 持有 `generation`、`SlotFileChangeTracker.revision`、`pendingResolutions` 与 `assertTargetFileUnchanged`。通过 `LspDeliveryLease` 向调用方暴露只读复核契约，不泄漏连接或全文缓存。                                                                                                                                                                                                                    |
| 跨文件扫描会话基线与分页汇总 | `workspaceScan`（`core/src/tool/handlers/workspace-scan.ts`）                                                   | 整次扫描期间持有所有子查询的 `LspDeliveryLease` 与 `sourceHash`；扫描结束先复核权限，再完成全部租约异步 `verifySource()`，最后在零后续 `await` 的同步屏障中一次性校验全部跨语言租约 `isCurrent()`，任一失效即拒绝以 `source_changed` 建立基线或输出 A 级证据。按目标文件系统真实规范路径合并同文件输入，并对单文件诊断分页拉取完整集合后再统一排序切片。                                              |
| 重命名安全性与唯一差异块生成 | `edit-preview` / `edit-preview-patch` / `rename-safety` / `rename-ts-*` / `rename-python`（`adapters/src/lsp`） | `previewRename` 生成预览前执行失败闭合（fail-closed）校验：Vue 掩码严格按 UTF-16 码元一对一替换；TS/JS/Vue 校验保留字、内置类型名声明上下文、类与接口上下游继承成员覆盖冲突、编辑点符号绑定等价（兼容对象解构与导入/导出简写展开）及未编辑同名标识符零捕获；Python 按 LEGB 词法作用域校验参数/局部变量/闭包捕获一致性；`edit-preview-patch` 自动选取唯一 `@@ <header>` 锚点或扩展上下文确保唯一定位。 |
| 语义补丁路径解析与写域准入   | `apply-patch` / `write-scope`（`core/src`）                                                                     | 携带 `semantic` 元数据的补丁操作路径固定按 `workspaceRoot` 解析，与 `edit-preview` 生成契约保持单一路径基准；`semantic.file_path` 兼容 `workingDirectory` 相对路径与 `workspaceRoot` 相对路径，均须通过 `allowLspRead` 与 HMAC `previewDigest` 复核。                                                                                                                                                 |
| 样式与 Python 依赖失效       | `SlotFileChangeTracker` / `pythonSnapshot` / `style-links`                                                      | `css` 服务启用 `watchNodeModulesTypes: true`，并在 Windows 下统一 `style-links` 依赖键大小写；`basedpyright` 监视并快照哈希 `__pycache__` 内的 `.py` / `.pyi` 源文件（忽略 `.pyc` 字节码噪音）。                                                                                                                                                                                                      |
| 签名与成员裁剪元数据         | `queryAgentLookup`（`adapters/src/lsp/agent-lookup.ts`）                                                        | 签名标签上限提升至 `4096` UTF-16 字符（完整覆盖长参数列表与返回类型）；任何字段发生本地长度裁剪时同步标记 `status: "partial"`、`truncated: true`、`reasons: ["output_limit"]`。                                                                                                                                                                                                                       |

### 跨文件扫描共享租约与证据裁决时序

```mermaid
sequenceDiagram
    participant C as CLI (workspaceScan)
    participant L as LiveUserLsp / LspManager
    participant S as ServerSlot & Watcher
    participant D as 目标文件系统

    C->>D: 解析规范路径并按真实文件身份去重
    loop 每个受检文件（含单文件 >50 条续页）
        C->>L: query(diagnostics, includeSourceHash, retainDelivery)
        L->>S: 执行查询并绑定 settledGeneration / watchRevision / sourceHash
        S-->>L: LspResult + DeliveryCheck
        L-->>C: 移交未释放的 LspDeliveryLease（保持在 pendingResolutions 中监听变更）
    end
    Note over C,S: 跨语言/跨文件扫描（如 a.ts + b.json）期间或终态异步读盘期间任一已扫文件变更
    C->>C: 阶段 1：异步复核 allowLspRead 与全部 lease.verifySource()
    C->>C: 阶段 2（零后续 await 同步栅栏）：一次性校验全部跨槽位 lease.isCurrent()
    alt 任一已扫描文件磁盘摘要、监视修订或槽位代次变化
        C->>L: finally 释放全部 lease
        C-->>C: 抛出 source_changed（不写 ticket.scan 基线，不出具 A 级证据）
    else 全部文件快照与槽位代次一致且无 partial 原因
        C->>L: finally 释放全部 lease
        C-->>C: 计算 comparison 并写入新基线，模型层按完整对比评定 A 级证据
    end
```

桌面 `desktop-continuous` 实时流与手机 Web `web-remote-replayable` 恢复链路继续消费同一份已提交工具输出与 `evidence` 数组，不在传输层或客户端另存第二份诊断基线。

## 3. 产品规则与验收场景

### 3.1 诊断一致性、分页与去重

1. **整次扫描与跨语言终态原子有效性**：在扫描同语言 `[a.ts, b.ts]` 或跨语言 `[a.ts, b.json]` 期间，无论是在后序文件查询期间还是在后序租约异步 `verifySource()` 期间前序文件 `a.ts` 被外部改写并触发对应语言槽位 `fs.watch` / `notifyFilesChanged` / `invalidate`，全部异步复核完成后的全量同步 `isCurrent()` 栅栏均必须捕获失效并以 `source_changed` 拒绝交付，不得产出 `resolved` 计数、`ticket.scan` 基线或 A 级证据；紧随其后的下一次完整扫描不得将原错误误计为 `added`。
2. **文件身份去重**：`workspaceDiagnostics` 对传入的 `files`（如 Windows 下的 `["a.ts", "A.ts"]`）按真实文件身份（规范相对路径）去重，仅计为 1 个受检文件、仅统计 1 份诊断并在修复后报告 `resolved: 1`；大小写敏感文件系统上的两个独立文件仍分别保留。
3. **跨文件完整分页**：当单个文件包含超过 50 条诊断（如 70 条）时，`workspaceScan` 自动拉取该文件后续诊断页（校验同文件跨页 `sourceHash` 一致），`workspaceDiagnostics` 首页与 `offset` 续页能够完整遍历全部 70 条诊断，不因单文件 50 条分页上限丢失尾部错误；仅因单文件内部分页产生的 `location_limit` 在续页拉齐后不得误标 `workspace_incomplete`。

### 3.2 语义重命名与补丁应用

4. **TS/JS/Vue 作用域遮蔽、UTF-16 对齐与失败闭合**：
   - Vue SFC 非 `<script>` 区域按 UTF-16 码元逐单元替换为空格（保留 `\r` / `\n`），确保脚本前含 Emoji（`😀`）或扩展区汉字（`𠮷`）等代理对时脚本偏移零漂移；
   - 非注释/字符串字面量的代码标识符编辑点若在修改后无法匹配到合法 `Identifier` 节点（如退化为类型关键字或偏移异常），一律失败闭合以 `unsupported_operation` 拒绝，禁止静默跳过；
   - 所有被重命名位置在修改前后的符号等价关系与声明数必须保持不变，且修改后不得有任何未编辑的同名标识符新绑定到被重命名符号。
5. **保留字、内置类型名与上下文语法预检**：按目标语言拒绝硬保留字作为重命名目标；在 TypeScript / JavaScript / Vue 中结合声明上下文与语义冲突诊断（含 `TS2457` 等），拒绝将类型别名、接口、类、枚举或类型参数重命名为 `string`、`number`、`any`、`unknown`、`never` 等内置类型名，拒绝 `function calc(class: number)` 等非法声明，同时保留对象属性名 `{ class: 1 }`、`{ string: "x" }` 等合法位置的重命名能力。
6. **类与接口继承成员覆盖防护**：在 TypeScript / JavaScript / Vue 中重命名类或接口的实例/静态成员（方法、属性、访问器、参数属性）时，向上检查所属类/接口的父类与实现接口、向下检查工程程序内的派生类与子接口；凡目标名称在继承链上下游已存在非本次共同重命名的独立成员（例如 `Derived.other` 重命名为父类已有的 `calcValue`，或 `Base.other` 重命名为子类已有的 `calcValue`），均以 `unsupported_operation` 拒绝，防止零诊断下静默改变多态派发行为；既有重写族整体改名（父类与子类同名方法同步改名）保持放行。
7. **解构与导入导出简写属性重命名兼容**：当类型/接口属性重命名触发对象解构简写展开（如 `{ value }: Options` 展开为 `{ count: value }: Options`）或折叠，以及 `import` / `export` 说明符简写展开时，安全检查按实际被改名的语法角色（属性符号 vs 局部绑定变量符号）精确比对符号等价关系，合法解构属性重命名正常生成并应用补丁，同时局部变量重命名（`{ value }` 展开为 `{ value: count }`）仍继续接受作用域遮蔽校验。
8. **Python 词法作用域遮蔽与闭包捕获校验**：在纯 TypeScript 内置分析器中按 Python 3 LEGB 规则（区分模块、类体不向嵌套函数闭合、函数/lambda 参数与默认值外层求值、推导式首层迭代器外层求值、`global` / `nonlocal`、解包赋值、`with`/`except`/`for`/`import`/`match` 绑定，排除 `.attr` 属性访问与调用关键字参数标签）比对 `.py` / `.pyi` 重命名前后的词法绑定；拦截外层参数/变量遮蔽内层闭包参数（如 `calc(user)` 在含 `def f(id): return user + id` 时重命名为 `id`）及反向捕获。
9. **重复代码块唯一 hunk**：当目标文件存在多个相同局部代码块（如两个函数具有相同局部变量代码段）时，`edit-preview` 生成的补丁必须通过唯一前置 `@@ <contextHeader>` 或扩展上下文行保证 `applyPatchHunks` 精确命中目标块，不再出现重命名第二个函数局部变量时摘要不匹配报错。
10. **子目录工作路径一致性**：当会话 `workingDirectory` 位于项目子目录（如 `project/src`）而 `workspaceRoot` 为 `project` 时，带 `semantic` 的 `ApplyPatch`（及子智能体 `write-scope` 准入）统一按 `workspaceRoot` 解析补丁内 `*** Update File: src/a.ts` 路径，成功完成预检与写入。

### 3.3 依赖监视与输出完整性

11. **Vue 样式 `node_modules` 类型失效**：`css` 服务启用 `watchNodeModulesTypes: true` 且 Windows 下 `style-links` 依赖表统一路径大小写；修改 `node_modules` 内被 Vue `<script setup>` 相对导入的 `.d.ts` / `.ts` 类型后（无论是 `fs.watch` 还是 `notifyFilesChanged`），再次查询样式引用立即反映新类名候选。
12. **Python `__pycache__` 源码依赖失效**：`pythonSnapshot` 与 `basedpyright` 监视配置不再忽略 `__pycache__` 目录下的 `.py` / `.pyi` 源文件；修改被导入的 `__pycache__/*.py` 返回类型后，复用连接立即失效重建并返回最新类型与诊断。
13. **长签名完整输出与裁剪标记**：40 参数 TypeScript 函数的 `signatureHelp` 完整保留全部参数与返回类型，返回 `status: "ok"`、`truncated: false`；超出 `4096` 字符上限的超长签名或超 `512` 字符的文档裁剪时，准确返回 `status: "partial"`、`truncated: true`、`reasons: ["output_limit"]`。

---

## Round 3 修复设计（LCode 6.6.11，2026-12-17）

本轮修复将此前按局部启发式放行的边界统一收口为**可证明语义等价才允许安全重构、无法完整验证时显式降级或 fail-closed 拒绝**，并统一本地与跨成员路由目标的扫描租约、文件身份、分页契约和协议上限。

### 1. TypeScript 工程范围、标准库与内建基类（缺陷 1、2）

- **状态与配置真源**：优先从工作区 `tsconfig.json` / `jsconfig.json`（沿 `ts.findConfigFile` + `ts.parseJsonConfigFileContent` 解析 `extends`、`paths`、`baseUrl`、`lib` 等）与工作区全量 TS/JS 文件发现收集程序边界，移除深度 4 与 `seedPaths + 24` 的静默截断。
- **标准库加载**：从当前解析到的 `typescript` 包目录加载并按 `(libDir, fileName, languageVersion)` 内存缓存 `lib*.d.ts`，停止固定使用 `noLib: true`；当无法加载标准库或发现/读取命中预算上限导致 `incomplete = true` 时，显式记录不完整原因。
- **Fail-Closed 边界**：对于类/接口/导出成员或跨文件符号重命名，若程序发现、磁盘读取或任意涉及的 `extends` / `implements` 基类符号无法解析（`incomplete` 或 unresolved heritage），明确以 `unsupported_operation` 拒绝放行；纯函数体内局部私有变量重命名仍可在无跨文件依赖时快速通过。
- **内建原型与对象字面量防护**：校验重命名后类/接口成员是否意外覆盖 `extends`/`implements` 基类成员（含标准库 `Array`、`Error` 等）及隐式运行时原型成员（实例成员对应 `Object`，静态成员对应 `Function`）；禁止将对象字面量属性名/简写属性/方法/访问器重命名为 `__proto__`。

### 2. Vue SFC 解析与模板作用域校验（缺陷 3、4）

- **独立状态less SFC/HTML 词法扫描（`rename-vue.ts`）**：按标签与属性词法解析 `.vue` 块与属性，支持 `</script >` 尾随空白、HTML 注释、嵌套 `<template>` 及精确属性名匹配（区分 `src=` 与 `data-src=`），不再依赖易错正则。
- **统一模板与脚本作用域图**：将 inline `<script>` / `<script setup>` 块与 HTML `<template>` 中的 `v-for`、`v-slot`/`#`/`slot-scope`、`v-if`/`v-else-if`/`v-show`、`:` / `v-bind`、`@` / `v-on`、`v-model` 及 `{{ ... }}` 表达式按 Vue 作用域规则（含 `v-if` 高于 `v-for` 优先级、可迭代表达式位于外层作用域）投影并记录精确双向 UTF-16 偏移映射，接入同一 TypeScript `Program` 进行等价性与绑定捕获校验。
- **Fail-Closed 边界**：对外部 `src` 脚本、非 HTML 模板（如 `lang="pug"`）、非 JS/TS 脚本、`<style>` 中编辑或无法安全映射的 `.vue` span，直接拒绝而非跳过校验。

### 3. Python 作用域、原始 f-string、推导式与异常捕获（缺陷 5、6）

- **词法与表达式语法准确性**：
  - `r`/`R` 原始 f-string 中 `\` 仅保护紧邻同型引号闭合而不吞掉 `\{` 插值起始；
  - `lambda` 参数默认表达式归属外层作用域，函数体在 `,`、`)`、`]`、`}` 等外层定界符及推导式子句边界准确收束，既消除 `[user, lambda value: value, value][2]` 漏检，也消除合法 `lambda`/`with` 误拒；
  - 推导式内海象运算符 `:=` 校验所有外层未跨非推导式函数的 `compTargets`（禁止重绑定推导式迭代变量，且禁止在类体推导式内非法使用 `:=`）；
- **完整符号解析语义**：
  - 所有标识符符号键统一做 Unicode `NFKC` 归一化；
  - `global x` 同步向模块作用域登记定义，捕捉对 `len` 等内建名的全局遮蔽；
  - 校验 `nonlocal x` 必能在外层非模块、非类作用域找到绑定；
  - 识别类体私有名称改写（`__x` ↔ `_Class__x`）、类体内定义顺序（`LOAD_NAME`）与方法调用无参 `super()` 时隐式捕获 `__class__` cell（定义或重命名为 `__class__` 会破坏 `super()`）；
  - 无法安全验证的动态/畸形语法明确 fail-closed 拒绝。

### 4. 工作区诊断跨成员路由、稳定分页与目标文件身份（缺陷 7、8、9、10）

```text
Caller (workspaceScan)               Routed LSP / FS Proxy              Target ProjectNativeServer
  │                                        │                                      │
  ├─ realpath(abs) ───────────────────────┼── fileSystemPort.realpath(abs) ────► │ target node realpath (no host fallback)
  ├─ lsp.capabilities({negotiate:true}) ──┼── probe target capabilities ────────► │ { scanLease: true, ... }
  ├─ lsp.query(q, {onMeta, retainScan}) ──┼── retain target LspDeliveryLease ───► │ hold lease in scanLeases[scanId]
  │   ◄─ result + meta ───────────────────┼── forward meta ─────────────────────┤
  ├─ onMeta(meta) ◄───────────────────────┘                                      │
  ├─ final verify (verifyScan + release) ─┼── target serial + parallel + sync ──► │ check files + slot.isCurrent()
  │                                                                               │ mutation during B re-read -> source_changed
```

- **单一所有权与远程目标租约（缺陷 7）**：
  - 诊断租约与 `serverId` 元数据的单一所有者为目标端 `ProjectNativeServer` 持有的 `LspPort` / `ServerSlot`。
  - `project-routing-lsp.ts` 与 `project-native-lsp.ts` 透传 `meta`（调用 `opts?.onMeta`）并支持按能力协商的 `scanLease` 会话：`lsp.query` / `lsp.queryBatch` 在目标端以扫描会话 ID 保留真实 `LspDeliveryLease`，扫描结束时由目标端原子执行串行重校验、并发终审与同步 `isCurrent()` 确认并在 `finally` 释放。
  - 若目标不支持 `scanLease` 而走 `verifyFallbackScannedSnapshots`，当文件数大于 1 时执行双重交叉复核以捕捉复核 B 期间对 A 的外部并发修改；同时在无真实目标租约时保留 `workspace_incomplete`，避免未受保护降级输出虚假 A 级结论。
- **目标端文件身份（缺陷 9）**：
  - 在 `FileSystemPort` 与 `projectNativeOperationSchema` / `ProjectNativeServer` 中新增 `realpath` 操作；`createScanTargetResolver` 通过 `context.fileSystemPort.realpath` 在目标文件系统解析规范路径。只要存在 `context.remoteSessionId`、`context.fileSystemPort` 或 `context.lspMemberId`，绝不回落到执行端 `node:fs/promises.realpath`。
- **稳定排序分页与协议上限统一（缺陷 8、10）**：
  - `Report.finish()` 先对所有诊断项做规范排序，再执行 `offset` 切片、`MAX_DIAGNOSTICS`（50）与字节上限截断。
  - `workspaceScan` 对单文件多页诊断按全字段规范键去重、校对首尾页总数一致并做规范排序；若页间出现重复或计数漂移，标为 `workspace_incomplete` 并拒绝形成 A 级结论。
  - 从 `@lcode/shared` 导出 `LSP_MAX_OFFSET = 10_000` 并作为 `workspaceScan` 单文件分页采集硬边界，翻页前检查避免请求 `offset > 10_000` 触发 `protocol_error`。

---

## Round 4 修复设计（跨语言 TS↔Vue 完整性、AST 导入搜索、Vue 多文档与 Tailwind Monorepo，2026-12-17）

本轮聚焦混合前端仓库（如 Vue + TypeScript + JavaScript + Tailwind Monorepo）中的**结果完整性**与**多文档/单仓边界**问题：

### 1. TS ↔ Vue 跨语言引用与重命名聚合及覆盖完整性（P1-001）

```text
TS/JS findReferences / impact / previewRename / incomingCalls
  ├─ 工作区无 .vue 文件 ──────────► TypeScript 主服务直出（零额外开销）
  └─ 工作区含 .vue 文件（或扫描超限）
       ├─ Vue 服务可用 ───────────► 路由至多文档 vue-lsp（ts.server.Session + @vue/typescript-plugin）
       │                            ├─ 读取同一 tsconfig 路径别名（@helpers/*、~/* 等）
       │                            ├─ 按需补充打开 AST 命中的未收录 .vue 候选组件（退出时统一 didClose）
       │                            └─ 返回统一跨语言引用与重命名编辑，并通过 assertSafeRename 校验
       └─ 后置跨语言覆盖核验（TS 与 Vue 路径通用）
            ├─ 所有候选 .vue 已覆盖且未超预算 ──► status: "ok"
            └─ Vue 服务缺失 / 扫描超限 / 存在未覆盖候选 .vue：
                 ├─ 引用/影响类 ──► status: "partial", reasons += "workspace_incomplete"
                 └─ previewRename ─► status: "partial", reasons += "workspace_incomplete"，
                                     剥离 preview.patch 与 preview.digest（禁止执行）；
                                     ApplyPatch 同步校验 status === "ok" && !reasons?.length。
```

- **单一语义真源**：不通过文本搜索直接生成重命名编辑；语义编辑严格来自 `ts.server.Session + @vue/typescript-plugin`，AST 扫描仅用于候选发现与覆盖完整性审计。
- **重命名上限透明化（P2）**：`edit-preview.ts` 超过单次 20 文件、200 处编辑或 16 KB 补丁上限时，明确返回包含具体上限说明的 `unsupported_operation` 拒绝消息。

### 2. `link:vue` / `link:react` 多行导入 AST 解析（P1-002）

- 新增 [link-imports.ts](apps/lcode-cli/packages/adapters/src/lsp/link-imports.ts)，使用 `ts.createSourceFile`（不创建 `Program`）+ `projectVueScript`（精确 UTF-16 偏移）解析单行与多行 `import { ... }`、`import type`、`as` 别名、默认导入、命名空间导入、`export { ... } from` 再导出及动态 `import(...)`，排除注释与普通字符串字面量。
- 保留文件级文本预过滤，并增加按 `(filePath, sourceHash)` 索引的有界 LRU 缓存（最多 512 份），确保同版本文件只解析一次、改盘即失效。
- 单行与多行等价导入返回一致的符号集合与精确 UTF-16 坐标（兼容 CRLF/LF、中文、Emoji 与双 `<script>` 块）。

### 3. Vue 语言服务多文档状态与边界修复（P2）

- [scripts/vue-lsp/server.cjs](scripts/vue-lsp/server.cjs) 将单变量 `opened` 改造为按 URI 索引的 `Map<uri, DocState>`，同时支持 `.vue` 与 `.ts`/`.tsx`/`.mts`/`.cts`/`.js`/`.jsx`/`.mjs`/`.cjs` 文档；会话重建时同步恢复全部已打开文档。
- `onDidChangeTextDocument` 先完整校验 URI、版本号单调性与全量变更结构，再提交状态与调用 `tsserver` `change`；任何异常变更或 `change` 失败均保留原文档状态而不静默清空。
- [scripts/vue-lsp/handlers.cjs](scripts/vue-lsp/handlers.cjs) 的 `onReferences` 严格响应 `params.context?.includeDeclaration === false`（过滤 `isDefinition` 及样式定义位置），并在非 `.vue` 文档上跳过 SFC 样式解析。

### 4. Tailwind Monorepo 配置发现与 `inset` 主题映射（P2）

- [scripts/offline-lsp/tailwind.mjs](scripts/offline-lsp/tailwind.mjs) 保留非 Monorepo 独立子包在 `package.json` 处隔离的语义；当工作区根检测到 Monorepo 标记（`pnpm-workspace.yaml`、`package.json#workspaces`、`turbo.json`、`nx.json`、`lerna.json`）且当前包无本地配置时，继续向上检索至工作区根，并按有界预算发现同工作区兄弟/应用包中引用当前包或工作区共享的 `tailwind.config.*` 与相对 `presets`。
- [scripts/offline-lsp/tailwind-theme.mjs](scripts/offline-lsp/tailwind-theme.mjs) 补齐 `inset`（及 `margin`/`padding`/`width`/`height`/`minWidth`/`maxWidth`/`minHeight`/`maxHeight`/`gap`）主题刻度解析，支持 `defineConfig(...)` 包装解包、`top`/`right`/`bottom`/`left`/`inset`/`inset-x`/`inset-y`/`start`/`end` 双段前缀与负值前缀（`-top-...`），并在解析 `top-*` 等定位工具类时依次回查 `--inset-*` 与 `--spacing-*`。

---

## 2026-12-17 第五轮修订（6.6.20 复测 11 类缺陷：五批全链路修复）

对应复测报告：[specs/lsp-audit-2026-12-17.md](lsp-audit-2026-12-17.md)。本轮按五批交付顺序建立以下架构不变式与唯一状态所有权边界：

### 第 1 批：TS ↔ Vue 跨语言覆盖与未编辑 Vue 子类继承验证（01–02）

1. **成员/类型/再导出跨语言 Vue 消费者发现与核验（01）**：
   - `prepareVueCrossLanguageSession`（[cross-language-vue.ts](../apps/lcode-cli/packages/adapters/src/lsp/cross-language-vue.ts)）在工作区存在 `.vue` 且目标 TS/JS 符号非严格局部时，不再仅按导入名等于符号名筛选 `.vue` 候选，而是同步扫描 `.vue` `<script>` 与 `<template>` 表达式中的真实非注释/非纯文本标识符与属性访问节点（覆盖 `import { obj }; obj.calcValue()`、`import type { Foo }; x.calcValue()`、经中间 barrel 再导出后命名空间访问、模板插值调用与引号成员），并在 `vue` 会话中打开全部发现的候选组件（受有界上限控制，超限显式标为 `truncated`）。
   - `applyCrossLanguageVueCoverage` 对未出现在返回结果中的候选 `.vue` 逐点向 `vue` 服务发起 `textDocument/definition` 核验：区分“导入说明符自指向（别名解析失败 -> 未核验）”“空定义（未解析接收者 -> 未核验）”“指向目标文件（漏报 -> 未核验）”与“指向其他外部文件或本文件非导入局部声明（已证无关 -> 放行）”；无法证明完整覆盖时对引用/影响面返回 `partial + workspace_incomplete`，对 `previewRename` 强制剥离 `patch`/`digest`。
2. **未编辑 `.vue` 子类纳入 TS 继承冲突检查（02）**：
   - [rename-ts-host.ts](../apps/lcode-cli/packages/adapters/src/lsp/rename-ts-host.ts) 在工程文件发现阶段纳入 `.vue` 文件，并在 `createBoundedProgram` 中为未参与编辑的 `.vue` 文件按只读虚拟脚本路径（`.__lcode_vue_ro__.ts(x)`）投影其 `<script>` 内容参与类型图构建。
   - [rename-safety.ts](../apps/lcode-cli/packages/adapters/src/lsp/rename-safety.ts) 严格区分“参与检查的文件集合”与“参与写入的补丁集合”：未编辑 `.vue` 子类触发继承冲突时拒绝改名（0 写入），安全改名不为未编辑 `.vue` 生成补丁。

### 第 2 批：前端语义重命名行为不变式（03–05）

3. **带引号属性名与静态计算属性名（03）**：
   - [rename-ts-members.ts](../apps/lcode-cli/packages/adapters/src/lsp/rename-ts-members.ts) 与 [rename-safety.ts](../apps/lcode-cli/packages/adapters/src/lsp/rename-safety.ts) 区分普通字符串文本与语义成员名（`PropertyAssignment` / `MethodDeclaration` / `PropertyDeclaration` / `PropertySignature` / `MethodSignature` / `GetAccessor` / `SetAccessor` / `ComputedPropertyName` / `ElementAccessExpression` / `IndexedAccessType`），不再因节点为 `StringLiteral` 跳过继承、内建原型（如 `Array.pop`）与对象字面量 `__proto__` 校验。
4. **结构类型未标注对象字面量静默改读防护（04）**：
   - 新增 [rename-ts-structural.ts](../apps/lcode-cli/packages/adapters/src/lsp/rename-ts-structural.ts)，在改名涉及接口/类型字面量/类成员时执行双项校验：（a）对比改名前后全工程语义诊断，拒绝新增结构赋值/属性访问类型错误（如 TS2322/TS2345/TS2339/TS2741 等）；（b）遍历实参、赋值、初始化与返回值等结构流转点，核实未编辑对象字面量或无标注值在改名前后供应同一声明来源，拒绝静默切换至已有同名字段（如 `{ user: 7, value: 3 }` 将 `Opt.user` 改为 `value`）。
5. **Vue 动态指令参数与同节点 `v-for`/`v-slot` 作用域顺序（05）**：
   - [rename-vue.ts](../apps/lcode-cli/packages/adapters/src/lsp/rename-vue.ts) 按 Vue 实际求值作用域投影同节点指令：`v-if`/`v-else-if` 与 `v-for` 右侧迭代源位于外层作用域；`v-for` 左侧开启循环作用域后，再投影动态插槽名并开启 `v-slot` 作用域，随后投影 `@[expr]` / `:[expr]` 等动态指令参数及指令值，消除属性书写顺序影响。

### 第 3 批：Python 类体编译语义与调用关键字冲突（06–07）

6. **Python 类体后文赋值对前文读取的 `LOAD_NAME` 语义（06）**：
   - [rename-python.ts](../apps/lcode-cli/packages/adapters/src/lsp/rename-python.ts) 在 `scope.kind === "class"` 且 `scope.defPositions.has(name)` 但 `refOffset < defPos` 时，遵循 CPython 编译期类局部符号规则（生成 `LOAD_NAME` 而非 `LOAD_CLASSDEREF`），跳过所有外层函数闭包并直接解析至模块全局或内建符号，准确拦截类体取值漂移。
7. **Python 调用点重复关键字与 `**kw` 参数冲突（07）\*\*：
   - [rename-python-expr.ts](../apps/lcode-cli/packages/adapters/src/lsp/rename-python-expr.ts) 逐调用检查重复显式关键字参数与重复形参定义并记录语法错误，同时追踪调用目标与关键字标签；[rename-python.ts](../apps/lcode-cli/packages/adapters/src/lsp/rename-python.ts) 拦截改名后与同一被调函数既有未编辑关键字冲突（覆盖 `f(user=1, value=2)` 与 `f(1, value=2)`），同时不误伤不同调用或不同函数中的同名关键字。

### 第 4 批：工作区诊断规范身份与跨页一致性（08–09）

8. **原生诊断报告规范路径统一（08）**：
   - [workspace-scan.ts](../apps/lcode-cli/packages/core/src/tool/handlers/workspace-scan.ts) 对 `native.files`、`native.items` 与 `verify` 统一经由同一份目标端 `resolveTarget` 规范化，按规范路径分组关联并校验覆盖；大小写不敏感文件系统上同文件别名正确归并，大小写敏感文件系统上独立文件互不合并，无法经目标 `realpath` 确认身份的别名条目强制标为 `workspace_incomplete` 且禁止产出 A 级比较。
9. **严格全序分页与跨页边界重复次数核验（09）**：
   - [diagnostics.ts](../apps/lcode-cli/packages/adapters/src/lsp/diagnostics.ts) 与 [workspace-scan-target.ts](../apps/lcode-cli/packages/core/src/tool/handlers/workspace-scan-target.ts) 共用全字段严格比较器：在 `localeCompare` 相等时（如 `é` 与 `e\u0301`）以原始 UTF-16 码元序二次定序，彻底消除分页排序抖动。
   - [workspace-scan.ts](../apps/lcode-cli/packages/core/src/tool/handlers/workspace-scan.ts) 在翻页边界遇到 `diagnostics[0]` 与上一页末项键相等时，发起单次有界重叠窗口查询核实边界重复次数；计数不符或窗口不可验证时标记 `inconsistent` -> `partial + workspace_incomplete`、不产出比较且不写入完整基线，同时保留已核实的真实重复诊断。

```text
目标端文件系统与语言服务：规范路径解析 + 全字段严格码元序分页 + 保留查询租约
    ↓
CLI 扫描器：按规范身份归并原生与单文件诊断，核验页间总数/单调序/边界重复次数
    ↓
目标端：终态原子校验源码与租约后释放租约
    ├─ 源码变更 → source_changed（撤销旧基线，不写入新基线）
    ├─ 身份/分页/覆盖不明 → partial + workspace_incomplete（不输出 A 级比较，不更新基线）
    └─ 完整通过 → 输出 verified-delta 并更新当前票据基线
```

### 第 5 批：TS 标准库与 Tailwind Monorepo 确定性归属（10–11）

10. **TS 默认标准库沿用编译器规则（10）**：
    - [rename-ts-host.ts](../apps/lcode-cli/packages/adapters/src/lsp/rename-ts-host.ts) 移除源码关键词正则推断 `needsDomLib`，直接遵循项目 `tsconfig` `lib`/`target` 与 TypeScript 默认库解析，并缓存只读默认库 `SourceFile`；真实缺失基类仍保持 fail-closed 拒绝。
11. **Tailwind Monorepo 静态依赖/内容归属与多应用歧义暴露（11）**：
    - [tailwind-theme.mjs](../scripts/offline-lsp/tailwind-theme.mjs) 新增 AST 解析 `content` 静态路径模式（完全忽略注释与无关文本），并支持多来源冲突 token 保留全部来源值与定义位置。
    - [tailwind.mjs](../scripts/offline-lsp/tailwind.mjs) 仅依据解析后的 `content` 路径匹配与 `package.json` 真实依赖字段建立 Monorepo 应用与共享包关联：无关联包不命中、唯一关联包返回精确值与定义、多应用值冲突时按值确定性输出全部来源并提示歧义（目录改名与注释变动不改变结果）。

### 跨平台补充收口（macOS APFS 与跨端 Locale 一致性）

12. **跨语言 Vue URI 归并适配 macOS 默认大小写不敏感 APFS 与 `/private` 符号链接**：
    - [cross-language-vue-scope.ts](../apps/lcode-cli/packages/adapters/src/lsp/cross-language-vue-scope.ts) 与 [cross-language-vue.ts](../apps/lcode-cli/packages/adapters/src/lsp/cross-language-vue.ts) 的定义 URI 比对不再硬编码 `win32` 小写判断，改为基于异步 `realpath` 归并符号链接（如 macOS `/var` → `/private/var`），并通过 `(dev, ino)` 探测工作区所在卷的真实大小写敏感性：在默认大小写不敏感 APFS / Windows NTFS 上统一折叠大小写，在大小写敏感 APFS / Linux 卷上保持 `base.ts` 与 `Base.ts` 独立不误合并。
13. **诊断全序与分页校验脱离系统 locale 依赖**：
    - [diagnostics.ts](../apps/lcode-cli/packages/adapters/src/lsp/diagnostics.ts) 与 [workspace-scan-diagnostics.ts](../apps/lcode-cli/packages/core/src/tool/handlers/workspace-scan-diagnostics.ts) 的 `compareStringsStrict` 统一使用纯 UTF-16 码元全序（`a < b ? -1 : 1`），彻底消除 `localeCompare` 在跨操作系统/跨设备远控（如 macOS 客户端连 Linux SSH 远端）因默认 locale 差异引发的翻页顺序分歧，同时与 `workspace.files` / `legacy.files` 排序语义保持一致。

---

## 第六轮补充（2026-12-17）：全量 LSP 的 macOS 与 Linux 缺口收口

### 批 A：打包签名、Linux 解压、musl 识别与远端 SSH 部署完整性

1. **macOS 原生 Mach-O LSP 二进制签名**：
   - [electron-builder.config.js](../packages/desktop/electron-builder.config.js) 的 `afterPack` 在 `darwin` 构建中对 `Contents/Resources/glm/packages/language-servers/` 下的 4 个原生可执行文件（`phpantom/phpantom_lsp`、`gopls/gopls`、`rust-analyzer/rust-analyzer`、`clangd/bin/clangd`）逐一执行签名校验（证书模式启用 `--timestamp` 满足公证，ad-hoc 默认维持 `--timestamp=none`），并在签名后同步刷新 `manifest.json` 对应条目的 `sha256`。
2. **Linux 可选包/SDK 解压路径容错**：
   - [lspPackages.ts](../packages/services/src/domains/settings/app-settings/lspPackages.ts) 不再硬编码 `/usr/bin/tar` 与 `/usr/bin/unzip`；按 `/usr/bin/tar` → `/bin/tar` → `PATH` 解析 `tar`，Linux 解压 `.zip` 依次探测 `/usr/bin/unzip`、`/bin/unzip`、`PATH` 中 `unzip`/`bsdtar`/`python3`（`-m zipfile`），适配 Alpine / non-usrmerge Debian / NixOS 与最小化容器。
3. **Linux musl 环境过滤 glibc 原生 LSP 二进制**：
   - [native.ts](../apps/lcode-cli/packages/adapters/src/lsp/native.ts) 识别 Linux musl 运行时（缺失 `glibcVersionRuntime`），跳过 glibc 动态链接的 `phpantom`、`rust-analyzer`、`clangd`（仅保留静态链接的 `gopls`），避免在 Alpine/musl 主机误报 `available` 却在启动时 `ENOENT`；同时将 `clangd`/`rust-analyzer` 的 `reuse` 统一对齐 `supportsRecursiveWatch()`（而非硬编码 `win32-x64`）。
4. **生产态 SSH 远端部署跳过检查补齐原生 LSP 可执行文件**：
   - [lcodeAgentDeploy.ts](../packages/server/src/remote/lcodeAgentDeploy.ts) 与 [lcodeAgentOfficialPluginAssets.ts](../packages/server/src/remote/lcodeAgentOfficialPluginAssets.ts) 在跳过判断中核验 4 个原生 LSP 可执行文件是否存在，缺失任一文件必须触发重新部署。

### 批 B：POSIX 进程回收与内存压力判断

5. **POSIX `teardown()` / `start()` 异常容错与进程组强杀**：
   - [connection.ts](../apps/lcode-cli/packages/adapters/src/lsp/connection.ts) 对 `owner.settle()` 进行 `try/catch` 隔离，确保 BusyBox `ps` 不兼容或高负载超时时绝不跳过强杀、等待退出和 `cleanup()`（防止 JDT LS `.lcode.lock` 与临时目录泄漏）；POSIX `detached` 子进程强杀优先发送 `-pid` 进程组 `SIGKILL` 再回落单 PID `kill("SIGKILL")`。
6. **Linux 内存压力判断改读 `MemAvailable`**：
   - [index.ts](../apps/lcode-cli/packages/adapters/src/lsp/index.ts) 在 Linux 上读取 `/proc/meminfo` 的 `MemAvailable`（带节流缓存与 `freemem()` 回退），避免将可回收页缓存误判为内存不足导致无谓驱逐。

### 批 C：macOS / Linux SDK 与工具链发现及环境变量透传

7. **跟随符号链接扫描 JDK 目录**：
   - [optional-runtime.ts](../apps/lcode-cli/packages/adapters/src/lsp/optional-runtime.ts) 与 [lspMavenRuntime.ts](../packages/services/src/domains/settings/app-settings/lspMavenRuntime.ts) 扫描 JDK 子目录时兼容指向目录的符号链接（修复 macOS Homebrew `/Library/Java/JavaVirtualMachines/*.jdk`、Linux `/usr/lib/jvm/default-java` 与 mise/asdf/sdkman 软链被跳过）。
8. **补齐 macOS (x64/arm64) 与 Linux SDK / Maven / Dart / Rust / Go 路径与环境变量**：
   - `optional-runtime.ts`：补齐 macOS Intel `openjdk@25` 与 `/usr/local/opt/dotnet/libexec`、双架构 `dotnet@10`、Linux `/usr/lib64/jvm`、`/usr/java`、`/usr/lib64/dotnet`、`/snap/dotnet-sdk/current`、mise/asdf Java 目录。
   - [dart.ts](../apps/lcode-cli/packages/adapters/src/lsp/dart.ts)：补齐 Intel Caskroom Flutter、`share/flutter/bin`、Linux `/opt/dart-sdk/bin`、`/opt/flutter/bin`、`/snap/flutter/current/bin`，并修复软链 `flutter/bin/dart` 包装脚本解析其同目录 `cache/dart-sdk/bin`。
   - `lspMavenRuntime.ts`、[lspMavenInspect.ts](../packages/services/src/domains/settings/app-settings/lspMavenInspect.ts)、[java-config.ts](../apps/lcode-cli/packages/adapters/src/lsp/java-config.ts)：兼容 Linux `/usr/bin/mvn` 包装脚本（探测 `/usr/share/maven`、`/etc/maven/settings.xml`、`/opt/maven`）与 macOS Homebrew Maven `libexec`，并补齐 Linux `/usr/lib64/jvm`、`/usr/java`。
   - [native.ts](../apps/lcode-cli/packages/adapters/src/lsp/native.ts)、[lspCargo.ts](../packages/services/src/domains/settings/app-settings/lspCargo.ts)、[server.ts](../apps/lcode-cli/packages/adapters/src/lsp/server.ts) 与 [runtimeCommandEnv.ts](../packages/services/src/domains/runtime-environment/runtime-tools/runtimeCommandEnv.ts)：在非空 `PATH` 下增加标准 POSIX 工具链回退目录（`$CARGO_HOME/bin`、`~/.cargo/bin`、`$GOROOT/bin`、`/usr/local/go/bin`、`$GOPATH/bin`、`~/go/bin`、`/opt/homebrew/bin`、`/usr/local/bin`、`~/.local/bin`、`/snap/bin`，保持 `PATH: ""` 测试隔离）并追加至 `gopls`/`rust-analyzer` 子进程 `PATH`；白名单补齐 `M2_HOME`、`MAVEN_HOME`、`DOTNET_ROOT`、`DART_SDK`、`FLUTTER_ROOT`、`FVM_HOME`、`PUB_CACHE`、`VIRTUAL_ENV`、`CONDA_PREFIX`、`XDG_CONFIG_HOME`、`XDG_DATA_HOME`、`LC_CTYPE`、`SDKROOT`、`DEVELOPER_DIR`。

### 批 D 与批 E：APFS 大小写、`/var`↔`/private/var` 符号链接、URI 编码与跨平台排序

9. **编辑预览 URI 匹配与确定性哈希**：
   - [edit-preview-patch.ts](../apps/lcode-cli/packages/adapters/src/lsp/edit-preview-patch.ts) 与 [edit-preview.ts](../apps/lcode-cli/packages/adapters/src/lsp/edit-preview.ts) 改为解码文件路径语义比对（修复 `vscode-uri` 编码 `(`, `)`, `@`, `+`, `:`, `,`, `;`, `=` 导致 macOS/Linux 上 `previewRename` 与 `codeActions` 误报 `unsupported_operation`），按规范路径去重，并以 UTF-16 码元全序排序保证 `digest` 与 locale 无关。
10. **文档推送状态、路径边界与热失效适配 macOS APFS 与符号链接**：
    - [connection-status.ts](../apps/lcode-cli/packages/adapters/src/lsp/connection-status.ts) 统一按规范路径与卷大小写规则比对文档 URI，避免 macOS 上 `publishDiagnostics` 失配超时。
    - [documents.ts](../apps/lcode-cli/packages/adapters/src/lsp/documents.ts)、[project-root.ts](../apps/lcode-cli/packages/adapters/src/lsp/project-root.ts)、[workspace-diagnostics.ts](../apps/lcode-cli/packages/adapters/src/lsp/workspace-diagnostics.ts)、[workspace-scan.ts](../apps/lcode-cli/packages/core/src/tool/handlers/workspace-scan.ts)、[rename-ts-host.ts](../apps/lcode-cli/packages/adapters/src/lsp/rename-ts-host.ts)、[workspace-watch-paths.ts](../apps/lcode-cli/packages/adapters/src/lsp/workspace-watch-paths.ts)、[project-routing-member.ts](../apps/lcode-cli/packages/core/src/tool/project-routing-member.ts) 与 [project-routing-lsp.ts](../apps/lcode-cli/packages/core/src/tool/project-routing-lsp.ts)：在 `within()` / `relative()` 前规范化根目录与目标路径，按所在卷真实大小写敏感性归并（兼顾默认大小写不敏感 APFS 与大小写敏感 APFS/Linux，不放宽越界软链限制），并统一 [documents.ts](../apps/lcode-cli/packages/adapters/src/lsp/documents.ts) `LocationResults.finish` 排序与 [java-maven-inspect.ts](../apps/lcode-cli/packages/adapters/src/lsp/java-maven-inspect.ts) 固定 `"en"` locale。
11. **桌面 LSP 设置与离线/配置/Vue 语言服务 POSIX 规范化**：
    - [lspSettingsHelpers.ts](../packages/services/src/domains/settings/app-settings/lspSettingsHelpers.ts)、[lspSettings.ts](../packages/services/src/domains/settings/app-settings/lspSettings.ts)、[lspConfigWatcher.ts](../packages/services/src/domains/settings/app-settings/lspConfigWatcher.ts)：为本地工作区身份与配置文件名比对补齐 `realpath` 回退与卷大小写归并。
    - [relative.mjs](../scripts/offline-lsp/relative.mjs)、[tailwind.mjs](../scripts/offline-lsp/tailwind.mjs)、[style-links.mjs](../scripts/offline-lsp/style-links.mjs)、[xml-server.mjs](../scripts/config-lsp/xml-server.mjs)、[server.cjs](../scripts/vue-lsp/server.cjs) 与 [handlers.cjs](../scripts/vue-lsp/handlers.cjs)：对 `workspaceRoot` 执行 `realpath` 归并后再校验越界与停止向上遍历，并按真实文件系统大小写敏感性归并路径键。

---

## 第七轮修订（2026-12-18，LCode 6.6.32 复测 8 项缺陷收口）

对应复测报告：[specs/lsp-audit-6.6.32.md](lsp-audit-6.6.32.md)。本轮在不改变对外协议、权限边界、持久化及桌面/手机交付语义的前提下，按四个边界收口 8 项缺陷并修正 1 项与卷身份矛盾的回归断言：

### 1. 重命名安全（P1 · 01–03）

1. **TypeScript 结构类型经由数组、元组、索引签名、嵌套对象与泛型容器流转（01）**：
   - [rename-ts-structural.ts](../apps/lcode-cli/packages/adapters/src/lsp/rename-ts-structural.ts) 将 `checkFlow` 由顶层属性直查升级为有界递归结构类型配对（含循环对访问集与深度上限）：
     - 同步解包数组/只读数组数字索引类型（`Row[]`、`readonly Row[]`）、元组各位置元素、字符串索引签名与对象成员（`Record<string, Row>`、`{ item: Row }`）、同源泛型容器类型参数（`Promise<Row>`、`Set<Row>`、`Map<K, Row>` 等）以及回调返回值类型，并结合可赋值性跳过不匹配的可辨识联合分支；
     - 未显式标注的数组元素（如 `const input = [{ qty: 7, total: 3 }]; read(input)` 将 `Row.qty` 改为 `total`）在目标字段已存在或会导致未编辑元素字段静默切换时，以 `unsupported_operation` 拒绝生成可执行补丁；显式类型（`const input: Row[] = [{ qty: 7 }]`）随声明同步改名仍正常放行。
2. **Python 形参改名跨文件调用方与已知键 `**{...}` 展开碰撞检查（02）\*\*：
   - [rename-python-expr.ts](../apps/lcode-cli/packages/adapters/src/lsp/rename-python-expr.ts) 与 [rename-python-scope.ts](../apps/lcode-cli/packages/adapters/src/lsp/rename-python-scope.ts) 记录函数参数种类、模块导入绑定（`import` / `from ... import ... [as ...]` / 相对导入 / 通配导入）、属性调用接收者及调用点已知键字典展开（`**{"tax": 2}`、`**dict(tax=2)` 及同作用域已知键常量字典变量）；
   - [edit-preview.ts](../apps/lcode-cli/packages/adapters/src/lsp/edit-preview.ts) 异步发现并读取工作区未编辑 `.py`/`.pyi` 文件（有界文件数与字节上限，忽略 `.git`/`node_modules`/`.venv`/`venv`/`__pycache__`），交由 [rename-python.ts](../apps/lcode-cli/packages/adapters/src/lsp/rename-python.ts) 校验可按关键字绑定的形参改名是否与本文件或跨文件真实调用方的显式关键字或已知键字典展开冲突（拦截静默劫持 `total(tax=2)`、`total(**{"tax": 2})` 与重复传值 `total(5, tax=2)`），无关函数及无冲突改名保持放行。
3. **Python 仅限位置形参（`/` 之前）种类保留与误改关键字编辑裁剪（03）**：
   - `parseParams` 严格记录每个形参种类（`positional_only`、`positional_or_keyword`、`var_positional`、`keyword_only`、`var_keyword`）；
   - [edit-preview.ts](../apps/lcode-cli/packages/adapters/src/lsp/edit-preview.ts) 在生成重命名补丁前对 Python 预览执行位置核验：当被改名形参属于 `/` 之前的 `positional_only` 时，裁剪语言服务误返回的对同函数调用关键字参数标签（如 `fee(5, amount=2)` 中 `amount=`）的编辑，仅保留函数声明与函数体编辑（若调用文件因此无剩余变更则移出补丁列表）；普通可按关键字传入的形参继续保留其调用处关键字改名。

### 2. 文件更新回声抑制与真实文件身份（P2 · 04–05）

4. **基于文件版本快照的自通知回声抑制（04）**：
   - [workspace-watch-verify.ts](../apps/lcode-cli/packages/adapters/src/lsp/workspace-watch-verify.ts) 的 `SelfNotifyEchoFilter` 在 `notifyFilesChanged` 登记路径时立即异步采集该路径磁盘版本快照（`exists`、`mtimeMs`/`ctimeMs`/`size` 及有界内容 `sha256` 摘要），`flush()` 前等待已登记快照落定；
   - [workspace-watcher.ts](../apps/lcode-cli/packages/adapters/src/lsp/workspace-watcher.ts) 收到处于回声窗口内的 `fs.watch` 事件时，不再凭路径与 300 ms 窗口盲目丢弃，而是经异步核验比对当前磁盘版本与登记版本：仅当两者完全一致才作为同一次写入的回声抑制（不触发重复重启）；一旦磁盘内容或元数据变化（如 11 ms 后的外部同长写入 `tag-b` → `tag-c`），立即清除旧回声记录并按真实外部变更入队或失效刷新。
5. **按目标文件系统真实身份区分 Unicode NFC/NFD 文件（05）**：
   - [uri-key.ts](../apps/lcode-cli/packages/adapters/src/lsp/uri-key.ts) 移除 `normalizeDarwinAliasPath` 在非 macOS 平台上的无条件 `.normalize("NFC")`，避免 Windows NTFS / Linux 上 `café.ts`（U+00E9）与 `café.ts`（U+0065 U+0301）两份不同 `(dev, ino)` 文件被折叠为同一文档；仅在 macOS 保留 `/var`|`/tmp`|`/etc` 别名规整并在卷实测规范化不敏感时折叠 NFC；
   - [connection-status.ts](../apps/lcode-cli/packages/adapters/src/lsp/connection-status.ts) 与 [edit-preview.ts](../apps/lcode-cli/packages/adapters/src/lsp/edit-preview.ts) 保持同步比对遵循非 macOS 原字面码元区分，并在 `textPreview` 异步读取阶段以真实 `(dev, ino)` 文件身份（不可用时退回规范键）校验重复目标文件，确保两个独立 Unicode 文件可同时被编辑且诊断接收器互不接受对方推送，同时同一文件的合法路径别名（盘符大小写、macOS `/var` 别名、不区分大小写卷同文件）仍正确识别为同一文件。同步调整 [agent-queries.test.ts](../apps/lcode-cli/packages/adapters/src/lsp/agent-queries.test.ts) 按目标卷真实大小写身份设计对照，保留过期版本与重复编辑目标拒绝断言。

### 3. 快速修复光标诊断优先采集（P2 · 06）

6. **`codeActions` 按光标范围优先提取诊断并透传不完整覆盖（06）**：
   - [diagnostics.ts](../apps/lcode-cli/packages/adapters/src/lsp/diagnostics.ts) 与 [edit-preview.ts](../apps/lcode-cli/packages/adapters/src/lsp/edit-preview.ts) 为 `codeActions` 提供按目标光标位置过滤后再执行单页切片的能力，不扩大常规 `diagnostics` 工具的 50 条单页输出；
   - 无论目标诊断在全文件排第 1、第 50 还是第 51 条之后，均可完整纳入 `textDocument/codeAction` 上下文并返回一致的候选修复建议；若目标位置诊断本身仍触及上限或存在 `workspace_incomplete`，在候选列表响应中显式保留 `status: "partial"` 与 `reasons`。

### 4. Tailwind Monorepo 内容模式求值与多应用断点组合（P2 · 07–08）

7. **Tailwind `content` 完整 glob 语义与 `!` 排除规则整组求值（07）**：
   - [tailwind-rules.mjs](../scripts/offline-lsp/tailwind-rules.mjs) 实现分段无回溯 glob 匹配与整组包含/排除求值 `contentPatternsMatchFile(configDir, patterns, docPath)`，准确区分单级 `*` 与递归 `**`、文件名通配前缀（如 `Admin*.vue`）、花括号枚举（`{vue,ts}`）、单字符 `?`/`[...]` 及 `!` 排除模式；
   - [tailwind.mjs](../scripts/offline-lsp/tailwind.mjs) 在配置文件显式声明了 `content` 模式时严格按整组模式求值结果判断文档归属（排除时不得仅凭 `package.json` 依赖误命中），无 `content` 模式的 CSS 入口或配置继续按包依赖关联。
8. **多应用断点与工具类按来源成对组合（08）**：
   - [tailwind-rules.mjs](../scripts/offline-lsp/tailwind-rules.mjs) 的 `mergeLinkedMonorepoThemes` 在多应用合并时为每个 token 保留各应用来源及其定义位置；`customRule` 在工具类或断点任一方存在跨应用歧义时，按应用来源成对组合样式值与对应 `@media (min-width: ...)` 条件并按确定性 CSS/来源序输出全部候选项与定义位置，绝不剥离媒体条件，且结果与目录名称顺序无关。
