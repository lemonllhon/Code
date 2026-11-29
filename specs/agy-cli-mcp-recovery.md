# agy MCP 桥接与绑定故障恢复

> 当前状态：旧 `antigravity` HTTP 渠道已按 [移除规范](./antigravity-http-removal.md) 删除；Gemini CLI 与 `antigravity-cli` 保留（原 `agy-cli`，见 [重命名规范](./antigravity-cli-channel-rename.md)）。下文涉及旧 HTTP 渠道的规则和验证仅作为历史记录，不再表示现有功能。

## 规则、所有者与接口

- `agy-cli` 的 Worker adapter 独占私有 MCP 启动文件；agy 独占 ACP 会话。Host ProviderAccounts 仍独占账号代次与路由绑定，Runner 独占重试预算。
- Windows `nc.exe` 和 Linux/macOS 的私有 `nc` 必须显式以 Node 模式启动当前运行时。桌面 Host 的 `process.execPath` 是 Electron，不能依赖 Host 或 agy 偶然继承 `ELECTRON_RUN_AS_NODE`。仅设置桥接子进程环境，不改变用户或系统环境，不增加等待时间。
- MCP 初始化、tools/list、tools/call、取消和清理沿用原私有控制端口与每进程令牌。不能绕开 tools/list 校验发送看不到工具的 prompt；不输出令牌、账号或工具输入。
- 同一会话的 `provider-session-bound` 账号被删除或重新授权换代后，旧绑定继续拒绝跨账号派发。`binding-blocked` 应说明绑定已不可用，指引用户检查原账号或新建会话；不能写成暂时网络故障或无限自动重试。未派发可回滚；已派发且结束不确定仍保留隔离。
- `gemini`（Code Assist HTTP）、`antigravity`（Antigravity HTTP）与 `agy-cli`（本机 ACP）不是重复连接：授权应用、模型权限和会话可移植性不同。保留三个渠道 ID、账号池与历史配置；界面明确渠道用途，agy 复用 Antigravity 图标，不搬移凭据。
- 原生 Antigravity 的 token 刷新网络失败仍是暂时错误，不注销账号；Google 403 验证/地区资格拒绝不改写为 MCP 故障。客户端不能替代 Google 完成账号资格验证。

```mermaid
sequenceDiagram
  participant UI as 桌面 continuous / 手机 replayable
  participant Host as ProviderAccounts / Runner
  participant Worker as agy adapter
  participant Agy as agy ACP
  participant MCP as 私有 nc / MCP
  UI->>Host: 原工作区、会话与账号代次
  Host->>Host: 校验硬绑定（失效则 unsent / binding-blocked）
  Host->>Worker: 准入一次请求
  Worker->>Agy: 启动并初始化 ACP
  Agy->>MCP: 启动私有 nc
  MCP->>MCP: 显式 Node 模式
  MCP->>Worker: tools/list（原控制端口与令牌）
  Worker->>Agy: 工具就绪后才发送 prompt
  Agy-->>Host: 经原 Worker 返回结果或固定错误
  Host-->>UI: 原 owner 的状态投影
```

## 续跑返回工具文本时的终态

- Antigravity 在收到结构化工具结果后若以 `end_turn` 结束，且助手正文仅由裸 `[tool call NAME id=… args={…}]` 记录组成，桥接层发送现有 SSE error，说明工具未执行。只识别本次请求暴露的工具。普通回答、Markdown 代码、真实工具和取消沿原路径。
- Worker 在 ACP 响应结束时判定，Runtime 持有失败终态，桌面实时流和手机重放共用该状态。正文不得触发执行，错误不得自动重发，异常 ACP 进程移出复用池。
- 此防护使用相同的提示词。缺少问题轮最终 ACP 入站材料，历史序列化是否触发本次复述仍待验证。验收覆盖工具续轮正文、正常代码示例、无工具结果的普通请求、真实调用及取消。

```mermaid
sequenceDiagram
  Runtime->>Worker: 结构化工具结果
  Worker->>ACP: 原续轮
  ACP-->>Worker: 文本与终态
  Worker-->>Runtime: 仅有工具记录则返回不可重试错误
```

## 先行回归与验证边界

1. 从不含 `ELECTRON_RUN_AS_NODE` 的 agy 环境启动真实 Windows nc.exe，MCP 子进程仍获得 Node 模式；含空格/中文路径的 stdio 正常。夹具执行真实 tools/list/tools/call 与取消。
2. Linux/macOS 生成同一安全 shell 启动命令，单引号路径可执行，显式 Node 模式；没有原生 OS 时如实记录仅做跨平台夹具和源码验证。
3. 账号换代的硬绑定返回 terminal/unsent，不能切账号；全新会话可准入。临时冷却仍保留原可恢复原因。
4. 桌面与窄屏英文/中文的错误提示及渠道说明可读，不暴露私有字段。
5. 用已安装的真实 agy 仅做 ACP 初始化和 tools/list 探针，不发 prompt；分别验证普通 Node 与打包 Electron Node 模式。Google 推理与真实 Linux/macOS 验证单独列出，不能由模拟通过推导。

## 本次证据与验证（2026-11-18）

- Windows 先行回归在缺少 Node 模式变量时以 62 退出、未完成 MCP initialize；修复后真实 nc.exe 初始化通过。对应原 Host 的 Electron utilityProcess 不显式注入该变量，而 Agent 命令已有独立 Node 模式设置，普通 Node 夹具无法覆盖这个桌面差异。
- 已安装 agy 1.5.11 配合普通 Node 24.21.0，以及配合打包 LCode 的 Electron 运行时，在不继承 Node 模式变量的环境中完成 ACP initialize / session/new / 认证后的 MCP watch 与 tools/list。没有发送 session/prompt，不能据此宣称 Google 推理通过。
- `pnpm test:provider-routing`：45/45 时序测试；功能测试 1722 通过、0 失败、1 跳过（Windows 主机不执行 POSIX 原生 shell）。Linux/macOS 的生成命令与引号规则夹具通过；尚未验证真实 Linux/macOS Electron 和 agy 全链路。
- 界面 E2E 4/4 通过：1280 中文与 320 英文渠道卡/依赖提示，1280 中文与 390 英文的路由错误、详情与复制。已检查两种尺寸的渠道卡截图，图标、说明与换行正常。
- 原生 Google 刷新网络错误保留凭据、重新授权后的旧会话硬绑定隔离/新会话准入回归通过。现有日志分别出现 HTTP 刷新 `fetch failed`、agy 的 Google 403 验证/地区资格拒绝；没有将其归咎为同一个原因，也没有修改账号资格或跨渠道搬移账号。
- 根 typecheck、lint、fmt:check、changed 架构检查通过；0 violations / 0 baseline / 0 new。改动只涉及原 provider-node 的启动适配、UI 展示与回归，没有增加业务状态 owner、协议或重试路径。Worker 已重建，桌面 Agent 同步检查 7/7 通过。
- 许可标识与声明新鲜度检查通过，保留原 19 项已登记材料缺口；index 的 3101 项提交输入核验通过。
- 不更新运行中的安装包，不推送、不发布。新代码需要通过本地构建使用；账号验证/地区资格与网络可达性仍由原账号及网络配置决定。
