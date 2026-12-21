# 本地工作区预热与历史会话冷打开

## 长会话首屏与历史阅读

SQLite 读取本地会话消息时按持久顺序逐行解码消息和 part。单次读取保留调用方需要的完整结果，每个原始 JSON 行在解码后即可释放。全量历史、前缀读取和继承会话的本地覆盖使用同一顺序与解码规则。原始行的读取或解码失败时向调用方报告错误。验收覆盖内容、顺序、空消息以及读取时占用的临时内存。

桌面连续流和手机补放的完整行使用同一可见性规则。权威投影的 rowId 单调递增，首帧仅读取末尾窗口，向前翻页以严格小于游标的最后一页为准。回退造成的 ID 空洞、首行和空页沿用相同边界。正在等待审批的操作保持可见，连接中可编辑草稿，命令须通过既有就绪条件。

打开正式会话时，正文只从与当前会话和工作区匹配的权威投影读取。有可用投影时直接显示真实时间线。冷打开时直接进入会话页面，正文区域保持空白直至收到权威首帧。首个正式窗口按既有尾部跟随或用户阅读锚点落位并显示原排版消息。桌面与手机使用同一展示规则。等待过程中可编辑草稿，发送沿用既有准入条件。

```text
选中会话 → Renderer 匹配当前作用域的权威投影 → 时间线按阅读锚点落位 → 显示真实消息
                      └→ 冷态等待 → continuous / replayable 正式首帧 ────┘
```

任务索引继续用于搜索和元数据。正文打开不为摘录发起额外索引读取。侧栏会话行展示标题、时间、状态及既有操作。用户向上翻页、查找和返回上次位置继续使用时间线锚点。

普通阅读首帧只为时间线和可见目录处理会话行。局部分享的轮次、预览和可选项按分享草稿的作用域生成。用户进入局部分享时，选择面板立即读取当前窗口；退出后新到的窗口只更新阅读视图。分享草稿和会话投影分别由既有 store 管理。

旧历史按窗口前插。发起分页后，时间线仍响应滚轮、触屏与滚动条。真正提交前插时，Renderer 从旧 DOM 读取此刻可见的轮次和视口偏移，按新窗口中同一轮次的位置补偿插入高度。分页期间移动或切换会话分别使用当前视口或新会话作用域。测高完成后继续使用既有虚拟列表补偿。布局产生的滚动事件不触发下一页，连续向上阅读仍可按需预取。用户通过滚轮、触屏或键盘发出明确向上阅读意图（`awayFromBottom`）时，即使平滑滚动首帧仍落在底部 48 px 容差内也不得回判为跟随底部；当当前窗口不足一屏（无垂直溢出）或已停留在顶部且仍有更早历史（`canLoadOlder=true`）时，向上阅读意图直接解除跟随并按顶部预取阈值触发 `loadOlder`，同时尊重 `backgroundScrollLocked` 并忽略 Portal 浮层或可自行承接该方向滚动的嵌套滚动容器。

```text
向上滚动意图（滚轮/触屏/键盘） → 忽略 Portal / 可滚动子容器 / backgroundScrollLocked
  → 解除 following（平滑滚动 48px 内不回弹）
  → 视口无溢出或 scrollTop ≤ 预取阈值且 canLoadOlder → 直接触发 loadOlder
  → React 变更前捕获当前轮次 → 前插窗口 → 按同一轮次校正
```

长工作段在一行内更新当前动作和耗时，警示图标提示存在诊断。鼠标悬停或键盘聚焦时显示失败工具及具名非零退出码，退出码详情标明发出结果的已结束工具步骤，只识别同一行的具名退出码，不从另一行补检查名。后续动作单独显示，历史证据不决定当前会话状态。触屏点开展示相同信息；折叠保留工具与进度原文，最终答复独立。普通问答直接阅读，缺少可靠阶段信息时保留原记录。明确记录的主任务 TodoWrite 活动项变化可以划分阶段；无单一进行中主任务计划的工作片段沿用与「时刻」菜单相同的具名动作分组规则（查阅/编辑文档与文件、具名命令、明确失败步骤），折叠为同类可展开的时刻行，运行中切入新时刻时上一时刻默认保持折叠，并尊重用户已手动展开的阶段。首个折叠时刻前的纯思考/开场说明归入首个时刻内展开查看，避免旧开场白常驻顶部。展开运行中的工作段时，若最新一条过程进度正文与最新过程行位于尚未手动展开的折叠时刻内，在底部折叠预览区一并展示最新正文与最新过程行（位于各折叠时刻行下方，与折叠态保持一致，手动展开该时刻后不重复显示）。阶段展开后可独立查阅工具与正文。需要确认的交互保持可操作。完成和换段尊重手动展开。运行时进度说明只报告有变化的事实。

