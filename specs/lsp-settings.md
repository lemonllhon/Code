# 语言服务器设置

补充 [LSP 导航](lsp-navigation.md)。设置 → 编码 → 语言服务器（Language servers）管理当前本机 Host 的用户级 CLI 配置。开关默认关闭，开启不授予任何根；关闭不清空已授权根。用户可在设置页核对风险说明与规范路径后单独点击授权或撤销，也可在桌面侧栏本机项目行的语言服务器图标上悬停查看规范目录后单击快速切换该项目授权。只授权对应目录，不递归信任其他工作区。

## 归属和边界

```text
最近激活的唯一工作区标签（identity.trim() || path）+ 桌面本机能力
  → 设置 hook → 本地 ISettingService → realpath + 用户 config.json → 只读 CLI 发现 → 页面快照
用户明确操作 → 同一 Host 校验本地目标和已展示的规范路径 → 文件锁内重读并校验
  → 原子合并开关、授权、停用 ID 或热更新标记 → 重新读取快照
  → 运行时按自己的热加载规则重读用户文件，不重启 Agent
```

- 只有本机桌面设置通道可提交。组合与普通项目共用主目录时，按设置标签记录的来源工作区 ID 核实本地目标。来源丢失、标签歧义、远程身份、远端会话或远程目标、非本机界面不得回退到本地同名路径。Web/手机不新增写通道；不改变桌面连续投递、手机重放、owner/lease 和会话恢复。项目配置、模型、插件、工具参数不能提交授权或服务器定义。
- 用户配置文件为唯一事实源，不写 AppSettings 或项目目录。开关、授权只接受明确的布尔值；验证目标为存在的绝对目录，提交时复核规范路径，拒绝链接改向、未知字段和无效配置。新增只写规范根，撤销清除指向同一根的别名，不影响其他根。重复操作幂等，保留显式 `servers`（含空列表）和其他字段。已有非法 JSON 或不兼容的 LSP 配置不得自动修复或覆盖。
- 自动发现与显式覆盖由 CLI 解释，页面只展示目标端实际探测结果，区分不可用依赖、未授权、全局关闭、可用与探测失败。可用不代表已运行或索引完成。打开和刷新只读，不安装、不启动语言服务器，不传递命令、参数或无关用户配置；探测失败不伪造列表。页面只保存当前请求快照，切换目标丢弃旧结果；操作中禁用重复提交，失败明确提示，可刷新核对，不自动重放写入。
- **桌面端只读探测执行隔离（防 Windows 光标转圈）**：`inspectLanguageServers` 面向 `storagePreparationEntry`（`lcode.cjs --lsp-status`）时，优先在 Host 进程内通过 `node:worker_threads` 的 `Worker` 执行（与 `storagePreparationProcesses.ts` 同构，超时 `15s` 终止并限制输出 `128 KiB`，`--lsp-status` 路径不修改 Host 进程标题），避免在 Windows 上通过 `execFile` 反复拉起 GUI 子系统 PE（`LCode.exe` / `electron.exe`）触发系统 `IDC_APPSTARTING` 鼠标转圈，并缩短探测延迟。非 Electron/无 Worker 入口场景保持只读探测语义。

## 按语言管理和热更新

设置只管理固定的八个内置服务（`typescript`、`react`、`basedpyright`、`vue`、`phpantom`、`gopls`、`rust-analyzer`、`clangd`）和三个可选服务（`jdtls`、`csharp-ls`、`dart`）。其中内置 `react`（`React (JSX / TSX)`）负责 `.tsx` / `.jsx` 语义导航，与负责 `.ts` / `.mts` / `.cts` / `.js` / `.mjs` / `.cjs` 的 `typescript` 拥有各自独立的单项开关（`lsp.disabledServers`），同时在同根同时启用时复用同一个 `typescript-language-server` / `tsserver` 实例槽以避免双倍内存占用，并保持零配置推断工程下 `.tsx` ↔ `.ts` 与 `.jsx` ↔ `.js` 的跨文件符号解析。按组紧凑显示语言、服务 ID、状态及单项开关；`jdtls`、`csharp-ls` 和 `dart` 在「可选服务」分组中展示语言包/SDK 探测结果与托管安装入口（分别对应 JDK 21+、.NET 10 SDK 与 Dart / Flutter SDK）。`lsp.disabledServers` 只接受固定 ID，缺省为空。总开关、根授权和单项开关独立。切换单项不得改变其余项或阻止发现尚未安装的语言包。刷新只读；热更新使同一用户配置的 Agent 在下次查询或新轮重载，不下载、不授权、不启动服务。

