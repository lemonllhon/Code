# 协议请求存活判定与超时恢复

## 已确认事实

2026-10-29 22:14 的托管工作树任务（绑定 `ebd46d98…`，`environmentPolicy: "managed"`）准备已完成，绑定日志停在 `Workspace ready. Task checks have not run.`。随后 Host 发出的 `v4/command`（createSession）在 CLI 侧停在 `prepareProtocolExecution`：

- CLI 进程仍在运行（内存采样 `sessions: 0`，MCP lease 正常释放），但没有 `lcode_protocol.session_create.started`；
- 180 秒后 Host 把该进程判为 stale，回收整个 agent 进程树；
- CLI 在 stdin EOF 时以 `LCode Protocol client connection closed` 结束该命令；
- 用户侧看到 `LCodeProtocolRequestTimeoutError: LCode Protocol request timed out: v4/command`。

同一次事故里还有两个放大器：

- CLI 反向请求（`worktree/getBinding`、`runtimeEnvironment/capabilities`、`worktree/prepareExecution`）没有截止时间，Host 不回就永久等待；
- Host 的 `client.onRequest` 在 `exitedWorktreeClients` 分支直接 `return`，不发送任何响应；响应写入失败只记 debug，生产不落盘，链路丢包不可诊断。

## 单一所有者与产品规则

- **请求终态由 Host 协议 client 唯一保证。** 任何进入 `client.onRequest` 的请求必须有且只有一个终态（result 或 error response）。禁止静默丢弃；client 已退出、lane 不符、服务缺失都必须返回结构化错误。
- **进程生命周期由 `LCodeAgentProcessManager` 唯一拥有。** 单条请求超时只失败该请求，不构成进程不可信的证据。只有活性探针失败、transport close、子进程 exit 或写入失败才允许回收进程树。
- **CLI 反向请求的截止时间由 CLI `requestClient` 拥有。** 工作树执行链上的反向请求必须带 `timeoutMs`，CLI 不允许无限等待 Host。
- **命令事实由 CLI `CommandInbox` 唯一拥有。** `v4/command` 超时只表示 Host 放弃本次等待，不推断命令未执行；迟到 ack 由既有请求表丢弃，命令终态仍以 inbox 为准。
- **诊断可观测性。** 反向请求的响应写入失败、以及命令超时后的探活结论，必须写 warn 级日志（生产落盘）。内部运行环境请求（包括 retainSession/releaseConsumer/resolveContext）与公开管理请求遵守同一规则：写入失败记录 method、requestId 和错误摘要，不记录原始参数或完整响应。

## 超时层级

外层必须大于内层，否则外层看门狗会先于内层失败触发。

| 层级                                                                                                                                  | 所有者               | 上限                              | 超时后果                           |
| ------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | --------------------------------- | ---------------------------------- |
| CLI 元数据反向请求（`worktree/getBinding`、`runtimeEnvironment/capabilities`、`runtimeEnvironment/retainSession`）                    | CLI `requestClient`  | 30s                               | 失败当前命令，不产生会话副作用     |
| CLI 准备反向请求（`worktree/prepareExecution`、`worktree/prepareRepair`、`worktree/completeRepair`、`executionSet/prepareExecution`） | CLI `requestClient`  | 15min（覆盖依赖安装 600s 与检出） | 失败当前命令，保留 Host 侧绑定事实 |
| Host `v4/command`                                                                                                                     | Host protocol client | 180s（默认，不放宽）              | 只失败该请求；进程保留             |
| 活性探针 `runtime/capabilities`                                                                                                       | Host process manager | 5s                                | 探针失败才回收进程树               |

`v4/command` 默认 180 秒是有意保留的：放宽 prompt 命令 deadline 会掩盖串行协议队列死锁（见 `lcodeAgentService.sendConversationCommandV4` 注释）。因此 CLI 侧准备反向请求的上限允许大于命令 watchdog；两者语义不同，不能互相替代。

## 事件顺序

```mermaid
sequenceDiagram
    participant B as Renderer/Host 业务
    participant PM as LCodeAgentProcessManager
    participant C as Host protocol client
    participant CLI as CLI runtime
    B->>C: v4/command（180s watchdog）
    C->>CLI: request
    CLI->>C: 反向请求（元数据 30s / 准备 15min）
    C->>CLI: result 或 error（必须有终态，禁止静默丢弃）
    C-->>PM: onRequestTimeout(v4/command)
    PM->>C: runtime/capabilities 探针（5s，不计运行时健康）
    alt 探针成功
        PM->>PM: 保留进程，warn 记录命令超时
    else 探针失败或超时
        PM->>PM: 回收进程树（原有路径）
    end
```