折叠工作段按命令自身的返回码语义生成诊断。Bash 已完成步骤输出里，标签恰为 robocopy 或 robocopy.exe（忽略大小写）时，0 到 7 不生成失败提示，8 及以上仍生成。其他具名非零值和真实工具错误继续进入诊断。Git 请求因输入校验在执行前被拒绝时，摘要显示参数被拒绝，展开仍可查阅原错误。实时和历史回放使用同一行投影和显示规则。

工作历史标题与会话正文同列，耗时与当前动作按同一文字基线显示，展开箭头固定在行尾。

收起、展开或回看工作记录时，标题行用感叹号标记诊断。鼠标移入感叹号或键盘聚焦时显示详情，触屏点按图标打开详情浮层。标题行继续控制工作记录的展开和收起，两处交互各自响应。诊断浮层由标题组件管理，工作记录的展开状态沿用时间线的现有所有者。验收覆盖标题区悬停、展开后的悬停、键盘以及触屏点按。

普通对话运行期间，折叠的工作段呈现最新可见过程的一行。思考、终端、查阅等沿用过程详情的图标、名称和当前状态。终端展示同一命令预览，思考遵守会话的可见性设置。展开后由原记录呈现，同一动作只出现一次。正文和最终答复保留原位置。网络重试、授权、用户输入继续由各自提示负责，运行结束后收起实时行。

工作时长同行提供「时刻」菜单。每项代表一段可以按名称回看的工作，时间取该任务或动作开始的已记录时间。优先采用当时唯一进行中的具体主任务名称。缺少这样的计划时，连续查阅归为一次调查，连续编辑归为一次更新。文档操作可以按文档命名，其他具名执行采用原有操作说明。选择一项在原位展示相关工作记录和进度说明。模型推理记录和仅表示正在思考的状态文字从时刻标题、明细和「有新进展」判定中排除。实时和历史会话采用同一规则。相同名称在其他工作之后再次出现时属于新的时刻。缺少可靠时间时仅显示名称。

「时刻」使用与工作记录展开箭头并列的时钟图标和描边胶囊按钮。菜单打开或正在回看某个时刻时使用主题的选中底色。回看中显示所选标题，窄视口以省略号呈现并保留完整可访问名称。菜单在时间与标题之间使用细分隔线，所选项用底色和勾选标记。验收覆盖浅色与深色主题、展开前后以及选中样式。

「时刻」菜单由现有选择器管理开关与翻页，菜单组件负责焦点、定位与滚动。面板默认高 256 px、宽 352 px，根据触发器周围的可用空间缩小，条数和标题长度不改变面板尺寸。时间与标题按列对齐，长标题在标题列内折行。滚轮和触屏只滚动菜单，滚到两端时正文保持原位。键盘导航仍可选择时刻，关闭后焦点归还触发器。

Renderer 时间线持有当前会话、投影代和工作段的阅读选择。选中时固定当时已收到的内容，新进展或轮次从实时尾部转入虚拟历史时保持当前位置，选择「回到最新」恢复跟随。旧会话可筛选保存的记录。已回滚、替换或按新设置隐藏的记录退出筛选。待审批或待回答的交互优先展示。仅在 UI 中读取已有投影，无模型调用或额外订阅。

重新打开时刻菜单时，如果当前选择早于最近一页，就把它显示在最近一页之前并保留勾选标记。继续加载较早时刻时，每项只呈现一次。键盘或辅助技术触发「回到最新」时，焦点提前回到时刻入口，入口即将消失时则交还工作记录展开按钮，保持原有的时间线跟随与滚动行为。

无显式计划时，有明确失败结果的动作单独标明失败。后续重试按实际动作和结果展示，暂缓等待目录规则沿用原有状态。

```text
桌面连续流 / 手机补放 → 同一会话投影 → 本段可见过程 → 最新过程行
                                           └→ 选择时刻 → 固定该段记录 → 回到最新
```

验收覆盖有索引摘录的冷打开、桌面和窄屏的长会话首屏、同 ID 不同 workspace、快速切换的迟到首帧、原草稿、终态快照更新、手动展开及历史分页。打开结果继续计量正式首帧及可交互时间，按正式订阅及绘制完成记录成功。桌面目标分别为热切换 P95 100ms、冷打开正文 P95 500ms；端到端分位数须用打包客户端独立采样。

