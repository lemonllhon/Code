# OAuth 发送副本与授权回归

- Command Code 原工具 schema 的 surrogate 范围 pattern 会被服务拒绝。采用 0.1.25 的供应商序列化处理，只变更该路径的 schema keyword。运行时原 schema、工具权限、调用参数和单次派发仍由原 owner 管理。
- ZCode 0.1.71 在授权轮询 ready 却无 access token 时明确失败，凭据不提交。Start 请求排队 429 反映原队列事实。LCode 单次派发补丁继续阻止 Worker 重问同一模型。
- Responses OAuth 的函数调用和结果用同一个确定算法缩短超过 64 的 call_id。Codex 与 ChatGPT API 账号通路都在原发送副本完成映射，历史、工具参数和响应 ID 保持原值。普通短 ID 保留，API Key 通路沿用原规则。显式加速沿用 3e9b7a70 的档位契约。
- Cursor 0.2.50 优先使用原 Run 上与当前工具步骤对应的用量记录。最终结算保留直接测得的本步用量。只有整轮用量而缺少最终步骤独立帧时，估计的最终份额与前序未上报份额之和受整轮剩余量约束。保留原 Dashboard 后备查找、Host 作用域和跨代理代次工具续接。WorkBuddy 0.2.38 的 reasoning chunk 保持单一内容块，真实的工具序列仍原样转发。
- Cursor 同一 Run 重发已结算的模型调用 ID 时，首次对外发出的用量继续作为扣除依据。

```mermaid
sequenceDiagram
  participant U as Cursor Run
  participant W as Worker NativeSession
  participant H as LCode Host
  U->>W: 原生工具调用和工具数量
  W->>W: 登记原 Run 工具句柄
  W->>H: 通知工具归属
  U-->>W: 本工具步骤用量帧
  W-->>H: 工具批次及本步用量
  H->>W: 同一归属的工具结果
  W->>U: 在原 Run 提交结果
  U-->>W: 最终内容与整轮用量
  W-->>H: 最终步骤与仍未结算的量
```
