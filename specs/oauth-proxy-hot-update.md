# OAuth 供应商代理热更新与 ACP 启动诊断

## 产品规则

- 所有已注册 OAuth 渠道使用原有供应商网络策略解析入口。供应商 default/direct/custom/profile、引用的代理条目内容、默认代理/noProxy/CA 变化，在保存完成后的下一次顶层操作生效，无需重启 LCode 或重新登录；未配置的供应商仍显式直连。
- 默认设置只影响明确选择 default 的供应商；profile 只影响引用该条目的供应商。代理名称等无关字段变化不重建连接。地址、认证、绕过规则与 CA 等有效执行配置变化均触发换代，不记录代理明文、认证或证书路径。
- 授权、目录、额度、签到、续期与推理复用同一网络注入路径。OAuth 本地票据链路继续直连；策略应用于实际发起厂商请求的 Host，手机复用其 attachment，不新增账号 driver 或远程 Agent。
- 已发出的请求与响应流不重放、不因保存设置中断；固定插件已开始的授权 challenge 固定原 Worker 与网络快照直到完成/取消。原生 HTTP 授权继续原流程，每次后续 HTTP 请求读取新策略，不重发已发出的请求。新的顶层操作使用新连接代，旧代结算后释放其 CLI 子树、连接池和临时资源。A→B→A 必须建立第三代，不能复活已退役的第一代。
- ACP 返回 tool_use 时 HTTP 响应已结束，但原 prompt 仍可能等待工具结果，不能据此关闭旧代。工具状态由原 ACP toolCalls owner 派生为固定的 sessionScope/toolIds 投影；Host 的 requestSessionKey 决定隔离边界，仅匹配本次待交付工具结果续接原代。结束、取消和进程停止释放 lease；其他新会话与新顶层 prompt 使用最新配置，不重放工具历史或重新执行 prompt。请求上传在 admission 前由 transport 单一 owner 读取，等待配置期间取消也必须取消并等待原上传源清理。
- Cursor 原生 Run 的 H2/H1 双向工具流程同样跨越 Chat HTTP 响应；仅从原 NativeSessionPool 的未提交 handles 派生工具 lease，保留同 scope/model 的其他活动 Run。完成、失败、取消、超时及 owner 回收都发布剩余集合。Cursor 私有会话 header 与 prompt_cache_key 由可信 Host requestSessionKey 的 SHA-256 派生，忽略调用者伪造值；缺少 Host key 时随机隔离，不以首条提示词共享 owner。
- Cursor 无匹配 owner 时保留上游已有的 stateless 历史重建路径：已提交的工具结果作为历史导入新 Run，不向失踪或其他 Host scope 的原 exec 再次写入。该路径不承诺复用原 Run，也不统一改成 Antigravity 的无 lease 拒绝策略。
- 原生 HTTP 渠道每次实际 HTTP 请求读取有效策略，当前响应流继续原 dispatcher。Claude 已开始的工具续接属于原 CLI 流程；新 CLI 进程读取新代理，单次推理 relay 的后续厂商请求仍经过动态 Host transport。
- Claude 新进程必须移除 Host 继承的任意大小写代理与 `NODE_EXTRA_CA_CERTS`，再注入本次供应商策略；撤销 CA 时不能恢复 Host 启动时的旧证书。只修改子进程环境，保留 relay 的本地 `NO_PROXY` 和 Host 原环境。
- Antigravity ACP 启动保留统一 60 秒预算，区分依赖/进程准备、spawn、initialize、session resume/new、model 配置/选择及 MCP 工具就绪阶段。超时给稳定 code、阶段、耗时、进程状态和 stderr 是否为空，不将所有阶段笼统说成远端服务故障、授权失败或凭据过期。仅根据已观察事实提示检查供应商代理、网络与 CLI；不把网络原因当作已确认结论。
- 本次不改变内置浏览器/通用工具进程的全局代理重启边界，不承诺外部闭源 CLI 支持其未声明的代理协议。
- 供应商代理编辑器通过中英文说明明确「保存后新请求生效，进行中的请求和授权继续完成」。默认代理/noProxy/CA 的保存提示区分 OAuth 后续操作热更新与浏览器/通用工具重启边界，不再笼统要求全部重启。

