# 右侧面板导航与辅助对话性能系统方案

状态：2026-10-31，用户已授权全面实施，代码已落地。根据用户提供的截图、大会话打开辅助对话缓慢的反馈及当前源码制定。本文的交互与边界为本轮实施契约；第 14 节记录实际执行的验证及剩余范围。

## 1. 目标与结论

同时解决三个问题：新建辅助对话长时间没有反馈；右侧导航层级重复、布局跳动；已有内容之间切换不方便。性能治理必须覆盖大历史的真实计算、存储和恢复成本，不能以加载动画代替性能修复。

推荐目标：**单层资源标签、切换与新建分离、创建立即反馈、V4 专用注册快路径、原子批量存储、不可变历史快照复用**。

交付分成两条可独立验证的路径：

- 已打开资源之间切换：只改变现有 UI 选中项，保留组件与资源，不创建会话、不复制历史、不重新加载整份历史。
- 新建辅助对话：立即呈现创建意图；Host 持有实际创建事实。先减少现有路径中的冗余工作，再用共享不可变历史消除每个 child 重复复制父历史的成本。

本轮不改变父会话执行、辅助对话的上下文继承与命令限制、Git 审核事实、终端 PTY 生命周期或浏览器恢复语义。不恢复已隐藏的功能。

## 2. 证据与待验证项

### 2.1 改造前确认的实现问题

| 问题                     | 当前源码证据                                                                                                                | 影响                                                                |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| ACK 前没有创建占位       | `SessionPane.handleOpenSelectionSideConversation` 等待 `createSelectionSideSession`，随后才调用 `onOpenSelectionSideChat`   | 后台有工作时界面看起来没有反应，失败主要停留在日志                  |
| 整体历史读取早于边界筛选 | `core/runtime/methods/session-fork.ts` 先调用 `sessionStore.messages`，再选择 active branch 和稳定边界                      | 即使最后只继承部分消息，入口仍先承担整份历史的读取与解码            |
| 每个 child 复制继承历史  | `session-fork-commit.ts` 重建 message/part 身份并提交 `copiedMessages`；继承内容只对模型可见                                | UI 看似空白，后台却处理大量父历史；重复创建增加存储与内存开销       |
| 原子提交内逐条读写       | `store-fork.ts` 逐条调用 `saveMessage` / `savePart`，还读取旧字段、准备 SQL、分配序号、touch session                        | 调用次数随消息和片段增长；事务内逐条 `await` 还需检查同连接交错风险 |
| 不需要的 legacy snapshot | `createV4ForkHost` 等待 `registerCommittedForkBestEffort`；后者调用的 `registerForkedSession` 在 resume 后构建完整 snapshot | 当前创建入口只返回 child ID，仍支付旧表示的构建成本                 |
| 双层导航且高度变化       | `AnimatedSidePanePanel` 同时渲染 `SidePaneToolNavigation` 与资源 `TabsList`，Git 激活时隐藏后者                             | 图 2、3 中全局导航高度与工具入口位置变化                            |
| 辅助对话入口不直接       | `SidePaneToolNavigation.sidePaneTool` 将辅助对话等归入 `more`，通过列表 `findLast` 选取资源                                 | 不能直接定位指定辅助对话；列表最后一项不等于用户最近访问项          |
| 新建与切回混淆           | 固定 launcher 注册时，无引用请求使用 `forceNew`                                                                             | 用户通过“＋”寻找原对话，实际可能不断创建新 child                    |
| 创建恢复覆盖不足         | `pendingCommandReplayFor` 未覆盖 `createSelectionSideSession`；通用 `dispatchCommand` 的 record 不会为它生成恢复条目        | ACK 丢失后缺少该命令的持久查询线索，不能直接套用已有 fork 恢复能力  |

### 2.2 现场证据的边界

针对用户指定的大会话，已使用 SQLite 只读连接统计体量，并调用当前生产 `messagesSync` 读取函数验证完整读取、解码确实产生可观成本；未写数据库、未新建 child、未发送模型请求。具体会话 ID、正文、项目路径与现场原始数据不写入本仓库。

现有日志有父会话 resume 时间，但没有可关联该次辅助对话点击的完整分段链路。**不能把父会话恢复时间、只读查询时间或 SQLite 聚合时间当成辅助对话的端到端耗时，也不能据此声称某一阶段占比最大。**

尚需测量：稳定边界内实际继承量；clone/remap CPU；存储 SQL 次数和事务耗时；child 注册/resume；legacy snapshot；V4 订阅和首屏；Host 事件循环阻塞及内存峰值。安装版与源码构建的版本也要登记，避免把当前源码的结果等同于安装版结果。

## 3. 产品交互契约

### 3.1 固定一层资源导航

右侧外框只有一条全局资源标签栏。已打开的 Git、辅助对话 1、辅助对话 2、文件、终端、浏览器等直接并列，复用既有图标和标题逻辑，不再经过“Git / 更多”等类别切换。

| 区域         | 规则                                                                                              |
| ------------ | ------------------------------------------------------------------------------------------------- |
| 标签栏       | 始终呈现当前 owner 可见、未拆出的资源。Git 激活也不隐藏。保持用户拖动后的顺序，不在点击时自动重排 |
| 全部标签列表 | 复用 `SidePaneTabOverview`，全局只保留一处。按类型筛选与搜索在列表内完成，不再占一条导航          |
| 新建         | 全局只保留一个“＋”。辅助对话菜单项明确为“新建辅助对话”，终端与浏览器也区分新建和已有标签          |
| 工具动作     | 拆出窗口、隐藏面板和系统窗控保持固定位置，不能挤掉当前标签或随工具切换迁移                        |
| Git 子页     | 提交审核、变更、Git 图谱等仍属于 Git 内容内部导航，不混入全局资源栏                               |
| 无标签       | 保留同一导航壳；空态提供紧凑的创建入口和适用条件，不再依赖大卡片作为日常切换方式                  |
| 溢出         | 单行收缩、标题截断和横向滚动；当前项保持可见。优先沿用既有宽度计算，并为固定操作区预留空间        |

