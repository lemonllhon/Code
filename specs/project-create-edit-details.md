# 新建与编辑项目的目录配置

## 产品规则

- 项目菜单、弹框标题和提交按钮统一称为「新建项目」（英文 New project）；编辑入口保持「编辑项目」。
- 新建与编辑均提供“设为主文件夹”，受控草稿立即更新唯一“主要”标记并把新主要目录排到首行。新建项目的主要目录固定首行。编辑项目时任何目录均可改变显示位置，主要标记随目录移动。单行不显示排序操作，首尾用单向小箭头直接移动，中间用一个双向箭头打开紧凑菜单；拖拽和键盘共用同一排序入口。
- 编辑排序只更新草稿的 `memberOrder`。SettingService 以原项目命令保存显式顺序，旧记录缺少显式顺序时仍默认主要目录排首位。已经保存的显式顺序可在重开时完整恢复，`primaryMemberId`、历史身份、默认参与、用途及运行时主要目录语义保持原值。
- 编辑时移除后来设为主要的目录，立即将保留的历史身份目录恢复为主要并置顶，不留下已删除的 primaryMemberId；新建时移除主要目录由下一成员接替。
- 编辑的 `primaryFolderPath` 保留为既有项目/会话的身份锚点，默认执行成员以 `primaryMemberId` 独立保存。旧项目缺省该字段时使用原主目录；新增字段不能迁移运行中的 cwd 或历史 scope。历史身份锚点目录和当前主要目录的移除均受明确保护，不用普通成员移除隐式迁移身份。
- 目录区标题中，数量与操作按钮之间显示简短单行提示；超宽文字滚动，悬停/聚焦暂停并展示完整说明，减少动态效果时静态呈现。移除列表下方重复的拖入、文件保留与生效范围长说明，新建/编辑一致。
- 未编辑用途时，空值明确显示“点击填写用途和说明”，已有内容提供编辑图标及悬停提示。原按钮辅助名称与原位编辑规则保留。
- 目录列表滚轮、触控板和触摸滚动不依赖用途输入获得焦点；覆盖直接打开、项目菜单打开及编辑菜单打开，不能用默认聚焦输入或定时器掩盖滚动锁问题。
- 新建和编辑表单不提供「项目说明」，仅保留项目名称、源文件夹及各目录用途；每个源目录只设置「用途和说明」和「默认参与」。目录名称直接取文件夹名称，不提供显示名输入。新建不提交项目说明；编辑保留已保存的旧项目说明，不因移除输入项而清空历史配置。
- 所有目录配置在同一页面完成，不再提供目录详情页或「返回 / 完成」。每个目录行直接展示「用途和说明」及已填内容；点击文字区域切换为原位多行输入并聚焦，空输入显示「例如：前端页面与交互，或后端接口与数据存储。」占位，示例不作为值保存。「默认参与」勾选开关与「主要」标记或「设为主文件夹」操作同排，含义仍为新会话的默认范围。
- 新建和编辑共用目录行布局：拖拽手柄、来源图标、目录名称与路径同排，路径紧随名称并在剩余宽度内省略，完整名称和路径可悬停查看；「主要」、默认参与及其它目录操作组成同行操作组。窄屏或大字号空间不足时整组换行，仍保持名称与路径同排、主要与默认参与同排，不产生横向溢出。
- 来源只复用名称前的图标表达，本地为文件夹、远程为云，不再单独展示「本地 / 远程」或设备名称文字。图标的辅助名称和悬停说明保留本地/远程、远程设备名称及现有未连接提示；同路径不同设备继续由成员来源和 ID 隔离，用途编辑、排序及保存行为保持原接口。
- 用途输入的每次变化立即更新父级项目草稿，失焦收起输入并展示最新草稿，切换其它目录同理。Escape 仅收起当前输入并还焦文字区域，保留草稿，不触发关闭弹框。点击项目保存/新建时，无须先点击别处即可提交最新输入；失焦、Escape 和参与切换均不自行持久化。
- 指针点击其它控件时，pointerdown 引起的失焦不能提前收起并移动点击目标；等 click 已确定目标后再收起，键盘失焦则立即收起。原位行仅持有这段 UI 手势状态；不使用延时，保证手机大字号下点击「默认参与」不会被列表回滚吞掉。
- 新建和编辑均使用同一尺寸的弹框外壳，原位输入只改变列表内的目录行，弹框位置、宽高、标题和提交栏保持稳定，小屏使用全屏弹框。
- 弹框外壳沿用当前受控尺寸。名称在源文件夹之前，目录列表使用 12rem 固定高度独立滚动，目录名称与路径同一行，用途输入至少两行，避免输入框被过短列表截断；添加/移除目录不推移名称。短屏允许正文滚动，标题和提交始终可达。
- 新建、编辑的本地目录选择支持系统多选，也支持把多个本地目录拖到弹框中；沿既有路径规范化、去重和 20 个上限，已配置成员的用途、主目录和显示顺序不得因追加重建。取消选择不改草稿。
- 编辑批量目录由目标服务一次校验后原子追加草稿，连接换代/弹框卸载使迟到结果失效；非目录项和超限项明确提示。远程项目继续经目标连接浏览目录，不接受本机文件夹拖入远端项目。
- 弹框内容和遮罩拦截文件拖拽事件；内容在可添加目录时接收，关闭确认阶段拒绝添加，遮罩上松手不追加。事件不得冒泡到被遮罩会话、全局输入框高亮或附件接收器。
- 新建时保留目录选择、拖入、去重、20 个目录上限和自动项目名；移除目录同步移除其元数据。至少一个目录默认参与，否则禁用提交。
- 用途只保留一个「用途和说明」文本框，直接填写前端、后端、自定义职责与细节，不提供用途下拉或自定义输入。说明可空、最多 1200 字；实际编辑文字时统一写入 member.description，role 与 label 清空，不写自定义占位。仅打开/收起输入不改写旧数据；单独切换默认参与也保留原用途元数据。
- 旧 role/description/label 仍可读取。旧用途名称（内置值按当前语言显示）与说明合并回填，完全相同或已经包含前缀时不重复。旧 role 最多 80 字、description 最多 1000 字，合并后的最长 1081 字必须完整保留，不能截断。实际编辑并保存后转为一个 description；列表、冲突预览和会话范围统一显示同一内容及默认目录名。
- 编辑既有项目的主目录仍不能移除；新建草稿可移除主目录，下一目录接替。保存失败保留完整草稿；既有项目冲突处理、离线编辑及真实执行范围不变。
- 编辑项目使用「源文件夹 / 从已有项目选择」两个标签，默认显示源文件夹。后者在同一正文区域列出当前来源的其它项目目录，已添加项禁用，空列表明确提示；不再把选择器堆在源列表下面。选择目录沿原校验/追加入口执行，成功后自动切回源文件夹，保留名称及已有成员草稿；失败停留原标签并显示错误。标签切换不持久化、不改目录顺序，两个页面使用同一高度的列表。
- 新建表单的「已有项目选择」使用源文件夹工具栏首个位置，在「远程目录」之前。目录选择页与远程目录页共用项目 Dialog 外壳。页面之间切换保留父级草稿，选中项只存在于选择页，确认才调用父级目录追加入口。按钮随其它工具栏操作响应窄屏，页脚保留「返回」和「添加目录」。
- 新建和编辑中的项目表单、目录选择页及 Git 向导共用持续挂载的弹框内容节点、Portal 和遮罩。打开子页及「返回」「返回项目」只切换内容和尺寸，入场和退场动画仅用于整个弹框的打开和关闭。表单持有当前页与草稿，Git 向导负责判定执行期间是否允许返回。
- 取消、右上角关闭、遮罩关闭和主表单 Escape 均直接放弃未保存草稿并关闭，不再二次确认；正在用途输入内按 Escape 仍只收起输入。底栏始终只有取消/保存，取消不发送设置请求，保存才提交。已发送保存命令的关闭和迟到回执仍沿原规则，关闭不会撤回已接受的命令。

