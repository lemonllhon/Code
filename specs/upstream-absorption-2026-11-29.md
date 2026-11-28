# Magpie 与 plugins 吸收记录 · 2026-11-29

本轮以本地 L-GO 的 `e8ea17c3` 为起点。隔离检出使用 Node 24.21.0、pnpm 10.34.6，架构基线为零。Magpie 从 `20988c1d` 到 `6dcac2a08bef7ff03ff0c4e7876ff2b8117cf1b8`，共 185 个提交、756 个路径。plugins 从 `6495fb60` 到 `01b3ce7edf921c2eecd414c30975f2ed57f1da26`，共 50 个提交、236 个路径。两个本地参考库均已快进。Magpie 的首条端口提交在上轮 WorkBuddy 专项中已登记。

## 实施与验收

| 来源                                                | 行为、所有者和验收                                                                                                                                                                                                                                       |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Magpie `a3bba26be`                                  | GitLab/Gitea 的 Host 监听登记的 loopback 回调地址。监听报告 EADDRINUSE 时提示占用，EACCES/EPERM 时提示检查端口权限或系统保留范围，允许改用已登记的其他端口。Windows、Linux 和 macOS 均以实际系统错误为准。设备码和网络交换仍使用原阶段的错误。           |
| plugins `24d86c5e`                                  | Antigravity CLI 的 ACP adapter 在发送给 MCP 的工具定义中明确标出无字段的开放对象。递归覆盖可空对象和数组元素，保留显式关闭、按 schema 限制的属性和模式约束。任何修整仅作用于发送副本。                                                                   |
| plugins `ab94f172` 与 Magpie `6f9f1509`             | WorkBuddy 的 Worker 从正式错误 envelope 的 extError.message 识别渠道拒绝和首条消息格式拒绝，从对应 data 节点提取请求编号；现有固定提示与原业务码交给 Host，任意 debug 文本不能触发分类。国内、国际 Chat 和国内 Messages 各验证一次物理派发和原账号状态。 |
| plugins `a032865f`、`cd9b6d54` 与 Magpie `e0aa8dc3` | Devin adapter 升至 0.1.47。优先读取厂商窗口，缺字段的精确型号可使用同 ID 快照，未知型号不推断。传输工具字段说明时保留参数约束和调用者的原始定义。采用完整固定来源，沿用 LCode 的工具、压缩和取消路径。                                                   |

```mermaid
sequenceDiagram
    participant C as 客户端
    participant H as Host
    participant W as 供应商 Worker
    C->>H: 发起授权或模型请求
    alt Git 浏览器授权
        H->>H: 固定回调地址监听
        H-->>C: 授权链接或结构化端口错误
    else 已准入的模型请求
        H->>W: 工具与账号上下文
        W-->>H: 目录、MCP 工具或单次请求结果
        H-->>C: 原连续流或远端恢复投影
    end
```

## 增量处置与采用点

查阅 [Magpie 提交](upstream-absorption-2026-11-29/magpie-commits.tsv)、[plugins 提交](upstream-absorption-2026-11-29/plugins-commits.tsv)、[Magpie 路径](upstream-absorption-2026-11-29/magpie-files.tsv)、[plugins 路径](upstream-absorption-2026-11-29/plugins-files.tsv) 和 [18 个包实际采用点](upstream-absorption-2026-11-29/package-pins.tsv)。社区 Quick、DuMate 延用各自的来源仓库和采用点。

| 索引分组          | 处置和下一步验收                                                                                                                                                                             |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GIT、MCP、DEV、WB | 分别采用上述回调端口诊断、ACP 开放对象、Devin 模型与工具、WorkBuddy 结构化拒绝。原包升级仅涉及 Devin；ACP 与 WorkBuddy 都在生成 Worker 时应用有固定匹配点的适配。                            |
| ACP               | 默认 agent、用户媒体、续接中断和原生搜索涉及新的进程权限或会话语义，延续原 ACP 与工具 owner，具体条件见续项。用量探测与预热需区分主动操作和后台调用。                                        |
| OAUTH             | 目录缓存失效、企业授权、同凭据刷新、配额重置及账号级错误分别归各供应商的 adapter、账号存储和调度器。等待对应账号、恢复代次、模型计量窗口及单次派发场景逐项验证。                             |
| WIRE              | Gemini、xAI、Codex 等网关转换保留为协议候选。对原生与兼容协议分别构建请求、响应和流式夹具，再决定哪些变化适用于 LCode。多账户 EOF 自动重发与现有单次准入约束冲突。                           |
| INTERFACE         | 模型选择、历史筛选、移动布局和性能优化需要在 LCode 的设置或聊天界面复现。两端沿用共享 React 组件，按桌面和手机验收。                                                                         |
| RUNTIME           | 产物地址、插件缓存、技能同步、MCP 超时和用量索引由各自的 Host 或服务所有。后续分别用同源授权、并发启动、取消和冷恢复场景评估；上游 Go 网关、代理配置写入器和用量文件不能直接替换现有所有者。 |
| BOUNDARY          | 不采用改写客户端身份或工具名以绕过上游拒绝的行为。                                                                                                                                           |
| OTHER             | 站点、贡献者页、Go 构建、外部终端及市场登记仅记录来源。未接入的供应商和 TUI 需要独立的账号、模型与媒体契约。                                                                                 |

## 续项

Antigravity 的默认 agent 会向模型列出 CLI 内置工具。升级需要在三端验证 PreToolUse 拒绝内置工具、Hook 故障时关闭权限，以及旧 CLI 的行为。原生搜索、媒体和中断复用随此项重审。WorkBuddy/Qoder 相同 token 的续期涉及 Host 写入代次与刷新截止时间；MiniMax 涉及落盘失败后的凭据归属，待持久化失败和账号隔离回放。Quick 的实际用量和企业模型、DuMate 登录、三端原生账号仍需对应环境。其他候选及原验收条件承接 [11-27 清单](upstream-absorption-2026-11-27.md) 和 [续轮](upstream-absorption-2026-11-27-followup.md)。

## 验证与交付

- 先行定向用例 7 项在基线全部失败，修复后全部通过。Git 授权服务 6/6，Git 管理浏览器 E2E 11/11，远端 OAuth relay 37/37。
- 完整供应商回归中时序 45 项、功能 1927 项通过，0 失败。Windows 上跳过 1 项 POSIX launcher 原生执行。真实厂商登录、付费推理和 macOS/Linux 真机未测。
- 根 typecheck、lint、架构检查通过，架构新增和基线违规均为零。改动文件格式通过，全仓格式检查仍报基线的 `mise.toml` 与 `packages/lcode-cua/xa11y-producer.test.js`。
- win32-x64 Desktop Agent 构建通过。许可检查通过，保留已登记的 19 项材料缺口。Git 暂存快照通过 3124 个输入校验；从该快照重建的 Worker 为 2,996,896 字节，生成源码 SHA-256 为 `79a264f9e5525f2c2c42f86b1a1c00802035014fa9f7d861574ce93ff4d8e391`。
