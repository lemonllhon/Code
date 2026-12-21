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
- **桌面端只读探测执行隔离（防 Windows 光标转圈）**：`inspectLanguageServers` 面向 `storagePreparationEntry`（`lcode.cjs --lsp-status`）时，优先在 Host 进程内通过 `node:worker_threads` 的 `Worker` 执行（与 `storagePreparationProcesses.ts` 同构，超时 `15s` 终止并限制输出 `128 KiB`，`--lsp-status` 路径不修改 Host 进程标题），避免在 Windows 上通过 `execFile` 反复拉起 GUI 子系统 PE（`LCode.exe` / `electron.exe`）触发系统 `IDC_APPSTARTING` 鼠标转圈，并缩短探测延迟。非 Electron/无 Worker 入口场景保持只读探测语义。`getLspSettings` 对同 `(root, dataBaseDir)` 的在途只读探测按配置写入代次（`inspectGeneration`）隔离单飞复用：任意 `updateLspSettings` 成功落盘均递增代次并使既有在途探测对后续读取失效，确保写后并发读绝不复用写前陈旧探测快照。

## 按语言管理和热更新

设置顶部固定展示全局总开关「启用语言服务器」（当用户配置处于显式 `lsp.servers` 兼容模式时紧邻展示兼容提示与「恢复自动发现」入口），并在自动发现模式下通过分段标签页（`SettingsSegmentedTabs`）拆分为四个独立功能标签页：**「内置服务」**（固定 10 项：`typescript`、`react`、`basedpyright`、`vue`、`yaml`、`xml`、`phpantom`、`gopls`、`rust-analyzer`、`clangd`）、**「可选服务」**（固定 3 项：`jdtls`、`csharp-ls`、`dart`）、**「项目授权」**（当前跟随项目目录与可折叠的本机项目授权总览）和 **「依赖与重载」**（Rust 与 Java Maven 自动获取项目依赖及重新加载配置和依赖），避免本机项目较多时将内置与可选语言服务挤压至页面底部。其中内置 `react`（`React (JSX / TSX)`）负责 `.tsx` / `.jsx` 语义导航，与负责 `.ts` / `.mts` / `.cts` / `.js` / `.mjs` / `.cjs` 的 `typescript` 拥有各自独立的单项开关（`lsp.disabledServers`），同时在同根同时启用时复用同一个 `typescript-language-server` / `tsserver` 实例槽以避免双倍内存占用，并保持零配置推断工程下 `.tsx` ↔ `.ts` 与 `.jsx` ↔ `.js` 的跨文件符号解析；内置 `yaml` 与 `xml` 随包即用，分别覆盖 `.yaml` / `.yml`（如 Spring `application.yaml`）与 `.xml` / `.xsd` / `.xsl` / `.xslt` / `.pom`（如 Maven `pom.xml` 与 MyBatis Mapper XML）。按组紧凑显示语言、服务 ID、状态及单项开关；`jdtls`、`csharp-ls` 和 `dart` 在「可选服务」标签页中展示语言包/SDK 探测结果与托管安装入口（分别对应 JDK 21+、.NET 10 SDK 与 Dart / Flutter SDK），且当本机已授权工作区启用了就绪的 `jdtls` 并通过纯只读文件探测检出本地 Maven 仓库缺失父 POM、生命周期核心插件或外部三方依赖 JAR（`mavenDependenciesMissing: true`）时，在「可选服务」的 `jdtls` 行与「依赖与重载」标签页同步展示缺依赖提示及一键开启/重试获取入口。当全局 `lsp.enabled` 开启、单项服务未停用且本机依赖就绪时，只要本机任一已登记本地项目的成员目录处于已授权状态，全局内置与可选服务即显示「可用」（`available`），关闭单个目录或关闭其中一个本机项目不会将仍对其他已授权项目生效的全局语言服务误标为「未授权」；仅当本机全部已登记项目目录均未授权时才显示「未授权」（`untrusted`），并提供一键切至「项目授权」标签页的快捷入口。`lsp.disabledServers` 只接受固定 ID，缺省为空。总开关、根授权和单项开关独立。切换单项不得改变其余项或阻止发现尚未安装的语言包。刷新只读；热更新使同一用户配置的 Agent 在下次查询或新轮重载，不下载、不授权、不启动服务。

