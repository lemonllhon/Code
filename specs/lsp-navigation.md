# LSP 本地与远程语义导航

操作与验收沿用[执行方案](upstream-absorption-2026-12-12-deepseek-lsp.md)。目标设备独占配置、发现和语言服务器进程，运行期间不触发下载。真实服务器和可选系统安装分别报告。

## 设置与语义反馈

```text
目标用户设置 → Host 校验开关和精确根 → 目标配置文件
    只读状态 ← CLI --lsp-status <绝对根> ← 无进程启动的服务发现
新轮准入/项目能力探测/查询 → 重读授权 → 撤销旧代次并关闭 → 选取当前管理器
LSP 单文件请求 → 权限和成员路由 → 管理器有界队列 → 文档版本 → 语言服务
    → 复核原文件和实例代次 → 投影相对位置或诊断 → 模型和会话卡片
```

- P0：工具在已准入轮次内不扩大授权；下一轮重新探测，项目路由令牌不能缓存上次可用性。状态命令只接受一个绝对目录，不创建会话、不输出命令、参数和配置正文。CLI 状态是发现结果，不代表后台进程正在运行。
- P1：`diagnostics` 使用当前文件，不必传光标。结果携带文档版本、源码摘要、最多 50 条有界诊断；未获得当前分析不能返回成功空列表。只对已授权的源文件比较前后诊断；写入结果独立于诊断成败。测试错误、修复、旧通知、取消与截断。
- P2：`incomingCalls`、`outgoingCalls`、`supertypes`、`subtypes` 查一层相邻符号；`impact` 合并引用及可用实现（对 `basedpyright` 复用与 `goToImplementation` 相同的抽象声明排除，避免把抽象方法声明误标为 `implementation`），统计已显示的影响文件，不能将其等同于全部运行时影响；新增 `goToTypeDefinition`（变量/表达式跳转到类型定义）、`documentSymbol`（单文件语义符号列表与精确 1 基 UTF-16 选择区间，无需光标；扁平 `SymbolInformation` 须校验 `location.uri` 属于当前文档，异文件条目剔除并标 `scope_filtered`）与 `workspaceSymbol`（按 1..128 字符查询词在工作区内语义检索符号，无需光标，结果严格限制在可信根内；服务端未提供 `range` 时保留无 `range` 条目并按 `(file_path, name, kind)` 去重，不伪造 `1:1`）。过滤根外结果与服务端私有数据；`hover` 经 `redactLspDiagnosticText` 按片段替换 URI 和绝对路径，移除来源脚注但保留同行有效正文，并标 `scope_filtered`。能力缺失、越界、重复、过量各自验收。
- P3：单次输入兼容原格式；支持可选 0 基整数 `offset`（`0..10000`，默认 `0`；为 `0` 或缺省时不向跨设备线协议序列化以保持 v1 远端兼容）对被单页上限截断的 `documentSymbol`、`workspaceSymbol`、位置列表（每页上限 100 条，`compact` 12 条）与 `diagnostics`（每页上限 50 条，`compact` 12 条）按稳定排序偏移分页续读；定位类查询支持可选 `symbol_name`（1..256 字符）在指定 1 基行内自动吸附到符号起始列（严格按 Unicode 标识符字符集 `[\p{ID_Continue}$]` 匹配完整标识符，禁止静默回退到子串匹配以避免 `id` 误吸到 `void`/`width`；工具层向端口显式传递 `explicitCharacter` 标志以区分“未传列号”与“明确传第 1 列”，同一行存在多个精确匹配且未显式提供可区分的 `character` 时——即使首个匹配位于行首——直接报 `invalid_position` 要求消歧，而非静默挑选首个；跨项目/远端原生路由采用双向版本兼容协商：无参 `capabilities([])` 仅返回严格 v1 字段 `{version:1,extensions,supportsBatch}` 兼容 6.4.4/6.4.5 客户端严格校验，新客户端按[远端兼容规则](lsp-remote-development.md)协商无坐标工作区符号，探测失败依次回退 `capabilities([{negotiate:true}])` 和 `capabilities([])`，且 `lspCapabilitiesSchema` 使用宽松对象解析避免未来字段破坏兼容；当整条路由未通过带参协商确认 `supportsExplicitCharacter`（包括仅无参探测成功） 且光标查询携带 `symbolName` 时（含显式指定的非首列），客户端以单次有界原始读取 `filesystem.readBinaryFile`（`<= 4 MiB`）获取整文件快照，按与服务端 `documents.ts` 完全一致的规则解码（UTF-8 fatal、去 BOM、拒 `\0`、按 `/\r\n|\r|\n/g` 拆行）并计算 `expectedSourceHash = sha256(text)`，在本地完成全部项的严格消歧，只发送已确定坐标，不再发送 `symbolName` 和 `explicitCharacter`，并在发往目标的 `lsp.query` / `lsp.queryBatch` 强制携带 `includeSourceHash: true` 逐项验签（哈希缺失或不一致一律报 `source_changed`，调用方未请求时剥离返回中的 `sourceHash`），消除 BOM 首行 +1 偏移、独立 `\r` 错行、批查逐行撕裂快照及 T1→T2 改盘误吸风险）；可用 `additional_queries` 提交同一文件的最多 7 个附加操作，共享一份成员、文件授权和取消期限。相同操作与坐标去重；按输入顺序展示，**严格执行单项错误隔离**：任一子查询遇到可恢复单项错误（`unsupported_operation`、`invalid_position`、`busy`、`timeout`、`server_error`）仅将该子项记为错误条目（主查询第 0 项报可恢复错误而同批其余子项有成功结果时，主项降级为带 `unsupported` 原因的 `partial` 空结果并完整保留全部成功 `additionalResults`，仅当全批均失败时整体抛主项错误），且正常 JSON-RPC 请求级 `server_error` / `invalid_position` / `unsupported_operation` 在连接流健康（`!connection.failure`）时保留热连接而不误杀复用中的语言服务器进程；权限失效、文件变化及取消整体终止。当目标 `LspPort` 支持 `queryBatch` 时（包含本地管理器与宣告 `capabilities.supportsBatch: true` 的跨项目/远端 `ProjectNativeServer` 原生路由），同文件批量查询在目标 `ServerSlot` 内复用**单次磁盘读取、单次 `didOpen`/`didClose`、单次文档版本**（对 `reuse: false` 的语言服务也仅启动并释放一次进程，并在 `disconnect("closed")` 完成后再执行最终磁盘源文本与代次复核，彻底关闭退出窗口内的外部改盘过期竞态）；远端/旧端缺失 `supportsBatch` / `queryBatch` 时透明回退为逐项 `query()` 路径。`compact` 仅返回紧凑位置、类型摘要及有限诊断，不授予已读证据。总输出 64 KiB，模型 20 KiB/16000 字符，移动回放与桌面使用同一份可验证 JSON，不新增事件流。
- P4：缓存只在可证明一致的范围内生效。复用进程不等于复用旧语义结果，写入、配置代次、源码变化、进程退出、内存压力使已有状态失效。短期合并相同查询，按工作区身份、根、远端会话、服务分区，取消不能误伤其他等待者。大型项目限制位置处理及源文件开销，不无条件预热或扫描全仓。用大量文件及重复请求验证进程、尾部引用、失效、耗时，不以微型项目延迟代替大项目数据。