## 产品规则

- 启动仍只预热当前可见的有效本地工作区。切换项目沿用 workspace identity 单飞、现有保温与回收，保留无项目对话策略。预热不发送模型请求。本地工作区连接引用归零后的默认保温窗口调整为 180 秒（测试环境保持可配置/可控计时），避免在 2–3 个工作区之间短时切换时过早触发 `workspace-idle` 回收并重新冷启 CLI；内存预算与活跃工作保护规则保持不变。
- Host 启动 Agent 时，让入口摘要、启动目录探测和环境解析重叠。环境解析仍在首次启动准入之后执行。再次准入、stale generation 校验、内存租约和实际 spawn 的顺序保留，进程树和预算继续归 ProcessManager。
  - `readAgentEntrySha256` 按 `(resolvedPath, size, mtimeMs)` 缓存本地入口文件摘要，每次启动先做轻量 `stat` 校验，仅在文件变更或首次读取时流式计算 SHA-256，保留原修改检测与未知命令忽略边界。
  - 对本地非 `.bytecode.cjs` 的 `lcode.cjs` 启动，Host 在调用方未显式设置 `NODE_COMPILE_CACHE` / `NODE_DISABLE_COMPILE_CACHE` 时注入应用数据目录下的 `NODE_COMPILE_CACHE`（`~/.lcode/v2/cache/agent-compile-cache`）与内部注入标记，供 Node/Electron V8 复用编译缓存；CLI 进程在读取缓存初始化完成后即从 `process.env` 清除宿主注入的 `NODE_COMPILE_CACHE`（不透传给用户 `Bash` 子进程），并在 `app-server` 启动就绪后经 `setImmediate` 非阻塞调用 `module.flushCompileCache()`，确保常驻进程即便被强制结束也能沉淀编译缓存。
  - CLI `app-server` 入口走独立的 `@lcode/bootstrap/protocol-entrypoint` 路径且按需动态导入非协议子命令（`tui`/`prompt`/`plugins`/`skills`/`doctor` 等）与 `createLCodeApp`，避免冷启动和只读冷订阅阶段提前求值 TUI、交互命令与完整工具/模型运行期模块。
- 工作区外观请求读取模式和斜杠命令目录，沿用工作流策略和自定义命令来源。账号同步仍由需要模型或模型投影的操作排队请求，与菜单读取解耦。
  - CLI 协议传输层（`LCodeProtocolNdjsonConnection`）将只读的 `workspace/readPresentation` 纳入独立并行调度，避免首次进入新工作区时斜杠命令/技能目录扫描队头阻塞 `provider/updateAccountConfig` 与 `v4/conversation/subscribe`；`provider/updateAccountConfig` 继续保留在普通串行队列中，保证同 client 的后续订阅与恢复严格看到新账号配置。
  - CLI 进程级 Provider Registry 启动（`NodeProviderConfigRuntime` / `NodeProviderRegistryRuntime` / `ProviderRegistryService` / `startProcessProviderRegistryRuntime`）单次读取并复用初始 `ProviderConfigSnapshot`（含 `personalDefaultModelSelection`），且 `NodeLCodeBuiltinProviderConfigSource` 采用与 Personal Config 一致的 stat 签名快照缓存（`ProviderConfigSnapshotCache`，远端发布/文件变更/恢复时清除），避免冷启动与首轮 `provider/updateAccountConfig` 重复获取文件锁及重做全量 JSON/Zod 校验。
  - Host 侧 `ProviderAccountStorage` 在配置 `watchFile` 时通过 `(watchFile, provider-backup-restore.json)` 双文件 `stat` 签名与本地写入代次缓存只读公开账号投影（一旦检测到未完成恢复标记 `provider-backup-restore.json` 或 stat 变化立即回落完整 `withProviderMutationBarrier` 读盘），`createProviderAccountsSource` 仅在底层提供有效缓存键时按 `(baseSnapshot.revision, cacheKey)` 复用已投影快照（显式 `refresh` 绕过缓存，普通测试 mock 无缓存键时保持原行为），消除复用冷订阅时的重复解密与全量 OAuth 目录重算。