移除自定义服务器编辑、读取命令和写列表接口。对于旧用户文件中的显式 `servers`（含空列表），保留 CLI 兼容语义，不静默扩大授权；设置不显示旧命令或提供管理按钮，仅显示兼容提示和经确认恢复自动发现的入口。恢复使用快照中的清单摘要在锁内比对，冲突须重新读取，不覆盖外部更新。

```text
单项开关 / 恢复 / 热更新 → updateLspSettings → Host 锁内复核并更新配置和 lspReloadToken
安装 / 安装依赖 / 更新 / 导入 / 卸载 → 本机 Host 复核目标、固定 ID 和动作 → 隔离暂存与校验
    → 复核并发布到用户目录 → 同一配置写路径更新 lspReloadToken → CLI 重新探测 → 设置快照
```

「一键安装」只安装选定语言服务包，「安装依赖」只安装缺少的私有 SDK，不改系统环境。按[可选包规则](lsp-optional-packs.md)固定来源、版本和摘要；更新、卸载只针对托管语言包。安装中显示忙碌、阻止重复操作，失败可重试，重新打开页面以 Host/磁盘为准。每次成功更改均触发热更新，复查失败不能重放安装。页面不能传下载地址、可执行定义或安装目标。

## Rust 项目依赖与 Dart SDK

```text
设置 → 开启时确认联网范围 → 本机 Host 在用户配置锁内提交 lspAutoFetchDependencies
本机使用工作区或启用相关策略 → Host 后台复核授权、自动发现和 Rust 开关 → 发现有锁的 Cargo 工程
  → cargo fetch --locked --offline → 缓存足够则结束；失败时再次复核 → cargo fetch --locked
  → 获取成功后复核并更新 lspReloadToken → 后续查询重载；失败只在设置显示
```

- 「自动获取项目依赖」是当前本机用户的一项全局偏好，默认关闭。开启时提示：「仅限本机已授权项目。离线检查失败时可能联网下载依赖，无需在会话中确认。」取消不写入；关闭无需确认，不改变根授权。保留 Java/C# 独立安装操作。
- 该偏好适用于现在及以后授权的本机 Rust 工作区。离线检查不通过时，Cargo 可能按项目配置访问包仓库和 Git 源，将依赖写入本机缓存；不构建项目、不修改锁文件。
- 复用 `updateLspSettings`，仅接受 `{workspacePath,root,kind:"autoFetchDependencies",value:true,confirmed:true}`、关闭时 `value:false` 且无 `confirmed`；重试仅允许当前根 `kind:"retryDependencies"`，不传清单、URL 或命令。旧 `fetchCargo` 不再接受。快照只返回 `autoFetchDependencies` 和可选的当前根 `dependencyStatus`（`checking` / `fetching` / `ready` / `failed`），不下发清单。旧配置不隐式开启，不向 CLI 的严格 lsp 子对象加字段。
- 只处理实际使用的本机工作区，不遍历历史项目。启用 LSP、精确授权、自动发现、Rust 单项未关闭且策略明确开启才允许执行。检查根及最多三级普通子目录（覆盖 `crates/<pkg>/Cargo.toml`、`apps/<app>/src-tauri/Cargo.toml` 等 monorepo 布局），最多 32 个普通清单，同目录必须有普通 Cargo.lock；排除链接、隐藏项、依赖及产物。仅本机 Host 选择参数，使用现有非交互、限时、进程树回收和同根互斥；离线探测和联网前分别锁内复核。失败不循环重试、不阻塞会话，关闭或撤权后不得启动新命令或发布已失效结果。设置读取、刷新、远端、Web、模型工具、重放和语义查询均不发起获取。
- 前台工作区就绪或切换后，桌面通过仅本机 attachment 的 `notifyLspWorkspaceActivated({workspacePath})` 发出使用信号。仅恢复后实际在前台的工作区可触发，后台标签、远端身份、无项目、预热和设置标签均不可触发。Host 复查已知本地路径和规范根；启用策略、开启 Rust 或新授权也检查当前根。不同 attachment 共用同一 Host 的任务状态，同一配置与规范根合并并发；同一批清单与锁文件未变时不重复获取。重试仅针对失败记录，状态不跨 Host 重放。关闭策略、总开关或 Rust 取消本机任务；撤权取消对应根。每个工程串行检查，某个工程失败不影响其他工程，成功项只触发一次重载。
- 验收：默认关闭、开启确认与取消、关闭和切换工作区、无旧清单入口、多工程和缓存命中、单根并发去重、失效授权、失败与手动重试、自动重载；模拟 Cargo 验证离线优先、固定参数和超时回收，不下载真实依赖。
- Dart 为固定 `dart` ID，归入「可选服务」分组，不进入默认内置安装包。探测阶段优先复用本机已安装的独立 Dart SDK 或 Flutter 缓存中的 Dart SDK（覆盖标准 `DART_SDK`、`FLUTTER_ROOT`、绝对 `PATH`，以及基于用户环境变量推导的 FVM、Scoop、`LOCALAPPDATA/Flutter`、`~/flutter`、`~/development/flutter`、`~/snap/flutter`、Homebrew / Linux 系统包路径），未检测到外部工具链时回退检查 LCode 用户托管目录 `~/.lcode/language-servers/dart/dart`；只用 SDK 的真实原生可执行文件运行 `language-server --protocol=lsp` 并通过 SDK `version` 文件只读提取版本号，不运行 Flutter 包装器或 `pub get`。无外部 SDK 时在「可选服务」显示「未安装」，支持按固定官方版本（Google Dart SDK `3.14.3`）与内置 SHA-256 摘要一键安装、更新、离线导入或卸载到当前用户目录，不修改系统 `PATH` 或环境变量。沿用现有单项关闭、精确授权、显式配置兼容与热重载。验收覆盖无 SDK、独立 SDK、Flutter、用户目录管理安装、路径空格、关闭、未授权与模拟协议。