## 规则和归属

- 目标端保留单次导航 v1 的响应结构。批量导航和跨成员 Rust 单查显式请求 `includeSourceHash: true` 以接收新版结果。旧单查不携带此参数，旧端不支持的查询不回退到其他成员。摘要只用于内部对比，不进入模型文本。单次导航的扫描上限沿用旧端可解析的 `location_limit`，不能把未扫描条目计作精确省略数。
- 用户层 CLI 配置 `lsp.enabled` 和 `lsp.trustedRoots` 显式决定哪些根可运行语言服务器。默认关闭，按实际规范根精确匹配。只从目标用户配置文件读取；项目、模型和插件清单不能授予信任。随包服务自动发现，可通过 `servers` 指定服务器列表，使用绝对程序路径、参数数组、规范扩展名。显式列表替代发现。空表、冲突、无效或无可用服务时本地隐藏工具。即使工具可见也需复核目标权限。
- 工具 `LSP` 输入示例 `{"operation":"findReferences","file_path":"src/app.ts","line":5,"character":3}`。另支持 `goToDefinition`、`goToImplementation`、`hover`。输入输出均 1 基 UTF-16，端口和跨设备请求为 0 基。引用包含声明。真实空结果、部分、失败、取消分开；绝对路径与不可读根外结果禁止透传。无可用能力时指引模型在同一成员使用 Outline/Grep/Read，不能把文本候选标成语义引用。内部读取不建立 Edit 的已读依据。
- 工具调度和权限由现有执行器负责。本地应用拥有自己创建的 LSP 管理器，外部注入端口由注入者释放。多目录选择在权限前，选中目标后只能访问该成员。混合项目沿用签名路由，目标 ProjectNativeServer 按 owner 分配管理器，按 workspaceIdentity 或路径及真实 remoteSessionId 隔离。查询调用只传路径和位置，关闭、取消沿用现有协议。目标拒绝、旧版本或过期 attachment 不能改为源端执行。
- 槽位准入时序（不新增授权、协议或持久化，桌面和手机只接收最终结果）：
  ```text
  逻辑根 + 当前规范授权根 → LspManager 登记在途请求 → 解析工程根 → 等待旧槽释放
    → 检查取消、失效和规范根 → 若等待过释放，重新按磁盘定位工程根并重算槽键
    → 同步入槽捕获代次 → ServerSlot 读取并复核原文件 → [Live 最终复核](lsp-live.md)
  ```
  已授权联接从 A 改向已授权 B 后，同一逻辑根的旧槽必须释放，新查询以 B 的授权重新准入；等待期间的改向不能沿用旧授权。单查和批查在容量淘汰、旧授权槽退役和等待关闭后都不能复用等待前的工程根，即使没有收到文件事件。释放后再定位不消耗或重置 Shell 软重试预算。验收：旧槽退出时仅在磁盘新增内层 `go.work`，第一次查询即使用内层依赖。未授权目标仍拒绝，工作区身份、远端会话及其他逻辑根的分区不变。
