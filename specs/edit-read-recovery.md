# 编辑失败后的读取恢复

## 已确认问题与范围

2026-11-11 外部诊断日志确认，同一会话发生 32 次 FILE_NOT_READ 和 23 次 OLD_STRING_NOT_FOUND，失败之间模型持续发出新请求。相关会话新建，失败前后台压缩被跳过；原日志没有工具路径和读取范围，不能认定首次失败来自压缩、路径差异或截断。

源码另确认：Edit 只返回简短错误；匹配失败保留 ReadFileState，再次读取同一范围可能命中 file_unchanged，无法向模型重新提供用于修正补丁的正文。此次修复该恢复接缝，不推断原会话未记录的根因，不重放用户业务。

## 产品规则、所有权与接口

- Runtime 原 ReadFileState 是唯一读取证据与缓存所有者；Edit 不增加失败计数器、任务队列或调用次数硬停止。
- Edit 的 FILE_NOT_READ、STALE_FILE、OLD_STRING_NOT_FOUND、AMBIGUOUS_REPLACE 保持既有错误码与失败终态，零文件写入。反馈区分 missing_read、partial_read、stale_read、old_string_not_found、ambiguous_old_string，并要求先 Read 同一 file_path 的显式范围、再按真实正文重建补丁；批量失败明确整批未写入。
- 上述失败只使当前项目路由作用域内、当前规范化路径的全部读取范围失效。下一次 Edit/Write 仍须有效读取；下一次 Read 必须返回正文，而非旧缓存回执。成功 Edit/Write 继续复用提交版本，不强制额外重读。
- 使用原 ToolExecutionContext 的窄 recorder 将失效事实交给 executor，随唯一失败结果写入 tool part metadata。内部版本化记录包含规范化文件路径、workspaceIdentity.trim() 或 workspaceRoot fallback 身份 key、原因和失效条目数量，解析时校验；不新增外部协议命令或数据库迁移。日志只增加原因与数量，不增加路径、正文或工具参数。
- 冷恢复按当前活跃分支的工具顺序应用失效记录，再处理后续成功读取/写入；不读当前磁盘来重建授权。旧记录无失效 metadata 时保持兼容，非法 metadata 忽略，不猜测错误文本。
- readFileStateInvalidation 与既有 readFileState 一样仅用于 Agent 内部恢复；bootstrap message mapper 从 App / remote tool state metadata 中移除它，保留原展示字段与错误提示，不改公共协议。
- 权限拒绝、取消、其他业务错误不触发本规则。失败不自动执行 Read 或重放补丁，模型提出的新 Read 仍经过原权限、取消、workspace identity、owner/lease 与路由边界。

```mermaid
sequenceDiagram
  participant M as 模型
  participant E as 原 Edit executor
  participant R as Runtime ReadFileState
  participant S as SessionStore
  M->>E: Edit（缺读 / 旧版本 / 文本不匹配）
  E->>R: 使同文件各范围失效（零文件写入）
  E-->>S: 唯一失败 tool part + 版本化失效 metadata
  E-->>M: 原错误码 + 原因 + 显式 Read 范围指引
  M->>E: Read（原权限与路由）
  E->>R: 实际正文与 revision 成为新读取证据
  E-->>M: 正文（不命中旧 file_unchanged）
  M->>E: 根据正文重建 Edit
  E-->>M: 原 atomic CAS 提交结果
  Note over E,S: Desktop continuous 与手机 replayable 消费同一失败结果；冷恢复按原分支顺序重放失效
```

## 验收

1. 未读、截断、stale、缺匹配、歧义各有正确原因；失败不写文件，不回显原始补丁正文，不误报为成功。
2. 同文件多个缓存范围全部失效，其他文件、项目和 workspace identity 不受影响；Windows 路径别名与 POSIX 复用现有规范化语义。
3. 已读后错误补丁 → 不重读直接改补丁仍被拒绝 → 相同参数 Read 返回正文 → 正确补丁仅写一次。长补丁和批量后段失败同样零写入。
4. 真实 runtime 的非流式、流式结束执行和流中执行模式均传回配对错误；成功 sibling 不重放。Desktop continuous / 手机 replayable 的持久化与冷恢复反馈一致，失效后不恢复旧读授权，后续成功 Read 可以恢复。
5. 权限拒绝、取消、并发 revision 改变仍保持原有保护。执行定向测试、根与 CLI typecheck/lint、格式和 changed 架构检查，记录真实结果后创建本任务独立提交。

## 同一运行时压缩后的读取证据

2026-11-26 本机会话日志确认，多文件 Read 已完成，随后自动压缩成功提交。压缩后的两个 Edit 均返回 missing_read，重新 Read 后成功。另一个截图中的 PowerShell Select-String 只返回搜索结果，直接 Edit 失败，调用 Read 后成功。