标签栏使用设计规范已有控件尺寸，默认以 `h-9` 为基线，字号增大时允许按内容增长；同字号下切工具不改变全局栏高度。复用主题、焦点、圆角与弹层 token。Windows/Linux 窗控、macOS 标题栏和窗口拖拽区域各走既有平台布局，按钮必须可点击。

### 3.2 切换、关闭与焦点

- 点击标签只激活对应资源；“＋ → 新建辅助对话”才创建新的 child。未有父会话的草稿态不提供可执行的新建入口，给出适用说明。
- 保留现有稳定 `SidePaneTabSurface` 与已挂载内容。当前 scope 内切换/收起不清空草稿、引用、滚动位置、Git 表单、PTY 或浏览器状态；跨 workspace 继续遵守既有 LRU 与 lease，不承诺全应用无限保活。
- 关闭非活动标签不改变当前项；关闭活动标签优先选择其左侧仍可见标签，否则选右侧；无剩余资源则显示空态。后台关闭不切换前台项目或会话。
- 自动恢复、后台 ACK 不抢焦点。显式新建成功且用户仍停留于该创建项时，才聚焦其输入区；用户切走后不得又跳回来。
- 标签使用现有 Tabs 的方向键、Home/End 和明确的选中语义。全部标签列表支持键盘搜索与返回焦点；创建状态用适度的 live region 告知，避免逐阶段播报。
- 不在本轮抢占全局 `Ctrl+Tab` 或浏览器历史快捷键。若后续增加全局标签切换命令，必须登记到统一 `shortcutCommands`、设置页及冲突检测，不能在组件中硬编码。
- 手机 Web 在既有抽屉中采用同样的新建/切换语义，窄屏依靠全部标签列表；不增加桌面独立窗口按钮。主题、字号和中英文行为一致。

## 4. 状态所有者与接口

### 4.1 唯一所有者

| 状态或事实                                           | 所有者                                       | 其他层的职责                                                     |
| ---------------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------- |
| 标签集合、顺序、唯一 activeTabId、展开意图、关闭历史 | `useAppPanels` 及现有 workspace 内存         | Shell 与导航只投影，不新增 activeTool 或另一份 selectedTab       |
| 创建占位的呈现位置、用户是否已关闭/切走              | 同一 `useAppPanels` 写入口                   | 占位是 UI 意图，不能冒充 child 已存在                            |
| commandId、原始意图、待查询线索                      | 扩展现有 `pendingCommandRegistry`            | UI 创建状态由该命令生命周期派生；不再维护另一份 pending 业务账本 |
| 当前 scope 内重复手势合并                            | 收敛后的 `selectionSideChatRuntime` 协调能力 | 只做 single-flight 与路由，复用同一命令登记，不另存成功/失败事实 |
| child、继承边界、命令终态、首条输入 admission        | CLI/runtime 与现有 SessionStore              | Renderer 不自行生成 child ID，不把本地占位当 accepted            |
| 子会话投影及可交互 readiness                         | 既有 V4 SessionDataLayer 与连接 lease        | ACK 确认创建后仍允许显示“正在连接”，不可伪装输入已可用           |
| 独立窗口呈现位置                                     | 既有 tool window controller / Surface        | 不接管 session、标签业务状态或远端连接                           |

创建范围冻结为原项目 `workspaceIdentity?.trim() || workspacePath`、parentSessionId、remoteSessionId 和连接/owner 代次。`workspacePath` 用于执行和展示，不能替代远端身份。命令结束必须按冻结范围提交，不能读取当时前台 active workspace 后写入。

### 4.2 拟定接口约束

以下是实现职责，具体类型在实施前结合受控上下文确定：

1. 继续经主 `SessionPane` 注册的 opener 分发命令；Shell 不自行拼协议。通过已有 `dispatchCommand` 的信封创建回调，在第一次上行前拿到 commandId、登记恢复线索和创建占位。
2. `useAppPanels` 增加原 scope 的 reserve / resolve / fail / dismiss 写入口；已有和 pending 资源共享同一个选中目标，不维护第二套 active 状态。占位必须有独立 discriminant，禁止以空 childSessionId 冒充 `SelectionSideChatPaneTab`。
3. 占位 key 由 commandId 派生；成功在同一槽位、同一 UI key 绑定真实 child，保持顺序与焦点。真实资源 ID 和 childSessionId 仍各自保留，不为省事改变协议身份。
4. `pendingCommandRegistry` 增加辅助对话的**仅查询恢复线索**，携带原 scope；不进入现有“新 commandId 重放输入”分支。恢复结果交给同一个面板 resolve 入口后再清账，不能先清账丢掉 child ID。
5. 完成跨项目切换后的提交，复用既有按原 workspace 修改内存的能力；没有前台 owner 时也不能由旧闭包改写当前项目。过期代次响应先隔离，再经原 scope 对账。
6. 本地占位不进入服务端业务快照；进程内内存可以保留其呈现意图，重启后只能由恢复线索重建“待确认”视图。若引入新的共享 Zustand 字段，放到 `packages/ui/src/store/`，不能形成第二个面板 owner。

### 4.3 创建状态与恢复

| 状态        | 用户看到的内容                | 允许动作                                                       |
| ----------- | ----------------------------- | -------------------------------------------------------------- |
| creating    | 创建中的标签及简短说明        | 切其他标签、收起面板；重复新建定位同一 pending 项，不重复上行  |
| connecting  | child 已确认，投影尚未就绪    | 切走、关闭呈现、按既有连接恢复                                 |
| ready       | 真实子会话及输入区            | 使用既有功能和关闭路径                                         |
| failed      | 已确定拒绝/未提交的错误及原因 | 显式重试；重新校验当前权限和 owner，不自动重发                 |
| unconfirmed | 网络中断，暂不能确认结果      | 查询结果、结束本地等待；不将未知当失败，不自动创建另一个 child |

“再试一次查询”复用原 commandId；确需再次发送同一命令时只能复用冻结信封，并以 Host 幂等契约为前提。新 commandId 表示新的用户创建意图，不能用于掩盖未知结果。通用 query 的 `unknown` 不是“已证明从未创建”，此创建类型不能直接照搬现有静默清账规则。禁止定时轮询或 sleep；恢复由同代次 live、用户查询及既有连接恢复事件触发。