## 所有者与接口

- `projectContextForDefinition` 在准入快照的 `execution` 中固定主要目录；历史身份继续由 `origin` 表达。普通输入在原串行 turn 准备阶段应用冻结的执行 cwd，工作树和工作集继续使用既有绑定。UI 标记不能作为另一份执行事实；编辑后不改已接受的快照。

- 新建弹框持有唯一项目草稿（名称、members）；sourceFolderPaths 从 members 的历史 origin 环境投影派生，不维护第二套可变目录列表；其它设备成员通过 source 与成员 ID 保持隔离。项目级 description 继续由原协议与设置层兼容读取，表单不新增迁移或清除路径。
- 编辑继续由 useProjectEditor 持有唯一项目草稿。ProjectMemberRow 只持有是否正在输入的 UI 状态和还焦引用；受控输入从父草稿派生、通过 ProjectSourceFolders.onChange(member) 回写，不保留第二份内容缓冲或提交路径。目录行复用 ui 模块已有 ProjectSourceIcon 投影来源及设备辅助说明，不新增来源状态或设备缓存；布局调整不改变草稿回写、失焦和保存的事件顺序。
- LocalProjectCreateRequest 增加可选 description、members。根级 handleCreateLocalProject 将这些字段与归一化目录一起交给已有 projectDefinitionSchema 校验，再通过原 mutateProject 保存，成功后才打开项目。
- SettingService 仍为持久化唯一 owner，不新增服务、协议命令或存储格式；旧调用方不传元数据时兼容原行为。
- shared 定义统一 PROJECT_MEMBER_PURPOSE_MAX_LENGTH=1200，项目设置和会话范围的严格 schema 同时使用该上限；原 role 类型和 label 字段只保留旧数据兼容。
- IPlatformService 增加可选 selectDirectories()；桌面 renderer → preload → 类型化 PlatformChannels.SelectDirectories → Electron showOpenDialog(openDirectory + multiSelections)，取消返回 []。保留原单目录接口兼容其它入口；旧平台从单选结果转换为一个路径数组。
- useProjectFolderDrop 仅持有拖拽视觉状态/请求代次，校验后调用父草稿的追加入口；ProjectDialogContent 在内容与遮罩的事件边界阻止传播，不修改底层会话状态。
- SidebarProjectEditor 仅持有当前标签这一 UI 状态；切换到已有项目标签时暂停目录拖入，但仍拦截文件事件，避免追加到不可见源列表。useProjectEditor.addFolders/addFolder 返回本地追加是否成功，仍由同一个草稿 owner 校验和更新；成功后由调用方切回源文件夹，不创建新协议或写入路径。ProjectEditorFooter 仅投影取消/保存，无确认状态。