移除自定义服务器编辑、读取命令和写列表接口。对于旧用户文件中的显式 `servers`（含空列表），保留 CLI 兼容语义，不静默扩大授权；设置不显示旧命令或提供管理按钮，仅显示兼容提示和经确认恢复自动发现的入口。恢复使用快照中的清单摘要在锁内比对，冲突须重新读取，不覆盖外部更新。

```text
单项开关 / 恢复 / 热更新 → updateLspSettings → Host 锁内复核并更新配置和 lspReloadToken
安装 / 安装依赖 / 更新 / 导入 / 卸载 → 本机 Host 复核目标、固定 ID 和动作 → 隔离暂存与校验
    → 复核并发布到用户目录 → 同一配置写路径更新 lspReloadToken → CLI 重新探测 → 设置快照
```

「一键安装」只安装选定语言服务包，「安装依赖」仅在未检测到兼容系统工具链时按需将私有 SDK 安装至当前用户目录，不改系统环境；「移除托管依赖」允许用户单独卸载已安装在 `~/.lcode/language-servers/runtimes/` 下的私有 JDK / .NET SDK（例如系统后续安装了兼容工具链后释放冗余磁盘空间），保留语言包与工作区授权。探测阶段始终优先复用系统环境工具链并在界面明确标注「已复用系统环境」与「用户目录托管」。按[可选包规则](lsp-optional-packs.md)固定来源、版本和摘要；更新、卸载只针对托管目录。安装中显示忙碌、阻止重复操作，失败可重试，重新打开页面以 Host/磁盘为准。每次成功更改均触发热更新，复查失败不能重放安装。页面不能传下载地址、可执行定义或安装目标。

## Rust 与 Java Maven 项目依赖及 Dart SDK

```text
设置 → 开启时确认联网范围 → 本机 Host 在用户配置锁内提交 lspAutoFetchDependencies
本机使用工作区或启用相关策略 → Host 后台复核授权、自动发现及 Rust / Java 开关
  → Rust：发现有锁的 Cargo 工程 → cargo fetch --locked --offline → 缺失时复核并 cargo fetch --locked
  → Java（jdtls 语言包与 JDK 21+ 已就绪）：发现顶层/聚合 pom.xml → 只读与离线复核本地 Maven 仓库
    → 缺失父 POM、生命周期核心插件或外部依赖 JAR 时复核并以隔离 JVM 直调 Maven（优先系统 Maven，回退 JDT LS 内置 Maven 3.9.12）执行 dependency:go-offline
  → 获取成功后复核并更新 lspReloadToken + 广播 process/lspConfigChanged → JDT LS 自动切换至原生 m2e 重建完整索引；失败只在设置显示
```

