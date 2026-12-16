# LSP 语义可靠性与诊断证据一致性修复规范

关联规格：[离线取证周期](lsp-evidence-cycle.md)、[LSP 增强执行方案](lsp-agent-enhancements-2026-12-15.md)、[LSP 依赖监视的复用边界](lsp-dependency-coverage.md)。

## 1. 背景与目标

针对 `6.6.11` 的复测识别出四类影响 AI 判断与代码修改安全性的语义缺陷：

1. **跨文件诊断一致性与证据定级**：多文件扫描中途发生前序文件或工作区依赖变更时未做整次扫描级复核，导致过期结果建立错误基线并输出 A 级 `verified-delta` 证据；Windows 同文件大小写异名路径重复统计；单文件超过 50 条诊断时跨文件汇总分页丢失后续条目。
2. **语义重命名与补丁落盘正确性**：TypeScript / JavaScript / Vue 重命名未校验作用域遮蔽、引用绑定漂移及保留字语法合法性；单行上下文 hunk 在同文件重复代码块中命中错误位置；`workingDirectory` 位于子目录时 `ApplyPatch` 按当前子目录解析基于 `workspaceRoot` 生成的语义补丁路径。
3. **依赖监视完整性**：随包 `css` 服务反向索引读取 Vue 组件自 `node_modules` 导入的类型声明，但未启用 `watchNodeModulesTypes`；Python 快照与监视器跳过 `__pycache__` 目录，遗漏显式导入的 `.py` / `.pyi` 源码修改。
4. **查询输出完整性**：`signatureHelp` 对签名标签执行 512 字符静默截断且未标记 `partial` / `truncated: true`。

## 2. 状态所有者与时序边界

| 领域                         | 唯一状态所有者                                                | 职责与不变量                                                                                                                                                                                                                                                       |
| ---------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 槽位代次、监视修订与源码复核 | `LspManager` / `ServerSlot`（`adapters/src/lsp`）             | 持有 `generation`、`SlotFileChangeTracker.revision`、`pendingResolutions` 与 `assertTargetFileUnchanged`。通过 `LspDeliveryLease` 向调用方暴露只读复核契约，不泄漏连接或全文缓存。                                                                                 |
| 跨文件扫描会话基线与分页汇总 | `workspaceScan`（`core/src/tool/handlers/workspace-scan.ts`） | 整次扫描期间持有所有子查询的 `LspDeliveryLease` 与 `sourceHash`；扫描结束统一复核权限、磁盘源码与槽位有效性，任一失效即拒绝以 `source_changed` 建立基线或输出 A 级证据。按目标文件系统真实规范路径合并同文件输入，并对单文件诊断分页拉取完整集合后再统一排序切片。 |
| 重命名安全性与唯一差异块生成 | `edit-preview` / `rename-safety`（`adapters/src/lsp`）        | `previewRename` 生成预览前校验语言保留字、修改后语法诊断零新增、编辑点符号绑定等价及未编辑同名标识符零捕获；`hunk` 在存在前序重复块时自动选取唯一 `@@ <header>` 锚点或扩展上下文以确保 `applyPatchHunks` 唯一定位。                                                |
| 语义补丁路径解析与写域准入   | `apply-patch` / `write-scope`（`core/src`）                   | 携带 `semantic` 元数据的补丁操作路径固定按 `workspaceRoot` 解析，与 `edit-preview` 生成契约保持单一路径基准；`semantic.file_path` 兼容 `workingDirectory` 相对路径与 `workspaceRoot` 相对路径，均须通过 `allowLspRead` 与 HMAC `previewDigest` 复核。              |
| 样式与 Python 依赖失效       | `SlotFileChangeTracker` / `pythonSnapshot` / `style-links`    | `css` 服务启用 `watchNodeModulesTypes: true`，并在 Windows 下统一 `style-links` 依赖键大小写；`basedpyright` 监视并快照哈希 `__pycache__` 内的 `.py` / `.pyi` 源文件（忽略 `.pyc` 字节码噪音）。                                                                   |
| 签名与成员裁剪元数据         | `queryAgentLookup`（`adapters/src/lsp/agent-lookup.ts`）      | 签名标签上限提升至 `4096` UTF-16 字符（完整覆盖长参数列表与返回类型）；任何字段发生本地长度裁剪时同步标记 `status: "partial"`、`truncated: true`、`reasons: ["output_limit"]`。                                                                                    |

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
    Note over C,S: 若检查 b.ts 期间 a.ts 或依赖被修改（写盘 / fs.watch / notifyFilesChanged）
    C->>C: 终态屏障：复核 allowLspRead + 全部 lease.verifySource() + lease.isCurrent()
    alt 任一已扫描文件或槽位代次中途变化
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

