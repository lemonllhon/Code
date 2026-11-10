# 远端清单请求预算与诊断（2026-11-10）

## 规则与边界

- Desktop 的清单由本机 window-scoped Host 下载，WSL 仅接收部署结果。Host 全局网络 transport 是代理/NO_PROXY/CA 的唯一解析者，遵循显式设置；不读取供应商代理，不自动改用系统或 WSL 代理。
- local-upload 与 remote-download 复用一个清单请求执行器；缓存、single-flight 与安装锁仍由既有 cache/installer 持有。请求执行器只持有本次网络预算，不持久化连接业务状态。
- 每候选最多两次请求，单次默认 30 秒，覆盖设置解析、代理建立、响应头与完整响应体；所有候选加重试共用最多 90 秒预算。测试/嵌入调用的 manifestRequestTimeoutMs 仍表示单次预算。两次间隔 250ms。
- 只重试网络错误、超时、HTTP 408/429/5xx。404 直接尝试下一候选；其他 HTTP 错误不重试同一候选。JSON、schema、版本、平台和组件路径/SHA 校验失败立即失败，不通过换源绕过校验。失败响应体取消，释放连接。共享请求有自身有界生命周期，不由任一等待者取消其他等待者的请求。
- 每次尝试记录资源文件名、次数、预算、耗时、设置解析/实际代理路由/响应头/响应体/校验阶段、HTTP 状态或安全错误分类。路由仅记录 direct/proxy/invalid、NO_PROXY 命中与自定义 CA 是否启用；不记录代理地址、凭据、响应体或 URL 查询。
- 独立 server 未注入 Host transport 时保留直连；bundled source 不执行网络重试。取消/失锁后的部署仍由现有 caller 与 lease 阻止后续物化；不更改 desktop-continuous 和 web-remote-replayable 的会话交付语义。

```mermaid
sequenceDiagram
    participant Caller as 部署 / single-flight owner
    participant Request as 清单请求执行器
    participant Network as Host 网络设置 owner
    participant CDN
    Caller->>Request: 候选 + 版本/平台 + 单次预算
    loop 候选（总预算内，每候选最多两次）
        Request->>Network: GET + 请求 deadline + 诊断观察者
        Network-->>Request: 设置解析与实际路由（脱敏）
        Network->>CDN: 同一设置快照建立 transport
        CDN-->>Request: 响应头及响应体
        Request->>Request: 校验；仅瞬态故障有界重试
    end
    Request-->>Caller: 同一 manifest 快照或明确失败
```

## 验收

1. 超时、连接重置和 503 后第二次成功；404 转候选；401 与无效清单不重试；响应体半开也按预算退出。
2. 所有候选失败后 single-flight 可重新请求；预算结束不再派发请求，诊断说明失败阶段。
3. 注入 Host 设置的代理、NO_PROXY、自定义 CA 按真实网络出口记录，设置变化在下一次请求生效；诊断无地址和凭据。
4. 两种安装模式仍选择命中的 manifest 源，保留版本、SHA、ready 和锁边界。执行定向测试、资源发行门禁、根 typecheck/lint、changed architecture。

## 验证记录

- `pnpm test:remote-assets` 44/44 通过，包含新增的超时/响应体半开、503/重置重试、404/401/无效 JSON、整体预算、两种安装模式 single-flight 及失败后恢复场景。
- provider-node 的代理解析、真实本地 CONNECT 代理切换与网络 owner 生命周期回归通过；新增观察者验证实际 route、NO_PROXY、CA 标志及凭据脱敏。
- 根 typecheck、lint、changed architecture（violations/baseline/new 均为 0）、格式和 diff 检查通过。未在报告问题用户的 WSL 中实测；原日志可确认的超时发生于本机 Host 清单 GET 阶段。
- 网络 transport 改动同步重建内嵌 worker 和 third-party inventory。提交前门禁首轮发现旧 worker，生成物更新后 `pnpm verify:pre-push` 全部通过；保留仓库既有的 19 项材料缺口记录。
