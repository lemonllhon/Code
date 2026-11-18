# OAuth 插件网络配置换代

## 行为与所有者

- 固定 OAuth 插件的新顶层调用在 Host admission 时读取当前有效网络配置，包括 HTTP/SOCKS 代理及其认证信息、noProxy、CA 路径、system CA、直连、HTTP/2、tunnel 设置。配置未变复用当前连接；配置变化创建全新 Worker，不复用旧 CLI、预热进程或连接池。
- `PluginWorkerTransport` 是连接代次的唯一 owner。每个 `PluginWorkerConnection` 继续独占原有 request/pending、stream、refresh CAS、子进程和物理关闭账本。配置比较只驻留内存，不记录或发送含代理密码的标识。
- admission 仅串行读取配置及选择连接，不能等待业务执行。A→B→A 建立三代，不能取回曾经的 A；顺序读取避免迟到的旧配置把当前代次倒退。
- 已开始的请求、流和 token rotation 固定原连接及网络配置，配置变化不取消、不重发；旧代排空后关闭。新配置只影响之后的顶层调用。
- 每次授权持有独立连接 lease；challenge 与 complete 固定该连接，配置变化不改变浏览器/设备码的回调网络。取消只回收此挑战，不关闭其他会话或新代。完整 driver dispose 仍关闭所有连接并等待原物理资源清理。
- 即使网络配置未变、上一 HTTP 已 EOF，只要连接仍持有 vendor 工具 lease，授权就必须使用新 Worker；取消授权不能回收仍等待 tool_result 的原工具链。
- 账号与凭据不在 pool 缓存；每次调用仍通过原 Host context.read/write 与 generation/CAS，换代不能让旧 token 覆盖新登录。没有自动重放，失败仍由原路由 owner 判断。
- ACP 工具链属于已开始的流程。唯一 vendor 工具 owner 仅投影 `sessionScope=sha256(Host requestSessionKey)`、原请求 model 和待交付 tool IDs；工具 EOF 后连接继续持有 lease。请求尾部的结构化 tool_result IDs 全部匹配该集合时沿用原连接，允许同一消息附带 steering 文本并交原 vendor 校验；独立新用户输入进入当前网络代次。finalize、取消、timeout、stop 必须投影空集释放 lease，不能扫描完整历史或从提示词猜测。
- Antigravity CLI 的尾部工具结果找不到唯一原 owner 时，以 `OAUTH_AGY_TOOL_CONTINUATION_UNAVAILABLE` / HTTP 409 终止，不在新 Worker 重放历史；Worker 崩溃释放投影，原非零退出/物理清理错误仍由 dispose 报告。其他无本地 continuation owner 的插件沿用原请求语义。
- 输入上传由外层 transport 唯一持有并串行读取，网络 admission 前已经可取消；关闭等待其物理 cancel 清理。连接层只持有派发后的 pending/stream/refresh/children，不能重复消费 body。
- legacy 调用缺失 Host requestSessionKey 时继续 vendor 原 random scope；不能按文本补身份或关联工具结果。其已证明活跃的工具 lease 保留至 vendor 完成/取消/超时，不能在 HTTP EOF 时提前杀掉工具。

```mermaid
sequenceDiagram
    participant Host as Host 原业务 owner
    participant Pool as PluginWorkerTransport
    participant A as Worker epoch A
    participant B as Worker epoch B
    Host->>Pool: 新请求 / 当前网络配置 A
    Pool->>A: 绑定 A 的请求
    A-->>Host: 原流持续
    Host->>Pool: 配置已变 B 后的新请求
    Pool->>Pool: 串行 admission，A 标记排空
    Pool->>B: 新连接 / 配置 B
    A-->>Pool: 原流、rotation、challenge 结算
    Pool->>A: 关闭旧连接与 CLI spare
    B-->>Host: B 的结果
```

Desktop continuous 与手机 replayable 继续调用原 Host，不新增业务队列、协议和凭据存储。此 spec 只涵盖 provider-node 固定插件；native OAuth 与服务设置传播由对应 owner 的 spec 定义。

## 验收

1. 代理认证、noProxy、CA 及撤销配置后下一请求选新 Worker；相同配置复用，不能将密码写进日志。
2. 长流 A 活跃时新 B 正常执行；原 A 不被中断或重放，结束后进程关闭。
3. rapid A→B→A 不回用旧 A；并发 resolver 串行 admission，不受迟到旧值影响。
4. 授权 A 的 complete 仍在 A；取消 A 不影响新请求 B；完整 dispose 关闭所有连接，取消等待 admission 的调用不会再创建进程。
5. 凭据变化通过新 context 读取；换网络不缓存旧 token，原 refresh generation/CAS/cleanup 回归保持通过。
6. 原单 Worker 取消、上传、子进程树与退出回归继续通过；真实打包插件的目录、quota、模型文本及授权场景验证覆盖生产路径。
