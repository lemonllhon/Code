# MCP 配置与排障

从 LCode 设置中的 MCP 管理入口查看实际 server 名、启用态、连接状态和错误，确认当前
User/Workspace 及 Host。持久化配置位于主配置的 `mcp.servers`，不是凭空创建一个
`mcpServers` 根字段。当前配置加载器不提供旧指南所述的 `.agents/mcp.json` 自动 fallback；
外部文件应通过实际提供的导入入口或明确转换进入当前配置，再验证来源。

- stdio 使用 `type: "stdio"`、`command` 和数组 `args`，可设置 `cwd`、字符串 `env`、
  `enabled`、`timeoutMs`。不要把命令和所有参数拼成一个 `command` 字符串。
- HTTP/SSE 分别使用 `type: "http"` / `"sse"` 和 `url`，可设置字符串 `headers`；
  不给它们添加 stdio 的 command/args。协议模式与 OAuth 以当前设置/schema 的支持为准。
- [stdio 示例](../examples/mcp-stdio.json)、[HTTP 示例](../examples/mcp-http.json)
  需要换成用户真实服务。示例不是随 LCode 提供的可执行服务器。

优先按故障阶段定位：

| 现象                  | 证据与下一步                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------ |
| 列表完全没有 server   | 检查目标配置路径、JSON/schema 诊断、scope、`features.mcp`，以及同名 User 配置是否覆盖项目配置    |
| 有条目但未连接        | 查该 server 的 `enabled` 和当前连接/重连结果；不要只盯配置文本                                   |
| stdio 无法启动        | 在同一个 Host 检查 command 是否存在、args/cwd 是否正确、GUI 进程继承的 PATH/env 是否满足服务要求 |
| 握手失败/输出解析错误 | server 的 stdout 只能用于 MCP 帧；调试日志应去 stderr。普通长期进程不等于 MCP server             |
| HTTP 401/403          | 核实该服务的认证与授权；日志中只保留状态码和去敏错误，不输出 token/headers                       |
| HTTP 404/协议协商失败 | 核实真正 MCP endpoint 和所选 HTTP/SSE/协议模式，不能把网站首页当 MCP endpoint                    |
| 已连接但工具缺失      | 核实服务返回的工具列表、工具启用状态及目标会话是否已刷新；工具名应以实际枚举为准                 |
| 远端独有故障          | server 在目标 Host 运行，`localhost`、文件路径、证书及代理均按该 Host 解释                       |

当前 Workspace MCP 默认可信并自动连接。连接失败不应归咎于不存在的统一“项目 MCP
待信任”门禁；认证、服务能力和工具调用权限仍各自生效。项目 stdio 的相对 cwd 按项目
配置所在 base dir 解析；User 配置建议明确 cwd，避免依赖桌面启动目录。

网络问题核对 LCode 网络设置、`network.httpProxy` / `network.caCertFile` 及实际生效的
`LCODE_HTTP_PROXY` / `LCODE_AGENT_CA_CERT`。stdio 子进程自己的代理需求要核实其 env，
不能认为应用代理会自动成为每个工具进程的全部环境。不要关闭 TLS 校验来掩盖证书问题。

修复后按原 UI/会话入口刷新连接，确认握手及工具枚举，再在已授权范围内做一个适合该
服务的最小验证调用。没有真正连接或调用过时，明确写“配置已校验，连接/调用待验证”。

维护依据：`adapters/src/config/schema.ts`、`config-factory.ts` 中
`resolveEffectiveMcpServers`，`bootstrap/src/app/runtime-config.ts`。
