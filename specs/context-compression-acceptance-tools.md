# 上下文压缩的可重复验收工具

2026-10-29：承接 background-compaction-first-send.md。用户授权继续处理剩余项中能通过代码补齐的部分。真实 API、安装包体验、真实语义质量和各平台实机验收仍独立报告。

## 范围与所有者

- 新增仓库内只读诊断命令，复用 agent-build-provenance.mjs 的源码指纹契约，核对明确指定的安装版 Agent 文件。流式计算文件哈希，不执行 bundle、不启动应用、不扫描用户目录、不读取供应商配置、不修改候选或会话数据库。
- 分析明确指定的 Desktop 文本日志和 Agent JSONL 日志。复用现有 local-ttft summary、compact.background.\* 和 bootstrap.app.startup.started 事实；仅输出白名单事件计数、数字指标与构建指纹。报告不复制原始日志、会话正文、凭据、路径或供应商/模型名称。
- 工具只拥有本次进程内的有界统计，Runtime/SessionStore 仍是业务状态唯一所有者。不新增业务缓存、网络请求或生产日志。供应商、推理档位、记忆、自动历史召回和 Agent 生命周期不变。

```mermaid
flowchart LR
  A[明确指定的安装版文件] --> B[只读诊断进程]
  C[现有 Desktop / Agent 日志] --> B
  D[当前源码指纹] --> B
  B --> E[脱敏数字报告与证据缺口]
  F[固定回归用例清单] --> G[本地 Node 测试入口]
  G --> H[Windows / macOS / Linux 手动 CI]
```

## 证据边界

- 磁盘产物匹配不等于运行中的进程已重启；日志内启动指纹只代表被记录的启动，不推断当前进程仍存活。两项分别输出。
- 指纹沿用现有源码字节契约，不一致只报告 source_mismatch；不同提交或检出换行均可能导致不一致，不直接判定哪个版本更新，也不改写原构建标记。
- 仅 quality=complete 的首次输出记录计入可信跨进程耗时；成功请求单独计量。缺少计时开关、日志、阶段或时钟证据时返回 unknown/null，不能填零或宣称无等待。
- clickToHttpSendMs 是现有日志中的首次 HTTP 发送，可能是准备请求；不冒充主模型首字时间。阶段可重叠，分别统计，不相加推断总时长。后台生成时长与前台 compaction 阶段等待分别报告。
- 同 observationId/kind 的重复汇总去重；不同会话的耗时不能串成一条时间线。可按 sessionId 精确筛选 Agent 事件；Desktop 当前汇总没有 sessionId，筛选时列为缺少关联并排除，不按文件顺序猜测归属。
- 流式读取文件，单行最多 1 MiB，单文件最多 512 MiB，最多 16 个日志；最多保留 10,000 条计时观察及 32 个构建指纹。超限、格式损坏、输入不可读均显式报告不完整。错误只输出固定代码，不回显文件内容。
- 产物检查发现缺标记、过期、损坏、检查中变化或不可读时返回失败；日志无证据/损坏/超限时返回不完整。诊断成功不等同于性能验收通过。

## 回归与跨平台入口

固定清单集中执行已有后台候选、冷恢复 SQLite、首次发送、原生协议、请求体积、原文回查、构建指纹、计时边界及新工具测试。仅使用合成数据、本地存储和 mock 模型，不从用户配置创建模型。

新增 workflow_dispatch 工作流，在 Windows/macOS/Linux 各自准备锁定依赖和 CLI 公开构建入口后执行同一清单及离线 128K/192K/256K 基准。默认不绑定 push/PR、不触发部署、不使用 API secrets、不自动发起 workflow；平台未实际运行前仍标记未验收。

## 验收场景

1. 正确/旧版/损坏/缺失 bundle，含空格、中文、方括号路径；不执行文件、原始字节保持不变。
2. Desktop 汇总与 Agent JSONL 混合；旧日志的 52.7 秒前台等待和后台生成耗时分开；重复记录不重复计数。
3. 无阶段、质量不完整、失败请求、非 first_output 观察、不同会话、超大行、跨 chunk UTF-8、非法 JSON、截断日志，均不制造成功或零耗时。
4. 夹具中的凭据/提示/私有路径/动态字段不进入输出；超限报告不完整；统计状态有界。
5. 固定清单全部文件存在、无重复；本机实际执行回归与根 typecheck/lint。CI 定义验证系统矩阵、固定 Node、只读权限、手动触发及无供应商 secrets。

## 使用入口

从仓库根目录执行（路径作为独立参数，PowerShell 使用单引号；不拼接 Shell 命令）：

```powershell
node scripts/diagnose-context-compression.mjs --bundle 'D:\LCode\resources\glm\lcode.cjs'
node scripts/diagnose-context-compression.mjs --log 'D:\logs\desktop.log' --log 'D:\logs\agent.jsonl'
node scripts/diagnose-context-compression.mjs --log 'D:\logs\agent.jsonl' --session 'sess_example'
node scripts/test-context-compression.mjs
```

上述路径为示例；macOS/Linux 同样显式传入实际 bundle/log 文件。没有自动识别安装路径、读取真实配置或上传日志。

## 本机验证记录

- 固定入口覆盖 21 个测试文件，100 项通过，包含真实临时 SQLite 关闭重开、首发容量保护、候选取消和原文回查，以及 9 项新诊断/验收用例。所有模型使用 mock；未调用真实 API。
- 根 typecheck、lint 与架构检查通过；首次 lint 发现新工具一处无用展开，已修正并重新通过。未修改 Runtime、CLI 业务代码或公开协议。
- 只读检查本机安装版 Agent 返回 missing_marker，表明未能取得本轮构建证据；没有执行该 bundle、重启应用或据此断言当前运行进程版本。
- 工作流只完成本地定义验证，未推送或触发 GitHub。macOS/Linux 原生运行、真实安装包体验、真实摘要质量、首发延迟和 RSS 仍未验收。
- 工作区基线远端检查因 SSH 连接关闭未完成；本轮依据本地源码验证，未修改远端配置。