```mermaid
sequenceDiagram
  participant N as Main 原生目录选择
  participant U as 项目弹框
  participant H as 拖入/追加请求代次
  participant F as 目标 FileService
  participant D as 项目草稿唯一 owner
  participant S as SettingService
  N-->>U: 多选路径（或取消返回空数组）
  U->>H: 路径数组或拖入文件
  Note over U,H: 内容和遮罩截断事件，不传给底层会话
  H->>F: 校验目录（编辑时整批追加前校验）
  F-->>H: 目录结果或具体错误
  alt 来源与请求代次仍有效
    H->>D: 去重、上限校验后一次追加，保留已有成员
  else 关闭或来源换代
    H-->>H: 丢弃迟到结果
  end
  U->>S: 用户提交原项目命令
```

```mermaid
sequenceDiagram
  participant U as 用户
  participant D as 新建/编辑项目草稿
  participant F as 目录行输入状态
  participant S as SettingService
  U->>F: 点击「用途和说明」
  D-->>F: 受控值（含旧数据合并投影）
  U->>F: 输入 / 切换默认参与
  F->>D: 同步更新唯一草稿
  U->>F: 点击其它位置 / Escape
  F-->>F: 只收起输入，Escape 还焦
  U->>D: 新建项目/保存
  D->>S: 原逐项目 mutateProject
  S-->>D: applied 或失败（失败保留完整草稿）
```