- `LspManager` 独占 stdio、实例池和文档版本。按需初始化，同实例串行，读当前磁盘、临时打开、请求、关闭文档；声明 `workspace.didChangeWatchedFiles` 并在经实测具备内核即时单句柄递归监视的平台（Windows `ReadDirectoryChangesW`；macOS `FSEvents` 存在合批延迟且未真机实测，Linux 无单句柄递归监视，二者维持保守单次策略）为需监视的复用槽位挂载轻量无保活监视器：
  - 通用忽略表仅排除确定非业务源码的 VCS/工具内部目录（`.git`/`.lcode`/`.idea`，且仅按目录段匹配不误杀同名末级文件），各语言专属依赖与构建缓存目录按服务实际范围精确配置（例如 `typescript`/`react`/`vue` 排除 `.next`/`.turbo`/`node_modules` 并启用 `watchNodeModulesTypes: true`，跳过 `node_modules/.cache` 同时监听类型声明、包元数据、源码入口 `.{ts,tsx,mts,cts,js,mjs,cjs,vue}` 与包目录整目录迁入/移出/替换事件触发整槽失效，启动快照跳过 `node_modules`；`phpantom` 移除无锚点 `vendor` 忽略，按位置/清单精确识别 Composer 依赖目录——工作区根 `vendor/`、同级含 `composer.json` 的 `vendor/` 或根 `composer.json` 声明的自定义 `config.vendor-dir`——在快照跳过但监听其中 `.php`/`.phtml`/`.stub`/`composer.json`/`installed.json`/`autoload*.php` 与目录替换触发整槽失效，若 `composer.json` 声明越出工作区根的本地 `path` 仓库则保守关闭复用，而普通业务目录如 `src/vendor/` 完整纳入快照与热同步；`clangd` 使用锚定到工程根的多段排除 `<serverRoot>/.cache/clangd/` 替代宽泛 `.cache`，确保 `.cache/compile_commands.json`、生成头文件及 `.cache/` 子工程不被误忽略；`gopls` 在源码快照超限或不完整时按[依赖监视规则](lsp-dependency-coverage.md)保守重建，将忽略目录内可能嵌入的 `.go` 及非构建 `.go` 嵌入文件如 `_*.go`/`.hidden.go`/`testdata/**/*.go`/`_*/**/*.go`/`.*/**/*.go` 及工作区内非 VCS 嵌入资源的增删重命名纳入结构失效，跟踪已知源码以区分 `FileChangeType.Created (1)`，并在连接重启/停止时清空 `selfNotified` 避免 300ms 窗口吞事件；`csharp-ls` 仅忽略 `obj`/`bin`；`rust-analyzer` 忽略 `target`；`basedpyright` 忽略 `__pycache__`/`.venv`/`venv`）；Vue 桥接服务对 TS Session 实际解析到的 `node_modules` 类型与源码入口同样登记内存 `stamp`；`Edit`/`Write` 主动调用 `notifyFilesChanged(paths)` 时不因构建目录名跳过匹配源码/清单文件；
  - 工程根与监视根分离：当 `projectRootMode` 将语言服务器启动在子模块目录（如 `project/app/go.mod`）时，文件监视器仍覆盖整个授权工作区根（`project/`），使同工作区内的兄弟本地替换模块（`replace => ../lib`）变更能正常热同步；检查外部替换时同步解析所选 `go.work` 的全部 `use` 子模块目录及其 `go.mod`（兼容空格、制表符与单行/块级括号语法，按各清单所在目录解析目标路径），若工作区内无 `go.work` 还须以只读 `lstat` 检查授权工作区上层祖先是否存在 `go.work`，凡存在越出授权工作区根的本地 `replace`/`use`、上层越界 `go.work`，或清单大小/模块数超过上限、无法完整读取时，一律保守关闭复用并在每次查询后释放；
  - `LspManager` 从工程根解析前持续登记到同步进入槽位，按目标工作区隔离失效判定（含无工程根模式、等待淘汰及等待关闭），不相关工作区的 `invalidate`/`notifyFilesChanged` 不得误中断其他工作区正在解析工程根的查询；登记期间显式失效或工程清单变化拒绝 `source_changed`，不启动新进程、不上报查询成功；若仅因并发非只读 Shell 软失效（`reason: "shell"`）被打断，自动重新解析一次而非直接硬报 `source_changed`；
  - 任何非忽略目录的创建、删除或重命名（监视器无扩展名 `"rename"` 事件或 `notifyFilesChanged` 传入目录路径）均直接触发整槽 `invalidate()`，防止整目录移动后 Go/C# 等复用进程滞留旧索引；
  - 批查完成但未交付时的退出窗口按[软失效重试](lsp-batch-retry.md)丢弃整批再试，不重放部分完成的批次。`Edit`/`Write` 自身回声抑制收敛至 `300ms` 且至多消耗 2 次原子写事件（并在新连接启动或停止时清空，绝不跨连接误吞事件）；单查与批查共用同一套软失效重试与代次对齐引擎（完整覆盖 `ensureConnection`、`flushWatchedChanges`、语义查询、`reuse: false` 的 `disconnect("closed")` 与最终 `validateSource`，统一单次软重试预算且不被 `flushWatchedChanges === "restart"` 或 `hadConnection` 消耗/放大）：当复用连接首次尝试期间收到**非目标文件**的外部依赖迟到监视事件、或收到来自并发非只读 Shell 结束的软失效（`reason: "shell"`）且无活跃写盘 Shell 正在运行、复核目标文件磁盘正文与规范 URI 字节级未变、且若存在 `projectRootMode` 复核工程根未发生变化时，在 `await disconnect`/`assertTargetFileUnchanged` 完成后再次复核 `isOnlySoftInvalidation` 确认期间无显式失效插入，才对齐新代次并在新冷连接上重试一次（单查与批查排队期间同样基于原子快照与软失效复核安全对齐，消除读盘竞态误杀）；目标文件自身修改、工程根变更、显式 `invalidate()`、存在活跃写盘 Shell 或重试后再次变更均立即报 `source_changed`，且排队期显式失效在启动语言服务前前置短路；`ServerSlot` 消除 `pump()` 中的重复 `disconnect("closed")`，先结算 `job.resolve` 再触发 `pump()`，并将单查 `onMeta` 移至 `isResultStale` 之后且向合并等待者透传真实 `reused` 标记。
  - 通过实测验证跨文件引用、重复诊断与 `workspace/didChangeWatchedFiles` 热更新一致性的服务（随包 `typescript`/`react`/`vue`/`yaml`/`xml`/`gopls`/`phpantom`/`rust-analyzer`/`clangd` 及可选 `jdtls`/`csharp-ls`）在受支持平台复用进程（重型与普通服务空闲 5 分钟回收，每 30 秒内存压力巡检在低内存时立即回收空闲槽）；Vue 桥接服务显式处理 `workspace/didChangeWatchedFiles` 以无视同大小/同时间戳碰撞立即失效依赖、在内部文件/目录监视表超过上限时触发保守重载或退出重建（绝不静默复用未受监视的过期索引）；`Edit`/`Write` 变更普通源码文件时通过 `notifyFilesChanged(paths)` 向热槽推送 `workspace/didChangeWatchedFiles` 而不杀进程，使写前后自动诊断复用同一热进程；其中：
  - `csharp-ls` 启动期使用静态求值的临时 `Navigation.csproj`，启用 `invalidateOnStructureChange: true`（启动时有界扫描至多 4096 个 `.cs` 文件，超限则保守降级），新增或删除 `.cs` 文件立即失效重建而非热同步，彻底避免新建文件被静默漏掉返回假 `ok`；
  - `jdtls`（`allowUnversionedPushDiagnostics: true`）在 `flush` 时跳过与即将 `didOpen` 的目标文件相同的 `Changed` 通知，避免同文件编辑触发双次无版本推送竞态；
  - 若变更涉及工程清单/依赖锁文件、监视器溢出/出错、或来自可能写盘的 Shell 执行，则仍调用 `invalidate()`（同一执行 owner 按工作区跟踪未结束的写入，重叠结算或转后台时硬失效，最后一项实际退出才发 `reason: "shell"` 软失效；本地与原生路由透传目标根，根未知时保守通知整个 owner）在下次查询前重建进程；由 POSIX AST 严格证明为纯只读的 `Bash`/`BashBatch`（含 `java`/`javac`/`gradle`/`dotnet`/`dart`/`go`/`rustc`/`cargo` 纯版本探查与不带参数或仅带 `-l` 的 `jps` 进程探查；会加载项目启动配置的 `mvn` 版本查询和可显示应用或 JVM 参数的 `jps` 不授予只读免审批）及只读 `Git ls-remote` 显式标记 `readOnly: true`，不触发 `withLspInvalidation` 驱逐热进程（本地 `AppAdapters` 与跨项目/远端 `ProjectNativeServer` 保持一致）。
  - `basedpyright@1.40.2` 实测在 `didClose` 后会将已关闭文件从跨文件引用索引剔除且快速重开可能跳过 `publishDiagnostics`，故保持单次进程（同文件批查仍通过 `queryBatch` 复用单进程单次 `didOpen`）。`dart`（待真机验证热同步）采用保守策略：在受支持监视平台仅在只读期复用、任意源码变更即 `invalidate` 重启；未受支持平台及显式 `lsp.servers` 维持逐次释放。
  - `hover` 过滤宿主机 URI 或普通绝对路径后，若只剩占位符、空代码围栏或正文清空则返回 `status: "partial"` 与 `reasons: ["scope_filtered"]`，不伪装为 `empty`；正文非空但发生绝对路径脱敏时同样标记 `scope_filtered`；共享脱敏函数 `redactLspDiagnosticText` 采用上下文/定界符感知扫描，统一覆盖：(a) 引号（`"..."`/`'...'`）、反引号（`` `...` ``）与尖括号（`<...>`）内的绝对路径或 URI（含停用词、无扩展名末段、超 5 词路径、特殊扩展名）；(b) `file://` / `file:/` / `jar:file:/` 及通用 `scheme://` URI 内含空格、括号、花括号、撇号的路径段；(c) 编译器/CLI 参数前缀路径（`-I/path`、`-IC:\...`、`-L/path`、`-F/path`、`-isystem/path`）、Windows 单反斜杠根路径（`\Users\...`）、双反斜杠/JSON 转义路径（`C:\\Users\\...`）及 `~user/`、`~\` 主目录路径；(d) 路径段中的撇号（`O'Brien`）、逗号/分号（`Doe, Jane`）、花括号（`{tenant}`）、含空格的平衡括号（`Project (Copy)`、`[my group]`）、`-`、含点目录（`node.js projects`）与全角括号（`项目（秘密）`）；(e) 中文紧邻绝对路径及全中文多段无扩展名路径（如 `找不到/home/alice/a.ts`、`找不到/用户/项目/秘密目录`，同时保留 `输入/输出` 等普通中文斜杠词）、XML/JSX 闭合标签（如 `</summary>`）与无空格行注释（如 `//comment`、`//go:embed`，不误替换为 `/[path redacted]`），且不跨空格吞噬后续 `@scope/pkg` 或 `./relative` 片段；`discovery.ts` 回退 `stderr` 告警亦统一经 `redactLspDiagnosticText` 脱敏；无配置 JS/TS 推断项目若目标位于被排除目录（隐藏目录、`dist`/`build` 等），亦标记 `scope_filtered` 而非静默返回完整结果。
  - 上限、失败分类、故障和关闭验收按方案第 6 和 9 节。只读查询与任何后续文件编辑分开授权。只读协议不允许语言服务器通过客户端执行编辑或命令。

