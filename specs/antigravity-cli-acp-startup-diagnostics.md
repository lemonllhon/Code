# Antigravity CLI ACP 启动诊断

## 规则与边界

- Proc 是 ACP 启动阶段的唯一 owner。LCode adapter 只提供脱敏诊断和取消信号，不新增会话、凭据或路由状态。
- 启动准备、创建进程、initialize、恢复/新建会话、选择模型和等待 MCP 工具共同使用现有 60 秒 budget；暖进程采用同一机制。不能为未知原因延长超时，也不能自动重发 prompt。
- 固定阶段为 `prepare`、`spawn`、`initialize`、`session_resume`、`session_new`、`model_config`、`model_select`、`mcp_tools`。阶段表示等待点，不证明故障来自网络、凭据、模型资格或 CLI。
- 超时返回 HTTP 504 和 `OAUTH_AGY_ACP_START_TIMEOUT`；进程在启动完成前退出返回 HTTP 502 和 `OAUTH_AGY_ACP_PROCESS_EXITED`。两者保留可读提示：检查供应商代理/网络以及 CLI 能否运行，不表示凭据已过期。取消保留原 AbortError，不分类为超时或退出。
- ACP RPC 已有的阶段请求超时继续保留（例如模型选择的 30 秒）；启动中该内部超时使用同一脱敏超时诊断，不能包装成「模型不可用」。正常 ACP 业务拒绝仍保持原模型错误；启动完成后的模型变更不绑定旧启动信号。
- 公开诊断仅含固定 code/stage、非负整数 elapsedMs/budgetMs、`process=pending|started|exited` 和 `stderr=empty|present`。不转发 stderr 内容、命令参数、CLI 日志、路径、账号、模型、代理地址或任意 cause。
- 诊断沿现有 vendor HTTP error response → Worker fetch → Host 模型请求传递，不扩大 Worker 通用异常序列化；message 也携带固定 code/stage，旧消费者仍能显示等待点。
- 保留固定 vendor 原始字节。兼容 patch 注入阶段 marker，本地 helper 执行 budget、取消和安全投影。账号、客户端身份、实际 `agy acp` 参数不改变。

```mermaid
sequenceDiagram
  participant Caller as 已准入模型请求
  participant Proc as Proc / 启动 owner
  participant Agy as agy ACP
  Caller->>Proc: start / adopt（同一取消信号）
  Proc->>Proc: 创建一个 60s budget，prepare → spawn
  Proc->>Agy: initialize
  Proc->>Agy: session/resume 或 session/new
  Proc->>Agy: model config / selection
  Agy->>Proc: MCP tools/list
  alt 超时或取消
    Proc->>Proc: 关闭本次启动；禁止迟到 spawn / 后续 RPC
    Proc->>Agy: 现有 stop 清理已创建子进程
    Proc->>Proc: 迟到准备仅清理本 Proc 临时目录
    Proc-->>Caller: 固定脱敏诊断或原取消
  else 完成
    Proc-->>Caller: 原会话和 prompt 路径
  end
```

## 验收

1. 用受控本地 ACP 子进程分别卡住 initialize、session/new、model selection 和 MCP tools/list，短测试 budget 下返回准确 stage；生产默认值仍为 60 秒。
2. 启动预算不随阶段重置。准备阶段超时后，迟到的准备不能创建子进程或继续 RPC，临时文件最终清理。
3. 取消、进程退出和超时互不冒充；stderr 中的假账号、Token、路径、代理 URL 不进入公开错误。
4. 真实 Worker fetch 返回固定 HTTP status/code/message/diagnostic，不能仅停留在 helper 单测。现有成功的会话、工具和取消回归保持通过。
5. Desktop continuous 和 mobile replayable 沿用相同模型错误投影，不新增各端 accepted 状态或重试预算。

## 登录后的只读查询

账号的模型目录和额度分别由现有 catalog 和 quota owner 管理。刷新目录时等待当前账号已经启动的 CLI 列表查询和 ACP offer 探测，然后读取同一份缓存。慢于 500ms 的首次实测目录应当在本次刷新返回。查询失败保留上次成功目录。工具调用和推理的启动流程沿用原路径。

手动额度读取把 printOnly 和调用方的取消信号传递至所选账号的 usage reader。明确要求账号验证或申诉时停止后续读取。Host 仅持久化有明确证据的固定原因，设置页提供中英文恢复说明。验证链接、原始响应和账号标识不进入 UI 或日志；取消不能更新账号。

```mermaid
sequenceDiagram
  participant U as 设置页
  participant H as Host 账号服务
  participant W as 当前账号 Worker
  participant C as agy
  U->>H: 刷新目录或额度
  H->>W: 账号和取消信号
  W->>C: models 与 offer，或 print /usage
  C-->>W: 实测结果或厂商拒绝
  W-->>H: 目录、额度或固定原因
  H-->>U: 当前账号的结果和恢复提示
```