- 「自动获取项目依赖」是当前本机用户的一项全局偏好，默认关闭。开启时提示：「仅限本机已授权项目。离线检查失败时可能联网下载依赖，无需在会话中确认。」取消不写入；关闭无需确认，不改变根授权。保留 Java/C# 独立安装操作。
- 旧配置只有 `lspAutoFetchDependencies: true` 时，保留 Rust 行为和开关显示，不视为同意 Maven。要启用 Maven，需在设置中先关闭再开启并重新确认。仅确认开启时，由本机 Host 在同一笔用户配置写入中保存顶层 `lspMavenAutoFetchConfirmed: true`；关闭时清除此标识。每次核验 Maven 资格都要求两个字段均严格为 `true`，不得根据激活、授权、重试或安装自动补记同意。
- 新确认的偏好统一适用于现在及以后授权的本机 **Rust（Cargo）** 与 **Java（Maven）** 工作区：
  - Rust：离线检查不通过时，Cargo 可能按项目配置访问包仓库和 Git 源，将依赖写入本机缓存；不构建项目、不修改锁文件。
  - Java Maven：仅在 `jdtls` 单项未停用且本机 `jdtls` 语言包与 JDK 21+ 已就绪时参与依赖检查与拉取；严禁执行项目内的 `./mvnw`、`mvnw.cmd` 或会读取项目 `.mvn/jvm.config` / `.mvn/maven.config` 的批处理/Shell 包装脚本，一律由工作区外的受控 JDK `java` 直接启动 `org.codehaus.plexus.classworlds.launcher.Launcher`（进程 `cwd` 与 `-Dmaven.multiModuleProjectDirectory` 固定指向经 `realpath` 规范化的独占临时目录，兼容 Windows、Linux 与 macOS `/private/var/folders` 软链临时目录，通过 `-f` 仅使用隔离目录子目录内经安全检查的 POM 副本，所有命令使用经校验的工作区外本地仓库与只读探测到的用户/全局 `settings.xml`，无法安全准备输入时不启动 Maven），优先复用系统安装的 Maven（`M2_HOME` / `MAVEN_HOME` / `PATH`，自动解析 Linux `/usr/bin/java`、`/usr/bin/mvn` `update-alternatives` 软链与 macOS Homebrew `<prefix>/libexec` 目录布局，兼容 Maven 3 `MavenCli` 与 Maven 4 `MavenCling`），未安装系统 Maven 时自动解压并复用 JDT LS 随包内置的 `org.eclipse.m2e.maven.runtime`（Apache Maven `3.9.12`）；离线探测未就绪且锁内复核通过后，联网执行 `org.apache.maven.plugins:maven-dependency-plugin:3.8.1:go-offline`（默认跳过未构建的多模块 reactor 兄弟构件）并补齐 `m2e` 离线计算构建计划所需的核心生命周期插件（`maven-resources-plugin`、`maven-compiler-plugin`），不编译业务源码、不向工作区写入任何文件。