1. **整次扫描原子有效性**：在扫描 `[a.ts, b.ts]` 期间，若 `a.ts` 先完成检查，随后在 `b.ts` 检查期间 `a.ts` 被改写或触发 `notifyFilesChanged` / `fs.watch` / `invalidate`，本次 `workspaceDiagnostics` 必须以 `source_changed` 拒绝交付，不得产出 `resolved` 计数、`ticket.scan` 基线或 A 级证据；紧随其后的下一次完整扫描不得将原错误误计为 `added`。
2. **文件身份去重**：`workspaceDiagnostics` 对传入的 `files`（如 Windows 下的 `["a.ts", "A.ts"]`）按真实文件身份（规范相对路径）去重，仅计为 1 个受检文件、仅统计 1 份诊断并在修复后报告 `resolved: 1`；大小写敏感文件系统上的两个独立文件仍分别保留。
3. **跨文件完整分页**：当单个文件包含超过 50 条诊断（如 70 条）时，`workspaceScan` 自动拉取该文件后续诊断页（校验同文件跨页 `sourceHash` 一致），`workspaceDiagnostics` 首页与 `offset` 续页能够完整遍历全部 70 条诊断，不因单文件 50 条分页上限丢失尾部错误；仅因单文件内部分页产生的 `location_limit` 在续页拉齐后不得误标 `workspace_incomplete`。

### 3.2 语义重命名与补丁应用

4. **作用域遮蔽与绑定一致性**：对 TypeScript / JavaScript / React / Vue 脚本执行 `previewRename` 时，对比重命名前后内存语法树与符号绑定：
   - 所有被重命名位置在修改前后的符号等价关系与声明数必须保持不变（拦截外层参数/变量被内层同名参数遮蔽，如 `calc(user)` 在含 `(id) => user + id` 时重命名为 `id`）；
   - 修改后不得有任何未编辑的同名标识符绑定到被重命名符号（拦截内层参数重命名反向捕获外层引用，或与同作用域既有声明合并冲突）。
     违反上述任一条件时以 `unsupported_operation` 拒绝生成预览补丁。
5. **保留字与上下文语法预检**：按目标语言拒绝硬保留字作为重命名目标；在 TypeScript / JavaScript / Vue 中结合修改后语法诊断与严格模式绑定检查，拒绝 `function calc(class: number)`、`function calc(arguments: number)` 等非法声明，同时保留对象属性名 `{ class: 1 }` / `obj.class` 等合法位置的重命名能力。
6. **重复代码块唯一 hunk**：当目标文件存在多个相同局部代码块（如两个函数具有相同局部变量代码段）时，`edit-preview` 生成的补丁必须通过唯一前置 `@@ <contextHeader>` 或扩展上下文行保证 `applyPatchHunks` 精确命中目标块，不再出现重命名第二个函数局部变量时摘要不匹配报错。
7. **子目录工作路径一致性**：当会话 `workingDirectory` 位于项目子目录（如 `project/src`）而 `workspaceRoot` 为 `project` 时，带 `semantic` 的 `ApplyPatch`（及子智能体 `write-scope` 准入）统一按 `workspaceRoot` 解析补丁内 `*** Update File: src/a.ts` 路径，成功完成预检与写入。

### 3.3 依赖监视与输出完整性

8. **Vue 样式 `node_modules` 类型失效**：`css` 服务启用 `watchNodeModulesTypes: true` 且 Windows 下 `style-links` 依赖表统一路径大小写；修改 `node_modules` 内被 Vue `<script setup>` 相对导入的 `.d.ts` / `.ts` 类型后（无论是 `fs.watch` 还是 `notifyFilesChanged`），再次查询样式引用立即反映新类名候选。
9. **Python `__pycache__` 源码依赖失效**：`pythonSnapshot` 与 `basedpyright` 监视配置不再忽略 `__pycache__` 目录下的 `.py` / `.pyi` 源文件；修改被导入的 `__pycache__/*.py` 返回类型后，复用连接立即失效重建并返回最新类型与诊断。
10. **长签名完整输出与裁剪标记**：40 参数 TypeScript 函数的 `signatureHelp` 完整保留全部参数与返回类型，返回 `status: "ok"`、`truncated: false`；超出 `4096` 字符上限的超长签名或超 `512` 字符的文档裁剪时，准确返回 `status: "partial"`、`truncated: true`、`reasons: ["output_limit"]`。
