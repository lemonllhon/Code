# 工具取消、参数与 MCP 失败恢复

## 重复工具调用死循环提醒（2026-12-13）

- **唯一所有者**：`ToolExecutorImpl` 按执行器实例持有内存级 `RepeatToolCallTracker`（主会话与各子代理各自独立，不跨会话共享）。
- **指纹与全结局覆盖**：对每次非用户取消（排除 `ToolCancelled`）的工具执行结果，按规范工具名与深度按键名排序后的参数 JSON 计算 `(canonicalName, sortedJsonInput)` 指纹；覆盖正常返回、业务失败、参数校验拒绝、`ToolNotFound`、目录规则暂缓与权限拒绝（`PermissionDenied`），在连续第 `[3, 5, 8]` 次命中同一指纹时向 `result.modelContent` 附加建议性 `<system-reminder>`（第 3 次温和提醒，第 5、8 次附带截断至 `500` 字符的参数摘要），绝不阻断工具调用，也不写入 UI `display` 或实时卡片摘要。
- **防洗白与合法等待重置**：`TodoWrite`、`TodoRead` 属于透明记账工具，既不递增也不重置计数（防止 `Grep(x) → TodoWrite → Grep(x)` 洗白死循环）；`AskUserQuestion` 成功返回，或 `TaskOutput` 成功且任务已结束/读取到新增字节（`nextCursor > cursorStart`）时重置连续链，空轮询无新增输出的 `TaskOutput` 仍正常计入提醒。
- **用户轮次与内联引导重置**：`AgentRuntime.beginActiveTurn` 启动新轮次以及 `drainPendingInput` 消费当前轮用户内联引导（guide/steer）时调用 `toolExecutor.resetRepeatCallTracker()` 清零计数。

## 已确认原因与范围

本地会话诊断确认三类独立事实：主动停止导致 WebFetch 取消；模型提交非法 JSON 后执行器拒绝、后续模型请求继续；HTTP MCP 在 TLS 建连前断开，以及远端命令实际运行后返回退出码 1。此次不修改供应商限流、模型配置或历史会话，不重放用户命令。

## 产品规则与所有者

- 原 executor 独占工具执行及终态。主动取消仍闭合原工具结果，但日志记 `tool.call.cancelled`/info，不记执行故障；超时、权限拒绝和真实异常保留各自分类。取消不触发自动重跑。
- 参数解析仍由 model adapter 持有；非法或截断 JSON 不猜参数、不调用 handler。初次拒绝通过原配对结果返回解析原因、工具 schema 声明的有界必填字段及类型，并明确只重新提交失败调用、不要重复已完成 sibling。字段提示是 schema 说明，不把空对象占位误报为实际缺参。修正调用重新经过原校验、审批和执行入口。
- MCP HTTP transport 独占单次 HTTP 请求恢复。仅 `POST tools/call` 的确定性建连前故障（DNS、连接拒绝、连接超时及 Node 明确的 TLS 握手前断开）允许原请求最多再发一次。每次调用使用同一 SDK signal、预算、JSON-RPC id、参数和请求头，不重建共享 session、不增加另一套队列。第二次失败原样返回。
- `tools/call` 使用 `redirect: error`，避免先在原地址执行、跟随重定向失败后被当成未发送；服务器应配置最终 MCP 地址。GET、其他 RPC、认证/证书错误、HTTP 错误响应、响应读取失败和一般连接重置均不自动重发。用户取消始终优先。
- MCP 的 `isError` 继续是失败，不能当成功或重试整个命令。原服务端正文和媒体通过现有序列化及 artifact 通道保留；卡片错误摘要带首尾有界文本，避免只有通用错误或丢失长输出末尾的退出原因。没有文本时沿用通用错误。
- Desktop continuous 与手机 replayable 消费同一 executor 事件和持久化工具结果；owner/lease、workspace identity、审批和请求 admission 不变。无需新协议或迁移。

```mermaid
sequenceDiagram
  participant M as 模型
  participant E as Executor（工具 owner）
  participant T as MCP HTTP transport
  participant S as MCP 服务端
  M->>E: 工具调用
  alt 参数非法
    E-->>M: 配对失败结果 + schema 提示（零副作用）
    M->>E: 单独修正失败调用
  else 参数合法
    E->>T: 原权限与 admission 后发送
    T->>S: POST tools/call（禁止跟随重定向）
    opt 确认建连前失败且未取消
      T->>S: 同一请求最多重试一次
    end
    S-->>E: 结果 / 业务失败 / 网络异常
  end
  E-->>M: 唯一结果，经原事件与历史交付
  Note over E,T: 主动取消闭合一次；不复活，不重放已执行命令
```

## 验收

工作流工具在审批前可能读取前驱运行、脚本或模型目录。工具执行器负责把输入解析器返回的业务失败和抛出的运行时错误都交付给原调用。读取失败时关闭对应工具行一次，保留同批其他调用的各自结果。PreToolUse 改写后参数不合法也通过同一个错误事件和模型结果收口。事件投递故障仍由原传输链路处理。

```text
原调用 → 读取执行所需输入 → Hook 及参数复核 → 原审批与执行
             └── 解析异常 ──┴── 复核失败 → 原调用 ID 的错误事件与配对结果
```

1. 非法 JSON 的 Bash 样例零执行；反馈只有受控 schema 字段与类型，无原始正文；多工具批次不重放成功 sibling，修正后只执行一次，主轮正常完成。
2. 停止进行中的 WebFetch 类工具只闭合一次取消事件与 info 日志；普通错误仍为 error，超时不误记取消。
3. 模拟 TLS 握手前断开、DNS 和拒绝连接时同一 HTTP 调用恢复一次；参数、身份、signal 不变。取消、第二次失败、一般 ECONNRESET、业务 isError、证书错误、HTTP 4xx/5xx、GET/其他 RPC 不重放。
4. 长 MCP 错误摘要保留末尾错误与退出码，正文/媒体顺序和 artifact 不变；空文本继续通用摘要。验证实时结果与冷恢复一致。
5. 执行定向回归、根与 CLI typecheck/lint、changed 架构检查，记录真实结果后仅提交本任务文件。

## 验证记录（2026-11-08）

- 70 项专项测试通过：真实 MCP HTTP transport、原生 HTTP 重定向隔离、建连前恢复、取消/超时分类、schema 反馈、三种执行模式的批次修正与成功 sibling 不重放、MCP 业务失败后继续及媒体冷恢复。测试仅使用桩与本机测试服务，不重放原会话或安装命令。
- 使用指南 6 项 resolver/打包测试及 1 项真实构建 CLI E2E 通过；CLI 构建成功。指南补充取消、参数修正、网络恢复边界及最终 MCP 地址要求。
- 根 `pnpm typecheck`、`pnpm lint` 通过；CLI typecheck 共 27 个任务通过，lint 共 14 个任务通过，保留 registry spread 与 background compact 测试的两条既有警告以及 Turbo lockfile 提示。使用 mise 指定 Node 24.21.0 执行最终验证。
- `pnpm verify:pre-push` 通过，包含 7 项 Agent 构建输入检查；架构检查 baseline 0 / new 0。代码仅修改 `lcode-cli` 模块，8 个实现文件净增 164 行；新增状态为单次 fetch 的局部恢复控制，未新增队列、持久化或跨模块接口。
- 开工 freshness 脚本因远端关闭连接而未完成 fetch；按当前检出验证，不将其记作远端已同步。远端脚本自身公网路由探测失败不属于已修复的客户端缺陷；供应商 429/3008 按用户要求不改。