- 打开目标会话时，Host 并行发起目标 Agent 取得和 tasks-index 思考等级提示读取。账号配置仍先于同一 client 的会话订阅；CLI 已持久的模型选择优先。索引失败沿原语义继续无提示订阅。各阶段计时记录该阶段的完整时长，重叠阶段不能相加代替总耗时。
- CLI 冷投影沿既有会话 reader 的身份和源水位取数，复用本次 reader 已读的 session 元数据，避免第二次获取分支和标题字段。不可变文件快照摘要与配置及 usage 取数并行，保留配置先于 usage 查询及 usage 内部的持久事实和实时投影顺序。完成后继续原合并、子任务校验和首帧序列，未改数据库和 wire schema。
- 一次冷订阅只读取并解码一次目标会话的持久消息和 parts。正文使用当前分支，普通会话的子任务关系校验复用同批完整消息，选区辅助会话只校验自身的投影消息。桌面连续订阅和手机补放遵循相同的规则。
- CLI 重建文件变更摘要时，在所有轮次之间共享八个不可变快照读取名额。单轮多次编辑可以并发读取，结果必须按原写入顺序合并为第一次写入前至最后一次写入后的净变更。单轮对同一文件仅编辑一次且快照已携带非空 `structuredPatch` 时，直接复用该补丁与行列计数，避免重复 `applyPatch` 与 `structuredPatch`；同一文件在单轮内多次编辑时，仅按需从最后一条可还原内容的快照解析最终正文，跳过中间写入的 `applyPatch`。单条快照缺失只影响该轮摘要，其余轮次可继续显示。
- 长会话冷打开阶段，CLI 采用「尾窗急切 + 历史按需」策略重建文件变更摘要：仅急切读取末尾消息窗口（`120` 条消息）内的工作区 checkpoint artifact，并在首帧编码前兜底确保 60 行 wire 尾窗内全部 `turnHeader` 已就绪，使冷首帧与全量急切读取逐字节一致。更早轮次在冷合并阶段仅登记存在性占位与按 `messageId` 单飞的延迟加载器（保留 `RewindPerformed` 的 `state="reverted"` 与 `canRewindFiles` 裁决，且延迟加载器不持有完整 `reader` / 内存事件引用）；当 `rowsRange` 命中尚未物化的历史 `turnHeader` 时，按需并发（上限 8）读取其 checkpoint artifact 并就地回填真实 `files / additions / deletions`（全部快照缺失或无有效变更时清除该轮 `fileChanges` 与 `canRewindFiles`），不递增 `revision` / `logEpoch`，也不额外落库。
- CLI 批量冷重放（`tryBatchHydration`）利用 `rows.window` 的 `rowId` 单调递增不变量以 O(1) 边界判断替代逐事件 `slice(-60)` / `Set` 分配，并用零分配的保守 JSON UTF-8 字节上界估算替代逐事件 `JSON.stringify`；触及 16 MiB 阈值与末条事件仍执行精确 `measureWireSnapshotBytes`，保留原有 fail-closed 与 strict fallback 语义。
- CLI 冷恢复在桥接水合层记录子阶段耗时诊断（`lcode_protocol.v4.cold_hydrate_materialization`：`materializationMs`、`fileChangesMs`、`checkpointCount`、`deferredFileChangeTurns`、`runtimeSeedMs`、`mergeMs`、`messageCount`、`eventCount`、`totalMs`），同时在 `conversationOpenTimingSchema`（仅挂在 subscribe ACK，不进入 snapshot/delta/sessions-index/workspace-config）增加可选非负子阶段字段（`cliResumeMs`、`cliHydrateLoadMs`、`cliFileChangesMs`、`cliRehydrateMs`、`deferredFileChangeTurns`），供 Host `v4.conversation.subscribe.cold_phases` 直接输出长会话冷恢复拆解。
- 普通历史会话冷订阅采用「只读首帧优先 + 尾窗分页冷加载 + 命令按需激活」策略（Read-First + Tail-Window Cold Read）：
  1. `v4/conversation/subscribe` 先经轻量的只读预检（`observeColdSessionForRead`）确认会话存在性、只读子会话归属以及是否存在 worktree 绑定或真实 workflow execution owner 冲突 / 未收口 `pending/running` workflow run；其中 workflow owner 预检纯只读核对 `local_setting` 记录（已正常 `retired` 或原进程已退出的同工作区记录不视为冲突，不写库、不抢 lease），仅当存在活跃进程冲突、跨工作区/损坏绑定、无法验证或未收口 run 时回落即时激活。无上述执行阻塞风险的普通历史会话直接通过 `hydratePublisher` 构建权威投影并返回首帧（跳过同步 `activateSessionForResume` / `createLCodeApp` / context 与全历史模型消息水合，`openTiming.cliResumeMs = 0`），同时在网关登记延迟激活意图（`deferredActivations`）。
  2. 当普通只读冷会话无内存未持久事件、非选区继承子会话且活跃分支消息数超过尾窗阈值（`160` 条）时，CLI 优先读取轻量消息头（`messageInfos`，不解码 `part` 表）并用同一 `selectActiveConversationBranch` 裁出完整活跃分支、恢复配置种子与全历史 token 累计/上下文趋势（仅经 SQLite 部分表达式索引 `part_session_compaction_idx` 与 `part_session_timeline_compaction_idx` 按需读取极少数 `compaction` / `context_compaction` part，避免在 `part.data` 上执行无索引全表扫描），随后按 `user` 轮次边界切出末尾窗口（至少 `120` 条活跃消息）仅解码该尾窗的 `part` 行并构建首帧投影；首帧为更早历史预留单调递增的 `rowId` 基址（`tailRowIdBase > 1`）并对外保留 `firstRowId = 1`（或末块装满后的真实首行 ID），若该尾窗对 `replayable` / `continuous` 可见行不足 60 行则继续向前补拉分块直至满足首屏 60 行或到顶。
  3. 向上翻页（`rowsRange`）触及当前已物化尾缀之前时，CLI 按 `user` 轮次边界单飞分块加载更早消息（每块约 `120` 条），为该分块分配严格小于当前最低 `rowId` 且连续单调的新 `rowId`（最旧分块首行对齐 `1`）并原地前插至同一 `ProductProjection` 与行目标索引表（保留 `messageIdByRowId`、`entityIdByRowId`、`turnHeaderRowIdByTurnId` 及历史轮 `canFork`，不赋 `canEdit`/`canRetry`，不递增 `revision`/`logEpoch`），同时把历史文件变更仍交给既有按需延迟加载器。Renderer 在 `rowsRange` 返回 `hasMore === false` 时原地收敛 `firstRowId` 至当前窗口首行，避免空洞首行引发多余翻页。
  4. `v4/conversation/plans` 在存在未物化更早历史时仅经 SQLite 部分表达式索引 `part_session_tool_name_idx`（按 `json_valid(data)` 保护旧损坏行）按需查询 `ExitPlanMode` 工具所属消息 ID 并合并到终态计划目录，不迫使整段非计划 `part` 解码；由于延迟前缀消息集合在当前代内不可变，首次查得的历史旧计划按消息位置缓存，后续上滑 `loadNextChunk` 推进边界时只按剩余前缀位置过滤缓存而不清空重扫。发消息或执行写命令触发按需激活时，`resumeFromStore` 仍完整读取持久历史、项目记忆与跨会话历史召回，不受 UI 尾窗冷加载影响。
  5. 冷水合构造 `subagentsSeed`（仅消费 `revision / childSessionIds / running`）时仅对可能仍活跃的后台异步子会话按需读取消息，跳过已完成子会话的全量消息反序列化。再次切回同一已水合会话直接复用内存投影（热路径）；当会话收到首个需要运行时的命令或附件上传时，网关在准入前经同一 `ensureColdReadyPublisher` 单飞门无缝激活运行时，若持久 transcript 未发生修复且阻塞态未变化则原地对齐 `rawSequenceStates` 与配置种子，保留原 `revision / logEpoch / rowId` 且不触发整窗快照闪烁。桌面 `desktop-continuous` 与手机 `web-remote-replayable` 共用同一尾窗冷读与按需激活状态机。
