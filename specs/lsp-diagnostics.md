# LSP 单文档诊断

## 6.6.34 复测补充

覆盖[首报](lsp-audit-6.6.34.md) 06、09，[增量复测](lsp-audit-6.6.34-recheck.md) 03–05 和[现场复测](lsp-audit-6.6.34-field-report.md) 08。沿用现有协议、授权、工作区身份和服务复用规则，无持久化迁移。

```text
连接初始化 → SlotFileChangeTracker 记录可验证的源码集合
写入通知和监视事件 → 核对版本 → 按 URI 合并 → flush 复核磁盘 → 通知服务并更新集合
原生报告 → Report 校验、脱敏和稳定排序 → 工作区预算 → 授权复核 → workspaceScan 分页
已保存原文 → LSP 语义文本与摘要 → ApplyPatch 重查预览、授权和版本 → 按原格式提交
桌面连续流 / 手机快照及补差 ← 同一 CLI 工具结果，恢复不重发写入
```

- 同一路径连续通知只看本次连接最后已交付的文件集合。已有文件修改发 2，新建、修改、删除、重建依次发 1、2、3、1。目录忽略或快照截断不能推断文件是新建。明确不存在的两次快照可抑制删除回声，持锁或读取失败视为未知版本，不能抑制。失效连接的回调不能覆盖新连接。
- 单文档及快速修复输入仍最多 50 条。建议列表为 null、空数组或有候选时均保留诊断截断原因、条数和状态，不能凭不完整上下文生成写入。原生工作区报告按工作区上限 100 条、200 文件和字节预算裁剪，单文件 51 或 70 条应全量返回，offset 50 可读剩余部分。仅实际发生的裁剪标记 truncated，超限保留能容纳的前缀和已知省略数量，不能把部分报告用作完整比较基线。
- 编辑坐标使用 UTF-16，LF、CRLF、纯 CR 都是行界。UTF-8 仅解码一次文件头标记。语义补丁以去掉一个 BOM 并统一为 LF 的文本匹配、核对摘要，磁盘、回退副本和写后读取状态保留原 BOM，纯 CR 文件写回仍用 CR。普通补丁语义不变。临时文件逐字节验证，旧版本、失去授权和摘要不符仍拒写。

## 范围与所有者

在[语义导航](lsp-navigation.md)的只读端口上增加 `diagnostics`。例如 `{"operation":"diagnostics","file_path":"src/app.ts"}`。工具调用无需光标，内部查询沿用 `position: {line: 0, character: 0}`，不把占位坐标发给语言服务。诊断以目标成员已保存的单个文件为准，不请求工作区诊断、不授予写权限或 Read 证据。它只能说明本次服务报告了什么，不能代替项目类型检查、构建或测试。旧节点不支持时不改投其他成员。

`LspManager` 仍独占目标端工作区、实例、串行队列、文件版本和失效代次。`LanguageConnection` 只为当前 `didOpen` 生命周期保留一份匹配的推送及其等待者。没有独立诊断进程池、持久诊断表或后台订阅。差异比较与写入结果由调用者处理，不在连接中保存上次文件的诊断。

```text
目标 LspManager：授权与读盘 → 串行分配版本 → didOpen → 必要的项目就绪检查
    LanguageConnection：当前连接 + 文件 URI + 版本 → 拉取或等待匹配推送 → 有界 DTO
目标 LspManager：didClose 清理 → 复核磁盘与代次 → 本次调用唯一终态
    原工具事件 → 桌面连续投递 / 手机快照与补差；恢复时不重新查询语言服务器
```

## 协议与时序