```mermaid
sequenceDiagram
  participant U as 用户
  participant T as 编辑器当前标签
  participant D as useProjectEditor 草稿 owner
  participant F as 目标 FileService
  U->>T: 从已有项目选择目录
  T->>D: addFolder(path)
  D->>F: stat 校验
  F-->>D: 目录有效 / 错误
  alt 有效且来源代次仍有效
    D->>D: 一次追加成员
    D-->>T: true
    T->>T: 切回源文件夹
  else 校验失败或来源过期
    D-->>T: false，保留草稿和错误
  end
  U->>T: 取消 / 关闭
  T-->>D: 卸载并丢弃草稿，不发保存请求
```

## 验收与验证

1. 新建项目添加前后端两个目录，在列表原位填写不同用途和说明，点击新建；保存请求和重载后的编辑页保留各成员字段。新建和编辑均无项目说明输入；编辑含历史项目说明的项目并保存其它字段后，历史说明保持原值。
2. 点击其它位置、切换目录与 Escape 收起用途输入，保持草稿且不发保存请求；只有一个项目弹框，没有详情页和完成按钮。直接从输入点击最终提交保存最新文字，Escape 还焦后可再次编辑。
3. 新建失败后重试保留元数据；移除后重新添加目录不复用已移除说明；全部不参与时不能提交。
4. 编辑已有项目展开与收起原位输入，弹框 bounding box 不变，主目录删除规则、冲突及远端路由回归通过。
5. 中英文、390px 手机及短屏、20px UI 字号验证无横向溢出，输入、默认参与和最终提交按钮可达；明暗主题截图复核。
6. 执行新增浏览器场景、现有项目编辑回归、pnpm typecheck、pnpm lint 和 pnpm architecture:check --changed，记录真实结果。
7. 每次聚焦仅出现一个用途文本框，空值显示示例占位；没有自定义、目录显示名或用途下拉。清空后保存为空；实际文字经历保存、重载和再编辑后仍保持一致。
8. 桌面、390px 手机、短屏和 20px 字号下，取消、X、主表单 Escape 均一次关闭脏草稿，没有继续编辑/放弃确认；重新打开仍为原保存内容且设置写入数为零。
9. 旧自定义用途 80 字与说明 1000 字完整合并回填；只展开/收起不改旧事实，实际编辑后保存为 description。旧目录别名不再显示，默认名、来源路径、身份和目录顺序保持明确。
10. 新建与编辑多选/拖入多个目录后去重且保留配置，名称坐标不变，列表内部滚动；文件、取消、超限、离线和过期异步结果不产生错误追加。
11. 向弹框内容和遮罩派发带多个目录的真实 DataTransfer；底层真实输入框拖拽反馈 hook、React 会话祖先与 document 附件监听器均不被触发。关闭弹框后底层反馈恢复，证明隔离有明确生命周期。
12. 已有项目标签选择目录后自动切回源文件夹并可立即原位编辑；名称、已填用途、主目录和顺序保留。已添加目录禁用；校验失败不切页、不追加，来源不同的项目不列出。标签在手机与大字号下可见且不造成横向溢出。
13. 新建及编辑中，目录名称与路径的垂直中心对齐，「主要」与默认参与 checkbox 的垂直中心对齐；390px、短屏、20px 字号和中英文下路径仍可见且不撑破目录行。用途输入展开/收起及参与切换继续成功，弹框外壳稳定。
14. 本地行仅显示文件夹来源图标，远程行仅显示云来源图标，不再有独立来源/设备文字；图标辅助名称及 title 仍可区分 Device A/B 的同路径目录。混合目录创建、保存重载与编辑主要目录后，来源图标及原成员身份保持正确。