- 复用 `updateLspSettings`，仅接受 `{workspacePath,root,kind:"autoFetchDependencies",value:true,confirmed:true}`、关闭时 `value:false` 且无 `confirmed`；重试仅允许当前根 `kind:"retryDependencies"`，不传清单、URL 或命令。旧 `fetchCargo` 不再接受。快照返回 `autoFetchDependencies`、可选的当前根 `dependencyStatus`（`checking` / `fetching` / `ready` / `failed`）、纯只读文件探测计算的 `mavenDependenciesMissing` 以及仅限本机桌面设置通道的 `mavenStatus` 可观测摘要（`{localRepository?, mode: "m2e" | "synthetic", missingCount, missingExamples}`，在设置页直观展示实际生效的本地 Maven 仓库路径、当前 Java 索引模式及最多 3 项缺失构件坐标示例；读取快照绝不派生子进程，且绝不向模型工具响应透传宿主机绝对路径），不下发清单。旧配置不隐式开启，不向 CLI 的严格 lsp 子对象加字段。
- 只处理实际使用的本机工作区，不遍历历史项目。启用 LSP、精确授权、自动发现、对应语言单项（`rust-analyzer` 或已安装就绪的 `jdtls`）未关闭且策略明确开启才允许执行。检查根及最多三级普通子目录（Rust 覆盖 `crates/<pkg>/Cargo.toml`、`apps/<app>/src-tauri/Cargo.toml` 等 monorepo 布局，同目录必须有普通 `Cargo.lock`；Maven 命中顶层或聚合 `pom.xml` 后不再向其子模块重复下钻，工程版本指纹合并该聚合根下受检普通 `pom.xml` 的 `lstat` 摘要），每类最多 32 个普通清单；排除链接、隐藏项、依赖及产物。仅本机 Host 选择参数，使用现有非交互、限时、进程树回收和同根互斥；离线探测和联网前分别锁内复核。失败不循环重试、不阻塞会话，关闭或撤权后不得启动新命令或发布已失效结果。设置读取、刷新、远端、Web、模型工具、重放和语义查询均不发起获取。
- 前台工作区就绪或切换后，桌面通过仅本机 attachment 的 `notifyLspWorkspaceActivated({workspacePath})` 发出使用信号。仅恢复后实际在前台的工作区可触发，后台标签、远端身份、无项目、预热和设置标签均不可触发；同一服务实例仅对“开关设置页往返同一工作区标签”做连续去重，实际切换到其他工作区再切回原项目（如 `A → B → A`）时重新通知 Host 复查 `Cargo.lock` 与 `pom.xml` 变更。Host 复查已知本地路径和规范根；启用策略、开启 `rust-analyzer` / `jdtls`（或完成 `jdtls` 语言包与 JDK 安装）或新授权也检查当前根。不同 attachment 共用同一 Host 的任务状态，同一配置与规范根合并并发；若同一根正在 `checking` 或 `fetching` 期间再次收到调度请求，须记录待复核标记并在当前轮次结束后自动重新比对最新清单与锁文件指纹（有变更则立即启动新一轮检查，不以旧版结果误报 `ready`；若复查阶段读取配置或清单发生异常，必须置为 `failed` 并清除旧指纹以便后续重试或再次激活复查，严禁沿用旧检查结果误报 `ready`）；当该根的受管工程清单全部移除而清除任务记录时须立即广播状态变更通知；同一批清单与锁文件未变时不重复获取。重试仅针对失败记录，状态不跨 Host 重放。关闭策略、总开关或全部关联语言服务取消本机任务；撤权取消对应根。每个工程串行检查，某个工程失败不影响其他工程，成功项更新 `lspReloadToken` 并通过 `process/lspConfigChanged` 立即回收旧语言服务进程以触发重建索引。
- Host 的依赖任务表按平台规范化的 `pathKey(configPath)` 与 `pathKey(canonicalRoot)`（Windows 忽略大小写，连同 `cancel` 比对与 Cargo 互斥锁哈希一致）持有**单一串行状态机**（显式区分 `scanning` / `checking` / `fetching` / `ready` / `failed`）以及单调递增的取消代次（`cancelEpoch`），在 `activate()`、`updateLspSettings()` 的首个异步操作前即捕获代次并在每次 `await` 后复核：
  - 关闭策略、关闭 Rust 或总开关、撤权、销毁均递增取消代次并中止在途 `AbortSignal`（透传至 `listCargoManifests` 与 `prepareCargo`），`dispose()` 等待全部活跃扫描收敛；任何早于当前代次的迟到成功、异常或再调度均被丢弃，重开绝不复用旧占位 `owner`。
  - 同一规范根处于 **`scanning`、`checking` 或 `fetching` 任一活跃态** 时收到重叠 `schedule()`，均合并至 `pendingRecheck` 而不启动并行第二份扫描；当前轮次结束后（无论发现 0 个清单、旧清单或相同指纹）均须先消费 `pendingRecheck` 启动在事件之后的新扫描，彻底杜绝重叠扫描遗漏新出现的 `Cargo.lock`。
  - 首轮扫描或运行中的复查异步返回 `allowed() === false` 时，只否决本轮。若任务仍是当前占位、未取消且已有更新的 `pendingRecheck`，由原循环消费新请求，重读配置并核验最新目标，复核通过后才可扫描和按原规则离线检查。新请求本身不授予执行或联网资格。无新请求或最新一轮仍无资格时移除任务，已有状态则通知清除，不自行重试；取消或换代后旧结果不得续跑或删除新任务。
  - 首轮扫描或运行中的复查抛错时，若当前任务仍有效且已有更新的 `pendingRecheck`，旧异常不能删除占位、清掉新请求或结算整项任务。丢弃旧指纹，由同一任务串行消费新请求，重新读取配置、核验资格并扫描最新锁文件；以最后一轮结果为准。无更新请求时沿用原有失败处理，不自动循环重试；已取消、被替换或销毁的任务不得续跑。复核仍由原扫描或运行队列跟踪，销毁时等待收敛。
  - 逻辑工作区别名（含 Windows 目录联接/符号链接）维护 **1:1 反向映射** `alias -> canonicalRoot`，联接改向 `rootA -> rootB` 时原子解绑旧 `rootA` 并绑定新 `rootB`；若 `activate(alias)` 解析 `alias` 本身因联接损坏或改向失败，绝不误将无关健康 `rootA` 标为 `failed`；`allowed()` 以规范 `root` 对齐 `matchingRoots(config.trustedRoots, root)`（兼容 `trustedRoots` 中的联接别名），CLI `discovery.ts` 的 `availableFor` / `trustedRootFor` 同步对齐 `realpath` 解析，避免逻辑路径与规范根状态错位。
