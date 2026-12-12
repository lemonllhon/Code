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

## Lemon Codex 请求转发与恢复

以用户提供的 magpie-codex 0.1.0 的正常请求为对照。内置与独立驱动使用同一份实现。默认使用 `aeon` 与 `orbit_cca`，有效服务为原包四个服务。默认请求模型最大窗口（上限 872000），同时约束目录、预热和历史预算，显式窗口与模型能力优先。默认推理在模型支持时使用 max，显式档位、速度和摘要优先。保留 LCode 自身标识、原生授权与权限边界。无可识别正文或图片时拒绝派发，不合成 Hello。正常工具、图片输入、三协议转换、限流、取消和真实流结束语义保持不变。

```mermaid
sequenceDiagram
  participant H as LCode Host
  participant D as Lemon 驱动
  participant T as 云端线程
  H->>D: 账号、工作区、会话、请求及恢复许可
  D->>T: 恢复或预热并连接
  opt 已确认缓存线程丢失且有完整历史，尚未提交推理
    D->>T: 新建线程并连接一次
  end
  D->>T: 只提交一次用户消息
  T-->>D: 模型变更、工具请求、正文及终止事件
  D-->>H: 原请求模型保持绑定，返回实际模型与工具 ID
  H->>D: 同会话工具结果
  D->>T: 仅回传未确认结果
  D-->>H: 完成或显式错误，宿主决定后续恢复
```

驱动的会话管理器唯一持有线程、模型绑定与工具回传进度。键包含账号、工作区和会话，工具按请求 ID 去重。模型被云端切换时仍允许同一请求模型续接。拒绝跨范围、错误模型、重复或缺失结果。无活动回合时，仅在宿主授权且历史自洽时重建工具上下文。单独的未知响应 ID 不得触发新推理。对可验证归属的失效线程使用完整历史恢复。部分工具回传失败不自动重发已确认项，派发结果不明时不自动重放推理。桌面连续流与手机快照恢复沿用同一 Host 事件序列。

插件按模型声明 JSON Schema 及通过 Responses 转接专用生图的能力。Host 与 CLI 仅对显式支持者启用，保留其他渠道现有拒绝行为。验收包括长历史、重路由、陈旧线程、并行回传及失败、无效输入、显式参数、结构化输出、图片、限流和流中断。新旧账号无需重新授权，现有目录在刷新后更新。

图片请求在派发前选择后端。`auto` 和 `direct` 使用图片端点，`aeon` 或 `dot` 使用原包的云端图片工具。生成和编辑沿用尺寸、画质、背景与遮罩语义，Images 响应保留所请求的尺寸、画质和背景。云端明确拒绝生成时返回 400 与 `content_policy_violation`，正常结束但没有图片时返回 502 与 `image_generation_empty`。不因失败切换后端或因张数不足追加计费请求。

重建历史必须从可识别的用户输入或非空压缩摘要开始，仅有助手回复、工具调用与结果不足以恢复原问题。携带响应 ID 的工具结果必须匹配该线程的活动工具回合，不能把冲突的 ID 当作无状态冷恢复。工具回传收到非空且无法解析为确认对象的成功响应时，状态记为未知，不确认也不自动重发。
