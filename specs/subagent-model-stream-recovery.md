# 子智能体模型流中断恢复方案

已实现并使用故障注入验证。模型流与工具流水线 256 项、工作流恢复 7 项、卡片组件 6 项和 Chrome 浏览器 5 项通过。浏览器覆盖 1280px 桌面和 390px 手机布局。仓库类型检查、Lint 与变更范围架构检查通过。

## 现场问题

同一批两个前台 `Explore` 子智能体中，一个正常完成，另一个在模型 SSE 流中收到供应商错误码 `upstream_http2_stream_error` 和消息 `Upstream HTTP/2 stream failed`。失败记录显示 `attempt=1`、`maxAttempts=11`、`reason=unknown`、`retryable=false`。父轮继续执行并完成。日志证实了供应商返回了错误和适配器的分类结果，具体断流点仍未知。

父工具结果已保存具体错误。子任务终态摘要可能只剩 `Turn execution failed`，父会话卡片默认只显示「执行失败」，具体原因依赖悬停。现有两条问题分别落在供应商错误分类和失败状态投影。

## 第一阶段：识别断流并沿现有边界恢复

- 在 [ProviderBusinessError 网络分类](../apps/lcode-cli/packages/adapters/src/model/failure-provider-business-network.ts)中匹配完整错误码 `upstream_http2_stream_error`。无可信 HTTP 状态或正常 SSE 的 HTTP 200 包装时，分类为可重试的 `network_error`，同时保留原始供应商码和 cause。确定性拒绝、限流和其他真实 HTTP 错误各走原有分类。使用结构化错误码判断，单独出现的相似文案继续按现有规则处理。
- [模型 Runner](../apps/lcode-cli/packages/adapters/src/model/runner-stream-failure-policy.ts)负责同一个子模型请求在可见流边界前的重试，沿用原有请求预算、取消、带随机抖动的退避和每次尝试的清理。传输层继续持有响应流资源，实际模型请求由 Runner 发起。
- 非空正文、推理或者完整工具声明跨过流边界后，交给 [Core 流恢复](../apps/lcode-cli/packages/core/src/runtime/methods/streaming-recovery.ts)按安全锚点接续。有工具活动时，以 [工具账本](../apps/lcode-cli/packages/core/src/runtime/methods/streaming-tool-coordinator.ts)为准，复用已完成结果。副作用是否落地无法确认时，保留 `unknown_execution_state` 并禁止自动重放该调用。取消或预算耗尽后沿原路径收口为终态。
- 父工具批次按原 `toolCallId` 接收各子任务的结果。在途恢复和最终失败都归原子会话，已完成同批任务保留结果。动态工作流通过共享适配器得到同一分类，Workflow Driver 继续负责自己的 actor、退避及 journal，恢复从原所有者进入。

```mermaid
sequenceDiagram
    participant P as 父 Agent 工具批次
    participant C as 原子会话 Core
    participant R as 模型 Runner
    participant S as 供应商 SSE
    participant V as 会话投影
    P->>C: 启动子任务并关联 toolCallId
    C->>R: 发起模型步骤
    R->>S: 发起模型请求
    S-->>R: 结构化 SSE 断流错误
    alt 尚未发出可见内容或完整工具声明
        R->>R: 分类后按现有预算和取消状态裁决
        R->>S: 预算内重试同一子模型请求
    else 已越过流边界
        R-->>C: 返回原始 cause 和已归类错误
        C->>C: 沿原安全锚点和工具账本恢复
    end
    C-->>P: 回传该子任务的独立结果
    P-->>V: 发布子任务状态或最终错误
```

## 第二阶段：详细原因写入日志，卡片显示一句概括

- 将 [子智能体前台和后台终态](../apps/lcode-cli/packages/core/src/subagent/runner.ts)统一到现有错误提取与脱敏逻辑，保留稳定错误分类和简短摘要。原始断流和随后的流清理异常分别记录，终态摘要以原始失败为准。
- 复用原工具结果、子任务生命周期和 V4 投影。最终失败的卡片直接显示一句本地化原因，例如「模型连接中断」。取消沿原终态呈现。具体供应商响应、堆栈、请求标识和尝试次数仅用于诊断日志。
- 对同一失败，在线事件与冷读投影输出一致的简短摘要。旧记录优先从可识别的失败事实生成摘要，原因未知时显示通用失败。桌面沿 continuous 增量，手机沿 replayable 重连与快照，读取保持只读并复用原工作区身份和 attachment 权限校验。
- 用 `traceId`、`requestId`、`toolCallId`、尝试次数、流边界、错误码及重试裁决串联已有的结构化诊断。日志只记录脱敏的诊断字段。利用分类结果区分已安排重试、预算耗尽、用户取消和越过流边界后交给 Core 的情形。

## 验收

| 场景                                 | 注入方式                                                                           | 核心断言                                                                                                                          |
| ------------------------------------ | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 同批两个 `Explore`，其中一个首发断流 | SSE 夹具先返回目标错误码，再成功                                                   | 同一子会话发起第二次模型请求。两个子任务分别结算，成功的一项只执行一次，父轮继续                                                  |
| 已有文本、推理或工具声明后断流       | 在对应流边界后注入同一错误                                                         | Runner 不重放该流。Core 从原锚点恢复。已完成工具调用计数为 1，执行状态不明的写入保持 `unknown_execution_state`                    |
| 信号判定和取消                       | 目标码的无状态及 HTTP 200 包装、同文案但无码、鉴权失败、参数错误、限流、退避中取消 | 目标码场景归为网络故障。其他输入保留原分类，退避期间取消后新增请求数为 0                                                          |
| 持续断流和清理失败                   | 小预算夹具持续报错，并在清理时注入次生异常                                         | 物理请求次数匹配配置，终态保留原始失败且诊断能区分两种异常                                                                        |
| 终态详情与恢复                       | 用失败数据驱动桌面、手机和冷加载，手机在失败前断开再重连                           | 桌面和手机卡片直接显示一致的简短原因，日志可追溯具体故障。冷读和重连新增模型请求为 0                                              |
| 动态工作流                           | 分别注入单次断流、持续断流、确定性供应商错误和显式取消                             | 原 actor 和 journal 继续持有执行权，已完成 ask 保留结果。持续断流按现有策略等待和退避，确定性供应商错误与显式取消各自按原规则收口 |

模型层沿 [`test-model-stream-tool-pipeline.mjs`](../scripts/test-model-stream-tool-pipeline.mjs) 和实际 `Agent` 入口增加确定性的故障注入，断言物理请求数、工具执行数及子会话身份。投影层扩展 V4 冷读及 detached child 两种交付模式回归，再补桌面宽度和手机宽度的浏览器交互用例。实现后执行根目录及 `apps/lcode-cli` 的类型检查和 Lint，以及 `pnpm architecture:check --changed`。

相关规范：[模型流与工具流水线](model-stream-tool-pipeline.md#传输中断与投影恢复诊断)、[并发子智能体](concurrent-subagent-architecture.md)、[子会话历史与恢复所有权](subagent-history-and-resume-ownership.md)。