- 目录、清单或锁文件确实不存在（`ENOENT`）时按缺失处理，非普通文件、链接等仍按安全规则排除。枚举、路径复核或指纹读取的真实 I/O 错误（如 `EACCES`、`EIO`）表示扫描不完整，不能当作空目录或完整指纹。其余已验证工程仍可串行检查，但即使全部成功，该根也必须报告 `failed`，不得缓存为 `ready`。修复后可手动重试完整扫描。
- 切回项目时，首次读取用户配置或本机项目设置失败，Host 只对该配置下已识别的工作区复核实际目录。联接从 A 改向 B 后，即使首次读取就失败，也只能使 B 的既有任务失效，不能沿用旧绑定误伤 A。无法解析目录或当前根没有任务时，不新建任务、不授予资格。
- 对应根无论已就绪还是正在扫描、检查或获取，都要中止旧轮次、丢弃其待复核请求和旧指纹，广播 `failed` 并允许手动重试。迟到的成功不得写回 `ready`；迟到的读取错误也不得覆盖激活开始后新受理的任务或复核。
- 手动 `retryDependencies` 在首次异步校验目录前绑定取消代次，校验返回后按原代次准入。若期间已关闭再开启，即使新一代也失败，旧请求也返回 `conflict`，不得代替用户重试新一代。保留原设置接口与配置格式，不新增持久化或重放。

```text
激活 / 开启 → Host 依赖任务表占位 → 异步复核与扫描 → 仅当前任务可提交检查结果
Maven 隔离准备 → 每次实际启动（含离线探测、联网及逐项插件补齐）都在配置锁内重读授权、复查原工程指纹和取消状态 → 同步启动 → 释放配置锁后等待退出
               └→ 复核失败或取消 → 拒绝启动，不发布该工程的成功结果
关闭 / 撤权 → 移除对应占位和任务 → 重开取得新资格；旧扫描返回 → 丢弃
旧锁检查中 / 已就绪 → 再激活首次读取失败 → 核实当前规范根和任务 → failed + 通知 → 手动重试
旧重试捕获代次 → 校验暂停 → 关闭再开启 → 新任务失败 → 旧校验恢复 → conflict（不执行 Cargo）
首扫 / 复查暂停 → 改锁并受理新激活 → 旧资格返回 false 或扫描抛错 → 原任务复核最新资格 → 模拟 Cargo 离线检查最新锁 → ready
                         └→ 关闭再开启 → 旧结果返回 → 丢弃，不触碰新任务
无新激活 / 最新资格仍不通过 → 清除任务，不再调用 Cargo
```

