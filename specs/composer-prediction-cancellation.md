# 输入建议截止与取消

在 [输入建议](./composer-predictions.md) 的自动一次、手动 Tab、会话归属与灰字展示规则下，补充取消和截止的处理。单条 `generateWorkspaceText` 用时约 30 秒的取消日志缺少请求来源，无法据此确认主任务失败。

- CLI Runtime 持有每个完成边界的单次自动许可、在途请求、缓存和原有 30 秒预测预算。只有本地预算先到期，且返回对应信号原因或结构化取消错误时，才通过已有结果字段返回 `text=""`、`finishReason="prediction_deadline"`。不重发自动预测，不缓存灰字，不修改主任务。保留模型调用用量与失败事实。主动取消、上游自行取消和实际模型或存储异常继续传给调用方。
- 读取投影和会话文本后、模型调用前、缓存和复用结果前，重新确认取消信号与完成边界。旧调用方取消时，仍有效的手动请求重新检查同一个在途槽位；多个等待者只能启动一次替代生成。真实错误不能触发替代生成。
- Host 的协议超时独立于模型截止。已发出的预测若先收到调用方取消，或协议等待超时，按原客户端和原 operationId 最多通知一次取消。保留协议超时错误。预测与其取消通知超时都不能单独导致 Agent 被回收。普通生成保持原有行为。
- 桌面连续链路和手机可恢复链路共用原 Host、CLI 及信号传递。空建议恢复原占位符，允许再次手动按 Tab。加载、键盘、触屏与焦点规则不变。

```mermaid
sequenceDiagram
    participant U as Composer
    participant H as Host
    participant R as CLI Runtime
    participant M as 模型
    U->>H: 精确会话边界与取消令牌
    H->>R: generateText(operationId)
    R->>R: 验证边界，共用在途请求，读取后再检查取消
    R->>M: 携带调用方与截止的联合信号
    alt 本地预算到期
        R->>M: 取消
        M-->>R: 对应取消
        R-->>H: 空建议，prediction_deadline
        H-->>U: 结束加载
    else 用户取消或协议超时
        H->>R: cancelGenerateText(operationId)
        R->>M: 取消仍在途的请求
        H-->>U: 保留原取消或超时
    else 上游或读取失败
        R-->>H: 原失败
        H-->>U: 结束加载，不自动重试
    end
```

验收覆盖本地截止与真实失败竞态、调用方先取消、读取中取消零模型调用、取消后并发手动接替、结果重验期间取消，以及 Host 等待超时后对原操作的单次取消。只用合成会话与模拟模型，禁止记录预测正文。
