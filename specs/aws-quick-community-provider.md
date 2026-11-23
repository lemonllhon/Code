# Amazon Quick 社区适配

## 来源和入口

采用 httpdone/magpie-aws-quick 0.1.4，固定 adf163c11bdffc74f3ab54af04b63328ec3ec3ed，保留原字节、依赖闭包和 MIT 声明。新增唯一 aws-quick 渠道，名称 Amazon Quick。这是 Quick 双向 WebSocket 协议适配，不标为 ACP，也不启动 Magpie gateway。四个模型 fast / balanced / smart / advanced 是服务端路由档位，不能冒充具体 Claude 型号或承诺账号权限；目录记录 1M 上下文、64K 输出和原图像/推理能力。客户端工具使用社区文本协议，由 LCode 原工具 owner 执行，Quick 的设备工具不是本地权限授权。

## 账号、授权与凭据

- 浏览器 OAuth、复制链接 OAuth、导入本 Host 桌面登录三种方法，编号固定 0/1/2。OAuth 不要求安装客户端。复制链接可手动提供首次发现回调地址，再完成 OIDC；不把外部浏览器打不开 Host loopback 当作认证被拒绝。
- 原 ProviderAccounts 是唯一凭据 owner。OAuth PKCE、nonce/state、回调监听器和当前 challenge 属于原 Worker 操作；取消/超时关闭监听器、终止网络请求，迟到成功仍经原代次/CAS 拒绝。没有社区 oauth-sessions.json、发现文件或第二份持久凭据库。
- 账号身份基于经厂商 user-info 证明的 tenant/account/user 组合，不只按邮箱合并不同租户。刷新沿用 Host 单飞和原提交路径，保留轮换 refresh token，拒绝身份漂移；网络/容量/权限错误不能统统注销。
- 桌面导入只在显式连接或本账号续期时读取；Windows 优先只读 Credential Manager 中已激活或唯一匹配项，歧义不猜测；macOS/Linux 及必要续期使用已安装官方 quickwork-agent 的 outpost auth 接口，结束后清理本次子树。只导入短期 token，不将桌面轮换凭据另存后消费、不直接写系统钥匙环，不自动下载/解压桌面应用。缺客户端/登录或系统依赖显示明确准备信息，浏览器 OAuth 仍可用。
- tenant/issuer/ws/附件出口必须是已支持的 AWS HTTPS/WSS 域，拒绝用户名密码、非标准端口、重定向与任意地址。测试 loopback 映射只由 Host 内部夹具注入。错误与日志不携带 token、回调 code、原始钥匙环输出或 WS 查询串。

## 会话、派发与网络

- Host 的完整 requestSessionKey 先哈希；清除所有调用者会话亲和头。没有 Host key 时每次独立，不跨工作区/远程/会话复用。
- Worker 只维护有界、内存中的协议 thread cache。仅完整历史严格前缀可续用；身份、档位、effort、完整 system/tool schema、工具参数或图像改变均开始新线程。移除模糊锚点、仅 session-id 的重写续用和磁盘 thread 缓存。原历史不改。
- 一个 admission 最多一次 user_message；过期线程/无正文/断链交原 Runner，不隐式重发。WS 建连/握手/等待均可取消；握手无 ACK 不当成功。明确 frame 超限返回 413，不静默裁剪历史、system 或工具 schema。媒体上传失败不能假装已发送图片。
- 单帧超限使用固定 `aws_quick_frame_limit` / `invalid_request_error`，说明需缩减上下文或工具定义；1M 是服务端线程窗口，不能证明首帧可容纳 1M 输入。Host 和实际 SDK/Runner 必须保留 413 并终止原样重试。系统提示、工具定义均不能被静默删减。
- HTTP 与 WS 都使用 Host 当前供应商代理、noProxy 和 CA；不使用全局 dispatcher。新操作读取新网络事实，已有请求在原代次完成。原 transport 管账号 Worker 的物理释放；每次 WS/dispatcher 有明确清理 owner，EOF/异常/取消/Worker 销毁均结束 socket。代理撤销不能继承 Host 的另一出口。
- 短期桌面导入通过内部 child-stop/child-stopped 请求原父 transport 的 PluginChildOwner 回收已登记子树；Worker 不先杀根导致 Windows 丢失祖先关系。未知/已退出 PID 不操作，重复请求共享同一清理结果，最终 Worker 关闭仍排空同一账本。
- 保留正文、reasoning、工具参数/结果、usage/cache、finish 和错误。实际工具名须属于本次声明；不执行 Quick 端观察到的内置工具。工具续轮仍由原 Runtime 准入。