- 运行时冷恢复（`activateSessionForResume` / `resumeFromStore`）与单轮文件查询优化热路径：同一进程内对同一 `pluginStorageRoot` 的一次性插件存储迁移（`retireLegacyZCodePluginInventory`、`completeOfficialPluginCacheMigration`）按单飞幂等缓存，避免每次建 App 重复获取文件锁；`restoreWorkspaceCheckpointEntries` 与 `restoreWorkspaceFileRewindEntries` 在排序前预解析一次并优先使用 `eventStore.appendBatch` 批量导入；`resumeFromStore` 复用预计算的 `activeMessages` 并在无有效 `modelContentLayout` 时跳过无用工具附件读盘；单轮 `fileChanges` 查询按目标 `messageId / turnId` 预过滤后再执行 Zod payload 校验。
  - 当已压缩长会话触发运行时冷恢复（`activateSessionForResume`）且持久层提供 `messageInfos`、`readCompactionParts` 与 `messagesByIds` 时，CLI 采用窄窗口恢复加载（`loadPersistedMessagesForResume`）：先并行读取轻量 `messageInfos` 与经 `0027` 索引加速的 `readCompactionParts`，按与 `selectActiveSessionTranscript` 相同的分支与压缩边界规则定位最后生效的压缩边界、对应 `preservedSegment`（若有）以及全部处于 `started/retrying` 的待收敛压缩记录，仅经 `messagesByIds` 解码上述窗口内消息的完整 `part`，更早已被压缩的旧消息仅保留真实 `info` 与 `compaction` part 占位（确保 `mode`、`envInfo`、`turnNumber`、`mainTurnCacheHitAggregate`、`readFileState`、`recoverInterruptedCompactTimelines`、模型上下文历史与记忆召回与全量 `messages()` 逐项一致）。采用窄窗口恢复时，`activateSessionForResume` 不向下游 V4 水合层回传不完整的 `persistedMessages`（交由 `tryReuseDeferredHydratedPublisher` 原位复用或由 V4 尾窗冷读按需补齐），且在无压缩边界、短会话或窗口占比过大时平滑回落全量 `messages()`。