永久浏览器回归及其 fixture 沿仓库 .gitignore 精确白名单纳入版本管理，避免本地通过但提交后缺失。以下为迭代历史，当前交互以上述产品规则为准；目录详情页和取消确认在本轮精简中移除。

## 2026-10-16 实施验证

- 初版新建和编辑复用弹框与目录行，并使用详情缓冲在完成时回写（本轮已改为原位受控输入）。新建的 members 为唯一可变目录草稿，项目持久化沿原 SettingService 命令。role 扩展为有长度限制的文本，内置用途 key 与旧 custom 读取兼容。
- 浏览器新增 3 项与既有项目/分区编辑 1 项，最终 **4/4 通过**。覆盖实际 Root 新建命令、保存失败后重试、重载后再编辑、自定义值、三种返回方式、焦点、固定尺寸、去重/移除/重加、390×640 与 1280×850、20px 字号、中英文和既有七主题回归。浏览器场景使用生产组件与显式服务桩，不代表安装版设备验收。
- `pnpm test:sidebar-collaboration`：**58/58 通过**，包含新增真实 SettingService 重建读取及会话范围自定义用途测试。
- 拖入目录、项目生命周期、项目菜单针对性回归 **11/11 通过**；共享项目及设置针对性测试另行 **8/8 通过**。
- 最终 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 与改动文件格式检查通过。架构 violations / baseline / new 均为 0；ui/shared/services 为当前策略中的未受管模块，不新增模块或依赖方向。
- 首轮浏览器失败查出 textarea 回填后标签名称不稳定，已显式绑定无障碍名称；尺寸断言另等待真实入场动画完成，避免采样缩放中间帧。最终失败数为 0。
- 代码和测试相对本任务开始时净增 746 行（含抽取、测试与 fixture，不含文档），未将工作区其它未提交功能计入本任务。源目录列表、详情页均无额外持久化 owner；没有修改流、远端路由、owner/lease 或既有工作集范围。
- 截图：`.artifacts/project-form/create-configured.png`、`member-zh-CN.png`、`member-en-US.png`、`create-zh-CN.png`、`create-en-US.png`，已人工查看桌面主表单及手机详情布局。未打包或替换安装版。

复跑新增与既有编辑交互：

```powershell
node --test --test-concurrency=1 packages/web/test/project-form-details.test.mjs packages/web/test/sidebar-project-editing.test.mjs
pnpm test:sidebar-collaboration
```

### 编辑项目关闭确认补充验证

- 原因：关闭提示插入滚动正文，同时保留常规底栏，导致两组操作并存且确认操作可能滚出视口。改为编辑器原 discard 状态投影固定底栏，确认期间正文 inert；继续编辑与 Escape 还焦取消，未产生设置写入。
- `node --test --test-concurrency=1 packages/web/test/project-editor-close.test.mjs packages/web/test/project-form-details.test.mjs packages/web/test/sidebar-project-editing.test.mjs`：**5/5 通过**，包括 1280×850、390×640、844×390、20px 字号和中英文；原保存、详情、迟到 ACK、冲突及远端编辑回归通过。
- 此轮最终 typecheck、lint、改动文件格式与 architecture changed 检查通过，架构 baseline / new / total 均为 0。变更仅 UI 状态投影，源代码与测试相对本轮开始净增 139 行；另补齐 5 个浏览器测试/fixture 精确白名单。
- 已查看 `.artifacts/project-form/close-confirm-1280.png`、`close-confirm-390.png`、`close-confirm-844.png`；所有确认按钮在视口内，常规取消/保存在确认期间不渲染。未打包或替换安装版。

### 用途精简、固定说明与批量目录补充验证