创建尚未完成时再次添加引用，优先等待同一 single-flight；若只剩持久查询线索，则从该次查询的原 scope resolve 观察获取同一个 child ID，再由原引用写入路径加入。不能因仅查询分支提前返回而吞掉引用，也不能为该引用另建一个 child。

关闭 creating 占位只撤销呈现意图，不宣称后台已取消：无首条输入时，迟到成功按原 scope 执行一次既有 closeSession 清理，不重新打开；携带已提交首条输入时保留 Host 执行事实和可定位入口，不静默终止输入。父会话删除/关闭由现有生命周期协调回收，不能把结果转移到其他父会话。关闭 ready 子会话继续使用现有关闭语义，不在本轮加入辅助对话“撤销关闭”。

```mermaid
sequenceDiagram
  participant User as 用户
  participant Panels as useAppPanels / 呈现所有者
  participant Command as SessionPane / 既有命令恢复账本
  participant Host as CLI / SessionStore
  participant Layer as V4 SessionDataLayer
  User->>Panels: 新建辅助对话
  Panels->>Command: 原 scope 的创建意图
  Command->>Command: 冻结信封并登记 commandId
  Command-->>Panels: 立即预留 creating 项
  Command->>Host: createSelectionSideSession
  Host->>Host: 原子提交 child、上下文边界和命令事实
  Host->>Host: 注册 runtime（不构建 legacy snapshot）
  Host-->>Command: accepted / duplicate + child ID
  Command->>Panels: 原 scope 原槽位绑定 child
  Panels->>Layer: 租用既有连接和订阅
  Layer-->>Panels: live / 可交互状态
  opt ACK 丢失或重连
    Command->>Host: 查询原 commandId
    Host-->>Command: 持久命令结果
    Command->>Panels: 同一 resolve 入口对账，不重建 child
  end
  Note over Panels: 用户已切走时不抢选中项；已关闭时不自动重开
```

## 5. 性能治理：先降低现有成本，再消除重复历史复制

### 5.1 分段计时，不用主观等待作结论

贯穿一次创建关联 click、占位首次可见、命令上行、父历史读取、稳定边界筛选、clone/remap、事务提交、record materialize、resume、legacy snapshot、ACK、child 首屏可交互。另记录消息/part 数、读取字节、SQL 次数、事务时间、Host event loop delay、进程内存峰值和创建多 child 后的数据库增长。

客户端与 Host 分别用单调时钟测本进程 duration，通过 commandId 关联；跨主机不相减墙钟推断阶段耗时。日志仅保留数量、阶段和时长等诊断字段，不写正文、附件、模型请求或凭据。每次创建一条完成摘要用 info，可恢复故障用 warn；逐条 SQL、片段和协议细节只用于 debug，默认不落盘。

### 5.2 第一阶段：保持当前语义，去掉冗余与逐条放大

1. **分离 register 与 legacy 表示。** `registerForkedSession` 增加 `includeSnapshot` 选项，V4 调用显式关闭，旧调用默认保留 snapshot。必要的 runtime 注册与 resume 仍等待完成，不无条件丢到后台。
2. **减少重复读取。** 明确单次创建中每份 parent/child 历史的读取次数。在相同持久版本、相同稳定边界下复用已读取数据；resume 能安全接收已知历史才复用，不能绕过既有要求重新加载的恢复条件。不新增无版本的全局全文缓存。
3. **原子批量写。** 为 fork bundle 增加事务内专用批量 writer：复用 prepared statement；批量读取兼容字段；预先计算确定的 message/part sequence；只在适当边界更新 session 时间。整个 child、message、part、entry、命令事实仍同事务提交。
4. **事务隔离。** 不在同一个 `BEGIN IMMEDIATE` 中逐条 await 公开异步 writer；遵循现有 SQLite owner/连接串行边界，实现事务内无让出的批量提交。文件/网络工作留在事务外，经异步 IO 完成；UI 与服务层不直接访问数据库。
5. **控制范围。** 每次复制仍保留现有稳定 transcript、child-local 身份映射、旧字段兼容、模型/权限继承和幂等事实。不能通过删除工具历史、截断消息或自动摘要来“提速”。

此阶段降低常数与重复扫描，但每个辅助对话仍复制继承历史。它是兼容优化阶段，不能据此宣称已解决大历史下的增长问题。

### 5.3 目标结构：共享不可变历史快照

最终让辅助对话成为“创建时的不可变继承上下文 + 自己的新消息”。打开 child 时绑定既有快照清单和稳定边界，不再物理复制父会话所有 message/part。

| 方案                                         | 成本与语义                                                              | 决策                               |
| -------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------- |
| 只显示 spinner                               | 用户知道在等，后台成本不变                                              | 仅为必要反馈，不能作为性能交付     |
| 首次发送才复制全部历史                       | 把延迟移到发消息，重复存储仍存在                                        | 不作为最终方案                     |
| 直接引用 parentSessionId + 最后消息 ID       | 父消息仍可修改/删除，边界 ID 不能冻结内容                               | 排除                               |
| 只继承最新摘要或最近 N 条                    | 改变上下文完整性与既有产品语义                                          | 本轮排除                           |
| 版本化不可变历史片段 + 快照清单 + child 引用 | 父历史变更生成新版本，多个 child 复用旧版本；读取模型上下文仍有必要成本 | 推荐目标，作为独立存储演进阶段实施 |

具体约束：