## 唯一所有者与接口

- SettingService 继续拥有默认网络设置；ProviderConfigService 拥有供应商 network 与 proxyProfiles。服务工厂现有 resolveNetwork 每次从这两个 owner 派生策略，不新增持久化 revision 或 UI 网络副本。
- PluginWorkerTransport 拥有账号内部的网络代 admission，原单 Worker connection 拥有 pending、流、refresh completion、上传清理及 OS 子树。网络代与账号 generation、owner/lease、请求 workspaceIdentity/remoteSessionId 无关，不改凭据身份、路由绑定或续期 CAS。
- admission 只串行策略读取与连接代选择，不串行等待业务完成。每代收到冻结的网络快照；授权 challenge 的 completion/cancel 绑定其原代。过期解析结果不能使新操作倒退回旧代；关闭后拒绝新 admission，取消/关闭仍等待各代物理资源释放。
- Native HTTP 复用现有 owned network transport；Claude 复用现有进程/工具流程所有者。不建立 services 侧的并行 driver 失效系统。
- ACP Proc 是启动阶段的唯一 owner，诊断通过原有 JSON error code/message/status 向 Worker、Host、模型调用方传递；不新增 UI/RPC 业务状态。取消、进程提前退出与启动超时分别保留语义，迟到进程必须回收。
- 模型 adapter 的原业务错误映射表识别 `OAUTH_AGY_ACP_START_TIMEOUT`（HTTP 504，timeout）与 `OAUTH_AGY_ACP_PROCESS_EXITED`（HTTP 502，network_error），保留安全阶段说明与 providerErrorCode。继续使用原 Runner 的有界重试预算，不添加另一层重试；不能将本地启动失败解释为远端 5xx 或重新授权要求。
- 原 ACP 工具 owner 丢失时返回 HTTP 409 与 `OAUTH_AGY_TOOL_CONTINUATION_UNAVAILABLE`，按不可重试的 invalid_request 终止，不用新 Worker 重放工具历史。错误作为原 fetch Response 传递，不能被 Host 的通用未知异常 502 隐去。

```mermaid
sequenceDiagram
    participant U as 模型设置/代理设置
    participant C as 原配置 owner
    participant T as OAuth transport
    participant O as 旧连接代
    participant N as 新连接代
    U->>C: 保存 network / profile / default
    C-->>U: 保存完成
    Note over O: 已接受的响应流/授权继续完成
    T->>C: 新顶层操作读取有效策略
    T->>T: 顺序 admission 比较网络快照
    T->>N: 新操作使用新 Worker/CLI 环境
    O-->>T: 原响应/授权/续期物理结算
    T->>O: dispose 并等待子进程与资源关闭
```

Desktop continuous 与手机 replayable 沿用同一 Host 账号 owner、序列和交付方式；本次不修改 stream/snapshot/queue/replay 协议。

## 验收与回归

1. 全部注册渠道目录可用且保留 single-attempt；固定插件统一经过网络代入口，原生 codex/chatgpt-api/copilot/gemini 实际请求使用动态代理，Claude 新会话使用新环境。
2. 同一 driver A→B→direct、代理凭据/noProxy/CA 变化生效；default/profile 内容变化及无关名称变更由有效配置判定。保存后第一次新调用不复用旧常驻进程或预热 spare。
3. A 的活动流与授权在切换 B 后继续原连接；B 不等待 A 流结束。原 challenge complete/cancel 不误投 B，取消一个 challenge 不关闭不相关的新代；两代仍保留原账号续期和 stale-result 防护。
4. 并发策略读取、A→B→A、关闭期间读取、流取消、refresh cleanup 与子树回收，无旧配置倒灌、重复推理或孤儿进程；诊断与错误不泄露代理凭据、原始 stderr 或用户内容。
5. fake ACP 分别卡住 initialize、session、model、MCP，验证固定阶段与稳定 code，区分提前退出和取消；原总预算不增加，超时未发模型 prompt，不产生误导性的授权失效状态。
6. 真实本地 HTTP/TLS/CONNECT fixture 与真实 Worker/假 CLI 验证传递链；不调用真实供应商、不读取真实账号，不把 Windows fixture 结果当作 macOS/Linux 实机验证。
7. 真实 Cursor Worker/H2 fixture 在工具响应 EOF 后切换网络，工具结果仍交付原 Run 且只创建一个模型 Run；其他新会话用新代。伪造会话 header 与 body key 不能跨 workspace/remote key 续接，缺 key 的两次请求不共享原 owner。