- Maven 验收：升级后混合项目只检查 Cargo，重新确认后两者均可检查，关闭后不残留 Maven 同意。模拟进程验证启动时持有配置锁、等待退出时允许撤权；准备期间或两次命令之间撤权、取消或修改原 POM 时不再启动下一条命令，不下载真实依赖。
- 验收：默认关闭、开启确认与取消、关闭和切换工作区、无旧清单入口、多工程和缓存命中、单根并发去重、失效授权、失败与手动重试、自动重载；模拟 Cargo 验证离线优先、固定参数和超时回收，不下载真实依赖。
- 回归验收：用屏障暂停首轮扫描，关闭后释放并重开，验证仅新一轮调用 Cargo；多工程注入单个锁文件读取错误，再对比锁文件删除与恢复；已就绪项目切回时注入首次设置读取错误，核对设置和动态状态均不再就绪，并能重试恢复。用模拟 Cargo 和屏障暂停旧锁检查，改锁并触发首次配置读取失败，释放旧检查后仍须为 `failed`，新重试才可恢复；暂停手动重试的首次设置校验并跨越关闭重开，核对命令次数；A、B 均就绪后改向联接并立即模拟配置读取失败，核对仅 B 失效。
- Dart 为固定 `dart` ID，归入「可选服务」分组，不进入默认内置安装包。探测阶段优先复用本机已安装的独立 Dart SDK 或 Flutter 缓存中的 Dart SDK（覆盖标准 `DART_SDK`、`FLUTTER_ROOT`、绝对 `PATH`，以及基于用户环境变量推导的 FVM、Scoop、`LOCALAPPDATA/Flutter`、`~/flutter`、`~/development/flutter`、`~/snap/flutter`、Homebrew / Linux 系统包路径），未检测到外部工具链时回退检查 LCode 用户托管目录 `~/.lcode/language-servers/dart/dart`；只用 SDK 的真实原生可执行文件运行 `language-server --protocol=lsp` 并通过 SDK `version` 文件只读提取版本号，同时与其他可选服务一致上报 `sdkSource`（`"system"` / `"managed"`），使系统 Dart SDK 与托管副本共存时界面准确显示「已复用系统环境」并提示可卸载冗余托管副本，不运行 Flutter 包装器或 `pub get`。无外部 SDK 时在「可选服务」显示「未安装」，支持按固定官方版本（Google Dart SDK `3.14.3`）与内置 SHA-256 摘要一键安装、更新、离线导入或卸载到当前用户目录，不修改系统 `PATH` 或环境变量。沿用现有单项关闭、精确授权、显式配置兼容与热重载。验收覆盖无 SDK、独立 SDK、Flutter、用户目录管理安装、路径空格、关闭、未授权与模拟协议。

## 工作区自动跟随与侧栏状态

不另存“当前工作区”，也不让用户逐个选择目录。桌面前台标签与设置来源标签按工作区身份和组合 ID 解析当前项目，随版本变化重新投影参与成员（未登记的普通本机标签只取自身）。设置列出每个成员及授权操作，不再只显示主目录；不自动授予新目录执行权限。前台使用信号覆盖当前参与的本机成员，沿用依赖获取的独立开关、去重与授权复核。已移除、停用、归档、远端或歧义目录不能借组合身份写入。

```text
活动标签 / 来源标签 + 项目定义 → 启用成员 → 本机 Host 校验 → 逐根配置授权与依赖准入
CLI 查询 → 完成语言协议握手 / 连接结束 → process/lspConnectionsChanged（进程全量快照）
  → Host 按存活 client 和递增序号替换，退出清理 → 仅本机桌面设置通道通知失效
  → getLspWorkspaceStatuses({workspacePaths}) → 侧栏项目行与设置按成员投影
```