- SessionStore 在原写入事务内，为达到产品稳定边界的已提交消息/part 维护不可变内容版本与可引用清单。以既有原子提交批次冻结变动内容，不能为每个流式 chunk 再保存一份全文版本；未稳定增量不进入可继承清单。新版本只处理变动片段，不在每次打开时扫描、序列化整份父历史；不得增加一个与主存储异步互相追赶的事实源。
- 稳定边界沿用现有规则：父会话 idle 时取当前 active transcript；running 时最多包含已提交的真实用户输入，排除其后未完成 assistant/tool 增量。分支、回退、压缩与模型可见性使用相同选择器。
- 创建事务保存 child、快照版本/边界、模型/执行状态/工作树绑定及幂等命令事实。快照已就绪时，创建成本主要取决于清单与 child 元数据，而不是继承正文总字节；不能未经测试承诺所有操作严格 O(1)。
- 既有数据库首次使用前需要一次增量建索引/版本化。可以在会话已有恢复流程中预建，也可以首次请求时显式显示准备状态；不能在启动同步迁移中全库阻塞，也不能把未完成快照当 ready。此一次性成本必须单独计量。
- 模型输入读取“继承快照 + child 增量”；V4 UI 默认只投影 child 自身可见消息。现有身份引用必须经确定性的 child-local 映射，不能让 parent message/tool/turn ID 进入 child 的命令目标空间。
- 编辑或删除父会话不改变已经创建 child 的历史。快照片段由持久引用关系保留，独立于父 session 行；父数据删除不得级联删坏仍在使用的快照。多 child 关闭、崩溃恢复和并发创建时引用增减均在事务内，垃圾回收只回收已证实不可达版本。
- 首次给模型发送完整上下文仍需读取和组装相应数据，这部分成本不能消失；目标是避免打开时的重复复制、重复存储和无用 UI hydration。分别测创建、首次发送、后续发送，防止把开销转移后宣布成功。
- 该阶段必须为 SessionStorePort、存储 migration、模型历史装配、V4 只读投影和恢复补完整契约。若发生 wire 变化，同步共享协议类型、运行时校验与兼容测试；不能只修改 Renderer。

迁移先新增向后兼容的版本/清单存储，旧物理复制 child 继续可读；新表示由内部存储版本区分。回退窗口内保留可恢复的旧存储路径，未证明旧安装版能够读取新 child 表示前，不允许共享同一数据库后直接降级运行。确定回退方案后再切新建默认路径，不能依赖启动时批量把所有 child 重新展开成全文。

```mermaid
flowchart TB
  W[父会话已提交写入] --> S[SessionStore 同事务维护不可变片段版本]
  S --> M[稳定分支快照清单]
  M --> A[辅助对话 A：清单引用 + 自己的消息]
  M --> B[辅助对话 B：清单引用 + 自己的消息]
  W --> N[父会话后续改动产生新版本]
  N --> C[后续辅助对话 C 引用新清单]
  A --> Model[模型：继承上下文 + child 增量]
  A --> View[V4 UI：仅 child 可见消息]
  Note[快照生命周期属于 SessionStore，不属于 UI / Main / relay] --- M
```

## 6. 失败、并发与平台边界

| 场景                                        | 处理规则                                                                                                                         |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 同父会话创建未结束时重复点击                | 一个 in-flight 命令与一个占位；完成后下一次显式新建才产生新 child                                                                |
| 父会话 busy/running 或交互阻塞              | 沿用现有辅助对话门禁及稳定边界；不停止父任务，不复制其 queue/goal/阻塞状态                                                       |
| 带引用打开                                  | 保留现有“可复用当前辅助对话”的引用路由与阻塞判断；不把引用每次强制变成新建                                                       |
| 携带 firstInput 创建                        | 沿用原子创建与 child 输入账本；输入只 admission 到 child，不混入父队列。ACK/注册失败后以持久事实区分已创建、输入是否已 admission |
| durable commit 后注册或连接失败             | 展示已创建但待连接/恢复，不创建另一个 child；不能将 accepted 反转成未提交                                                        |
| ACK 丢失 / Renderer 刷新                    | 查询原 owner 的命令事实，原占位收口；无法确认就保留不确定性，不自动重放输入                                                      |
| A 会话发起后切到 B，或相同路径不同 identity | 结果只绑定 A；不展开 B、不抢 B 焦点。连接代次变化先按原 owner 对账                                                               |
| 父会话被删除 / workspace 关闭               | 沿既有生命周期回收或隔离原资源；迟到 ACK 不复活父会话、不写到新 scope                                                            |
| 已拆出资源                                  | 不在主栏复制同一内容；保持来源归属和唯一审核控制器，继续支持定位/放回                                                            |
| 重连与手机远控                              | Desktop continuous 与 Web replayable 使用各自既有恢复语义；只复用已有 Host attachment，不为手机创建新 runtime                    |

Main 与外部 relay 仍只做原生窗口、鉴权、配对、转发和 attachment 调度，不存放创建队列、上下文快照或 session 业务状态。

## 7. 文件落点与依赖优先级

| 优先级         | 当前文件 / 模块                                                                                                                                 | 计划职责                                                                       |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| must-inspect   | `packages/ui/src/app-shell/AnimatedSidePanePanel.tsx`、`SidePaneTabTrigger.tsx`、`SidePaneTabOverview.tsx`、`sidePaneLayout.ts`                 | 单行导航、唯一操作区、溢出、创建占位、窗口拖拽和窄屏几何                       |
| must-inspect   | `packages/ui/src/hooks/useAppPanels.ts`、`lib/workspaceSidePane.ts`、`lib/taskSidePaneMemory.ts`                                                | 原 scope 的唯一状态写入、占位绑定、关闭和迟到响应                              |
| must-inspect   | `packages/ui/src/v4/SessionPane.tsx`、`lib/selectionSideChatRuntime.ts`、`app-shell/WorkspaceShellLayout.tsx`                                   | 固定入口、引用入口、带首条输入入口统一命令编排                                 |
| must-inspect   | `packages/ui/src/v4/pendingCommandRegistry.ts`、`pendingCommandReplay.ts`、`pendingCommandWorkspace.ts`、`usePendingCommandRecovery.ts`         | 同一账本的仅查询恢复、范围和结果交付                                           |
| must-inspect   | `apps/lcode-cli/packages/bootstrap/src/lcode-protocol/v4-bridge-fork-host.ts`、`v4-bridge-fork-registration.ts`、`server-operations.ts`         | 无 legacy snapshot 的注册路径；保留旧调用者与 post-commit 恢复                 |
| must-inspect   | `apps/lcode-cli/packages/core/src/runtime/methods/session-fork*.ts`                                                                             | 稳定继承边界、身份映射、上下文和创建事务契约                                   |
| must-inspect   | `apps/lcode-cli/packages/adapters/src/storage/session-store/store-fork.ts`、`repositories/messages.ts`、`message-parts.ts`、`message-compat.ts` | 同事务批量写、兼容字段、计时和新快照存储                                       |
| should-inspect | `packages/ui/src/app-shell/SelectionSideChatPane.tsx`、`SidePaneTabSurface.tsx`、`hooks/useSidePaneToolWindows.ts`                              | 保活、连接 readiness、拆出与放回                                               |
| conditional    | SessionStorePort、历史装配、投影读取与存储 migrations                                                                                           | 不可变快照阶段先逐一发现真实读写入口，再补契约；不宣称只改上述几个文件即可完成 |
| invariant-only | `packages/shared/src/lcode-protocol/index.ts` 及 V4 command/schema、Desktop/远端 attachment                                                     | 若协议字段变化必须同步；owner/lease、身份与两种投递语义始终保留                |