## 验证记录

注册的 26 个可见 OAuth 渠道沿用同一网络策略解析入口。另逐个审阅了固定插件目录的 22 个实现（包括隐藏渠道 `opencode-zen-free`），只有 Antigravity CLI 和 Cursor 在 HTTP EOF 后仍持有等待工具结果的本地 Run，已分别投影原 owner lease。其余实现使用 HTTP/事件流；Grok、Devin、Kiro、Qoder 的 CLI 调用属于登录、身份、目录或刷新，不存在额外跨 HTTP 的工具进程所有者。

Cursor 原生 owner 丢失时保留现有 stateless 历史导入行为；它可能创建新的模型 Run，不会向其他 workspace/remote scope 的原 exec 写入工具结果。本次只对有原 owner 证明的续接保留旧网络，不改变 Cursor 的这一兼容边界。Antigravity 无原 owner 时则明确返回不可重试的 409。

- Windows 本地真实 Worker / 假 ACP CLI：28 条诊断、工具续接及既有 agy 行为回归通过；initialize/session/model/MCP 超时、进程退出、取消和代理换代均经过实际打包 Worker。
- 插件连接代次和关闭：24 条回归通过，包括同配置下新授权独占连接、取消授权不杀死已 EOF 的工具链；另 154 条既有 refresh/CAS、single-attempt、资源回收和固定插件回归通过。
- Cursor 原 owner、真实 Worker/H2、既有 single-attempt 及固定 vendor 回归：46 条通过。工具 EOF 后换代、不同 remote key 隔离、原 Run 只写一次结果通过；H1 共享同一个 owner 投影，但未进行 H1 实际网络验证。
- 原生 codex/chatgpt-api/copilot/gemini 使用本地 TLS/CONNECT 代理；Claude 使用假 CLI 与本地 relay。覆盖同 driver 切换策略、代理认证变化及代理/CA 撤销；26 渠道配置文件保存与重读覆盖 profile/default/direct。
- `packages/web/test/provider-proxy-settings.test.mjs`：4 条浏览器回归通过，涵盖中英文热更新说明、320/390/1920 宽度与文字缩放。
- `pnpm test:provider-routing`：249 个文件，1844 项通过、0 失败；1 项 POSIX MCP launcher 用例在 Windows 上按原规则跳过。首次完整运行暴露惰性目录测试夹具遗漏 `ownAgyPath` 导出，补齐夹具后完整重跑通过，生产 pin 未变。
- 根目录及 `apps/lcode-cli` 的 typecheck、lint 均通过；`pnpm architecture:check --changed` 为 baseline 0 / new 0 / violations 0，修改文件格式与 `git diff --check` 通过。
- `node scripts/build-desktop-agent-cli.mjs` 完成 Worker 生成、CLI/插件运行时构建和 Windows 开发 Agent 同步；Worker 为 2884158 字节。第三方材料已按最终源码重生成；`node scripts/verify-release-inputs.mjs --source=index` 验证 3103 项输入通过，保留既有 19 项材料缺口。
- 所有者仍为原配置 service、账号连接代与 vendor 工具 owner；未引入新的 Host 业务状态。45 个任务文件净增 3123 行（含回归、spec 和必要生成物；不以此代替架构检查）。

验证只使用本地受控夹具，没有调用真实供应商或读取真实凭据。Windows 的子进程回收测试在允许正常运行 taskkill 的环境执行。macOS/Linux 的实现边界已保持兼容，未进行实机运行验证。