- CLI 保持按需自动启动；仅已初始化且存活的连接算已启动。进程通知示例 `{sequence:1,connections:[{root:"/repo",serverId:"typescript"}]}`，可带 `workspaceIdentity`、`remoteSessionId`，不传命令、配置、文档或 PID。连接关闭、崩溃、回收、换代或进程退出均清除对应状态，同根多实例保留至最后一个退出。当本机桌面设置在 `updateLspSettings` 中关闭总开关、撤销授权、切换单项服务、恢复自动发现或触发热更新后，Host 通过轻量通知 `process/lspConfigChanged` 主动通知所有活跃本机 CLI 进程立刻执行 `LiveUserLsp.refresh()`，即时回收已失权或过期代次的语言服务器子进程，无需等待空闲超时或下一轮对话。无通知的旧 Agent 不推断已启动，也不阻断设置提交。
- 批量只读请求只接收目录数组，逐项返回 `{workspacePath,root,enabled,trusted,running,activeServers?,dependencyStatus?,configRevision?}`，未知或不可用项只返回 `workspacePath`。`activeServers` 仅在 `running` 为真时返回该根当前存活的去重排序语言服务 ID 列表；`dependencyStatus` 仅在该成员满足本机自动获取项目依赖条件（Rust 或已安装就绪的 Java）且存在任务状态时返回，便于组合项目的非主目录成员在设置页同样展示依赖状态与重试入口；`configRevision` 为当前用户配置文件 LSP 相关字段（`lsp`、`lspReloadToken`、`lspAutoFetchDependencies`、`lspMavenAutoFetchConfirmed`）的只读指纹。使用本机已登记的参与目录、规范根和用户配置复核，禁止查询任意陌生路径。远端成员标明远端，绝不以同名本机根代替。配置写入（含总开关、根授权、单项开关、重载、恢复、自动获取依赖与可选包/SDK 安装卸载）、依赖状态变更、连接变化及外部/跨窗口对用户 `config.json` 的直接修改（由本机 Host 持有的非保活 `fs.watch` 按 80ms 防抖与指纹去重监听，自写回声不重复触发，外部撤权/关闭同时中止对应后台依赖任务并失效单飞探测缓存）均经 `onDynamicLspWorkspaceStatusesChanged` 通知界面并经 `process/lspConfigChanged` 广播给所有活跃本机 CLI 进程；设置页同步订阅主目录及成员目录状态变化，显式区分实时状态尚未首次返回、已确认返回含清空、以及动态查询失败三类阶段：一旦拿到过实时状态或当前动态查询失败，绝不回退展示初始快照中的历史 `ready` 状态；当主目录 `configRevision`、`trusted`/`enabled` 变化或后台 Maven 依赖完成至 `ready` 时，设置页自动静默刷新 `getLspSettings` 快照（更新 `servers`、`mavenStatus` 与 `mavenDependenciesMissing` 而无需手动点击刷新，亦不在单纯连接启停或依赖 `checking`/`fetching` 中途重复触发 CLI 探测），替换服务、切换目标和卸载后丢弃迟到响应。Web 和手机不增加本机权限，不改变会话投递和恢复。
- 侧栏项目行右侧操作区统一将 `CodeXml`（`</>`）语言服务器图标置于操作栏最末端（所有操作按钮之后，如「更多 / 文件树 / 新建会话 / 重新连接」的右侧，与设置页图标一致），不再紧跟项目名称或目录数量，避免因项目名称长短、悬停展开操作栏或远端未连接显示重连按钮导致纵向错位：
  - 无论空闲态、悬停/聚焦展开态、本机项目或远端已连接/未连接项目，各行 `</>` 图标均锚定在右侧操作栏最右端同一纵列（`size-6`、`gap-1`），展开操作按钮时 `</>` 图标横向位置保持零位移；
  - 启用团队群聊入口时，本机项目及组合项目展开后的末三项按「新建任务 → 为该项目新建群聊 → 语言服务器」排列，逐项保持同一间距，Tab 键依次聚焦这三个按钮；
  - 直接将指针移入右侧 `</>` 图标时不展开左侧其余行操作按钮，避免视觉闪动；先悬停项目名称展开操作区后再移入 `</>` 图标及悬停浮层卡片时保持操作区稳定不抖动。
    图标完全采用当前主题语义色板（禁止跨主题固定刺眼亮蓝）并严格区分四态视觉：
  1. **运行态（已启动，`running === true`）**：`bg-selected text-success` 配主题边框与右下角 `bg-success` 实心圆点，仅在有真实存活连接时呈现；
  2. **全部就绪态（全部本机成员已开启且已授权，`!running && activeCount === localCount`）**：`bg-selected text-brand` 配主题细边框与右下角 `bg-brand` 实心圆点，随 8 套主题自动切换主色；
  3. **部分开启态（多目录组合项目仅部分本机成员已开启且已授权，`!running && 0 < activeCount < localCount`）**：`border-dashed border-warning/70 bg-surface/65 text-warning` 配右下角空心 `border-warning` 圆环，直观区分「部分成员开启（如 `1/4`）」与「全部成员开启（如 `2/2`）」；
  4. **未激活态（未授权 / 已关闭 / 未知 / 纯远端）**：无底框的 `text-foreground-subtlest` 弱化图标且无状态点。