## 额度与界面

- 原 Quotas 投影真实 entitlement 数值，未知不能伪造成 0；相同数值不能证明两个 entitlement 共池。没有厂商周期证据时不猜月初 reset；试用到期可展示，不伪造余额或自动启用付费。
- 原授权 UI / hooks 展示三种方法，中英文文案明确依赖和复制地址步骤；桌面和 320px 手机都可连接、取消、提交 code。UI 不接收内部 session/token，手机复用选定 Host，不读取手机凭据。
- 窄屏授权操作行允许换行，完成和取消按钮都须完整可见；不能仅用页面无横向滚动掩盖按钮被弹框裁切。

```mermaid
sequenceDiagram
  participant U as 桌面/手机
  participant H as 原 Host ProviderAccounts / Runner
  participant W as aws-quick account Worker
  participant Q as AWS OIDC / Quick WS
  U->>H: 原授权命令 / 输入 / 取消
  H->>W: challenge 或 grant generation + signal
  W->>Q: PKCE / 一次刷新 / 单次 user_message
  Q-->>W: 身份、正文、工具、usage 或错误
  W-->>H: 原凭据提交 / 事件 / 执行结果
  H->>H: CAS / owner / 配额与后续 admission
  H-->>U: Desktop continuous / Mobile replayable
  Note over H,W: 无第二份账号存储；严格 thread cache 仅为协议上下文
```

## 先行回归和验收

先验证不存在渠道的失败，再补授权 nonce/state/PKCE、复制回调、取消/迟到、同邮箱不同 tenant、刷新轮换/漂移、桌面路径/歧义/缺失；实际 Worker + loopback HTTP/WS 验证文本与 SSE、工具完整回合、严格续轮/编辑/图片/跨 Host 隔离、超限零 user_message、失败零隐藏重发、usage、额度未知值、代理新连接/撤销与物理清理。UI 运行生产组件并检查截图。测试不操作本机真实凭据、不发付费模型请求。

本轮同时核对两个已接入 DuMate 社区源；没有新提交时保留 pin，不制造版本改动。最终生成 Worker、notice/inventory、Agent；执行类型、lint、架构、适用回归和提交快照核验，自动 commit，不推送、不发布。真实平台/厂商验证单独记录。

## 运行故障追查（2026-11-23）

已观察到一次约 92 秒后正常完成的主请求，以及另一次客户端累计 4 次取消前重试、重新提交后 11 次 502。前者包含正文并有 turn.completed；后续预测/记忆提取的后台失败不能当成主轮次未结束。后者的原输入仅在内存中送往本地 HTTP/WS 夹具：当前源码和已安装 Worker 都返回 413、零 user_message；原运行环境的 502 尚未在隔离 Host 中复现，不能据此断言都是网络或同一异常。

Host `ProviderAccountTransport` 是 HTTP 错误投影的唯一所有者：Worker 已认证的 ToolSchemaCompatibilityError 固定契约必须成为 400 / invalid_model_request / retryable=false，不能被通用 catch 改成 502。其他异常保留原有 502 分类，同时通过原 service logger 记录固定阶段、固定错误类别与供应商 ID；不记录异常原文、请求/响应、票据、凭据或路径。HTTP 响应只返回安全固定 code / diagnostic，不透传任意错误对象。诊断不改变路由、重试预算、账号状态和 Desktop continuous / Mobile replayable 的原 owner。

```mermaid
sequenceDiagram
  participant R as 原 Runner
  participant H as Host transport / account pool
  participant W as Quick Worker
  R->>H: 原单次授权票据和请求
  H->>W: 已准入请求
  W-->>H: 固定输入错误或 413；零 user_message
  H-->>R: 400/413 和固定错误事实
  R->>R: 终止原样重试；保留真实错误
  Note over H,W: 未知异常由 Host 记录安全阶段；不能猜测为输入错误或丢弃为无因 502
```

先行回归覆盖：生产 Worker 单帧错误 code；实际 Host→SDK/Runner 超限终止、工具 schema 编译失败不重试；未知异常仍为 502 且不泄漏异常原文。没有通过缩短时间、删除系统提示或静默裁剪工具解决延迟。
