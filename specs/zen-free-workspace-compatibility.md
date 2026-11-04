# Zen Free 工作区与工具兼容

来源 plugins f7e87877 的 0.1.25；承接 11-02 / 11-04 的 B08。升级目录、三协议端点、版本头和出站工具/响应双向兼容，不复制上游工作区发现机制。

- 原 Host 从已校验 invocation.workspaceKey 提供 requestWorkspaceKey；其含义仍是 workspaceIdentity.trim() || workspacePath，不从提示词、请求 JSON 或客户端 header 猜身份。原 requestSessionKey 继续包含 workspace、remoteSessionId 与 session，不能只按路径或首条消息合并。
- 可选新字段沿现有 AuthDriverContext → transport → Worker 传递；本地旧调用缺字段仍可执行，但使用独立临时 project/session，不读取 homedir 或扫描父目录。不存在新 owner、持久化、缓存或外部账号配置。
- Worker 清除调用者提供的项目/session 头，以可信上下文派生供应商所需不透明标识；原 Runtime 已提供模型环境，插件不再从提示词解析 cwd，不同步读取 Git 文件、不泄漏主目录或远端路径。
- Tool policy 只投影本次发送副本：工具声明、历史调用、tool_choice 和响应名称保持一一对应，别名冲突不得覆盖，原工具权限和执行 validator 不变。假工具占位不能被执行，原工具 ID/结果配对完整。
- Chat、Responses、Messages 走各自的当前 inference 路径；目录为动态事实，未知或不可执行模型不能被静态 fallback 冒充可用。每次模型 POST 都受原单次派发许可，取消和 EOF 清理原读流。
- 先补真实 Worker 的三协议、两个 workspace 相同提示词、伪造头剥离、原历史不变、分片工具名/参数与冲突回归；再改 pin 与构建副本，生成 Worker 和来源声明。真实服务是否接受新版契约单列验证。