- Renderer 侧的会话手动提交文件范围收集（`useSessionCommitMessageFiles`）优先通过 `session/subagents` 的可选参数 `includeFilePaths: true`（配合 `includeFileScope: true, fileScopeOnly: true`）在单次 CLI RPC 中获取权威谱系的活跃已修改文件路径列表（`fileScopePaths`）：
  1. Renderer 侧按完整 `cacheKey` 做进程级在途请求去重，且请求完成后无论原组件是否已切走都回填跨切换有界 LRU 缓存（仅 `setState` 受组件存活状态门控），消除切走未落缓存导致的重复 RPC；
  2. CLI 侧单遍轻量解析谱系各会话的持久 checkpoint 与 file-rewind entry；当会话存在 `revert.targetMessageID` 时优先走轻量 `messageInfos`（零 `part` 解码）裁出活跃分支；并按会话更新水位、revert 标识、checkpoint/rewind 计数与实时事件数构造严格缓存键缓存整次 `fileScopePaths` 结果，结合内存 LRU 与 SQLite 持久化 `checkpoint_file_paths(snapshot_ref, paths_json)` 两级不可变 `snapshotRef -> paths` 缓存（首次读盘提取后批量落库，跨进程/跨重启复用，单条读取失败不写缓存）及分批 `setImmediate` 让出事件循环，避免重复扫描与主线程阻塞。旧远端 CLI 拒绝未知字段（`-32602`）或未返回 `fileScopePaths` 时自动降级回既有 `collectSessionCommitFilePaths` 与跨切换 LRU 缓存。
- 每个只读投影为批量 artifact 读取建立独立作用域。同会话目录的并发读取共享一次文件名枚举，正文仍随每次读请求取回。索引未收录的文件或已移动的路径沿用实时查找，支持旧 URI 和其他进程刚写入的快照。

```text
冷打开普通历史会话 → observeColdSessionForRead (<2ms: 查存在性 / worktree / workflow owner)
  ├─ 普通历史 (deferred) → 尾窗冷加载（messageInfos 裁活跃分支 + 仅解尾窗 120 消息 parts + 预留 tailRowIdBase）
  │                        ├─ 直接交付 60 行权威首帧 (cliResumeMs=0, firstRowId=1)
  │                        ├─ 上滚 rowsRange → 按 user 轮边界单飞分块加载更早消息 → 分配 < floor 的单调 rowId 原地前插
  │                        ├─ plans 查询 → 仅按需查询 ExitPlanMode 所属消息补齐计划目录
  │                        └─ 首个写命令到达 → ensureColdReadyPublisher 单飞激活（完整 resumeFromStore / 记忆召回不受影响）
  ├─ 有 worktree / workflow owner / retry → 即时 ensureColdReadyPublisher（保留既有阻塞提示）
  └─ 只读子会话 (observed) → hydratePublisher 只读投影

手动提交文件范围收集 → Renderer in-flight 去重 + 跨卸载回填 LRU → session/subagents(fileScopeOnly, includeFilePaths)
  ├─ 新 CLI → 谱系 checkpoint/rewind + 轻量 messageInfos 裁 revert + 严格水位缓存 + 不可变 snapshotRef 路径缓存
  └─ 旧 CLI (-32602 / 无 fileScopePaths) → 自动降级既有 rowsRange + fileChanges + LRU 缓存
```

## 所有者与时序

