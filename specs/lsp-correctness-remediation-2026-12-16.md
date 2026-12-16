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

| 领域                         | 唯一状态所有者                                                                           | 职责与不变量                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 槽位代次、监视修订与源码复核 | `LspManager` / `ServerSlot`（`adapters/src/lsp`）                                        | 持有 `generation`、`SlotFileChangeTracker.revision`、`pendingResolutions` 与 `assertTargetFileUnchanged`。通过 `LspDeliveryLease` 向调用方暴露只读复核契约，不泄漏连接或全文缓存。                                                                                                                                                                                                      |
| 跨文件扫描会话基线与分页汇总 | `workspaceScan`（`core/src/tool/handlers/workspace-scan.ts`）                            | 整次扫描期间持有所有子查询的 `LspDeliveryLease` 与 `sourceHash`；扫描结束先复核权限，再完成全部租约异步 `verifySource()`，最后在零后续 `await` 的同步屏障中一次性校验全部跨语言租约 `isCurrent()`，任一失效即拒绝以 `source_changed` 建立基线或输出 A 级证据。按目标文件系统真实规范路径合并同文件输入，并对单文件诊断分页拉取完整集合后再统一排序切片。                                |
| 重命名安全性与唯一差异块生成 | `edit-preview` / `rename-safety` / `rename-ts-*` / `rename-python`（`adapters/src/lsp`） | `previewRename` 生成预览前执行失败闭合（fail-closed）校验：Vue 掩码严格按 UTF-16 码元一对一替换；TS/JS/Vue 校验保留字、内置类型名声明上下文、类与接口上下游继承成员覆盖冲突、编辑点符号绑定等价（兼容对象解构与导入/导出简写展开）及未编辑同名标识符零捕获；Python 按 LEGB 词法作用域校验参数/局部变量/闭包捕获一致性；`hunk` 自动选取唯一 `@@ <header>` 锚点或扩展上下文确保唯一定位。 |
| 语义补丁路径解析与写域准入   | `apply-patch` / `write-scope`（`core/src`）                                              | 携带 `semantic` 元数据的补丁操作路径固定按 `workspaceRoot` 解析，与 `edit-preview` 生成契约保持单一路径基准；`semantic.file_path` 兼容 `workingDirectory` 相对路径与 `workspaceRoot` 相对路径，均须通过 `allowLspRead` 与 HMAC `previewDigest` 复核。                                                                                                                                   |
| 样式与 Python 依赖失效       | `SlotFileChangeTracker` / `pythonSnapshot` / `style-links`                               | `css` 服务启用 `watchNodeModulesTypes: true`，并在 Windows 下统一 `style-links` 依赖键大小写；`basedpyright` 监视并快照哈希 `__pycache__` 内的 `.py` / `.pyi` 源文件（忽略 `.pyc` 字节码噪音）。                                                                                                                                                                                        |
| 签名与成员裁剪元数据         | `queryAgentLookup`（`adapters/src/lsp/agent-lookup.ts`）                                 | 签名标签上限提升至 `4096` UTF-16 字符（完整覆盖长参数列表与返回类型）；任何字段发生本地长度裁剪时同步标记 `status: "partial"`、`truncated: true`、`reasons: ["output_limit"]`。                                                                                                                                                                                                         |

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
