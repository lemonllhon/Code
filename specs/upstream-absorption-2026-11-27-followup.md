# Magpie 与 plugins 续轮吸收 2026-11-27

## 任务与基线

从上轮 [社区与插件吸收](upstream-absorption-2026-11-27.md) 接续。LCode 隔离分支 `codex/upstream-1127` 从本地 `e2ebc0855acaef9778da77faf659666c7b7ac8f8` 开始，工作树干净。原 SSH origin 拒绝连接，freshness 只确认本地基线。Node 24.21.0、pnpm 10.34.6。主工作区有独立的 Antigravity 结束诊断和上下文读取改动。

| 上游    | 上次审阅点与拉取前 HEAD                  | 本轮远端                                 | 拉取结果                               |
| ------- | ---------------------------------------- | ---------------------------------------- | -------------------------------------- |
| Magpie  | c561ad10dbc069861bf0ecdaaf1580bd6aeff9cc | 20988c1da977cad8e9a1f0a5fba84eb93ce76db5 | 10 提交、39 路径，参考 checkout 已快进 |
| plugins | 6495fb6095a03eb0ba98178395d44ac90a53387b | 6495fb6095a03eb0ba98178395d44ac90a53387b | fetch 成功，0 新提交                   |

## 审阅与处置

本轮 [提交索引](upstream-absorption-2026-11-27-followup/magpie-commits.tsv) 和 [文件索引](upstream-absorption-2026-11-27-followup/magpie-files.tsv) 覆盖 Magpie 全量增量。候选按原产品 owner 落点核对。

| 变化组                                                    | LCode 落点与处置                                                                                                                                                                                                                    |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Magpie `7281f97be`                                        | 旧插件搜索条目以已登录 agy 的原生搜索做一次迁移，保留显式关闭、混合、排序和后续删除。LCode WebSearch 由当前模型已声明能力和工具 handler 驱动，没有该旧供应商搜索列表。原生 agy 搜索作为候选，需要单次准入、账户身份和真实搜索证据。 |
| Magpie `39192ac5e`                                        | Antigravity 桌面 SQLite 聚合跨子/父会话按服务响应 ID 去重。LCode 使用本地运行时记录与会话事实，暂无该第三方历史导入和相同的统计入口。将跨历史采集去重留给未来导入规划，不能用响应 ID 跨账号去重 LCode 原账本。                      |
| Magpie `8dfd60767`                                        | 容器下浏览器同源访问只读产物，同时将能力 API 留在原访问边界。LCode 有自己的 artifact 与 share 路由。按实际反代复现和安全边界评估，现阶段保留原产品接口。                                                                            |
| Magpie `8b212d74f`、`86b202613`、`20988c1da`              | 历史菜单触发器卸载、文字按钮级联、用量卡操作碰撞。LCode 独立组件与布局，待对应交互的可复现断言后进入原 UI owner。                                                                                                                   |
| Magpie `5456743b7`、`bcb683af5`、`ef30bc5b7`、`9cd3c73aa` | 等待 Go 测试后台工作退出、补文档与回归来源。无 LCode 对应 Go 入口。异步 fixture 清理继续使用本仓库原生命周期。说明与站点产物归这些变更，不进入 LCode 交付闭包。                                                                     |
| plugins 已审阅 `cef88244`，agy-cli 0.1.151                | 吸收命令字样字面化。现有 ACP/MCP adapter 改发送副本与本次工具参数，agy 源码仍 pin 0.1.95，原授权和进程路径继续由 Host 管理。见 [ACP 提示规范](antigravity-cli-acp-prompt-literals.md)。                                             |
| Quick 已审阅 `bb88386`                                    | 吸收字符串感知工具帧解析，0.1.7 原字节及 Worker ownership 保留。压缩工具和自动重锚仍有兼容验收。见 [Quick 规范](aws-quick-community-provider.md)。                                                                                  |

本轮沿用 [逐包 pin](upstream-absorption-2026-11-27/package-pins.tsv)。新增上游区间没有其他 OAuth 包修改。WorkBuddy .39 的估算卡依赖原外部用量账本，LCode 已禁用该数据源；续期和其他供应商与跨平台遗留条件继续以上一轮记录为准。社区 Quick 的上述修复来自上轮固定参考对象，本轮未刷新社区仓库。

## 验证

- 旧 Worker 的 ACP 回放发送了可执行命令字样，Quick 将含字面结束标签的工具步错误结束为 `stop`。两个用例在改动前均失败，更新后生产 Worker 回放均通过。
- ACP、MCP、Quick 与三端平台路径的定向测试 54 通过、1 跳过。验证 ACP 物理 prompt 数量与 MCP 入参，验证 Quick 原文字、完整工具参数和单条 WebSocket 模型消息。POSIX launcher 实际进程测试在 Windows 跳过。
- 完整 `pnpm test:provider-routing` 时序 45 通过，功能 1903 通过、1 跳过、0 失败。跳过项仍为 POSIX launcher 实际进程测试。
- 远端 OAuth relay 36/36。根类型、Lint、架构通过，架构 violations、baseline 和 new 均为 0。全仓格式检查仅报与起始提交一致的 `mise.toml`。本轮文件定向格式通过。
- Worker 和 Agent 同步测试 7/7，win32-x64 Desktop Agent 构建通过。许可声明已重新生成，保留原登记的 19 项材料缺口。原账号、真实推理与 macOS/Linux 真机凭据未操作。无 UI、远端协议、依赖或锁文件变化。

## 提交与交付

本轮 15 文件。手写补丁 3 个（+141/-1），回归与假 CLI 3 个（+87/-1），来源登记 1 个（+3/-2），Worker、许可声明与库存生成物 3 个，spec 与审阅索引 5 个。与上游固定原始字节和依赖闭包一致。暂存快照校验 3120 项输入通过，从 index 导出重建 2,992,197 字节 Worker，SHA-256 与暂存文件一致，`5b7ab0a6ffac6c7cb5f523f4d040dd22130b4b88cef87328fc11484b2d834ca1`。

Agent 构建在工作树 bundling 目录，产物不入 Git。交付为隔离分支的本地功能提交，随后运行 `pnpm verify:pre-push` 校验 HEAD。

## 延续项

上一轮 Antigravity CLI、Factory、Qoder、Trae、Kiro、MiniMax、WorkBuddy、Quick 用量、浏览器授权和其他产品项继续沿用原验收条件。此次关闭 Antigravity CLI 命令字样和 Quick 工具结束标签两条子项。原生 agy 搜索仍需从现有 WebSearch 单次派发、权限和实际来源证据设计，协同主工作区独立 ACP 改动。跨端产物同源访问保留原附件和授权 owner，待单独复现。