移除类别导航组件前查询全部引用，不能因一处 JSX 不再使用就直接删导出；若确实移除，同步清理该能力的测试、指令和技能引用，不恢复历史模块。

## 8. 实施顺序与交付门槛

| 阶段            | 工作                                                                     | 完成门槛                                                                                |
| --------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| R0 基线         | 补分段计时、构建版本记录和确定性大历史 fixture，复现无反馈与布局变化     | 有 click→首反馈→可交互链路、SQL/内存/存储数据，区分冷暖缓存；回归用例在旧行为下失败     |
| R1 交互与恢复   | 固定单层标签、唯一“＋”与列表、即时占位、错误提示、原 scope 对账          | 新建立即反馈；切换无重建；ACK 丢失不重复创建；中英文、窄屏和窗控可用                    |
| R2 现有路径优化 | V4 注册不生成 legacy snapshot、版本受控的读取复用、fork 原子批量 writer  | legacy snapshot 调用为零；事务完整、兼容字段和身份不丢；端到端与 SQL 数量有前后对比     |
| R3 历史共享     | 先定不可变版本/清单/引用契约和迁移策略，再实现写入、创建、模型装配与恢复 | 多 child 复用同一历史正文；父历史变化与删除不污染 child；旧数据首次准备单独可见、可恢复 |
| R4 整体验收     | 两种投递语义、多窗口、真实桌面构建、资源回收、性能及内存长跑             | 所有关键场景通过，未验证平台与剩余限制明确记录，不能仅以 R1 动画可见宣告完成            |

R3 涉及存储模型演进，应在 R0 数据和 R2 收益可审查后完成设计复核，核定迁移与维护成本；方案推荐进入此阶段解决重复大历史成本，用户已授权实现该存储演进；只在隔离测试数据库中验证 migration，不操作已安装应用的真实数据库。若最终暂缓，必须在交付报告保留“每个 child 仍复制历史”的限制与量化结果。

实施任何代码前按 `architecture-governance` 运行基线检查，分别读取 `ui`、`lcode-cli` 及实际涉及的 shared/services 模块受控上下文，先补测试再实现。bug 修复使用中文注释说明原因和依据，不以延迟或新增兜底分支替代状态契约。

## 9. 性能验收目标与测量方法

以下为目标而非已测结果。数据集全部合成，不把用户会话导出到 fixture。

| 项目        | 目标 / 必须断言                                                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 暖切换      | 点击到选中资源首次可见 p95 ≤ 100 ms；不创建 child、不执行 fork、不重建保活 DOM。浏览器自主 residency 恢复单列，不混入暖切换    |
| 新建反馈    | 点击到 creating 首次可见 p95 ≤ 100 ms，与父历史大小和网络时延解耦；没有整个空白面板                                            |
| R2 创建     | 各数据集与 R0 相比给出 p50/p95、峰值和 SQL 次数；大历史端到端 p95 至少下降 30% 作为暂定工程门槛，R0 后核定，不伪造现有达标结果 |
| R3 多开     | 已有快照时额外创建 child 不读取/写入整份继承正文，禁止继承正文按 child 数量线性复制。以查询计数、字节和存储增量证明            |
| R3 首次准备 | 旧数据首次快照准备与后续 child 创建分别报告；不能将其隐藏到首条输入并只展示后者数据                                            |
| 不转移开销  | 首次发送、恢复、连续切换和多 child 常驻的时间与峰值内存一并比较；不得创建变快而发送、父任务流式或内存显著退化                  |

合成样本覆盖：空历史、小历史（约百条消息）、大量小片段历史（千条量级消息、数千 parts）、大工具输出历史（十余 MiB）、更大压力样本及包含压缩/回退分支的历史。消息数量与字节大小独立变化。分别测 1、5、10 个 child，不以简单线性外推代替实际测量。

同一机器、相同构建和固定 fixture，记录 Node/系统/存储环境。冷启动与暖缓存分组；每组预热后至少 30 次报告 p50/p95/最大值，单独保留首次准备结果。网络用确定性延迟与断连桩验证反馈解耦，不把远端 RTT 算成存储优化失败，也不能将它从用户端到端时间中删除。

## 10. 代表性验收场景

表中均为**拟新增或扩展的场景**，不代表已具备覆盖。每项需 setup、动作、UI 与 Host/数据库证据共同成立。

