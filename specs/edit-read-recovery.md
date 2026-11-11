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

## 验证记录（2026-11-11）

- 使用仓库固定 Node 24.21.0、pnpm 10.34.6 验证。75 项专项回归通过，其中新增 23 项，覆盖真实 executor/runtime、三种执行模式、Desktop continuous / Web replayable、两种 system 投影、冷恢复、同路径跨项目隔离、权限与取消、实际 Windows formatter，以及 App metadata 隔离。假模型验证调用与状态顺序，不代表真实模型一定遵从恢复指引。
- 根 `pnpm typecheck`、`pnpm lint` 通过；CLI typecheck 27 个任务、lint 14 个任务通过。保留 registry spread 与 background compact 测试中的两条既有 lint 警告，以及 Turbo 的既有 lockfile workspace 提示。测试夹具的初次类型断言错误已修正，最终 typecheck 通过。
- 修改的 CLI 源文件使用该子仓库的 oxfmt 配置格式化；规格使用根配置。`git diff --check` 通过。
- `pnpm verify:pre-push` 通过，含 7 项 Agent 构建输入回归；release input 检查保留其报告的 19 项既有物料缺口，不将其算作本次修复。
- 架构检查 baseline 0 / new 0；受控上下文为 lcode-cli（当前 unmanaged），未新增跨模块依赖。15 个实现文件净增 166 行，读取证据仍归原 ReadFileState，失效通过原失败结果闭合与持久化，不增加 timer、队列或自动补丁重试。
- 未调用真实供应商、重放外部用户业务、修改原会话数据库、替换安装包或发布。macOS/Linux 实机未验证；本轮完成源码、跨平台路径夹具及 Windows 本地原生验证。