```mermaid
sequenceDiagram
 participant T as 工具执行器
 participant R as 已选项目成员
 participant L as 目标 Agent LspManager
 participant S as 语言服务器
 T->>R: 权限通过，绑定 owner / callId 与身份
 R->>L: 校验配置、根、能力与取消信号
 L->>S: 按需 initialize，再 didOpen 和语义查询
 S-->>L: 结果或错误
 L->>S: didClose 或回收失效连接
 L-->>T: 有界结果，过期调用丢弃
 T->>T: 会话一次记录，桌面增量或手机快照恢复
```

## Rust 工程加载状态

```text
目标连接 experimental/serverStatus → 等待 quiescent → 原查询（包括诊断、调用层级和影响分析）
  → 复核本次工程状态、源版本及代次 → 有界 LspResult → 会话和模型
```

- 仅内置 rust-analyzer 的连接持有当前工程健康状态，复用时按最新就绪通知更新；重载、切换工作区、断开连接均不继承。就绪仅代表结束加载。warning（含 Cargo 元数据或依赖未能加载）保留已有结果和空集合，但 `status: partial`、`reasons` 合并去重 `rust_workspace_incomplete`，保留原 `truncated`、`omitted` 和源码摘要。error 仍为不可用，后续 ok 清除警告。查询进行中再次加载不能提交虚假的完整结果。非 Rust 行为不变。
- 协议只传固定原因，不转发服务器原文、依赖源、路径或环境。旧原生调用端按已有 `scope_filtered` 降级并保留 partial。桌面连续投递和手机重放使用同一结果，不从当前本机猜测历史工程状态。卡片提示检查工具链和 Cargo 依赖，模型在不完整时应以同成员 Grep / Read 交叉验证，不能把空列表当作未使用或无错误。不得用文本命中替代语义位置。
- 依赖获取由[本机语言服务器设置](lsp-settings.md)统一管理；模型不应要求用户在会话中选择清单、确认下载或执行依赖命令。后台处理期间继续返回真实的部分结果，不阻塞或重放本次查询。
- 验收：模拟 warning → ok、复用中途告警和 error，覆盖空/非空、已有截断、组合查询、旧协议和敏感告警原文隔离；真实缺依赖 Cargo 工程及本地双 crate 健康工程对照。

