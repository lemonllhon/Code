# 本地 OAuth 供应商插件

在桌面本地的「供应商管理 → 添加供应商 → OAuth」中选择受信任目录。独立于插件市场，Web/手机和远程工作区可以使用已有渠道，不传安装路径，也不能远程安装代码。桌面原生选择和确认框说明本机代码权限，展示名称、版本和来源。确认只授权这份文件的快照。取消不安装。清单或驱动无效、渠道 ID 重复、过大、路径越界和链接均拒绝，不调用安装脚本。代码以本地用户权限运行，仅安装自己信任的插件。

## 目录契约和所有者

以 `lcode-oauth.json` 为入口，例如

```json
{
  "schemaVersion": 1,
  "id": "sample",
  "name": "Sample",
  "version": "1.0.0",
  "entry": "index.mjs",
  "files": ["index.mjs", "lib/models.mjs"]
}
```

id 只含小写字母、数字和短横线，渠道为 `plugin-<id>`。`files` 只列出运行时 `.mjs` 和 `.json` 相对路径，含 `.mjs` 入口，最多 128 个文件、合计 8 MiB。无需安装依赖。入口导出 `createDriver({ fetch, oauth })`，返回 [AuthDriver](../packages/provider-node/src/provider-auth/driver.ts) 或其 Promise。驱动声明 `routingSingleAttempt: true`，每次请求至多派发一次推理。必需的方法为 `methods`、`authorize`、`models` 和 `fetch`。`methods` 至少返回一种 `type: "oauth"` 的方式。可实现 `quota`、`modelCatalog` 和 `dispose` 等可选能力。`fetch` 继承供应商网络设置。可选用 `oauth.codex.methods()`、`oauth.codex.authorize(method, inputs, signal)` 和 `oauth.codex.fresh(context, force?)` 复用原生 OAuth。只对本渠道用户主动发起的授权创建连接，禁止自动采集外部应用登录。供应商私有协议、目录转换、工具续接和独立测试台都随外部目录交付。经产品明确选定的内置适配器随 Host 构建，使用同一驱动契约。

```mermaid
sequenceDiagram
  participant UI as OAuth 设置
  participant OS as 桌面原生选择与确认
  participant Host as ProviderAccounts
  participant Disk as 本地 OAuth 插件目录
  participant Store as 加密账号库
  UI->>OS: selectOAuthPlugin()
  OS->>Disk: 确认后暂存本次快照
  OS-->>UI: 一次性 ticket 或取消
  UI->>Host: importOAuthPlugin(ticket)
  Host->>Disk: 串行校验并发布独立安装目录
  Host-->>UI: 公开渠道视图和版本
  UI->>Host: 原有授权和模型请求
  Host->>Store: 校验安装代次后提交授权，沿用账号锁与刷新 CAS
  UI->>Host: 确认 removeOAuthPlugin(channelId)
  Host->>Store: 取消授权，移除本渠道账号，停止请求并释放驱动
  Host->>Disk: 删除受管副本，保留源目录
  Host-->>UI: 刷新视图
```

ProviderAccounts 仍唯一持有授权、连接、目录、额度、请求路由和驱动生命周期。安装目录是插件事实源，按安装代次隔离模块缓存。拒绝重复安装和内置渠道删除。删除插件会清理对应连接、个人覆盖和执行策略，普通删除账号保留插件。删除后迟到授权不得恢复账号。重启可重新发现，导入后移动源目录不影响使用。未安装时无需迁移旧账号。账号事件沿用原有本地和远端投影，不引入第二个 Host、队列或会话流。

验收覆盖目录选择与取消、风险提示、异常清单、重复 ID、授权与模型/额度、真实本地请求桥、删除与迟到回调、冷启动、重新导入、内置和 API 不受影响、窄屏与中英文。真实厂商授权和计费调用须另行验证。

## 暂时内置 Lemon Codex

在 OAuth 渠道清单的 OpenAI Codex 后显示 Lemon Codex，沿用 `plugin-lemon-codex`，两者连接互相独立。全新安装无需导入，无需桌面源目录或额外端口。浏览器和设备码登录均由用户主动发起，授权、网络、账号、额度和请求沿用 ProviderAccounts。只随包分发独立目录中的运行代码，不启动测试台，不注册到插件市场。内置渠道可删除账号，不显示卸载按钮。

```mermaid
flowchart LR
  A[Host 加载渠道] --> B[ProviderAccountChannels 按 ID 选择内置优先]
  B --> C[内置驱动或未冲突的导入驱动]
  C --> D[ProviderAccounts 按原渠道 ID 读取连接]
  D --> E[桌面与远端沿用原有视图]
```

同 ID 的旧导入记录及其文件留在原处，内置期间不加载该副本。重复导入和调用卸载接口均拒绝，保留已有连接、设置和其他插件。撤销内置注册后，曾手动安装的副本仍可通过插件列表管理。没有旧副本时不自动安装或恢复代码。内置模块不可用时沿用渠道加载失败提示，不回退执行同 ID 外部代码。验收覆盖新装发现、授权方式与中英文文案、同名冷启动、禁止误删及其他插件正常导入卸载。

独立运行目录 `packages/provider-node/bundled-oauth/lemon-codex/` 随静态导入打入 Host。CLI 和桌面 Agent 构建缓存跟踪 `bundled-oauth` 下的变更，防止二次构建沿用旧实现。协议来源与许可按仓库复制材料清单核验。
