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

id 只含小写字母、数字和短横线，渠道为 `plugin-<id>`。`files` 只列出运行时 `.mjs` 和 `.json` 相对路径，含 `.mjs` 入口，最多 128 个文件、合计 8 MiB。无需安装依赖。入口导出 `createDriver({ fetch, oauth })`，返回 [AuthDriver](../packages/provider-node/src/provider-auth/driver.ts) 或其 Promise。驱动声明 `routingSingleAttempt: true`，每次请求至多派发一次推理。必需的方法为 `methods`、`authorize`、`models` 和 `fetch`。`methods` 至少返回一种 `type: "oauth"` 的方式。可实现 `quota`、`modelCatalog` 和 `dispose` 等可选能力。`fetch` 继承供应商网络设置。可选用 `oauth.codex.methods()`、`oauth.codex.authorize(method, inputs, signal)` 和 `oauth.codex.fresh(context, force?)` 复用原生 OAuth。只对本渠道用户主动发起的授权创建连接，禁止自动采集外部应用登录。供应商私有协议、目录转换、工具续接和独立测试台都随外部目录交付。宿主不打包示例插件。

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