- 目录详情现只有用途说明和默认参与开关；默认目录名来自真实路径。旧 80 字用途与 1000 字说明完整合并，确认保存后成为 description，取消不迁移。项目配置与会话范围严格校验采用同一个 1200 字上限。
- 新建和编辑共用 ProjectSourceFolders；桌面外壳最多 32rem，项目说明在目录列表前，列表内部滚动。selectDirectories 贯穿 Main、preload、平台桥和严格频道类型；其它单目录入口沿原接口。
- 浏览器 **7/7 通过**：新建/编辑多选、去重、取消、无效目录整批拒绝、20 个上限、说明坐标不变、旧元数据、保存/重载、关闭确认、390px/短屏、20px 字号、中英文与原七主题回归。使用真实 DataTransfer 和底层 usePromptEditorDragState，验证遮罩不收目录、内容批量接收、React 祖先/document 无事件，弹框关闭后底层反馈恢复。
- `pnpm test:sidebar-collaboration` **58/58 通过**，包含真实 SettingService 重建读取合并后的长说明和会话范围；最终根 typecheck、lint、27 个本次文件格式与 changed 架构检查通过，baseline/new/total 均为 0。
- 变更涉及 ui/shared/client/desktop 与测试；当前均为策略中的未受管模块。源代码与测试相对本轮开始净增 321 行（含新用例及旧组件删除，不含文档和忽略配置），项目定义仍由原 SettingService 持有，草稿追加没有新增持久化路径。
- 已复核 `.artifacts/project-form/folders-create.png`、`folders-edit.png`、`member-zh-CN.png`。保留公共 DialogContent 的单 Portal 和原焦点/关闭管理，拖拽隔离通过 overlayProps 接入。
- 首次格式化遇到 Windows 文件瞬时写锁，重试后通过；目录级探测还发现无关的 useUnifiedSidebarProjection.tsx 格式未满足，未改该文件，最终仅核对本次 27 个文件。首轮旧冲突预览测试仍按拆分字段断言，已随合并展示更新，最终 0 失败。
- 系统原生多选窗口未做安装版实机验收；浏览器明确使用选择框桩。未打包或替换安装版，Main/preload 的新增能力需重启桌面开发进程或重新构建后生效。

```powershell
node --test --test-concurrency=1 packages/web/test/project-folders.test.mjs packages/web/test/project-form-details.test.mjs packages/web/test/project-editor-close.test.mjs packages/web/test/sidebar-project-editing.test.mjs
```

### 移除项目说明补充验证

- 新建和编辑移除项目级说明输入，新建不再维护或提交该字段。编辑继续提交原 useProjectEditor 草稿，历史 description 随其它元数据保留；目录用途说明仍按原流程保存。桌面统一外壳从 32rem 收紧到 28rem，手机全屏和正文滚动规则不变。
- 上述四个浏览器文件 **7/7 通过**；增加新建无项目说明、编辑无输入且保存后保留旧说明的断言，原冲突与迟到回执用例改为编辑目录用途，保留其原验证语义。批量添加、拖拽隔离、关闭确认、手机、中英文与七主题回归通过。
- 根 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 和本次 8 个文件格式检查通过；架构 violations / baseline / new 均为 0。仅涉及未受管的 ui 模块及 Web 测试，不改变接口、持久化 owner 或事件顺序。源代码与测试相对本轮开始净减 19 行。
- 已查看 `.artifacts/project-form/folders-create.png` 与 `folders-edit.png`；新建和编辑已移除说明区域并使用收紧的弹框。未打包或替换安装版。

### 原位编辑、目录标签和直接取消补充验证

