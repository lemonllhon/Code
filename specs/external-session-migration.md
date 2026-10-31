# 外部历史会话迁移

## 产品规则与范围

- 设置中的「会话迁移」与引导中的「迁移会话数据」共用一个来源选择：Claude Code、Codex。默认 Claude Code，保留原有入口和兼容方法。移除 ChatGPT 导出导入的 UI、请求参数和解析器；持久化历史的旧来源标记保留读取兼容。
- 设置「引导」重开的欢迎页提供「开始使用 LCode」「数据迁移向导」「重新进行引导」。迁移入口直接打开现有迁移向导的会话步骤，不依赖偏好勾选；首次启动的原四步顺序及完成后自动打开迁移的条件保持不变，见 [onboarding-flow.md](./onboarding-flow.md#欢迎入口)。
- Claude Code 沿用原生 projects 扫描；Codex 读取当前连接设备的 `CODEX_HOME`（缺省为用户目录下 `.codex`）。存在状态数据库时，以只读的 `state_N.sqlite` 线程目录作为会话范围，采用 name/title、原始活动时间和归档状态；正文从 `thread_history_N.sqlite` 的可见消息读取，兼容旧 rollout JSONL。缺少 rollout 但历史数据库仍有正文的会话不能漏扫。旧安装没有状态库时，回退到 `sessions`、`session_index.jsonl`，显式包含归档时再读取 `archived_sessions`。
- Codex 默认仅扫描未归档会话，可勾选「包含归档会话」。排除子 Agent、空会话和数据库目录以外的孤立日志；不读取凭据、账号配置或运行外部程序。数据库 IO 在独立 worker 中执行，文件 IO 使用异步 API；始终以只读连接打开来源数据库。
- Codex 项目不是目录：读取数据库项目与根目录，以及桌面 `.codex-global-state.json` 中本机项目的兼容归属；保留 sourceProject 的 ID、名称、全部根目录。一个项目的多目录合为一个迁移选择项；不同项目即使同名、共用目录也不合并。不凭 cwd 猜测已知项目的归属，显式无项目会话按自身 cwd 展示。分组只表示来源选择，不把 Codex 项目 ID 当成 LCode workspaceIdentity，也不改变目标项目注册表。
- Codex 优先采用用户可见 event_msg，避免与 response_item 重复；旧日志按角色回退到文本 response_item。只迁移可见用户与助手正文，工具、系统指令、凭据和模型运行态不迁移。
- 两种来源都可按活动时间与数量筛选；按每条会话的原始 cwd 导入，可筛当前工作区；Windows 命名空间路径与普通路径需归一化。时间筛选优先使用来源索引时间，不能用文件复制或归档后的 mtime 充当会话活动时间。源文件只读。
- 导入后的会话为真实 LCode session，可以查看历史并选择模型续聊；迁移本身不运行模型。保留原始标题、创建/更新时间与来源标记。导入使用稳定的来源 + workspace identity（缺省 path）+ source session ID，重复导入不重复追加已导入消息。

## 所有者、接口与时序

- `ILCodeTaskService.scanImportableSessions` / `importSessions` 为唯一通用入口。旧 Claude 方法委托通用入口。
- session 模块持有来源发现、解析、目标校验、逐项结果和索引写入；Codex adapter 从只读文件/数据库产生一次扫描投影，不保存第二份来源事实。`lcodeTaskServiceAdapter` 通过现有 `lcodeAgentService.createSession(importedHistory)` 委托 CLI storage owner 持久化历史。UI hook 仅持有来源、筛选、勾选、请求状态；分组纯粹从候选派生，无第二份已接受队列或服务端候选缓存。
- 扫描不写入。导入重新按服务端发现的候选解析选中 ID，不信任 UI 提供文件路径；未知 ID 跳过。单项损坏/目标目录缺失返回失败或跳过，继续其余项；空/超限/非法请求整体拒绝。并行导入请求由 service owner 串行执行，避免相同历史竞争写入。
- 更换来源、归档开关或工作区上下文即清空候选、勾选及结果；异步请求携带本地 revision，旧请求不能覆盖新上下文；请求完成前不得重复提交或切换来源。来源数据库存在但不可读时明确报错，不能伪装成空扫描。错误不打印会话正文或账号数据。
- workspaceIdentity 使用 trim 后值，否则回退 workspacePath；传入 identity 时贯穿 createSession、snapshot、索引和刷新。原生来源的跨 workspace 批量导入不套用当前工作区 identity。
- 共享请求 schema 同时进入内嵌 OAuth worker 的构建依赖；修改后通过 `scripts/build-auth-plugin-worker.mjs` 同步生成产物，再通过 `scripts/licenses.mjs notices` 更新对应发行输入摘要，不手工编辑内嵌代码。

```mermaid
sequenceDiagram
  participant UI as UI hook（草稿）
  participant S as TaskService（迁移 owner）
  participant R as 来源读取 adapter（只读）
  participant C as CLI session/storage owner
  UI->>S: scan(provider, filters, includeArchived)
  S->>R: 发现/解析候选
  R-->>UI: 候选列表（sourceProject + 各自 cwd）
  UI->>S: import(provider, selected IDs, target)
  S->>R: 重新验证候选及目标目录
  S->>C: createSession(stable ID, importedHistory)
  C-->>S: 已持久化 session snapshot
  S->>S: 写迁移备份和 task index
  S-->>UI: imported / skipped / failed + 列表事件
```

迁移不改变 owner/lease、跨 Host 路由、stale run 或实时传输：桌面继续 `desktop-continuous`，手机经已有 Host attachment 用 `web-remote-replayable` 恢复同一持久化历史；手机不新增本机扫描入口，不启动额外 Agent。

## 验收

1. 保留 Claude 导入行为；Codex 默认活动会话与显式包含归档分别验证，按真实活动时间/cwd/数量过滤，重复 source ID 去重，损坏日志不影响其他候选。
2. Codex 双日志不产生重复气泡，旧 response_item 日志可读，控制与工具数据不变成用户消息，子 Agent 不作为独立候选。
3. Codex 会话名、活动时间和归档状态与来源目录一致；缺失 rollout 的数据库历史可扫描、导入。同项目多目录只出现一个选择项且导入覆盖各目录；共用目录的不同项目分别勾选，不能串选。选择项展示全部项目根目录。
4. 两个可导入来源的相同 ID、不同 workspace identity 不冲突；重复导入命中同一 session，不重复追加；模型/provider/权限不从外部历史继承。ChatGPT 新导入请求与旧 chatgptJson 字段被严格校验拒绝，已持久化来源标记仍可恢复。
5. 单项失败继续批量导入，未找到 ID/工作区不存在返回明确原因；导入后索引可见，正文经现有读取与续聊链路恢复。
6. 真实组件浏览器场景覆盖设置与引导仅有两个来源、归档开关、来源项目多目录选择/导入、共用目录不串选、旧扫描返回和桌面/窄屏中英文布局。自动化测试只使用合成数据和临时目录。本轮允许为排查扫描差异只读核对用户明确指定的本机 Codex 元数据；不导入或修改真实历史，不将其写入测试、示例、日志或提交。

格式以当前 Codex 本地数据结构为兼容依据，不视为稳定公开 API；来源版本字段缺失时使用已有旧日志兼容路径，不写入来源数据库。

## 本轮验证记录

- 模块：shared（请求与候选契约）、session/services（只读来源 adapter、解析、导入）、UI（来源草稿与项目选择）、provider-node（同步内嵌 worker 生成产物）。持久化仍由 CLI session/storage owner 负责；扫描完成后按 revision 接受投影，导入重新发现 ID，事件顺序与上文一致。
- 本轮差异：新增 1066 行，删除 626 行，净增 440 行（含 spec、测试与必要生成产物）。
- Node 24.21.0：15 项解析、目录/数据库兼容、项目分组与真实临时快照测试通过；1 项真实组件浏览器测试通过，覆盖设置中文、390px 英文暗色引导、真实迁移编排 hook、多目录项目整组导入、共用目录不串选、归档开关及旧请求抑制。
- 根 `pnpm typecheck`、`pnpm lint` 通过；`pnpm architecture:check --changed` 违规 baseline/new 均为 0。格式检查与 `git diff --check` 通过。
- 提交阶段重新生成内嵌 OAuth worker 与发行输入摘要后，`pnpm verify:pre-push` 通过，其中 7 项构建输入回归测试全部通过。
- 只读逐项比对本机 Codex 当前会话目录：23 条普通会话的 ID 和保存标题完全一致，未缺失、未额外包含；包含归档为 29 条。真实来源未导入、未修改；验证截图位于本地 `.artifacts/session-migration/`，未加入产品资源。未执行 macOS/Linux 原生桌面实测。