## 已知非完备工作区降级（`workspace_incomplete`）与可信边界

- 对因离线隔离或异步后台索引导致跨文件图谱天然不完备的内置服务——`csharp-ls`（临时无 NuGet 工程）、`clangd`（异步 `--background-index` 无就绪屏障）——在跨文件完备性操作（`findReferences`、`impact`、`goToImplementation`、`incomingCalls`、`outgoingCalls`、`supertypes`、`subtypes`、`workspaceSymbol`）上统一保留已命中位置并标为 `status: "partial"`、`reasons` 合并去重 `workspace_incomplete`（不误伤单文件 `diagnostics`、`documentSymbol`、`hover`、`goToDefinition`、`goToTypeDefinition`）。
- 对 `jdtls`（开启离线多模块 Maven 导入与 `ServiceReady` 就绪屏障），按连接实际导入健康度、外部依赖完整性与文档归属动态判定完备性：当原生 `m2e` 导入完成、`language/status` 已达 `ServiceReady`、`ProjectStatus` 未报错且当前文档未产生 JDT 非项目文件诊断（代码 `16` / `is a non-project file, only syntax errors are reported`）时，返回真实 `ok` 或 `empty`；一旦因本地仓库缺失外部父 POM、生命周期核心插件或外部 `<dependency>` JAR 而处于合成工程降级模式（`preparedWorkspaceIncomplete`）、冷导入超时未达 `ServiceReady`、`ProjectStatus` 告警/出错，或文档被 JDT 判定为非项目文件（仅报告语法错误），则将除纯单文件语法符号树 `documentSymbol` 外的全部查询（含返回大量未解析类型报错的非空 `diagnostics`、`hover`、`goToDefinition`、`goToTypeDefinition`、跨文件查询及 0 命中的 `empty` 结果）一律降级为 `status: "partial"`、`reasons` 合并 `workspace_incomplete`，杜绝把缺第三方 JAR 造成的连锁编译报错误判为业务代码缺陷，也杜绝非项目文件仅语法无错或漏报空结果冒充完整工程结论。
- 协议与端侧呈现：新增固定原因枚举 `workspace_incomplete`（不透传服务端私有原文）；旧 v1 原生调用端（未传 `includeSourceHash`）自动按已有 `scope_filtered` 降级并保留 `partial`；跨项目原生路由对 `.java`/`.cs`/C/C++ 单查同步携带 `includeSourceHash: true` 以保留精确原因；桌面/Web 卡片展示工作区索引或工程依赖不完整提示；模型输出附加 `guidance`，明确“正向命中可用，但空结果/部分结果不证明全仓无引用，未解析导入/类型诊断可能源于本地未缓存的外部依赖（如 Maven/NuGet 包）而非项目代码缺陷；依赖下载由本机设置管理，不得在会话中请求下载授权或自行拉取依赖，删代码或改公共签名前须在同成员用 `Grep` 与 `Read` 复核”。

## 无配置 JS/TS 项目的反向查询

