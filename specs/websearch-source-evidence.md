# WebSearch 来源证据

承接 2026-11-04 B04。沿用原 WebSearch ToolHandler、权限、ModelInvocationContext、Runner、UsageStore 和供应商网络出口。搜索只在显式工具调用时执行一次现有内部搜索请求；不因缺来源自动再发模型请求，不把 OAuth 更新隐式变成 MiniMax Matrix/搜索权限。

结果 owner 为 `core/tool/handlers/websearch-results.ts`。聚合 SDK sources、原生工具结果与 summary Markdown 的 HTTP/HTTPS 来源，拒绝带用户名/密码及非网页 scheme。去重使用 URL 解析后的标准 host/origin，但 path/query 大小写有语义，不能整个 URL 转小写。返回规范化后的链接，保留标题、用量、搜索计数和原 trace。没有来源仍是没有来源，不生成虚构出处。格式化后的链接沿用这些规则。

验收：不同大小写 path/query 都保留，同站默认端口和 host 大小写合并；跨站独立；javascript/file/带凭据 URL 不作来源；原 result 不变；工具失败/取消不隐式搜索回退，实际调用归原账号和 UsageStore。MiniMax 新端点没有厂商验证，不在本契约中声称支持；已有 MCP/插件的 ToolSearch 仍走原工具契约。
