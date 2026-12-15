# JDT LS、csharp-ls 与 Dart SDK 可选语言包

沿用[语义导航](lsp-navigation.md)的信任与生命周期。可选包和 SDK 不进入默认安装包。每台实际执行查询的设备都要单独准备；本机安装不能替代远端。用户显式配置 `lsp.servers` 时不发现任何可选包。

## 桌面安装

仅[本机设置](lsp-settings.md)接受明确点击，不从状态查询、CLI 导航、项目或远程自动安装。Host 按固定平台/架构下载官方归档，核对内置摘要后才解压。离线导入只接收相同的原始归档并校验；保留源和许可。优先使用兼容的系统工具链，否则查找 `~/.lcode/language-servers/runtimes/jdk`（macOS 为其下 `Contents/Home`）、`runtimes/dotnet` 或 `~/.lcode/language-servers/dart/dart`。由 LCode 安装的 SDK 仅供语言服务使用，不要求管理员权限，不运行安装脚本，不修改 PATH、环境变量或项目文件。

安装以当前用户语言包目录为互斥范围；同一时间只接收一次变更。下载与暂存不持有配置文件锁；发布时拒绝目录链接、未知来源的既有目录和不兼容配置。更新固定到本版指定的包，替换失败恢复旧包；卸载语言包需确认并保留系统及私有工具链；托管在 `runtimes/jdk` 或 `runtimes/dotnet` 下的私有 SDK 可单独确认移除以释放空间（尤其在系统已安装兼容 JDK / .NET SDK 后自动切换复用系统工具链时）。验证网络失败、摘要错误、重入、目录冲突、临时文件清理和平台选择。只读探测分别报告包是否完整、SDK 版本、SDK 来源（`system` 系统环境复用 / `managed` 用户目录托管）及是否存在托管包或托管运行时，不暴露程序路径。

## 制备与安装

在制备机下载下列原始文件到同一输入目录，只需要所选语言的文件。桌面「离线导入」选择此目录，依赖仍单独安装。制备脚本不联网，使用 Node 24、`tar` 和（非 Windows 制备 C# 时）`unzip`；Windows 使用系统 `tar.exe`。归档、版本、许可证和 SHA-256 固定在 `packages/shared/src/node/lspPacks.ts`，校验不符或制备输出已存在时失败，不覆盖现有安装。