| ID      | 设置与动作                                                | 关键断言                                                                             | 验证层                               |
| ------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------ |
| NAV-01  | Git、两个辅助对话、终端、浏览器依次切换                   | 一条全局栏；顺序、位置稳定；无隐藏 Git 资源栏；无新增实例                            | 浏览器/Electron E2E、几何与 DOM 身份 |
| NAV-02  | 缩到最小面板宽度、390px Web，使用英文长标题与大字号       | 当前项、唯一“＋”、列表与关闭可访问；不遮挡系统窗控或输入                             | 响应式 E2E、键盘与截图               |
| NAV-03  | 键盘切换、关闭活动/非活动项、全部标签搜索                 | 选中与焦点正确；关闭顺序确定；不误触发拖拽                                           | E2E、状态机单测                      |
| CRT-01  | 延迟 Host 响应，在大历史中点击新建                        | 100 ms 目标内可见占位；ACK 前不挂载真实 child 输入；最终原槽位替换                   | UI E2E、受控屏障与命令轨迹           |
| CRT-02  | 同父重复点击；完成后再点一次                              | pending 一条上行/一个 child；完成后显式新建产生第二个                                | UI + command/持久事实                |
| CRT-03  | 创建时切去其他工具/项目/会话                              | 原 scope 收口，不抢新 scope 的标签与焦点                                             | E2E、原 scope 状态断言               |
| CRT-04  | creating 时关闭；分别无 firstInput 与有 firstInput        | 无自动重开；无输入时清理一次；已 admission 输入不被静默停止                          | UI + runtime/资源计数                |
| REC-01  | 持久提交成功但丢 ACK，刷新/重连                           | 仅查询原 commandId，绑定同一 child；不重放 firstInput                                | 协议/SQLite 集成 + E2E               |
| REC-02  | 拒绝、提交前失败、注册失败、query 不可用/unknown          | 区分确定失败与不确定；不误建 child、不反转 accepted；无无限 loading 无说明           | 状态机与故障注入                     |
| CTX-01  | 父 idle、running、Permission/AskUser，含压缩和回退        | 稳定继承与当前规则等价；不复制父 goal/queue/阻塞状态；父流式继续                     | core/存储集成                        |
| CTX-02  | 引用现有辅助对话、新建引用与带首条输入创建                | 引用路由不丢；输入仅向正确 child admission 一次                                      | UI + Host 集成                       |
| DB-01   | fork bundle 各写入阶段注入失败，重复同 commandId          | 全部回滚或完整提交；duplicate 返回同 child；sequence、兼容字段、child-local 引用保持 | 临时数据库集成                       |
| SNAP-01 | 同一稳定父历史创建 1/5/10 个 child                        | 同一不可变正文只存一份；创建无全文复制；模型上下文等价，UI 无父历史泄露              | 查询/字节/内容等价断言               |
| SNAP-02 | 创建后父编辑、回退、压缩、删除，关闭部分 child，崩溃重启  | 旧 child 内容不变；引用未悬空；可达快照不被 GC；最后释放后才可回收                   | 存储/恢复集成                        |
| SNAP-03 | 旧数据库首次准备时中断，完成后再次打开                    | 恢复不产半成品 ready；一次性准备和稳态分别计时                                       | migration/恢复与性能                 |
| LIFE-01 | 多次切换/收起、拆出放回、关闭最后一项                     | 草稿/滚动/PTY/审核唯一实例保留；关闭无空 host 和孤儿资源                             | 既有窗口/恢复 E2E 扩展               |
| MODE-01 | Desktop continuous 与 Web replayable，断连后换 attachment | 原 owner/lease/stale 防护生效，无第二套 Host/Agent；身份不只按路径匹配               | 两种模式协议 + UI                    |

不枚举所有主题×平台×错误的笛卡尔积。状态机和协议覆盖全部终态；布局选择桌面、最窄面板、手机和大字号代表样本；主题覆盖当前注册表全部主题，平台原生拖拽/窗控需各平台实机验收。相同路径不同 identity 与旧 attachment 结果必须单独测试，不能剪枝。

## 11. 当前验证入口