1. 声明 `textDocument.diagnostic` 和 `publishDiagnostics.versionSupport`。服务声明 `diagnosticProvider` 时优先按请求 ID 拉取 `textDocument/diagnostic`，只传本文件和可选 `identifier`。不传旧 `resultId`，只接受 `kind: full` 的 `items`，不导出关联文档。
2. 随包 `typescript-language-server` 的推送无版本，且 `didClose` 也会推送空数组。仅当本机适配器指定随包 TS SDK 且服务声明 `typescript.tsserverRequest` 时，用该扩展依次请求 `syntacticDiagnosticsSync`、`semanticDiagnosticsSync` 和 `suggestionDiagnosticsSync`。三次只读请求都在同一个 `didOpen` 与 `didClose` 之间，以请求 ID 关联；任何一项失败都不报告成功。仅允许固定命令和当前规范文件，工具输入、服务端请求及配置不能注入命令或参数。忽略无版本推送，既不靠首个通知也不靠固定延时。
3. 其余服务只认当前文档的 `textDocument/publishDiagnostics` 通知，按目标平台文件 URI 等价性与严格相等的版本匹配。推送是替换而非追加；就绪检查期间到达的通知也能被消费。默认忽略其他文件、晚到、无版本或错误版本的通知；唯一受控例外是内置 Java/JDT LS（`allowUnversionedPushDiagnostics: true`），因其不向 `publishDiagnostics` 附带 `version` 字段且实测（JDK 25 + JDT LS 1.58.0 连续 4 轮错→清→错→清复用）`didClose` 不产生幽灵空推送、每次 `didOpen` 均按当前正文发出唯一通知，故仅对该内置服务接收缺失 `version` 的当前文档通知（仍严格拒绝任何错误显式版本、仍保留结束前的磁盘与代次复核）。没有匹配通知时由请求期限报超时，不得当作空集。`didClose`、取消、连接故障都须释放等待者；新打开的文档不得复用旧结果。已有 Python 导航的分析就绪等待共用该通道。
4. `queryDiagnostics(connection, caps, uri, version, signal)` 返回共享 `LspResult`，不自行重试。取消、超时、断开、服务错误沿用导航请求错误通道；结构非法、拉取返回 `unchanged` 或范围倒置为 `malformed_response`。源文件或代次发生变化时由管理器拒绝交付。

## 输出与验收

- 诊断和 Hover 统一由共享的 `redactLspDiagnosticText` 过滤。中文紧邻的全中文路径即使目录只有一个字，也应以文件扩展名及可选的 `:行`、`:行:列` 识别结尾，位置与路径一起替换。`找不到/库/例/样本.ts:3:12` → `找不到[path redacted]`；`读取/用户/乙/应用/文件.ts:10:2失败` → `读取[path redacted]失败`。
- 含连接词的多词目录（如 `/tmp/Research and Development/data/thing.ts`）和以扩展名闭合的多词文件名（如 `/tmp/project name/file with spaces.ts`）均应整体替换为一个 `[path redacted]`。不跨入后续正文、相对路径或包名；仅有中文并列词（包括多个 `输入/输出`、`启用/禁用`）不判为路径。诊断与真实 TypeScript 文档注释 Hover 均须验证替换后的正文和 `partial/scope_filtered`，仅脱敏不标记截断。

- Hover 由目标端 `documents.ts` 归一化：复用共享脱敏替换 URI 片段，不丢弃同行的弃用建议、类型签名或代码。`file:`、`jdt:`、`jar:`、`vscode-remote:` 等来源 URI 及 JDT 来源脚注中的工作区标签不得透传。发生过滤即标 `partial/scope_filtered`，仅过滤不算截断；若只剩 URI 占位、来源脚注或空代码围栏，返回 `hover: null`。未经脱敏的空代码块为 `empty`。协议夹具和真实 TypeScript Hover 验证保留 `@deprecated`、`use newFn instead` 与 `const uri`。

- 诊断引擎返回 `operation: diagnostics`、本次打开的正整数 `version`、`diagnostics` 及通用状态字段。每项仅保留 1 基 UTF-16 半开 `range`、1 至 4 的 `severity`（缺省按错误）、纯文本 `message` 和可选字符串 `code`、`source`。不透传绝对路径、文件 URI、关联位置、原始数据或服务日志；仅对命中的绝对路径、UNC 路径或带协议 URI 片段做定向脱敏并标明 `scope_filtered`，保留 `@scope/pkg`、`./relative`、`node:fs/promises` 等正常代码标识与其余错误正文。
- 只有已收到本次有效的空报告才返回 `empty`。正常命中为 `ok`。按服务顺序至多返回 50 条、序列化后至多 64 KiB；消息最多 1024 个 UTF-16 码元，编号和来源各最多 80 个，不切开代理对。条数或输出超限为 `partial`，使用 `location_limit` 或 `output_limit`，`omitted` 只计整条省略数，`truncated` 区分实际裁剪与仅脱敏。
- 协议夹具覆盖拉取优先级、错误响应、同文件多版本及其他 URI、延后读取、取消和异常退出；验证输出字段、路径脱敏、中文与转义字节边界。真实 TS 及 Python 在临时工程按错误、修复、再次引入错误的顺序查询，校验代码、范围、版本与空结果。未实测的服务与平台不宣称可用。