## 工作区自动跟随与侧栏状态

不另存“当前工作区”，也不让用户逐个选择目录。桌面前台标签与设置来源标签按工作区身份和组合 ID 解析当前项目，随版本变化重新投影参与成员（未登记的普通本机标签只取自身）。设置列出每个成员及授权操作，不再只显示主目录；不自动授予新目录执行权限。前台使用信号覆盖当前参与的本机成员，沿用依赖获取的独立开关、去重与授权复核。已移除、停用、归档、远端或歧义目录不能借组合身份写入。

```text
活动标签 / 来源标签 + 项目定义 → 启用成员 → 本机 Host 校验 → 逐根配置授权与依赖准入
CLI 查询 → 完成语言协议握手 / 连接结束 → process/lspConnectionsChanged（进程全量快照）
  → Host 按存活 client 和递增序号替换，退出清理 → 仅本机桌面设置通道通知失效
  → getLspWorkspaceStatuses({workspacePaths}) → 侧栏项目行与设置按成员投影
```

- CLI 保持按需自动启动；仅已初始化且存活的连接算已启动。进程通知示例 `{sequence:1,connections:[{root:"/repo",serverId:"typescript"}]}`，可带 `workspaceIdentity`、`remoteSessionId`，不传命令、配置、文档或 PID。连接关闭、崩溃、回收、换代或进程退出均清除对应状态，同根多实例保留至最后一个退出。当本机桌面设置在 `updateLspSettings` 中关闭总开关、撤销授权、切换单项服务、恢复自动发现或触发热更新后，Host 通过轻量通知 `process/lspConfigChanged` 主动通知所有活跃本机 CLI 进程立刻执行 `LiveUserLsp.refresh()`，即时回收已失权或过期代次的语言服务器子进程，无需等待空闲超时或下一轮对话。无通知的旧 Agent 不推断已启动，也不阻断设置提交。
- 批量只读请求只接收目录数组，逐项返回 `{workspacePath,root,enabled,trusted,running,activeServers?,dependencyStatus?}`，未知或不可用项只返回 `workspacePath`。`activeServers` 仅在 `running` 为真时返回该根当前存活的去重排序语言服务 ID 列表；`dependencyStatus` 仅在该成员满足本机 Rust 自动获取条件且存在任务状态时返回，便于组合项目的非主目录成员在设置页同样展示依赖状态与重试入口。使用本机已登记的参与目录、规范根和用户配置复核，禁止查询任意陌生路径。远端成员标明远端，绝不以同名本机根代替。配置写入、依赖状态变更与连接变化后经 `onDynamicLspWorkspaceStatusesChanged` 通知重新读取，替换服务、切换目标和卸载后丢弃迟到响应。Web 和手机不增加本机权限，不改变会话投递和恢复。
- 侧栏项目行数量后（单目录在名称后）统一使用与设置页一致的 `CodeXml`（`</>`）语言服务器图标，完全采用当前主题语义色板（禁止跨主题固定刺眼亮蓝）并严格区分四态视觉：
  1. **运行态（已启动，`running === true`）**：`bg-selected text-success` 配主题边框与右下角 `bg-success` 实心圆点，仅在有真实存活连接时呈现；
  2. **全部就绪态（全部本机成员已开启且已授权，`!running && activeCount === localCount`）**：`bg-selected text-brand` 配主题细边框与右下角 `bg-brand` 实心圆点，随 8 套主题自动切换主色；
  3. **部分开启态（多目录组合项目仅部分本机成员已开启且已授权，`!running && 0 < activeCount < localCount`）**：`border-dashed border-warning/70 bg-surface/65 text-warning` 配右下角空心 `border-warning` 圆环，直观区分「部分成员开启（如 `1/4`）」与「全部成员开启（如 `2/2`）」；
  4. **未激活态（未授权 / 已关闭 / 未知 / 纯远端）**：无底框的 `text-foreground-subtlest` 弱化图标且无状态点。