- `pnpm test:side-pane-windows` 串联资源导航、归属、独立窗口和恢复测试。类别入口断言已改为资源标签，资源生命周期断言保留。
- 已有 `packages/ui/src/app-shell/SidePaneToolNavigation.test.tsx`、`workspaceSidePaneOwnership.test.ts`、`workspaceSidePaneRecovery.test.tsx`、`packages/web/test/side-pane-recovery.test.mjs` 可分别扩展。已有 `taskForkRecovery.test.ts` 只作为命令查询恢复参考，不等于辅助对话创建已被覆盖。
- 新增 `pnpm test:side-chat`，执行快照存储、fork 原子性、V4 注册、创建恢复及浏览器交互测试；`pnpm benchmark:side-chat` 执行合成大历史性能与 1/5/10 child 驻留比较。CLI 各包 typecheck/lint 仍使用其现有入口。
- 快照捕获回滚、重启、10 child 隔离、父删除、GC、虚拟覆盖与遮罩已接入 `selection-context.test.ts`。进程强杀中断和真实模型首条输入的端到端性能未在本轮本机验证。
- 代码阶段执行根 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`、变更文件格式检查；CLI 改动另执行 `pnpm --dir apps/lcode-cli typecheck` 和 `pnpm --dir apps/lcode-cli lint`，根检查不能代替 CLI 检查。测试命令先从对应 package.json 和实际文件确认。
- feature graph 已补 `capability.selection-side-chat` 的真实源码入口及一跳关系，YAML、节点 ID、边端点与新增路径校验通过。图中原注释引用的 `docs/skills/feature-boundary-graph.md` 在当前检出中不存在，未恢复已移除文档。

## 12. 与现有 spec 的关系及本轮记录

本文提出将 [右侧工作区](right-side-workbench-and-git-review.md) 中的类别导航改成单层资源导航，替换其导航展示规则；Git 子页、审核控制器和业务门禁继续沿原 spec。保留 [工具独立窗口](side-pane-tool-windows.md) 的资源归属、DOM host、窗口迁移和关闭契约，以及 [冷会话恢复](workspace-side-pane-recovery.md) 的常驻外框、readiness 和错误重试规则。

本轮以本文的单层资源导航取代旧类别导航规则；独立窗口和冷恢复的不变量继续适用。新存储使用增量 migration，已有物理复制 child 保持可读。

本轮已实现单层资源栏、即时创建项、仅查询命令恢复、按原 scope 绑定、批量 fork writer、V4 无 legacy snapshot 注册与不可变历史复用。必要的 runtime 注册、owner/lease、跨 Host 路由及两种投递语义继续使用原链路。具体测试结果只引用第 14 节本轮实际执行记录。

## 13. 已确定的存储实现契约

继承内容的删除遮罩也属于 child 的逻辑历史版本：首次新增遮罩必须在同一 SQL 事务内推进该 child 的 revision，重复删除不重复推进。再次从该 child 捕获上下文时必须观察删除结果，不能复用旧清单。版本与正文持久化后重启仍保持相同的 child-local 身份。

不可变内容按原 message/part 行的内容摘要保存，快照清单引用这些正文版本，child 只保存一个快照 attachment。源行变化通过同连接事务内的轻量失效标记使下一次捕获只保存变化正文；不为流式 chunk 复制全文快照。同一 parent revision 与稳定边界直接复用清单。旧数据按需首次捕获，不进行启动全库扫描。模型读取时在 child namespace 中重映射历史身份，UI 的 bounded transcript 仍只读取 child 自身物理消息。继承历史允许 child-local 覆盖与删除遮罩，不修改共享正文。父删除和 child 删除通过持久引用关系及事务内垃圾回收保留仍可达版本。新表示需要当前 CLI 读取；回退仅能回到未启用此 migration 的隔离数据副本，禁止旧版直接打开已创建新表示 child 的数据库。

读取/写入边界如下：

| 接口 / 调用方                                               | 新表示的读取或写入语义                                                        |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `messages` → resume、模型上下文、压缩、fork、会话上下文读取 | 返回继承历史与 child 自身消息的逻辑合并结果；继承消息仍为 model-only          |
| `messageWithParts`                                          | 能按稳定 child-local ID 读取虚拟消息及其本地覆盖                              |
| `saveMessage`、`savePart`、`saveParts`                      | 本地写入覆盖；修改虚拟 part 时同事务 materialize 对应 message，正文原版本不变 |
| `removeMessage`、`removePart`                               | 同 savepoint 写遮罩并删除物理覆盖；新增遮罩使 revision 失效                   |
| bounded transcript、历史发现与可见输入/记忆证据查询         | 继续读取物理 child 内容；不把继承父消息变成 child 的可见历史或新输入证据      |
| session 永久删除                                            | FK 引用与 GC 保留其它 child 可达版本；普通 runtime close 不等同于删除持久历史 |

源正文解码缓存归 SQLite store 所有，最多 4 个快照、64 MiB 编码正文，store 关闭时清空。child 只分配身份 wrapper，共享源正文冻结；此上限是缓存体量约束，不是整个 Agent 进程的堆上限。

## 14. 本轮实际验证（2026-10-31）

环境：Windows x64、Node 24.21.0、pnpm 10.34.6。所有新增存储和性能测试使用合成数据；真实会话数据库只做过只读调查。未替换当前安装版。

- 根与 CLI 的 `pnpm typecheck`、`pnpm lint` 通过。CLI 仍有原文件 `core/src/tool/registry.ts` 与 `bootstrap/integration-tests/background-compact-durable.integration.test.ts` 的既有 lint 警告；Turbo 提示已有 workspace/lockfile 解析问题，未记为无警告。
- `pnpm test:side-pane-windows`：40/40 通过，含真实 Windows Electron 原生窗口、PTY、浏览器恢复、归属和 continuous/replayable 的既有恢复夹具。新增测试断言单层导航、唯一新建入口、状态反馈、草稿 DOM 保留、unknown 查询与关闭后的迟到 ACK 清理。
- `pnpm test:side-chat`：36/36 通过，覆盖存储、命令恢复与浏览器交互。键盘 Home/End、所有注册主题、20px 字号及 1280px 中文/390px 英文已验证。最终一轮暖切换 p95 为 22.2/34.1 ms；创建反馈 p95 为 38.8/43.5 ms（各 30 次，浏览器提交状态到下一帧；不代表子会话已完成全部初始化）。
- changed 架构检查：baseline 0、新增 0、总计 0。模块为 UI、Web/Desktop 测试、CLI contracts/core/adapters/bootstrap；未增加 managed module 或第二个业务状态 owner。feature graph 127 个节点及新增 6 个源码 seed 校验通过。
- 基线 freshness、根格式检查、CLI 29 个变更源文件格式检查及 `git diff --check` 通过。本轮工作区共 62 个变更/新增文件，约 +3,500/-700 行，净增约 2,800 行，含 spec 与测试。
- `pnpm --filter @lcode/desktop build:no-runtime-assets`、`pnpm --filter @lcode/cli build:desktop-agent` 通过。前者构建 Desktop shell/renderer，后者构建 Agent JS；没有运行安装器或将新 Agent 覆盖进当前安装应用。

`pnpm benchmark:side-chat` 使用 1500 条消息、6000 个 parts、13,447,560 字节合成正文。比较同一 core 创建流程的物理复制后备路径与共享快照路径，包含 child 完整逻辑历史读取，不包含 runtime/plugin 初始化和网络：

| 指标                        |     物理复制 |                共享快照 |
| --------------------------- | -----------: | ----------------------: |
| 30 次 p50                   |    246.50 ms |                25.51 ms |
| 30 次 p95                   |    301.17 ms |                51.09 ms |
| 最大值                      |    316.42 ms |                74.18 ms |
| 每个 child 的物理 part JSON | 13,448,048 B | 488 B（child 自身边界） |

p95 降低 83.0%。首次历史冻结单独为 154.06 ms，随后相同 revision/边界捕获的 `loadedDataBytes=0`。父原始记录与首次冻结正文仍需保存；488 B 不能解释为整个数据库只占 488 B。

1/5/10 child 分别启动独立进程，保留各自完整逻辑 transcript 后显式 GC；包含共享缓存，报告驻留量而非分配峰值：

| child 数量 |       物理复制 heapUsed / RSS |     共享快照 heapUsed / RSS | child 物理 part JSON：复制 / 共享 |
| ---------- | ----------------------------: | --------------------------: | --------------------------------: |
| 1          |   171,580,400 / 510,750,720 B | 172,338,344 / 495,230,976 B |                13,448,048 / 488 B |
| 5          |   236,621,888 / 754,614,272 B | 182,325,784 / 529,276,928 B |              67,240,240 / 2,440 B |
| 10         | 317,614,200 / 1,033,719,808 B | 194,894,696 / 551,997,440 B |             134,480,480 / 4,880 B |

剩余验证范围：安装版真实会话点击到可输入、真实模型首条发送/插件初始化、Host event-loop 峰值与长时间运行、强杀进程中断、macOS/Linux 原生窗控、真实手机软键盘及远端网络。上述合成耗时和桌面夹具不能替代这些现场数据；第 9、10 节未逐项实测的组合不宣称已全部达标。

## 15. 回退历史的缺失 parent 引用（2026-11-01）

现场只读确认：父会话的回退保留列表存在一条 assistant，其原 parent 用户消息仍在物理历史中，却不在活动分支内。共享快照按活动分支冻结，因此恢复 child 时严格 clone 拒绝映射该 parent。此前新增存储样本主要为 user 消息，没有覆盖这种历史形态；已提交 child 的注册和后续冷恢复都会受影响。

本轮修复只调整 selection context 的逻辑读取。SQLite store 仍是唯一所有者：解码不可变快照后，在第一次引用缺失 parent 的 assistant 之前加入一个同源 ID 的合成 user 结构锚点，然后统一重映射到稳定 child-local ID。相同缺失 parent 只产生一个锚点，现有 parent 不替换；锚点无 parts、无原始正文、无原始 sourceCommandId/turn admission，标记为 model-only 且 UI/provider/transcript 均隐藏。provider 水合跳过其空内容，模型消息序列保持原样。普通 fork 的严格引用校验不放宽，也不把 assistant 重新挂到另一条用户输入上。

旧快照和新快照走同一投影规则，不修改已冻结正文、attachment 或父分支，不查询并复活已排除输入；无需新增数据库 migration。旧 child 的确定身份与幂等命令事实保留，更新读取代码后可重试原 child 的恢复。

```mermaid
flowchart LR
  Snapshot[SessionStore 不可变清单与正文] --> Decode[解码源历史]
  Decode --> Reference[零正文隐藏 parent 锚点补全]
  Reference --> Remap[严格 child-local 身份映射]
  Remap --> Logical[同一 store 的逻辑 transcript]
  Logical --> Hydrate[既有模型水合 跳过零正文锚点]
