# OAuth / local agy CLI：2026-11-18

> 当前状态：旧 `antigravity` HTTP 渠道已按 [移除规范](./antigravity-http-removal.md) 删除；Gemini CLI 与 `antigravity-cli` 保留（原 `agy-cli`，见 [重命名规范](./antigravity-cli-channel-rename.md)）。下文涉及旧 HTTP 渠道的规则和验证仅作为历史记录，不再表示现有功能。

> 安装规则已由 [按需下载规范](./antigravity-cli-managed-install.md) 更新：显式连接缺失 CLI 时自动下载，其他操作不安装；后台自动更新仍禁用。下文“不自动安装”是本轮最初基线。

## 产品规则与所有权

- 既有供应商按固定上游提交升级。Devin 静默请求返回 504；Qoder 首帧静默、停滞队列和 Kimi 工具历史按厂商协议处理。Trae 企业目录和请求保持企业席位归属，不在一个物理 attempt 内改向个人计费。
- 新增独立渠道 `agy-cli`，显示名 `Antigravity (local agy CLI)`。保留原 `antigravity` 渠道与账号，不自动搬移凭据。模型调用仅通过本机真实 `agy acp`，不使用原 Google HTTP 模型接口。
- CLI 缺失是依赖问题，不是授权失败。只使用已安装 CLI，不自动安装、更新或启动交互式登录；授权入口可显式使用 agy 自己的 Google 登录。
- Host ProviderAccounts 仍独占连接、代次/CAS、取消和持久化 grant。agy 独占其 token 文件与 ACP 会话；LCode 不把 token 传给 Renderer。读取本机账号必须证明邮箱，并在后续调用前检查身份漂移，不能把不同账号的目录、额度和会话归入旧连接。
- 模型目录使用当前账号真实 ACP offer；备用清单带 fallback，不冒充权限。模型和推理选择保留真实 ID。额度仅按原事实归一化，不建立新额度账本。
- 账号没有提供的型号不得按系列猜测替换后仍报告原型号；让 CLI 明确拒绝。仅目录声明的同一型号推理档位可解析到其真实执行 ID。
- 原 Runner/Scheduler 决定重试与派发。适配禁止上游空回答续问、系统提示词改写重问及自动更换模型；不改写调用者身份或提示词来绕过拒绝。一次 fetch 最多发起一次新 prompt，工具结果回传复用原 ACP 对话。
- CLI 内部向 Google 的调用由 agy 自己实现，LCode 能审计的是 adapter 发出的 ACP prompt；不能把假 ACP 的计数宣称为 Google HTTP POST 或 CLI 内部重试的证明。
- 工具仍由 LCode 执行，agy 内置 shell、文件等权限保持拒绝。Host 的 requestSessionKey（包含 workspaceIdentity / remoteSessionId）是会话隔离依据；调用者 header 不能建立会话归属。
- Windows 使用现有系统 .NET Framework 编译器，在 Worker 私有临时目录生成无窗口 nc.exe 启动桥接，以实际 Node 运行 MCP 脚本；不安装 Bun，不改变系统 PATH。缺编译器返回独立依赖诊断；编译失败如实返回错误。子进程、MCP 文件与 helper 随 Worker 原清理路径释放。验收必须通过真实 nc.exe/MCP 进程完成 tools/list 与 tools/call，不能绕过它直接访问控制端口。
- 不新增 Desktop/Mobile 业务状态或协议。桌面 continuous 与手机 replayable 都由原 Host / Runtime 投影。

```mermaid
sequenceDiagram
  participant UI
  participant Host as Host ProviderAccounts / Runner
  participant Worker as account Worker / adapter
  participant Agy as local agy ACP
  UI->>Host: 授权或调用（原连接代次）
  Host->>Worker: 当前 grant / signal / requestSessionKey
  Worker->>Worker: 检查 CLI 与账号身份
  Worker->>Agy: 目录、额度或一次 prompt
  Agy-->>Worker: 文本 / 工具调用 / 结束 / 错误
  Worker-->>Host: 原协议响应（取消后不提交迟到结果）
  Host-->>UI: continuous 或 replayable 投影
```

## 先行验收

1. 缺 CLI 被识别为固定依赖错误；远端 401/403 不能被误判为缺 CLI。
2. agy 渠道有独立注册、真实模型 ID、fallback 标记、Host 会话隔离和账号漂移保护。
3. 构建副本不自动安装、后台更新、提示词改写或隐藏再次 prompt；原 vendor 字节与许可证可重现。
4. 真实 Worker / 假 ACP 子进程覆盖目录、非空正文、工具回合、后续续轮、取消、冷恢复和账号切换；模拟不计作真实厂商验证。
5. 既有升级供应商验证真实请求正文、流、工具配对和单次派发；适用类型、Lint、架构、生成物与许可检查实际运行。
6. Windows 在含空格/中文的临时路径编译并启动私有 nc.exe，MCP 初始化、列表、工具结果与清理均完成；没有系统编译器时提示桥接依赖，不写成缺 agy 或授权失败。
7. Linux 默认账号补齐文件 / Secret Service 登录读取，身份、token 和状态共用一个只读入口；钥匙环不可用显示准备提示。规则和专项验收见 [Linux 登录态](agy-cli-linux-signin.md)。