随包 TypeScript 服务在没有工程配置时依赖打开的文件推断项目。仅对需要跨未打开文件反查/全局检索的操作（`findReferences`、`impact`、`incomingCalls`、`goToImplementation` 与 `workspaceSymbol`）补充临时文档，不在用户目录生成配置或持久化索引。`goToDefinition`、`goToTypeDefinition`、悬停、诊断、`documentSymbol`、`outgoingCalls`、`supertypes`、其他语言与显式配置的服务器不扩大读取范围。在同文件 `queryBatch` 中，对无配置 TypeScript 采用两阶段作用域隔离（共用单次读盘与单次主文档 `didOpen`/`didClose`，结果按原输入顺序写回）：阶段 1 仅打开主文档执行所有非推断操作（确保 `diagnostics`/`hover`/`goToDefinition` 不受同批内 `workspaceSymbol`/`findReferences` 影响，与单查 100% 一致）；阶段 2 再统一打开一次辅助文档执行全部推断操作（保持推断操作间顺序无关，并仅对推断操作附加覆盖原因）。目标文件从所在目录到规范工作区根已有 `jsconfig.json` 或 `tsconfig.json` 时，项目成员完全交由服务器决定。

```text
目标 LspManager 同槽串行 → 打开主文档（唯一诊断目标）→ 有界选择并打开同项目源码
  → 原生引用 / 影响 / 调用者请求 → 逆序关闭辅助文档及主文档 → 复核源文件与代次
```

- 仍在整个祖先链优先检查显式工程配置；没有配置时，以最近的 `package.json`、`.git` 或工作区根为补充范围，不跨入其他独立包和仓库。配置路径是链接、目录等非普通文件时，不猜测配置内容或扩大读取，返回 `partial/scope_filtered`。协议写入超限使连接失效，不能留下可复用的半开文档。
- 查询沿用该槽位的版本、授权根、取消信号和请求期限。仅临时持有规范根内同一服务识别的普通 UTF-8 源文件，优先目标目录与同目录树，跳过隐藏项、依赖与构建产物、压缩脚本、链接和独立配置子树。最多检查 2048 个目录项、64 个目录，尝试 64 份额外源码，合计最多 2 MiB。不跟随目录链接，不通过文本匹配伪造引用。只有主文档可接收本次诊断。结束、失败和取消都释放本次打开的文档，连接失效交给原槽位回收；下一次重新读取，不复用旧快照。
- 有效范围内触发扫描、文件数或字节预算时保留已得位置，标记 `partial/request_limit` 和 `truncated`；不能可靠确认项目边界或候选不可读时标记 `partial/scope_filtered`。合并原有原因，`omitted` 不估算未查询位置。沿用原端口与旧端投影，不改变桌面连续投递和手机快照回放。`ok` 仍不承诺覆盖动态引用、其他项目或被排除的产物。
- 验收：真实服务器从未打开过调用方的 `.mjs` 定义首次反查得到声明、两个导入和两个调用；从调用点反查及影响分析一致，调用层级含两个调用者，同名无关函数不混入。增删改调用方后下一次查询反映新内容。协议夹具覆盖嵌套配置、非目标服务和操作、链接边界、超限降级、取消与失败清理；已有配置的大项目保持原路径。

## 验收

远端能力探测遵守父会话、子任务和当前工具集合的共同授权。自定义 profile 显式列出 LSP 也不能扩大父会话的授权。两种 Explore 搜索分支都按已注册的工具生成描述。分组模式沿用 Read 和 Outline 的基础工具规则，LSP 在准入时只出现一次。已关闭的原生 owner 拒绝迟到请求，重复关闭和取消幂等。关闭超过预算时保留 LSP 资源句柄并返回未完成，下一轮等待原任务或重试失败的清理。外部修改依赖后的第一次查询必须反映新内容或明确报告失效。

设置与查询的验收分别见[桌面设置](lsp-settings.md)、[热更新](lsp-live.md)、[诊断](lsp-diagnostics.md)、[编辑反馈](lsp-edit-feedback.md)和[层级](lsp-hierarchy.md)。仅在服务器、平台和构建产物实际验证后记录该组合通过。未增加重命名、Code Action 或任意服务端命令，写入仍须经原权限、已读校验与变更确认。

直接验证已构建的 CLI：`node --test apps/lcode-cli/packages/cli/scripts/lsp-bundle.test.mjs`。大型工作区：`node --import tsx --test apps/lcode-cli/packages/adapters/src/lsp/large-workspace.integration.ts`。后者生成 1200 个引用文件，校验末尾文件可直接跳转、批量并发查询、引用扫描上限、依赖改动后的位置与类型，不将测量时间作为硬阈值。

## 离线语言包与目标端发现

`bundledServers` 负责定位随包资源。标准 CLI 和桌面 Agent 的 CJS 构建以 `lcode.cjs` 所在目录为根；开发态 ESM 从适配器模块相对定位同级 `cli/dist`。两者均不从工作区或当前工作目录查找服务。单文件 SEA 仍跳过随包发现。

构建验收：用生产 esbuild 插件分别打包 `adapters/src/lsp/discovery.ts` 和 `adapters/dist/lsp/discovery.js`，CJS 不产生 `empty-import-meta` 或携带开发路径，ESM 保留模块相对定位。不全局改写模块 URL，也不关闭警告。在独立工作区运行实际 `lcode.cjs`，验证内置服务发现和语义查询。

