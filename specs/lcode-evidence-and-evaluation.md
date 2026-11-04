# LCode 可复核交付与离线评估

承接 2026-11-04 上游审阅 B01–B03。沿用原 Runtime、UsageStore、Browser WebM 与 Goal evidence；Lemon Workflow 内容包提供组合入口，不创建模型路由、费用账本或浏览器 owner。

## 产品规则

评估输出列出具体退化 taskId 与原因；费用观察同时提供当地日、当地月及总额，三者按币种分开，便于回查日/月消费，不把月界简化为固定 30 天。
费用保留有限数值的计算精度，不以固定小数位把已知的微小非零成本归零；浮点估算不能作为精确账单。
原 UsageStore 的 `inputTokens` 已包含 cache read/write（与 AI SDK v6 归一化契约一致），普通输入计价量为 `inputTokens - cacheCreationInputTokens - cacheReadInputTokens`。缓存读写分别计价，不能再次按普通输入计价；已知缓存量之和超过总输入时拒绝矛盾观察，不截成零。

- 新命令 `/insights` 加载 `lemon-workflow:verifiable-delivery`。它按用户任务执行离线选模评估、费用观测或交付证据整理；不隐式启动 workflow、访问云服务、改变模型/档位或启用收费渠道。原 `/lemon` 行为保持。
- 同包 `scripts/lcode-insights.mjs semantic <json>` 输入同任务的 baseline/candidate 观察。每条含唯一 taskId、两个结果的 passed、quality（0–1）、latencyMs、明确币种的 cost 或 null。只比较配对任务；不同币种分别累计，未知金额单列。不完整、重复、非有限/负数数据拒绝。候选质量不得下降或增加失败，才报告质量门槛通过；是否上线仍由实测任务集和用户的自动选模范围决定。不能把合成夹具结果当实测收益。
- `cost <json>` 读取原 UsageStore 导出的物理 attempt 观察和用户显式价格表。按 providerId/modelId 匹配，输入/输出/缓存写/缓存读四类计价；reasoning 已在 output 中，不重复计费。没有价格、缺失任一实际 token 类别或 usageKnown=false 为未知。输入时区用显式 IANA timezone，按 startedAt 归当地日；金额按币种分别展示，不做汇率猜测。running、取消且用量未知单列；已返回用量的 error/cancelled attempt 仍计入观察。重复 id 拒绝，防止重试/逻辑请求归并丢失真实成本。此处是事后估算，不作账单或硬封顶，不能降低原并发预留。
- `evidence <json>` 只读当前工作区已有文件，生成含相对路径、字节数与 SHA-256 的派生清单。拒绝外部路径、符号链接越界、重复文件及超出 64 项；输入 label/traceId 只作关联标签，不据此授予跨 Host 权限。脚本不执行输入中的 shell、发消息或开启录制。检查结果必须引用原工具/Goal 事实，不把输入文字重新签成“已验证”。
- 指南组合现有流程：正常工具执行 → 检查结果 → 必要的 Browser WebM/截图/媒体 QC → evidence 清单 → 用户可点击文件与限制说明。浏览器使用原 scope/generation，不为录屏跳转用户正在使用的标签；没有实际录制就不填视频证据。无测试、缺文件或环境受限必须保留失败，不用清单替代验收。

```mermaid
sequenceDiagram
  participant R as 原 Runtime / 权限工具
  participant O as UsageStore / Goal / Browser owner
  participant I as insights 只读脚本
  R->>O: 原命令执行、检查与记录（带原 trace/owner）
  O-->>R: 观察导出 / 文件证据
  R->>I: 用户所选观察与工作区相对文件
  I-->>R: 配对评估 / 分币种估算 / 文件哈希清单
  R-->>R: 经原 Desktop continuous 或手机 replayable 交付
```

验收覆盖质量退化、重复任务、未知成本、多币种、重试 attempt、夏令时/跨日、取消/在途、文件篡改可见、越界与链接、真实命令加载和 SEA 资产完整性。所有计算为本地可重现评估，不调用未授权厂商。