- 悬停和键盘聚焦打开浮层卡片：头部展示标题、多目录开启比例（如 `1/4 已开启`）、整项「全部开启 / 全部关闭」按钮及「设置」跳转按钮；列表逐行展示每个成员名、规范目录、授权与运行状态（含活跃服务 ID），并为每个可切换本机成员提供独立 `Switch` 开关以支持单目录精细开闭（开启单目录时若全局 `lsp.enabled` 关闭则自动一并开启）。点击「设置」先绑定并激活该项目标签作为来源工作区，再进入「设置 → 编码 → 语言服务器」。
- 桌面端单击（或聚焦后按 `Enter` / `Space`）侧栏 `</>` 图标执行整项快速切换：当项目处于未开启或部分开启（存在未开启/未授权的本机可切换成员）时，自动开启全局 `lsp.enabled` 并为该项目全部未授权本机成员授予 `trusted: true`；当该项目全部本机可切换成员均已开启且已授权时，再次点击逐根撤销该项目全部本机成员 `trusted: false`。
- 「设置 → 编码 → 语言服务器」保留目录级共享信任模型：除管理当前跟随项目的成员目录（多目录时提供整项批量授权/撤销）外，当本机登记存在多个非归档本地项目时，同页展示「本机项目授权总览」，列出全部本机项目及其启用成员目录、标注多项目共用目录与开启比例（`k/N`），支持按项目一键整组开闭或按单个成员目录精细开闭；所有状态通过单次批量 `getLspWorkspaceStatuses` 读取，不按项目或目录逐个启动 CLI。
- 验收：隔离目录验证同根组合、多项目共用目录、成员增删、未授权不启动、精确授权与撤销、远端同路径和未知目录；模拟 CLI 握手成功、失败、退出和多实例替换；Chromium 验证 `kraft` / `zai-dark` / `zai-light` 下 `</>` 图标四态主题跟随着色（未开启弱化、部分开启暖色虚线、全部就绪主题主色、运行中主题成功色）、侧栏单击全开/全关、悬停浮层逐目录开关与「设置」跳转，以及设置页多项目与多目录精细开关联动。仅授权或发现可用的用例必须保持非运行态。

## 验收

1. 隔离资料目录：项目伪造授权无效，初始读取不写文件；开启、授权、重复授权、撤销、关闭逐次核对用户文件。已有根、显式服务器、其他设置及并发写得到保留。
2. 无效目录、链接改向、越界字段、无效配置、远程和不确定目标均不可误写；探测结果异常不能标为可用。
3. 浏览器挂载真实设置入口，覆盖中英文、桌面和窄屏、全局开关不自动授权、根授权和撤销、刷新、失败重试、远程禁用。界面测试替身不作为真实 CLI 探测证据。
4. 验证同主目录组合、无自定义入口、旧列表恢复与冲突、单项开关及手动热更新；隔离配置验证安装/撤销后重新发现，状态接口不透露命令或参数。
5. 覆盖缺包、缺 SDK、共缺、安装中与失败、确认卸载、不可写目标、拒绝未知 ID 和任意 URL。只有语言包缺失时显示「未安装」，不误报缺少 SDK；离线文件名在导入按钮的提示中展示。临时目录验证完整性校验失败不损坏旧安装；真实下载验证与 UI 替身分开报告。
6. **Worker 线程探测验证（Windows 点击设置不转圈）**：
   - `node --import tsx --test packages/desktop/src/host/workspace-runtime/lspSettingsAttachment.test.ts`：**2/2 通过**（覆盖 `runLspStatusInWorker` 正常 JSON 解析、超时强制终止与 128 KiB stdout 上限防护）。
   - 使用真实构建产物 `apps/lcode-cli/packages/cli/dist/lcode.cjs` 通过 `runLspStatusInWorker` 冒烟实测 `--lsp-status`：返回 `source: automatic`、`servers: 10`，且不调用 `CreateProcessW` 派发 GUI 子系统 `electron.exe` / `LCode.exe` 子进程，也不修改宿主 `process.title`。
   - 桌面端变更需重启桌面开发进程或重新构建安装版后在正式版生效；未修改或替换用户已安装的正式版。