```mermaid
sequenceDiagram
  participant R as Renderer
  participant H as Host 会话服务
  participant I as Host tasks-index
  participant P as Host Agent ProcessManager
  participant C as CLI 投影所有者
  R->>H: 打开目标会话
  par 启动或复用同身份 Agent
    H->>P: getReadOnlyClient
    P->>P: 初次准入后并行准备摘要、环境和目录
    P->>P: 代际与预算校验后启动
    P-->>H: 原有 client
    H->>C: 等账号配置同步回执
  and 独立读取会话提示
    H->>I: getTaskMeta
    I-->>H: 思考等级提示或缺省
  end
  H->>C: V4 会话订阅
  C->>C: 按原水位读取持久和实时来源
  par 不可变文件摘要
    C->>C: checkpoint artifact
  and 配置和 usage
    C->>C: 原配置及 usage 读取顺序
  end
  C-->>R: 原 ACK 与首帧顺序
```

Desktop continuous 与手机 replayable 使用同一 Host 读顺序和 CLI 冷投影，仍按各自现有首帧、补放和断线恢复规则交付。路由继续绑定请求的 workspace identity 与 attachment；旧代失败继续沿现有重连或错误路径。

## 验收

- 确定性夹具阻塞 Agent 启动和账号配置，验证元数据可提前读取且订阅等两者，菜单读取无需账号就绪。验证同一路径下不同 workspace identity、索引失败降级和两种交付模式。
- 验证启动准备并行仍保留关闭、Helper 恢复与内存预算边界。CLI 夹具证明单次冷投影复用 session 元数据，文件摘要与配置查询能并行，并保留分支、子任务、上下文计量和首帧内容。
- 本地打开链路与供应商首字分别观察。已安装客户端原样本的历史订阅约 3.85 秒，不能作为修改后的实测。采用隔离夹具与 Windows 浏览器验证顺序，生产数据与供应商耗时另行测量。

## 区分启动触发与被动校准

- Host ProcessManager 记录建立启动 single-flight 的请求类型。工作区初始化、读取历史、展示目录、草稿会话创建、执行命令、附件、回执查询、储存准备和工作树维护使用稳定枚举。后来的同代请求共享启动；共同请求的类别与首次启动类别分别出现在既有日志，不写入会话或预算。内存准入成功、拒绝和启动日志带同一来源，有助于区分前台执行与可避免的启动。
- `commands/query` 的时钟探测只复用目标工作区现存 CLI。当前没有 CLI 或该 client 已释放时，返回各 key 的 `unknown`，暂不提供时钟。时钟采样不拉起进程、不等待预热、不伪造跨进程时间；同一传输仍可在后续真实内容到达时校准。命令回执查询走原持久化回查。
- 测试覆盖握手后零进程的时钟校准、同一进程就绪后校准、两种交付模式及首次启动被拒绝时的触发原因。真实发送、历史、菜单和附件 begin 按各自入口取得进程。附件事务收尾只使用现有进程。

## 原会话发送的执行准备

- 普通 `sendText` 可携带 Host 根据当前路由构造的 `activationWorkspace`。当 CLI 中尚无可执行的会话记录时，才使用该参数验证持久化会话归属，读取同一 commandId 的既有回执，并在需要新执行时等现有 READY 单飞恢复。相同 commandId 的已知回执仍由 CommandInbox 判重。消息正文、执行权、队列和 UI 回执维持原 owner。
- 先验证只读子任务及工作流 owner 阻塞；历史读取不触发恢复和写入。已有 `workflowOwnerUnavailable` 时仍需要用户主动重试恢复。旧客户端缺少 `activationWorkspace` 时沿用原行为。带行定位或版本校验的命令沿用原订阅、epoch 和 revision 规则。
- Host 仅在发送端没有同会话的当前代订阅可依赖时附加 `activationWorkspace`，在该路径同步账号配置。桌面连续流和手机补放使用相同的恢复、绑定和命令准入。测试验证冷历史可读且零创建、作用域错误在恢复前失败、并发同 ID 只恢复并执行一次。

## 验证记录

- Windows、Node 24.21.0。Host 定向 28 项通过，覆盖冷态并行、账号回执、两种交付模式、进程预算、回收与工作树准入。CLI 定向 26 项通过。子会话夹具中，冷投影的目标 session 读取由 4 次降到 2 次，并验证 artifact 未返回时已有配置取数。
- Chromium 39 项通过，覆盖切换项目、保温复用、新旧会话发送、桌面和窄屏。远控全量 258 项通过、1 项跳过。
- 根目录及 CLI 类型检查和 Lint 通过，架构无违规。新增冷订阅日志记录启动、账号同步、索引、CLI 与总耗时，只输出阶段和模式。
- 远端基线检查因 SSH 连接关闭未完成。未替换已安装客户端，暂无同一真实会话在新构建的端到端对照。