- 新建与编辑均在目录行原位编辑「用途和说明」，空值使用示例占位；「默认参与」位于其右侧。文字直接更新父级唯一草稿，失焦收起，Escape 收起并还焦，直接点击最终保存提交最新文字。移除独立目录详情组件、返回/完成文案、详情缓冲与父级页面切换状态。
- 编辑项目使用源文件夹/已有项目两个标签；选中目录由 useProjectEditor 校验并追加，成功才切回源文件夹，失败留在原页显示错误。取消、X、主表单 Escape 直接关闭，不再显示确认底栏；已接受的保存与迟到回执路径不变。
- 四个浏览器文件最终 **8/8 通过**。覆盖原位输入和真实逐字输入的空格/换行、清空、失焦、Escape、切换目录、直接提交、失败重试、重载、旧用途完整合并及历史项目说明保留；同时验证标签自动返回、重复禁用、失败不切页、草稿保留、取消零写入、批量拖拽隔离、390px/短屏/20px 字号、中英文、七主题与远端路由回归。
- 首轮发现手机大字号下 blur 立即收起导致 scrollTop 改变、checkbox click 丢失；改为指针 click 定靶后收起，键盘失焦仍立即处理，未使用延时。固定列表调整为 12rem，来源与路径同行，原位输入不改变弹框尺寸。
- 最终根 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 与本次 13 个文件格式检查通过；架构 violations / baseline / new 均为 0。代码仅涉及未受管 ui 模块与 Web 测试，没有新增协议或持久化 owner。源代码和测试相对本轮开始净减 5 行。
- 删除前通过 dep:refs 与文本搜索核对详情组件引用，两个实际页面调用均已迁移。额外全量 `pnpm knip` 未通过，输出包含仓库及 .artifacts 镜像的未使用项，未据此删除无关代码，也未将该扫描记为通过。
- 已复核 `.artifacts/project-form/inline-create.png`、`inline-390.png`、`tabs-desktop.png` 和 `tabs-mobile.png`。首次 oxfmt 对新建弹框原地写入失败，改用同一格式器 stdin 输出并应用差异，最终格式检查通过。未打包或替换安装版。

### 编辑项目滚动层与提示条收敛

- 问题：桌面表单外壳固定为 `28rem`（448px），新建项目无顶栏页签刚好贴合，但编辑项目多了 `源文件夹 / 从已有项目选择` 页签栏（+48px）再叠加固定 `h-48` 目录列表，导致 `DialogBody` 恒定溢出约 52px，出现紧贴输入框与页签右边框的外层滚动条、底部圆角被裁切以及外层+列表双层嵌套滚动。
- 规则：
  - `ProjectDialogContent` 保留 `min(28rem, calc(100dvh - 2rem))` 紧凑桌面外壳与手机端全屏。
  - 编辑项目与新建项目的表单正文采用 `flex min-h-0 flex-1 flex-col gap-3` 布局，目录列表（`project-folder-list`）与「从已有项目选择」列表改为弹性占满剩余高度（`min-h-28 flex-1`），成为唯一常规滚动容器；仅在极端矮视口/大字号/报错冲突溢出时由 `DialogBody` 兜底滚动，并通过负外边距右侧留白（`-mr-2 pr-2`）避免滚动条紧贴输入框与页签边框。
  - `ProjectFolderHint` 保留水平溢出滚动、悬停/聚焦暂停与 `prefers-reduced-motion: reduce` 零动画契约，并在容器溢出滚动时通过平滑边缘渐隐与温和内边距避免左侧半截硬切视觉。
- 验证：
  - 独立 Chromium 回归 `project-source-interaction.test.mjs`、`project-form-details.test.mjs`、`project-folders.test.mjs`、`sidebar-project-editing.test.mjs`、`project-editor-close.test.mjs`：**15/15 通过**（含 `28rem` 紧凑外壳高度与内部滚动断言、大字号与手机视口、拖拽隔离与提示条渐隐）。
  - 复核 `.artifacts/project-form/folders-create.png`、`folders-edit.png` 与 `kraft` 主题 2 目录编辑项目截图，确认 `DialogBody.scrollHeight <= DialogBody.clientHeight`（无外层滚动条）、底圆角完整、提示条边缘渐隐自然。