## 验收场景

1. `exitedWorktreeClients` 中的 client 发工作树或运行环境反向请求：收到 `-32603` 错误，不挂起。
2. `v4/command` 超时但探针成功：进程条目保留，后续命令复用同一 client，`reportRuntimeUnavailable` 不触发。
3. `v4/command` 超时且探针失败：沿用原回收路径，进程树被清理，`reportRuntimeUnavailable` 触发一次。
4. 工作树执行链反向请求在 30 秒内无响应：命令以 `Client request timed out` 失败，不产生 `session_create`。
5. 响应写入失败（client 已 dispose 或 transport 已关闭）：warn 记录方法名与 requestId。
6. 内部运行环境请求处理成功或失败后，result/error 的响应写入失败：均由现有请求处理链记录一次 warn，包含 method、requestId；测试使用假协议 client，不启动 Agent。

## 边界与后续

本次不改变 `createSession` 在命令内同步执行工作树准备的既有结构。因此准备耗时超过 180 秒时，Host 仍会放弃该命令的等待（进程保留，命令事实由 inbox 对账）。把准备移出命令、改为独立进度通道属于后续设计，不在本次范围。

## 2026-11-27 macOS 超时后的恢复

日志记录 `v4/command` 在 180 秒后超时，5 秒后探活超时。回收 Agent 使多项待处理请求终止。后续三代进程均在启动阶段因 `provider-mutation-barrier.lock` 超时退出。日志没有保留首个阻塞 handler 或配置锁持有者的可验证身份。复现使用可控的阻塞 handler，以及保留有效 owner PID 的磁盘锁夹具。

- `runtime/capabilities` 只返回静态协议能力。收到后绕过普通队列与会话 residency lease，仍经过进程停止检查。探活保留 5 秒上限，进程回收和命令事实各由原 owner 裁决。
- `workspace/generateText` 等待接收它时已经排队的配置及普通操作完成，然后作为独立请求结算。后续前台命令、会话快照和查询可以继续。只复用原 app、模型绑定及驻留许可。清理、EOF 和晚到响应沿用现有独立请求规则。
- `workspace/cancelGenerateText` 只等待目标 operationId 对应的生成 handler 开始。控制器先登记，再等待 session lease 或模型执行。生成取消后仍保持 operationId 归属至 finally；旧取消找不到目标时无副作用。既有 session/stop 顺序沿用。
- Agent 启动若遇到已明确识别的供应商恢复屏障锁超时，释放本次未完成的 Registry 后重新尝试一次，保留锁身份、恢复 journal 检查和原有单次等待预算。收到退出信号即停止等待。第二次争用和其他错误继续返回真实失败。日志只报告竞争类别。禁止抢占活跃 owner 或回落到可能半恢复的配置。退出原因的设备/进程级确认仍取决于原端日志。
- Desktop continuous 以及手机 replayable 继续复用同一会话 owner 和协议序列。辅助请求前置到达不会改变 accepted command 的快照、重试、ACK 或 initial frame 顺序。

```mermaid
sequenceDiagram
  participant H as Host
  participant T as CLI NDJSON
  participant C as 普通命令队列
  participant A as 辅助生成
  H->>T: 配置更新
  T->>C: 原顺序提交配置
  H->>T: 开始辅助生成
  C-->>T: 前序已提交
  T->>A: 登记对应取消控制器并执行
  H->>T: 会话命令或探活
  T->>C: 原 admission 和 ACK 顺序
  T-->>H: 独立返回静态能力
  H->>T: 按 operationId 取消
  T->>A: 只取消对应请求
```

验收使用真实 NDJSON 验证能力查询可跨过挂起的普通请求、辅助请求保留前序配置屏障、后续命令可运行、取消不会等待无关的排队请求。用真实 server 验证驻留许可仍在等待时可取消，且取消后不会创建模型运行时。供应商启动使用合成锁竞争、取消、持续竞争和无关启动错误验证恢复与失败边界。保留两类 V4 投递、原生反向资源、并发模型探测、shutdown 和 watchdog 回归。

Windows 本地执行协议及 Host 回归共 48 项，全部通过。原 macOS 安装端尚未复测。