P0：标准 CLI 目录、桌面及远端沿用 `packages/language-servers`。构建期锁定版本、来源、许可和摘要，按目标 OS/CPU 选择原生程序（Windows、Linux、macOS 各 x64/arm64；远端仅后两种系统），保留可执行位与附属文件。禁止把构建机平台冒充目标。发行缺失或校验失败应中止并指出资源，单文件 SEA 不承诺自动内置。清单是构建输出，不允许把项目配置当作可执行命令。`lsp.servers` 存在时仍完全替换默认集合（包括空表）；否则随包服务和目标用户离线包合并，缺失或损坏的单包不影响其余服务。发现不启动服务，运行期间不下载或安装工具链。

P1/P2：增加随包 `yaml`（`.yaml`/`.yml`，基于锁定 `yaml` CST/AST 解析器离线打包，等长兼容 Spring Boot / Maven `@prop.name@` 资源过滤占位符且保留原始标量预览与精确 UTF-16 坐标，提供语法/重复键/未解析别名诊断、层级 `documentSymbol`、`&anchor` ↔ `*alias` 定义跳转与引用查找、完整键路径 `hover` 及有界 `workspaceSymbol`）、随包 `xml`（`.xml`/`.xsd`/`.xsl`/`.xslt`/`.pom`，离线打包纯 Node UTF-16 XML 1.0 + Maven POM / MyBatis 语义分析器，提供标签不匹配/未闭合/重复属性/非法实体与重复 Maven `<dependency>` 诊断、层级 `documentSymbol`、Maven `${property}` ↔ `<properties>` 与 MyBatis `refid`/`resultMap` 定义跳转和引用查找、`hover` 及有界 `workspaceSymbol`）、PHPantom、gopls、rust-analyzer 和 clangd。gopls 的模块和工作区 vendor 选择交给本机 Go 默认规则，忽略目录内的实际 Go 依赖变更按[依赖监视规则](lsp-dependency-coverage.md)使槽位失效。Go/Rust 使用目标设备已有工具链和缓存，禁止自动补依赖，Rust 默认关闭构建脚本、过程宏与保存检查，但开启原生内存语义诊断（`diagnostics.enable: true`）；clangd 随附版本匹配的内置头，限定线程和索引，完整语义仍取决于项目编译参数。工具链或索引未就绪不得冒充完整的空结果。离线选项不等价于系统网络沙箱。

Monorepo 子工程根定位：对 Java（`projectRootMode: "java"`，在规范工作区根内选取**最外层祖先 `pom.xml`** 以一次加载完整多模块聚合工程，无 `pom.xml` 时回退最外层 Gradle 清单或工作区根）、Rust（`Cargo.toml`，优先按最近包的 `cargo locate-project --workspace --frozen` 确认所属工作区，不由外层清单覆盖内层独立工程）、Go（优先**最近** `go.work` 以与 `go list`/`go build` 保持一致，其次最近 `go.mod`）和 C/C++（`compile_commands.json`、`build/compile_commands.json`、`.cache/compile_commands.json` 或 `compile_flags.txt`，允许指向规范工作区根内普通文件的软链接；当命中的编译数据库位于 `.cache/` 时启动 `clangd` 自动附加 `--compile-commands-dir=<dir>` 使 `--enable-config=false` 下仍正确生效），启动语言服务前从目标文件所在目录向上扫描至规范工作区根（不越出可信根，不跨越越界符号链接），将命中的子工程目录作为服务的 `cwd`/`rootUri` 与槽位键的一部分；返回给调用方的相对路径仍统一相对工作区根归一化，连接状态事件仍汇报工作区根。

内置 Rust 根定位的顺序与边界：

```text
目标 LspManager 校验规范授权根 → 目标文件向上找到最近的普通 Cargo.toml
  → 子目录清单由已发现的本机 Cargo 离线定位 → 校验返回清单的规范路径与授权范围
  → ServerSlot 以实际工程根分槽；软重试沿用同一路径复核，归属变化则拒绝
```

只对 Rust 查询调用固定绝对路径、参数和有界输出的只读定位命令；`LspManager` 在已有的根解析集合内限制并发定位（不超过单槽准入上限），关闭时取消并等待定位结束；不开启自动安装、构建、依赖获取或持久缓存。不因 Cargo 结果扩大授权或把根外位置返回模型。无清单时仍用授权根；定位失败、越界或结果不合法时退回最近包，不猜测外层工程；取消不可降级。无工具链的适配器夹具按最近工作区清单回退。验收：外层排除内层独立 workspace 时，离线 Cargo、Hover、定义、引用和 E0308 诊断一致；排除的独立包不得强行并入父工作区。

连接诊断可观测性：`LanguageConnection` 保留最近至多 4 KiB 的有界 stderr 环形缓冲，仅在进程异常退出、启动或初始化失败时写入本地受控诊断回调，绝不透传至模型内容或会话记录。`LspManager` 通过受控 `onLifecycleEvent` 发出低基数结构化事件：`lsp.server.started`（`serverId`/`initDurationMs`/`reuse`）与 `lsp.server.evicted`（`serverId`/`reason`）不含任何路径或命令正文；`lsp.server.stderr`（`serverId`/`code`/有界尾部摘要）在写入本地日志前经 `redactLspDiagnosticText` 脱敏绝对路径、UNC 路径与带协议 URI，由本地 `AppAdapters` 与跨项目 `ProjectNativeServer` 统一接入，避免把进程 stderr 误标为 `lsp.config.invalid`。`LSP` 工具完成时附加 `ToolExecutionTelemetry`（`backend: "lsp"` 与 `detail.kind: "lsp"`，记录 `operation`、`queryCount`、`serverId`、`reused`、`status`、`batchMode`），不修改 `LspResult` 线协议与模型 JSON 输出。

