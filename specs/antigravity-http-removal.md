# 移除旧 Antigravity HTTP 渠道

## 产品规则与迁移边界

- 删除 `antigravity` / `oauth:antigravity` 旧 HTTP 渠道：不再列出供应商卡、创建授权、导入凭据、读取模型/额度、自动刷新或派发请求。底层原生实现中的 Antigravity OAuth client、客户端版本发现、目录、套餐缓存及请求包装同步移除。
- 保留 `gemini` 和 `antigravity-cli`（原 `agy-cli`，见 [重命名规范](./antigravity-cli-channel-rename.md)），不改变其账号、模型、CLI / ACP / MCP 行为；Antigravity 品牌图标继续供 agy 使用。通用 Google wire / schema / reasoning helper 仍供 Gemini 和其他插件使用，仅删除旧渠道专用分支。
- 唯一账号 owner 是 Host ProviderAccounts / ProviderAccountStorage。已保存的旧账号仍留在原加密存储中，普通读取、公开视图、后台任务、路由和备份导出均排除它们；正常修改其他账号不能擦除这些记录。备份事务内部完整读取保留原回滚语义，恢复含旧账号的历史备份也不能重新启用旧渠道。
- 不把旧账号自动转换为 agy grant，不共享令牌、账号池或 ACP 会话。旧会话仍可阅读，原模型选择不能静默切换；旧请求因无可用路由或不支持渠道而明确拒绝，零上游请求。
- OAuth 模型配置投影清除遗留旧渠道规则；最终 ProviderConfigResolver 不再向设置和执行 Registry 发布个人配置重新叠加出的旧渠道，历史排序中的旧 ID 也不能使解析失败。API key 自定义供应商和其他 OAuth 配置不受影响。桌面 continuous 与手机 replayable 复用同一 owner 投影，不新增客户端迁移状态。
- 更新当前功能说明和适用验证入口；历史轮次记录保留发生时事实，并注明本 spec 已取代旧渠道规则。固定 vendor 原字节与 pins 不因本次功能删除而改写。

```mermaid
sequenceDiagram
  participant Disk as 原加密凭据存储
  participant Host as ProviderAccountStorage / ProviderAccounts
  participant Source as OAuth 配置投影
  participant UI as 桌面 / 手机
  Disk->>Host: 完整历史账号（含旧 antigravity）
  Host->>Host: 活跃读取排除旧渠道
  Host->>Source: Gemini / agy 等现有账号
  Source->>Source: 移除遗留 oauth:antigravity 规则
  Source-->>UI: 无旧渠道、账号和模型入口
  UI->>Host: 旧渠道请求或旧连接刷新
  Host-->>UI: 明确拒绝；不创建旧 driver、不发网络请求
  UI->>Host: 修改其他账号
  Host->>Disk: 原锁下更新，保留未修改的历史记录
```

## 先行验收

1. 注册表和真实工厂不再提供旧渠道；旧 native 入口不发任何请求；Gemini 和 agy 的方法目录正常。
2. 混合持久化旧账号 / Gemini / agy：公开视图与后台刷新只使用后两者，旧连接刷新与请求拒绝，额度返回现有 `removed` 状态且不调用 driver；禁用其他账号后旧加密记录仍完整。
3. 旧缓存配置不能重新生成 `oauth:antigravity`，手动同名 API 供应商不受影响；旧模型选择不自动改为 agy。
4. 历史备份恢复后旧账号继续不可路由；新导出不包含旧渠道账号或凭据。
5. 桌面中文 / 手机英文的实际注册表 E2E 看不到旧卡，仍可打开 Gemini 和 agy 授权入口；生产 agy Worker 工具回归通过。
6. 运行删除后的原生 Google 回归、供应商路由回归、根 typecheck / lint / 格式 / 架构检查，重新生成 Worker 与许可库存，核对 index / HEAD 并自动本地 commit；不推送、不发布。

## 2026-11-18 验证记录

- 先行回归确认生产注册表、真实 native 工厂和混合账号视图原本仍提供旧渠道；个人覆盖复活回归也先失败、修复后通过。新增服务回归 5/5，通过原始备份事务读取证明旧凭据保留、普通修改不擦除、恢复不重新启用；真实工厂旧渠道零请求，Gemini / agy 方法目录仍可用。
- `pnpm test:provider-routing` 最终时序组 **44/44**、功能组 **1703 通过 / 1 跳过 / 0 失败**。跳过项为 Windows 无法执行的 POSIX 原生启动；Linux/macOS launcher 夹具与 Windows nc、agy 生产 Worker 工具往返仍通过。首轮唯一失败是删除渠道后仍断言 27 个渠道，改为 26 后全量重跑通过。
- 全部原生适配器测试 **179/179**；桌面中文 / 手机英文授权准备 E2E **2/2**；远端模型发送 E2E **9/9**（桌面/手机、中英、首发/续发，使用 `oauth:agy-cli`）；退役历史 E2E **1/1**（无当前渠道、历史账号与未知用量仍可读，零旧额度请求）。新历史与远端用例已进入供应商 UI 测试入口。
- Worker 已重建；Worker / Agent 输入及声明原子写入测试 **11/11**。许可库存重新生成，工作区声明一致性验证通过，既有 19 项材料缺口保持原登记。`pnpm typecheck`、`pnpm lint`、`pnpm fmt:check`、changed 架构检查通过，架构零新增违规。
- 额外 `pnpm knip` 未通过：全仓报告 26 个未使用文件、506 个未使用导出等项，本次不扩展为全仓清理。额外旧 `usage-overview.test.mjs` 的 2 项失败：它等待默认页面同时展示统计与图表，而当前页面已有独立 Tabs，且实际加载 `.js` 重建夹具；本次未修改该旧套件及默认数据。新退役历史用例显式使用包含旧渠道的历史夹具，并按当前统计 Tabs 验证通过。
- 基线远端 fetch 连接失败；`check-workspace-freshness --no-fetch` 对已知远端基线通过。测试均使用隔离账号与固定响应，无真实用户凭据、Google 推理或跨平台原生执行的额外声明；已安装客户端未重建，代码在重新构建后生效。