- 悬停和键盘聚焦打开浮层卡片：头部展示标题、多目录开启比例（如 `1/4 已开启`）、整项「全部开启 / 全部关闭」按钮及「设置」跳转按钮；列表逐行展示每个成员名、规范目录、授权与运行状态（含活跃服务 ID），并为每个可切换本机成员提供独立 `Switch` 开关以支持单目录精细开闭（开启单目录时若全局 `lsp.enabled` 关闭则自动一并开启）。点击「设置」先绑定并激活该项目标签作为来源工作区，再进入「设置 → 编码 → 语言服务器」。
- 侧栏语言服务浮层由触发按钮控制，键盘切换不沿用指针关闭抑制；切换后立即按 `Escape` 必须关闭浮层并保持按钮焦点。
- 桌面端单击（或聚焦后按 `Enter` / `Space`）侧栏 `</>` 图标执行整项快速切换：当项目处于未开启或部分开启（存在未开启/未授权的本机可切换成员）时，自动开启全局 `lsp.enabled` 并为该项目全部未授权本机成员授予 `trusted: true`；当该项目全部本机可切换成员均已开启且已授权时，再次点击逐根撤销该项目全部本机成员 `trusted: false`。单成员与整项切换均须检查每次 `updateLspSettings` 的业务失败返回值（及异常），中途失败时中止后续写入并在悬停卡片中明确展示失败原因及已完成成员计数，随后刷新状态。
- 「设置 → 编码 → 语言服务器 → 项目授权」标签页保留目录级共享信任模型：顶部管理当前跟随项目的成员目录（多目录时提供整项批量授权/撤销）；当本机登记存在多个非归档本地项目时，下方展示「本机项目授权总览」，列出全部本机项目、标注多项目共用目录与开启比例（`k/N`）。为适应多项目规模，「本机项目授权总览」各项目卡片默认折叠成员目录列表，单行头部保留折叠箭头、项目名、「当前项目」徽章、状态圆点、开启比例及整项「全部开启 / 全部关闭」按钮；支持点击任意项目头部独立展开/折叠单个或多个项目以精细开闭单个成员目录，并在总览头部提供「全部展开 / 全部折叠」按钮；所有状态通过单次批量 `getLspWorkspaceStatuses` 与 `getLspSettings` 并发同步读取，不按项目或目录逐个启动 CLI。
- 验收：隔离目录验证同根组合、多项目共用目录、成员增删、未授权不启动、精确授权与撤销、远端同路径和未知目录；模拟 CLI 握手成功、失败、退出和多实例替换；Chromium 验证 `kraft` / `zai-dark` / `zai-light` 下 `</>` 图标四态主题跟随着色（未开启弱化、部分开启暖色虚线、全部就绪主题主色、运行中主题成功色）、侧栏单击全开/全关、悬停浮层逐目录开关与「设置」跳转，以及设置页多项目与多目录精细开关联动。仅授权或发现可用的用例必须保持非运行态。

## 设置页的未知状态与批量切换

```text
本机设置服务 → 主目录快照 + 同批次各目录动态状态 → useLspSettings
  → 设置总览按成员分别投影授权和运行状态 → 已知可切换目录集合
  → 用户确认切换方向 → setGroupTrusted → Host 校验及写入 → 重新读取
```

- 主目录的已知授权由当前快照保留。运行状态只取当前动态读数，未返回、读取失败或只收到路径时显示未知。明确返回未运行且开启并获授权时显示待命，有存活连接才显示已启动。切换服务、目录和请求代次仍由已有 hook 丢弃迟到结果。
- 已知任一本机根获授权即可确认有授权，与目录扫描顺序无关。仅当所有登记根都明确未授权时，才显示全机无授权提示和服务的未授权状态。未能确认完整授权情况时，提示刷新并在受影响的服务行标明授权未知，保留已知的缺失、禁用等状态。
- 项目总览仍按所有本机成员显示开启比例。批量开关只对已经取得规范根和授权值的成员生效，明确提示未确认成员不会参与。可操作的目录全部开启并获授权才批量关闭，否则批量开启并仅授权未授权的目录，必要时先开启总开关。没有可操作成员时禁用并解释。该动作不自动重放，远端成员不计入也不写入。无协议、持久化或桌面与手机投递变更。
- 验收包含读取失败、恢复、前一目录未知而后一目录已授权、仅路径响应、已授权与未授权并存、全部已授权但全局关闭、无可切换成员。独立 Chromium 核对中英文、窄屏、键盘切换及实际提交数量。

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
