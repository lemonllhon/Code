# JDT LS 和 csharp-ls 离线包

沿用[语义导航](lsp-navigation.md)的信任与生命周期。可选包不进入默认安装包，也没有新的用户配置。每台实际执行查询的设备都要单独准备；本机安装不能替代远端。用户显式配置 `lsp.servers` 时不发现任何可选包。

## 制备与安装

在制备机下载下列原始文件到同一输入目录，只需要所选语言的文件。工具不联网，使用 Node 24、`tar` 和（非 Windows 制备 C# 时）`unzip`；Windows 使用系统 `tar.exe`。归档、版本、许可证和 SHA-256 固定在 `scripts/optional-lsp/prepare.mjs`，校验不符或输出已存在时失败，不覆盖现有安装。

| 语言 | 官方输入（保留文件名）                                                                                                                                                                                                                       | 目标已有工具链                                                            |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Java | [JDT LS 1.58.0](https://download.eclipse.org/jdtls/milestones/1.58.0/jdt-language-server-1.58.0-202604151538.tar.gz)，[EPL-2.0 许可](https://raw.githubusercontent.com/eclipse-jdtls/eclipse.jdt.ls/v1.58.0/LICENSE)（另存为 `JDT-LICENSE`） | JDK 21 或更高版本                                                         |
| C#   | [csharp-ls 0.28.0](https://api.nuget.org/v3-flatcontainer/csharp-ls/0.28.0/csharp-ls.0.28.0.nupkg)，[MIT LICENSE](https://raw.githubusercontent.com/razzmatazz/csharp-language-server/72671fc7fa810c158864e72485db68e8b9b25c3d/LICENSE)      | 同一安装中的 .NET 10 SDK 和 Microsoft.NETCore.App 10.0，只有 Runtime 不够 |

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

- 优先检查目标用户的 `JAVA_HOME` 和 `DOTNET_ROOT`，再检查 `PATH` 中的绝对目录，解析真实路径。发现不调用 `java` 或 `dotnet`，不创建索引；缺包、关键文件不完整或工具链不兼容只隐藏相应语言。制备时校验完整归档，运行时结构检查不代替可信分发或运行时健康检查。
- 两种服务均逐次释放，临时配置、缓存和索引不跨 owner、工作区或远端会话共享。没有单独的状态库、设备协议或界面投递路径。启动和查询失败沿用 `LspManager` 的错误，不在后台修复、恢复依赖或切换目标。
- Java 使用独立 Eclipse 配置和数据目录，禁用自动构建、Gradle/Maven 导入、包装器和源码下载。C# 用独立的临时解决方案和 SDK 工程引用工作区源码，避免加载项目提供的 MSBuild 脚本、分析器和生成器，不执行还原或编译。只适合源码级导航；外部依赖、生成代码、条件编译和多工程边界可能导致缺失或不准确的结果。离线设置不是操作系统级网络隔离，仅在可信根使用。

## 验收

升级 JDT LS 时要用最低目标 JDK 实际启动。1.62.0 的启动脚本接受 Java 21，但随包 `org.eclipse.core.filesystem` 要求 Java 25，导致 Java 21 初始化退出。

单元测试覆盖无包、单包、共存、损坏、无 SDK、旧 JDK、路径回退、离线设置和隔离清理；制备测试覆盖摘要错误和拒绝覆盖。真实验收在临时根准备两种语言，检查定义、引用、实现、悬停、依赖变化和退出后的清理。不以夹具结果代替真实平台或发行验证。

```sh
node --import tsx --test apps/lcode-cli/packages/adapters/src/lsp/optional.test.ts scripts/optional-lsp/prepare.test.mjs
node --import tsx scripts/optional-lsp/smoke.mjs ./language-servers all
```

2026-12-12，Windows x64、Node 24.21.0，真实 JDK 21.0.13 与临时 .NET SDK 10.0.405 共存验收 12/12，JDK 25.0.5 单独验收 6/6。临时工作区包含会报错的构建脚本；验证跨文件精确位置、悬停不含本机 URI、外部修改、初始化取消和退出清理。单次成功查询含启动和回收，Java 实测约 4.4–10.0 秒，C# 约 3.5–3.9 秒。这是小项目样本，未验证其他系统、最终安装包或系统级断网。

原始归档和制备目录文件合计分别为 Java 49.10 / 52.67 MiB、C# 20.64 / 56.74 MiB；不包含运行时，不是默认安装包增量。