## 已预热进程上的冷会话计时

2026-11-29 在 Windows 上用两个现存会话的隔离数据库副本交错执行普通 resume。Node 24.21.0，每个版本与样本各三次，下表为中位数。计时从已启动 CLI 的订阅请求开始，到正式末尾窗口构造完成。另在已加载的 Chromium 开发页面测量相同窗口从交付到最新答复末尾可见且贴底。各阶段独立测量，桌面侧栏点击到绘制的总耗时待安装包复测。

| 消息数 | 工作区 checkpoint 数 | 修改前首次订阅 | 修改后首次订阅 | 修改后已就绪再订阅 | 浏览器从正式窗口到末尾可见 |
| -----: | -------------------: | -------------: | -------------: | -----------------: | -------------------------: |
|  3,367 |                1,193 |       4,320 ms |       3,082 ms |               8 ms |                     520 ms |
|    171 |                   66 |         454 ms |         291 ms |               3 ms |                     541 ms |

两份首帧各 60 行，新旧实现及重复订阅的内容哈希一致。单独用三个新进程只读较大样本的完整 SQLite 消息时，读取耗时中位数从 678 ms 降至 404 ms，该操作的进程峰值 RSS 增量从 200 MiB 降至 117 MiB。更长样本的全冷首次订阅仍超过一秒。桌面连续流和手机补放沿用各自的现有订阅与回收预算。

- Agent 已启动而 CLI 首次恢复该会话时，Host 也记录冷订阅的阶段与总耗时。沿用 CLI ACK 已有的 sessionRuntimeState，分辨进程冷与会话冷。复用进程且复用会话的普通订阅沿现行日志。
- Renderer 在同代的 initial snapshot 实际应用后记录到达、应用和 ACK 到投影应用总耗时。此指标是投影就绪，完整 React 绘制继续由已有 telemetry 计算。补放、旧代首帧和重复分片不重复计入；保留 desktop-continuous 与 web-remote-replayable 交付规则。
- Host 夹具覆盖两种交付模式，验证冷进程、热进程冷会话均记录，热进程热会话沿通常日志。Renderer 夹具验证只记录同代首帧实际应用，旧代、重复 initial 和 recovery 不增加样本。远控全量 259 项通过、1 项跳过。

## 2026-12-21 冷发送和订阅在 Agent 退出时的行为（#7）

Host 以现有 workspace identity 和当前活动 client 为准。账号配置读取、能力协商和浏览器上下文准备期间，Agent 可能已经退出。仅对 createSession 和 sendText 的派发前准备允许一次换代，沿用原始 commandId、workspaceIdentity、remoteSessionId 和可信连接。新一代必须重新协商能力并取得当前账号配置。显式释放、关闭 Host 和撤销工作区启动会取消这项恢复。已交给 command 请求的失败仍由命令查询与既有确认机制处理，绝不自动再发。deleteSession 仍只使用现存进程。

```mermaid
sequenceDiagram
  participant View as 桌面连续流或手机补放
  participant Host as 窗口 Host
  participant CLI as 工作区 Agent
  View->>Host: 同一工作区与命令标识
  Host->>CLI: 准备会话与账号配置
  CLI-->>Host: 进程失效
  alt 未派发且工作区未释放
    Host->>CLI: 至多重新准备一次
    Host->>CLI: 仅向当前代发送一次命令
  else 已派发
    Host-->>View: 保留原错误，查询命令状态
  end
  View->>Host: 订阅失败由视图统一退避
  Host-->>View: 当前代首帧或恢复帧应用完成才复位计数
```

订阅准备失效返回既有 runtime unavailable 错误。连续启动信号不能清零重试次数，三次退避耗尽后保留历史和手动重连入口，旧代迟到帧无效。桌面连续订阅与手机快照补放使用相同上限，保留原投影水位规则。内存压力回收与常规释放共享无项目工作区前景保护，远程工作区不参与本地回收。不改变协议、持久化和运行中命令所有权。

回收探测命中受保护工作区时必须在取消等待前返回。验收时让 SSH 工作区在读取配置过程中收到一次无效回收请求，再模拟 Agent 退出，仍应完成一次换代并仅派发一条命令。新建会话和向已有会话发送都要覆盖准备期间的进程退出。

订阅 ACK 只代表路由已建立，不能复位计数。视图须处于 live 且已完成同步（含水位对齐的续传或同订阅恢复）。验收覆盖每次拿到 ACK 后、首帧前退出，耗尽后停止自动重连；同步完成后新的断线获得完整重试额度。