依赖版本固定为 [Azul Zulu OpenJDK 21.54.201 CA](https://api.azul.com/metadata/v1/zulu/packages/?distro_version=21.54.201&java_package_type=jdk&include_fields=sha256_hash,size)、[Microsoft .NET SDK 10.0.405](https://builds.dotnet.microsoft.com/dotnet/release-metadata/10.0/releases.json) 和 [Google Dart SDK 3.14.3](https://dart.dev/get-dart/archive)，分别使用 SHA-256、SHA-512 和 SHA-256。Java 与 C# 按 Windows、macOS、Linux（含 musl）的 x64/arm64 选择；Dart 按官方发布的 Windows、macOS、Linux（glibc）的 x64/arm64 选择（Linux musl 无官方二进制，明确返回 `unsupported`）；其他目标不自动安装。仅用户点击时下载，保留归档自带许可。下载上限 512 MiB/文件、15 分钟/文件，解压上限 4 分钟。离线手工放入的非托管目录不允许从页面替换或卸载。

| 语言           | 官方输入（保留文件名）                                                                                                                                                                                                                       | 目标已有工具链                                                            |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Java           | [JDT LS 1.58.0](https://download.eclipse.org/jdtls/milestones/1.58.0/jdt-language-server-1.58.0-202604151538.tar.gz)，[EPL-2.0 许可](https://raw.githubusercontent.com/eclipse-jdtls/eclipse.jdt.ls/v1.58.0/LICENSE)（另存为 `JDT-LICENSE`） | JDK 21 或更高版本                                                         |
| C#             | [csharp-ls 0.28.0](https://api.nuget.org/v3-flatcontainer/csharp-ls/0.28.0/csharp-ls.0.28.0.nupkg)，[MIT LICENSE](https://raw.githubusercontent.com/razzmatazz/csharp-language-server/72671fc7fa810c158864e72485db68e8b9b25c3d/LICENSE)      | 同一安装中的 .NET 10 SDK 和 Microsoft.NETCore.App 10.0，只有 Runtime 不够 |
| Dart / Flutter | `dartsdk-<windows\|macos\|linux>-<x64\|arm64>-release.zip`（Google Dart SDK 3.14.3，归档内置 `dart-sdk/LICENSE` 与 `language-server` 快照）                                                                                                  | 独立 Dart SDK 或含缓存 Dart SDK 的 Flutter SDK（缺省可由一键安装托管）    |

```sh
node scripts/optional-lsp/prepare.mjs all ./downloads ./language-servers
```

`all` 可换为 `java` 或 `csharp`。把输出中相应的完整子树（含许可、插件、运行依赖和配置模板）离线复制到目标用户的 `~/.lcode/language-servers/java/jdtls/` 或 `~/.lcode/language-servers/csharp/csharp-ls/`。不要放入项目，也不要从项目中加载命令或运行安装脚本。转交前核对上游附带的第三方许可；工具不重新打包 JDK 或 .NET。删除对应子树即可卸载。沿用已有的用户级启用、根信任和配置生效周期。

## 运行边界

```text
目标端 discovery → optionalServers(root, env) 只检查文件 → 合并可用扩展名
合规查询 → LspManager 获槽 → projectRootMode 定位工程根 → prepare 创建隔离临时配置与工作区专属持久化 -data 缓存
  → 启动与 ServiceReady 就绪屏障 → 请求 → 释放临时配置（保留 -data 索引缓存，并发冲突自动回退临时 -data）
```

- 优先检查目标用户的 `JAVA_HOME` 和 `DOTNET_ROOT`，再检查 `PATH` 中的绝对目录，以及基于环境变量推导的本机常见系统/用户级工具链目录（如 SDKMAN `~/.sdkman`、JetBrains `~/.jdks`、Scoop、Windows `Program Files` 下各主流 JDK 发行版与 `dotnet`、macOS `/Library/Java/JavaVirtualMachines` 与 `~/Library/Java/JavaVirtualMachines` 及 Homebrew、Linux `/usr/lib/jvm` 与 `~/.dotnet` / `/usr/share/dotnet`，多版本按高版本优先筛选），最后才回退 `~/.lcode/language-servers/runtimes/`，解析真实路径。发现不调用 `java` 或 `dotnet`，不创建索引；缺包、关键文件不完整或工具链不兼容只隐藏相应语言。制备时校验完整归档，运行时结构检查不代替可信分发或运行时健康检查。
- 临时运行配置与缓存严格按工作区隔离，不跨工作区或远端会话混用。没有单独的状态库、设备协议或界面投递路径。启动和查询失败沿用 `LspManager` 的错误，不在后台修复、恢复依赖或切换目标。
- Java 探测 `plugins/` 下满足前缀匹配且非空的 `org.eclipse.equinox.launcher_*.jar`、`org.eclipse.jdt.ls.core_*.jar`、`org.eclipse.osgi_*.jar`（不硬编码构建时间戳文件名），在可信工作区根内按**最外层祖先 `pom.xml`**（无 Maven 清单时依次取最近 Gradle 设置根、最外层 Gradle 构建文件或工作区根）定位多模块聚合工程根（`projectRootMode: "java"`）：
  - **离线多模块 Maven 导入、零依赖合成 `<linkedResources>` 兜底与安全边界**：当目标机本地 Maven 仓库已缓存生命周期核心插件（`maven-resources-plugin`、`maven-compiler-plugin`）及外部父 POM 时，开启原生 `m2e` 离线导入（`java.import.maven.enabled: true`、`java.import.maven.offline.enabled: true`、`java.autobuild.enabled: true`、`java.configuration.updateBuildConfiguration: "automatic"`、`defaultMojoExecutionAction: "ignore"`、`notCoveredPluginExecutionSeverity: "ignore"`，并关闭 Aether `_remote.repositories` 镜像来源强校验以复用任意镜像已缓存 JAR）；当目标机尚未执行过 Maven 拉包（本地仓库为空、缺生命周期插件或外部父 POM）或为禁用脚本求值的多模块 Gradle 工程时，自动在隔离目录生成基于 `<linkedResources>` 的合成多模块 Eclipse 工程（挂载前按真实路径拒绝指向工程根外的源码目录，包括生成目录和兜底 `src`；挂载各模块的 `src/main/java`、`src/test/java`、注解生成目录及本地已缓存依赖 JAR，编译输出留在隔离目录，零文件写入用户 Git 工作树或空 Maven 仓库），若任意模块 `pom.xml` 声明了尚未落盘的外部父 POM 或外部三方依赖 JAR，则对除 `documentSymbol` 外的全部语义与诊断查询（含非空 `diagnostics`、`hover`、`goToDefinition`、`goToTypeDefinition` 及跨文件查询）统一诚实标记 `status: "partial"` 与 `reasons: ["workspace_incomplete"]`。全程保持 Gradle 导入与包装器禁用（`gradle.enabled: false`、`gradle.wrapper.enabled: false`）并禁用源码与快照远程拉取（`maven.downloadSources: false`、`maven.updateSnapshots: false`、`eclipse.downloadSources: false`）；
  - **本机 Maven 配置与本地仓库自动发现**：保持 `-Duser.home`、`HOME`/`USERPROFILE` 等环境变量隔离在每次启动的独占临时目录，同时只读探测目标用户的 `~/.m2/settings.xml`（或默认 `~/.m2/repository` 的只读离线映射配置）以及 `M2_HOME` / `MAVEN_HOME` / `PATH` 中 `mvn` 对应的 `<mavenHome>/conf/settings.xml`（兼容 Maven 3 与 Maven 4 目录布局），注入 `java.configuration.maven.userSettings` 与 `globalSettings`；通过 `-Djava.import.generatesMetadataFilesAtProjectRoot=false` 将 `.project`/`.classpath`/`.settings` 重定向至 `-data` 元数据区，不污染用户 Git 工作树；按宿主内存自适应设置 JVM 堆上限（`>= 8 GiB` 用 `-Xmx2G`，否则 `-Xmx1024m`）并在 Windows 关闭 ZIP 内存映射锁；
  - **按工作区与导入模式隔离的持久化 `-data` 缓存与索引自动重建**：在 `~/.lcode/language-servers/java/.cache/<sha256>/data` 下按规范工程根、语言包配置路径、工作区身份（缺省使用工作区根）、远端会话标识与导入模式签名（原生 `m2e` 与合成 `synthetic:<jarSetHash>` 严格分桶）持久化 JDT LS `-data` 工作区索引，通过进程 PID 锁文件保证单实例独占并在连接关闭后保留索引以加速后续热重启（仅持锁方释放自己的锁。遇到已有锁（含遗留锁）不按 PID 抢占，直接回退至独占临时 `-data` 并在退出时清理）；当 Maven 依赖下载完成使导入模式由 `synthetic` 切换为 `m2e`（或合成工程可用 JAR 集合变化）时，切换到对应的 `-data` 目录，并仅在取得旧目录的独占锁后清理同身份、同会话的陈旧缓存，触发 JDT LS 重新导入（卸载 `jdtls` 语言包时同步清理 `java/.cache`）；
  - **`ServiceReady` 索引就绪屏障、LSP4J 协议兼容、缺依赖反向语义恢复与类型跳转降级**：`didOpen` 前有界等待 `language/status` 通知到达 `ServiceReady`（冷导入上限 `25s`，已就绪连接 `0ms` 直通）；兼容 Eclipse LSP4J Gson 省略 `result: null` 的合法响应帧（`{"jsonrpc":"2.0","id":N}` 按 `result: null` 处理，不误判为 `protocol_error` 杀进程）；当工作区缺少外部 JAR 导致 `goToTypeDefinition` 遇到未解析类型返回 JSON-RPC `error` 时，自动降级为结构化 `status: "partial"`、`reasons: ["workspace_incomplete"]` 空位置结果而不抛 `server_error` 或销毁热连接；当 `jdtls` 处于缺依赖不完整工作区且某方法的参数/返回类型含未解析外部类导致 JDT `SearchEngine` 对 `findReferences`、`impact`、`incomingCalls` 或 `outgoingCalls` 返回 0 条跨位置命中时，在授权工作区内执行有界候选定位（至多 256 个 `.java` 文件、24 个候选调用点）并逐一通过 JDT LS 自身的 `textDocument/definition` 严格核验其语义定义确实指向目标声明后才纳入结果（绝不把未经编译器绑定的纯文本同名命中混入语义结果），同时维持 `partial` + `workspace_incomplete`。
- C# 用独立的临时解决方案和 SDK 工程引用工作区源码，避免加载项目提供的 MSBuild 脚本、分析器和生成器，不执行还原或编译；启动前仅通过只读文本扫描工作区 `.csproj` 推断安全白名单内的 `<TargetFramework>`（如 `net8.0`/`net9.0`/`net10.0`，缺省回退 `net10.0`）。离线设置不是操作系统级网络隔离，仅在可信根使用。

## 验收

升级 JDT LS 时要用最低目标 JDK 实际启动。1.62.0 的启动脚本接受 Java 21，但随包 `org.eclipse.core.filesystem` 要求 Java 25，导致 Java 21 初始化退出。

单元测试覆盖无包、单包、共存、损坏、无 SDK、旧 JDK、路径回退、离线设置和隔离清理；制备测试覆盖摘要错误和拒绝覆盖。真实验收在临时根准备两种语言，检查定义、引用、实现、悬停、依赖变化和退出后的清理。不以夹具结果代替真实平台或发行验证。

```sh
node --import tsx --test apps/lcode-cli/packages/adapters/src/lsp/optional.test.ts scripts/optional-lsp/prepare.test.mjs
node --import tsx scripts/optional-lsp/smoke.mjs ./language-servers all
```

2026-12-12，Windows x64、Node 24.21.0，真实 JDK 21.0.13 与临时 .NET SDK 10.0.405 共存验收 12/12，JDK 25.0.5 单独验收 6/6。临时工作区包含会报错的构建脚本；验证跨文件精确位置、悬停不含本机 URI、外部修改、初始化取消和退出清理。单次成功查询含启动和回收，Java 实测约 4.4–10.0 秒，C# 约 3.5–3.9 秒。这是小项目样本，未验证其他系统、最终安装包或系统级断网。

原始归档和制备目录文件合计分别为 Java 49.10 / 52.67 MiB、C# 20.64 / 56.74 MiB；不包含运行时，不是默认安装包增量。