提示词分工契约：共享执行引导（`FOCUSED_EXECUTION_PROMPT`）、会话指导（`buildSessionGuidanceSection`）与 `LSP` 工具说明在保持 KV-Cache 前缀稳定且不重复 `LSP` 参数说明的前提下，明确区分 `Outline`（快速单文件骨架与目录定义搜索）、`LSP`（可用时优先替代 `Grep` 执行语义引用、影响范围、实现、调用层级、悬停类型与单文件诊断，并纳入只读并行批处理）与 `Grep`（字面量/正则/配置/文档或降级路径），并明确可信边界：**LSP 正向命中可作语义依据，但 `empty`、`partial` 或单文件无诊断报错绝不能当作“全仓无引用或全仓无编译错误”的排他证明，删符号或改公共签名前须结合 `Grep` 与 `Read` 交叉核验**。

Rust 的 `cargo.sysroot` 不能在缺源码时保持默认 `discover`：上游会自行运行 `rustup component add rust-src`。禁用 rustup 工具链自动安装；只在已授权工程的 Rust 连接启动时探测，设置或能力查询不派生工具进程。优先使用有效的本地绝对 `RUST_SRC_PATH`，否则在该工程用已发现的绝对 `rustc --print sysroot` 有界只读定位 `lib/rustlib/src/rust/library`。确认 core、alloc、std 源文件后才启用显式 `sysrootSrc`，初始化与 workspace/configuration 须一致；配置只属于本次连接。未找到或探测失败时设 `sysroot: null`，保留项目符号与诊断，但单查、批查均标 `partial/rust_workspace_incomplete`，不能把未知类型当作无错。取消必须终止探测。验收：临时工程中 `String::len()` 赋给 i32 的诊断与离线 Cargo E0308 一致。缺源码的回归必须验证不会新增 rustup 组件。

P3：Volar 与固定版本的 Vue TypeScript 插件复用随包 SDK，关联进程属于同一工作区槽位，桥接仅允许 Vue 语义协议；不得转发任意服务端命令或编辑。打开、查询、取消、异常或关闭须释放关联资源。纯 TS 查询不启动 Volar。

P4：目标用户在 `~/.lcode/language-servers` 下离线放置 Java/JDT LS 和 C#/csharp-ls，或通过[本机设置](lsp-settings.md)明确安装语言包和私有 SDK。不修改系统设置，不默认分发或下载这两套运行时。自动发现时 `lsp.disabledServers` 排除指定服务，保留状态探测。缓存、项目导入和索引不能跨工作区、远端会话混用。

P5：实例池槽位上限按宿主机总内存自适应伸缩并设置重型服务（`heavy: true`）子上限：`< 8 GiB` 为 `4 / 2`、`8–16 GiB` 为 `6 / 3`、`16–32 GiB` 为 `8 / 4`、`>= 32 GiB` 为 `12 / 6`（支持 `LCODE_LSP_MAX_SERVERS` 与构造选项覆盖以便单测确定性验证）。重型槽满时优先淘汰最久未用的空闲重型槽，不误杀轻量 `tsserver`；沿用同槽串行、空闲淘汰、过期代次丢弃与低内存压力只回收空闲连接。Windows 上通过外部依赖变更与 `workspace/didChangeWatchedFiles` 热更新验证的内置与可选服务按上述策略复用（空闲 5 分钟回收，30 秒低内存巡检即时回收空闲重型槽）；macOS 与 Linux 未内置自监视的服务保持保守策略。无后台预热。控制新增 Windows x64 压缩体积约 100 MB，记录实测口径，不把归档体积当成安装包增量。

```text
用户启用 + 根信任 → 目标 owner 读取本机资源 → 发布可用扩展名
已授权查询 → LspManager 按身份/会话/根/服务选槽 → 按需启动与就绪 → 查询 → 关闭文档/回收
取消、失效或 owner 关闭 → 丢弃迟到结果，释放同槽子进程；桌面连续投递与手机重放沿用同一结果
```

验收：覆盖显式替换、信任拒绝、缺包降级、错误平台和不完整资源；真实目标端检查定义、引用、实现和类型（按能力）、依赖变化、取消、冷启动与内存压力回收。覆盖 Vue 模板到脚本、Go 隐式实现、Rust trait、PHP 接口、C++ 头文件及可选包单独安装与共存。六目标资产验证、真实运行和最终安装包验证分别记录。

## Python 实现定位

Python 的 `goToImplementation` 由随包语言服务器原生处理。使用 Python 抽象基类和显式继承的 `Protocol` 方法验证两个跨文件实现、精确行列和无关同名方法排除。保留对自定义服务器能力的检查。使用同一查询端口、进程所有者、取消和结果过滤规则。资源清单、CLI、桌面与远端打包同步切换到通过验收的服务，继续验证外部修改后的类型更新。性能记录包含 Python 单次进程的启动、查询和回收耗时。

随包 Python 服务固定 `basedpyright@1.40.2`。首次跨文件查找引用和实现时，等待本次打开的文件 URI 和版本对应的 `publishDiagnostics` 通知，通知正文不进入会话。查找实现时，按定义 URI 与起始位置排除服务返回的接口声明。等待、查询与排除声明共享请求期限，取消和连接退出会释放等待者。自定义服务按自身声明的能力处理。
