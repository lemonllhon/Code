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
合规查询 → LspManager 获槽 → prepare 创建独占临时目录 → 启动 → 请求
完成、取消、失效或异常 → 连接所有者停止进程 → 幂等 cleanup；过期响应按原有代次丢弃
```

- 优先检查目标用户的 `JAVA_HOME` 和 `DOTNET_ROOT`，再检查 `PATH` 中的绝对目录，以及基于环境变量推导的本机常见系统/用户级工具链目录（如 SDKMAN `~/.sdkman`、JetBrains `~/.jdks`、Scoop、Windows `Program Files` 下各主流 JDK 发行版与 `dotnet`、macOS `/Library/Java/JavaVirtualMachines` 与 `~/Library/Java/JavaVirtualMachines` 及 Homebrew、Linux `/usr/lib/jvm` 与 `~/.dotnet` / `/usr/share/dotnet`，多版本按高版本优先筛选），最后才回退 `~/.lcode/language-servers/runtimes/`，解析真实路径。发现不调用 `java` 或 `dotnet`，不创建索引；缺包、关键文件不完整或工具链不兼容只隐藏相应语言。制备时校验完整归档，运行时结构检查不代替可信分发或运行时健康检查。
- 两种服务均逐次释放，临时配置、缓存和索引不跨 owner、工作区或远端会话共享。没有单独的状态库、设备协议或界面投递路径。启动和查询失败沿用 `LspManager` 的错误，不在后台修复、恢复依赖或切换目标。
- Java 探测 `plugins/` 下满足前缀匹配且非空的 `org.eclipse.equinox.launcher_*.jar`、`org.eclipse.jdt.ls.core_*.jar`、`org.eclipse.osgi_*.jar`（不硬编码构建时间戳文件名），使用独立 Eclipse 配置和数据目录，禁用自动构建、Gradle/Maven 导入、包装器和源码下载。C# 用独立的临时解决方案和 SDK 工程引用工作区源码，避免加载项目提供的 MSBuild 脚本、分析器和生成器，不执行还原或编译；启动前仅通过只读文本扫描工作区 `.csproj` 推断安全白名单内的 `<TargetFramework>`（如 `net8.0`/`net9.0`/`net10.0`，缺省回退 `net10.0`）。只适合源码级导航；外部依赖、生成代码、条件编译和多工程边界可能导致缺失或不准确的结果。离线设置不是操作系统级网络隔离，仅在可信根使用。

## 验收

升级 JDT LS 时要用最低目标 JDK 实际启动。1.62.0 的启动脚本接受 Java 21，但随包 `org.eclipse.core.filesystem` 要求 Java 25，导致 Java 21 初始化退出。

单元测试覆盖无包、单包、共存、损坏、无 SDK、旧 JDK、路径回退、离线设置和隔离清理；制备测试覆盖摘要错误和拒绝覆盖。真实验收在临时根准备两种语言，检查定义、引用、实现、悬停、依赖变化和退出后的清理。不以夹具结果代替真实平台或发行验证。

```sh
node --import tsx --test apps/lcode-cli/packages/adapters/src/lsp/optional.test.ts scripts/optional-lsp/prepare.test.mjs
node --import tsx scripts/optional-lsp/smoke.mjs ./language-servers all
```

2026-12-12，Windows x64、Node 24.21.0，真实 JDK 21.0.13 与临时 .NET SDK 10.0.405 共存验收 12/12，JDK 25.0.5 单独验收 6/6。临时工作区包含会报错的构建脚本；验证跨文件精确位置、悬停不含本机 URI、外部修改、初始化取消和退出清理。单次成功查询含启动和回收，Java 实测约 4.4–10.0 秒，C# 约 3.5–3.9 秒。这是小项目样本，未验证其他系统、最终安装包或系统级断网。

原始归档和制备目录文件合计分别为 Java 49.10 / 52.67 MiB、C# 20.64 / 56.74 MiB；不包含运行时，不是默认安装包增量。