```

验收：合成回退历史保留两条引用同一缺失 parent 的 assistant，创建多个 child；断言无原始输入正文泄露、只有一个结构锚点、所有 parent 为 child-local、冷恢复 ID 稳定、普通完整 parent 不受影响、旧清单无新字段也能恢复。另验证结构锚点不增加 provider 消息，且原严格 clone 仍拒绝未补全的普通 fork。

本轮实际验证：新增回归先在旧读取代码下复现同一异常，修复后 `pnpm test:side-chat` 40/40 通过。以只读 SQLite 连接读取两个已受影响 child，均恢复为完整逻辑 transcript，缺失 parent 引用为 0；对其中一个真实历史进行模型水合，补锚点前后 269 条 runtime entries 深比较完全一致，未输出正文或改写真实数据库。根与 CLI 的 typecheck、lint 通过；CLI 保留既有两处警告。架构检查 baseline 0、新增 0、总计 0。变更属于 CLI adapters/core 测试、测试 runner 与本 spec；不变更 UI、wire 协议、owner/lease 或存储表结构。源码读取修复需要更新正在运行的 Agent 后生效。

## 16. 继承通知不得成为辅助对话的界面事实（2026-11-01）

截图及只读源验证：父会话两条 `background_task` 消息已经被标为 model-only，但保留了通知 source、正文和 fork provenance。V4 冷恢复允许 model-only 的后台任务消息生成通知轮，因此仅隐藏正文还不足以阻止辅助对话显示父任务标题。修复必须区分模型上下文与 child 自己的执行/界面事实，不能依据标题文本屏蔽，也不能全局关闭后台任务通知。

持久消息及可见性所有者不变。V4 hydration host 在现有读取结果上生成一次派生的 projection messages：仅当当前持久 session 的 taskType 是 `selection_side_chat` 时，排除 `metadata.forkOrigin.sessionId` 为有效外部 session ID 的继承消息。自己的首条输入、回复、后台任务/工作流通知和创建边界保留；普通 fork 和主会话保留原投影规则。匹配依赖明确的类型与 provenance，不要求父 runtime 在线，也不回读父正文。

界面合成、文件变更重建及子任务目录的历史发现使用该派生列表；模型读取、模型配置和上下文用量仍使用完整逻辑历史。旧物理复制 child 与新共享快照 child 都复用同一规则，无需 migration、改写真实库或给 UI 新增第二份状态。Desktop continuous、Web replayable 的重连/冷读取使用同一个 host 投影入口。

```mermaid
flowchart LR
  Store[SessionStore 完整逻辑历史] --> Model[既有模型读取 配置和用量]
  Store --> Owner[V4 hydration host 当前 session 类型与 fork provenance]
  Owner --> Own[派生的 child 自身投影消息]
  Own --> Projection[既有 V4 事件与 rows 投影]
  Projection --> UI[辅助对话界面]
```

验收：继承的后台任务通知、工作流启动、模型变更与 assistant 历史不能生成 child rows；未发送自己的输入前为空。自己的输入/回复和通知继续可见。分别覆盖两种投递模式、resume 传入全量历史的复用路径、父 runtime 不在线、普通 fork 不受影响，并以实际受影响历史只读比较投影结果。测试数据使用合成标题，不保存真实通知正文。

本轮验证：新增回归先在旧代码下出现继承通知和工作流 rows，修复后新增 6 项及既有只读历史/通知消费共 23/23 通过，完整 `pnpm test:side-chat` 46/46 通过，包含已有桌面/窄屏浏览器交互。三条实际受影响 child 只读投影均不再包含父通知标题；两条无自身输入的历史由 8 行变为 0 行，已有自身输入/回复的历史由 12 行变为 5 行，完整模型历史仍保留。根与 CLI 的 typecheck/lint 通过，CLI 保留既有两处警告；架构 baseline 0、新增 0、总计 0。本轮修改 5 个文件，净增约 240 行，归 bootstrap 投影与测试、测试 runner 和本 spec；新投影列表只在本次只读物化中派生，不成为持久业务状态。运行版本仍需更新 Agent 后重建投影。
