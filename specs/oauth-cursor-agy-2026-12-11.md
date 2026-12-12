# Cursor 与 Antigravity 插件的工具轮和输入

Cursor 模型目录按账号返回的 Auto 枚举提供成本、均衡与智能选择。每个选项映射为同一模型的 optimize_for 参数。原会话池认领工具句柄，只有同一账号、Host 会话、模型与匹配历史才能续接。工具批次中的图片按调用归属，用户的新图片仍属于新输入。长回合在允许的新一次派发上恢复。原生搜索只有在请求中明确开启时执行，已完成的搜索才产生计量，来源由实际完成的搜索事件提供。

Antigravity CLI 通过同一账号的既有 reader 查询额度。手动读取先核对二进制版本，1.5.22 起使用 usage 子命令，旧版仍通过 print 查询。取消结束该查询。后台使用既有读取和退避规则。ACP 只向服务端提供其能接受的工具标识，工具结果和权限检查都使用客户端原名。客户端缩短较早历史后，当前工具的真实 ID、名称和剩余历史仍须一致。Gemini 附带 PDF 时以实际支持的附件能力传输内容，保持附件与会话隔离，禁止扩大对任意本地文件的读取权限。

```mermaid
sequenceDiagram
  participant Client as Desktop / Mobile
  participant Host as Host 账号与派发许可
  participant Worker as 当前账号 Worker
  participant Session as Cursor Run / agy ACP
  Client->>Host: 提交当前会话及工具结果
  Host->>Worker: 账号代次、请求许可与会话标识
  Worker->>Session: 原句柄确认并提交当前工具结果
  Session-->>Worker: 完成事件、计量和来源
  Worker-->>Host: 当前代次有效的响应
  Host-->>Client: 桌面连续流或手机可恢复投影
```

Cursor 的 WebSearch 沿用原来的单次模型请求。内部工具携带的 maxUses 约束该 Run 的搜索授权，每次新搜索或抓取请求都消耗该预算；只将已完成搜索计入搜索数。Cursor 没有按域过滤的接口，指定允许或禁止域时立即报告不支持。链接保留 HTTP 或 HTTPS，混合帧凭据的工具图片保留完整内容。Antigravity PDF 在 Gemini 和 ACP 双方支持嵌入资源时发送；未协商的会话在发送 prompt 前返回不支持。