- 同一运行时成功提交压缩时，原 ReadFileState 保留每个规范化路径的最新读取证据、版本和截断标记。同一批中不同文件的成功 Read 分别生效。Edit 和 Write 仍按原规则校验证据、当前文件及提交 revision。
- 压缩前的缓存条目需要重新返回正文才能用于 Read 去重。Edit 成功只向模型发送提交回执，因此继续携带这个标记。同一个范围的后续 Read 在正文已返回且文件版本未变时可以再次使用 file_unchanged。压缩前的可编辑证据继续归原运行时，冷恢复、rewind 和原生窗口 portable 恢复仍按各自既有边界处理。
- 搜索结果和未被文件观察机制识别的终端输出不能补充读取证据。Edit 工具说明提示先用搜索定位、再 Read 目标文件。missing_read 提示仍要求用 Read 读取同一文件后重建补丁。
- Bash 的 grep 搜索只产生命中位置。可识别的 Bash 正文观察仍参与写入前校验，后续显式 Read 返回实际请求的正文。压缩后的 Read 补充材料只采用 Read 产生的可验证正文。
- Edit 与 Write 共用读取证据的版本判断。完整正文继续允许等价换行。存在明确版本冲突时，范围 Read 的证据进入已有 stale 恢复。仅提供文件大小的端口在显式 Read 时重新读取目标范围。

```mermaid
sequenceDiagram
  participant M as 模型
  participant T as 文件工具
  participant R as 同一运行时 ReadFileState
  participant C as 压缩提交
  M->>T: Read 两个文件
  T->>R: 分别记录实际内容和版本
  C->>R: 保留每个文件最新证据并标记正文需要重发
  M->>T: Edit 其中一个文件
  T->>R: 校验原证据和当前版本
  T-->>M: 原原子提交结果
  M->>T: Read 另一个文件
  T-->>M: 返回正文并刷新读取证据
```

验收覆盖并行 Read 后压缩、直接 Edit、首次重读返回正文、重复 Read 的缓存命中，以及压缩前已截断的最新证据仍拒绝写入。

Windows 定向回归 84 项通过，包括压缩前后的真实工具执行、文件并发读取、原生窗口恢复、文件外部变更、Desktop continuous 和手机 replayable 的失败恢复。回归使用隔离的文件与会话夹具。

## 文本不匹配的定位与批量重试（2026-11-26）

同一本机会话的 10 次文本不匹配中，5 次能在更早的读取记录中找到原补丁文字。复查显示，后续通过同一版本的目标范围 Read 和修正补丁成功；失败提示中使用的最后一次 Read 起点有时离目标数百行。另经源码确认，含 additional_edits 的同文件原子调用失败时，通用提示会错误指示只重试其中一项。

- 原 Edit handler 使用已加载的原始文件版本诊断位置。旧文本只在本批较早替换之后变得不可匹配时，指出前序替换对暂存文本的影响。可唯一核实的完整旧文本或完整文本行只提供行号，用于下一次显式 Read。有多个合理位置或没有可核实的定位时，要求先用稳定标识符搜索，再 Read 真正相关的范围。
- 诊断只补充恢复提示，现有匹配策略、错误码、读取证据失效和原子版本提交仍由原 handler 与 Runtime ReadFileState 负责。诊断不回显文件内容或补丁，不持久化搜索结果，不产生后台 Read 或写入。
- 单个 Edit 调用失败后只重试该调用。含 additional_edits 的调用失败后重建并提交整个失败批次，后续项的 old_string 以此前项应用后的暂存文本为准。其他已经成功的独立调用避免重放。

```mermaid
sequenceDiagram
  participant M as 模型
  participant E as Edit handler
  participant R as Runtime ReadFileState
  M->>E: 提交单项或原子批量替换
  E->>E: 在暂存内容中逐项匹配
  E->>R: 匹配失败后使同文件的读取证据失效
  E-->>M: 失败项、核实的行号或搜索指引、重试范围
  M->>R: 显式 Read 已定位的真实文件范围
  M->>E: 提交修正后的失败调用
```

验收覆盖长文件中的定位、无法验证位置时先搜索、原子批次后项被前项改写、失败零写入和正确重试后仅写入一次。错误只包含通用说明和可核实行号。

Windows 定向回归 88 项通过，包含长文件、重复和分散定位、依赖前项的原子重试，以及 Desktop continuous 和 Web replayable 的失败反馈。

## 验证记录（2026-11-11）

- 使用仓库固定 Node 24.21.0、pnpm 10.34.6 验证。75 项专项回归通过，其中新增 23 项，覆盖真实 executor/runtime、三种执行模式、Desktop continuous / Web replayable、两种 system 投影、冷恢复、同路径跨项目隔离、权限与取消、实际 Windows formatter，以及 App metadata 隔离。假模型验证调用与状态顺序，不代表真实模型一定遵从恢复指引。
- 根 `pnpm typecheck`、`pnpm lint` 通过；CLI typecheck 27 个任务、lint 14 个任务通过。保留 registry spread 与 background compact 测试中的两条既有 lint 警告，以及 Turbo 的既有 lockfile workspace 提示。测试夹具的初次类型断言错误已修正，最终 typecheck 通过。
- 修改的 CLI 源文件使用该子仓库的 oxfmt 配置格式化；规格使用根配置。`git diff --check` 通过。
- `pnpm verify:pre-push` 通过，含 7 项 Agent 构建输入回归；release input 检查保留其报告的 19 项既有物料缺口，不将其算作本次修复。
- 架构检查 baseline 0 / new 0；受控上下文为 lcode-cli（当前 unmanaged），未新增跨模块依赖。15 个实现文件净增 166 行，读取证据仍归原 ReadFileState，失效通过原失败结果闭合与持久化，不增加 timer、队列或自动补丁重试。
- 未调用真实供应商、重放外部用户业务、修改原会话数据库、替换安装包或发布。macOS/Linux 实机未验证；本轮完成源码、跨平台路径夹具及 Windows 本地原生验证。
