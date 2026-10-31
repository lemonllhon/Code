# 外部历史会话迁移

## 产品规则与范围

- 设置中的「会话迁移」与引导中的「迁移会话数据」共用一个来源选择：Claude Code、Codex、ChatGPT。默认 Claude Code，保留原有入口和兼容方法。
- 设置「引导」重开的欢迎页提供「开始使用 LCode」「数据迁移向导」「重新进行引导」。迁移入口直接打开现有迁移向导的会话步骤，不依赖偏好勾选；首次启动的原四步顺序及完成后自动打开迁移的条件保持不变，见 [onboarding-flow.md](./onboarding-flow.md#欢迎入口)。
- Claude Code 沿用原生 projects 扫描；Codex 扫描当前连接设备的 `CODEX_HOME`（未设置时为用户目录下 `.codex`）中的 `sessions` 和 `archived_sessions`，识别 rollout JSONL 的 session_meta、event_msg、response_item；不扫描凭据、数据库或启动外部程序，排除子 Agent。
- ChatGPT 选择已解压导出中的 `conversations.json`（也接受编号 JSON 文件），单文件上限 32 MiB；必须选择该设备上的目标工作目录。沿 current_node 的 parent 链还原当前分支，不拼接兄弟分支、不导入 system/developer/tool、隐藏消息、推理、附件二进制与账号配置。缺少 current_node、断链、循环或空正文的会话不作为候选。
- Codex 优先采用用户可见 event_msg，避免与 response_item 重复；旧日志按角色回退到文本 response_item。只迁移可见用户与助手正文，工具、系统指令、凭据和模型运行态不迁移。
- 三种来源都可按活动时间与数量筛选；CLI 来源按原始 cwd 导入，可筛当前工作区；ChatGPT 全部归入指定目标工作区。源文件只读。
- 导入后的会话为真实 LCode session，可以查看历史并选择模型续聊；迁移本身不运行模型。保留原始标题、创建/更新时间与来源标记。导入使用稳定的来源 + workspace identity（缺省 path）+ source session ID，重复导入不重复追加已导入消息。

## 所有者、接口与时序

- `ILCodeTaskService.scanImportableSessions` / `importSessions` 为唯一通用入口。旧 Claude 方法委托通用入口。
- session 模块持有来源发现、解析、目标校验、逐项结果和索引写入；`lcodeTaskServiceAdapter` 通过现有 `lcodeAgentService.createSession(importedHistory)` 委托 CLI storage owner 持久化历史。UI hook 仅持有来源、文件草稿、筛选、勾选、请求状态；无第二份已接受队列或服务端候选缓存。
- 扫描不写入。导入重新按服务端发现的候选解析选中 ID，不信任 UI 提供文件路径；未知 ID 跳过。单项损坏/目标目录缺失返回失败或跳过，继续其余项；空/超限/非法请求整体拒绝。并行导入请求由 service owner 串行执行，避免相同历史竞争写入。
- 更换来源、目标或文件即清空候选、勾选及结果；异步请求携带本地 revision，旧请求不能覆盖新上下文；请求完成前不得重复提交或切换来源。错误不打印会话正文或账号数据。
- workspaceIdentity 使用 trim 后值，否则回退 workspacePath；传入 identity 时贯穿 createSession、snapshot、索引和刷新。原生来源的跨 workspace 批量导入不套用当前工作区 identity。

```mermaid
sequenceDiagram
  participant UI as UI hook（草稿）
  participant S as TaskService（迁移 owner）
  participant R as 来源读取 adapter（只读）
  participant C as CLI session/storage owner
  UI->>S: scan(provider, filters, optional export JSON)
  S->>R: 发现/解析候选
  R-->>UI: 候选列表
  UI->>S: import(provider, selected IDs, target)
  S->>R: 重新验证候选及目标目录
  S->>C: createSession(stable ID, importedHistory)
  C-->>S: 已持久化 session snapshot
  S->>S: 写迁移备份和 task index
  S-->>UI: imported / skipped / failed + 列表事件
```

迁移不改变 owner/lease、跨 Host 路由、stale run 或实时传输：桌面继续 `desktop-continuous`，手机经已有 Host attachment 用 `web-remote-replayable` 恢复同一持久化历史；手机不新增本机扫描入口，不启动额外 Agent。

## 验收

1. 保留 Claude 导入行为；Codex 可扫描活动与归档日志、过滤 cwd/时间/数量，重复日志按 source ID 去重，损坏文件不影响其他候选。
2. Codex 双日志不产生重复气泡，旧 response_item 日志可读，控制与工具数据不变成用户消息，子 Agent 不作为独立候选。
3. ChatGPT 只还原 current_node 分支，保留标题和时间；非法 JSON/格式给出错误，断链/循环不导入，文件/目标变化清空旧选择。
4. 三个来源的相同 ID、不同 workspace identity 不冲突；重复导入命中同一 session，不重复追加；模型/provider/权限不从外部历史继承。
5. 单项失败继续批量导入，未找到 ID/工作区不存在返回明确原因；导入后索引可见，正文经现有读取与续聊链路恢复。
6. 真实组件浏览器场景覆盖设置与引导的来源切换、ChatGPT 文件选择与目标目录、选择/导入、非法文件、旧扫描返回及桌面/窄屏中英文布局。测试使用合成数据，不能读取或修改真实历史。

格式参考：[Codex 开源协议](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/protocol.rs)、[ChatGPT 导出 JSON 说明](https://help.openai.com/en/articles/9106926-transfer-exported-conversations-between-chatgpt-accounts)。ChatGPT mapping 为兼容解析格式，不视为稳定公开 API。

## 实现与验证记录

- 涉及模块：shared（来源、请求校验与协议）、session/services（发现、解析、导入与索引）、UI（草稿和交互）、CLI bootstrap（各历史来源的时间保留）。持久化所有者与事件顺序遵循上文契约，未引入新存储或数据库迁移。
- 本轮差异：新增 2141 行、删除 456 行，净增 1685 行（含测试、spec 与 hook 重命名；不含并行任务的工作区改动）。
- Node 24.21.0：解析/目录扫描 6 项、实际临时 SQLite/快照与来源导入 3 项、Host 门面与双端恢复 1 项、真实组件浏览器场景 1 项；合计 11 项。浏览器场景包括桌面中文、390px 英文暗色引导、源切换、文件与目标变更、旧请求抑制和 Web 禁用。
- 根 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 与 `pnpm --filter @lcode/bootstrap typecheck` 通过；架构违规 baseline/new 均为 0。
- 验证使用合成数据与临时目录。未读取真实供应商会话；未进行 macOS/Linux 原生文件选择或真实供应商导出全量实测。布局截图保留在本地 `.artifacts/session-migration/`，不作为产品资源提交。
