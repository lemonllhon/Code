# LSP 新服务候选审阅轮次

## 任务与基线

L-GO，e4277f91，freshness 通过，开始时工作区干净。mise 指定 Node 24.21.0、pnpm 10.34.6，本轮直接运行 Node 为 24.14.1。范围为首次选型与 [优先语言矩阵](lsp-priority-matrix.md)，无既有候选 pin 或上游 Git 增量。依据指定版本的 npm 元数据和 GitHub release 确认发布与入口。所有新服务均在选型阶段，运行能力为验收目标。产品依赖、上游检出、发行物在实际接入批次处理。

## 完整候选与处置

| 组              | 核对来源与版本                                                                                                                                                                                                               | 处置、收益与放行条件                                                                                 |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| JSON、JSONC     | [extracted 4.10.0](https://registry.npmjs.org/vscode-langservers-extracted/4.10.0) 有 vscode-json-language-server；[独立版 1.3.4](https://registry.npmjs.org/vscode-json-languageserver/1.3.4) 有 vscode-json-languageserver | 首选组合包，独立版作备选。以离线 schema 命中、注释模式、依赖体积选择一套。                           |
| CSS、SCSS、Less | 同一 extracted 版本有 vscode-css-language-server                                                                                                                                                                             | 复用分发来源，独立进程。三种 languageId 分测变量引用、悬停和语法错误。                               |
| Tailwind        | [官方 0.16.0](https://registry.npmjs.org/@tailwindcss%2flanguage-server/0.16.0) 有 tailwindcss-language-server 和 css-language-server                                                                                        | 只评估前者作辅助服务。先证明加载配置、插件、工程模块的边界可控，验证取消及冷启动后才考虑默认启用。   |
| TOML            | [Taplo 0.10.0](https://github.com/tamasfe/taplo/releases/tag/0.10.0) 有发行附件；[npm 0.7.0](https://registry.npmjs.org/@taplo/cli/0.7.0) 有 taplo 命令                                                                      | 优先原生，核对各平台附件、许可证、LSP 子命令和离线目录。npm 版另测功能差异，避免同一扩展名注册两套。 |
| Markdown        | extracted 有 vscode-markdown-language-server；[独立 0.5.0](https://registry.npmjs.org/vscode-markdown-languageserver/0.5.0) 未声明 bin                                                                                       | 先测组合包对客户端文件读取、枚举、监听等请求的依赖。只实现授权根内的有界读取。                       |
| Markdown 备选   | [Marksman 2026-02-08](https://github.com/artempyanykh/marksman/releases/tag/2026-02-08)、[Markdown Oxide v0.25.12](https://github.com/Feel-ix-343/markdown-oxide/releases/tag/v0.25.12)                                      | Node 服务跨文件链接未达标时对测 Marksman；双链知识库有明确需求再评估 Oxide。                         |
| Shell           | [bash-language-server 5.8.1](https://registry.npmjs.org/bash-language-server/5.8.1) 有 bash-language-server                                                                                                                  | 用 start 启动做握手验证，优先 Bash/sh。缺 ShellCheck、shfmt 时分别标注 lint、格式化能力。            |
| 其他方言        | [fish-lsp 1.1.5](https://registry.npmjs.org/fish-lsp/1.1.5)、[PowerShellEditorServices v4.7.0](https://github.com/PowerShell/PowerShellEditorServices/releases/tag/v4.7.0)                                                   | 后续独立可选，先确认宿主、传输、启动参数与禁用用户 profile 的方式。避免 Bash 接管。                  |

## 实施边界及验收

- 新增六组，前五种 npm 元数据来源（组合包、JSON 独立版、Tailwind、Markdown 独立版、Bash）许可证字段均为 MIT。锁版时逐个检查实际文件、传递依赖、原生附件与 schema 授权。记录源 URL、锁文件 integrity、解包后入口 SHA-256、许可证、平台、依赖闭包和第三方声明。元数据仅用于筛选。
- [打包入口](../scripts/language-server-assets.mjs) 当前列出五个可移植入口和四个原生入口。typescript、react 共用 tsserver，按逻辑服务计十个内置；Java、C#、Dart 按目标端条件发现。构建阶段做摘要校验；运行端发现、服务握手与功能命中分别记录。
- Node 资源扩展 portableEntries、必要文件、制备、跨目标复制和 CLI 打包测试。限定入口与资源清单，防止引入组合包内无关服务。原生资源同步更新 [平台制备](../scripts/native-lsp/index.mjs)、可执行文件列表、目标摘要和发现逻辑。平台缺包时单独降级，逐目标验证损坏、缺失和错误架构。
- 每组依次通过离线握手、真实正常与错误样例、根外链接、撤权、热更新、旧端兼容、退出回收、安装包复验。按服务 ID 关闭和按批撤回。下一轮记录实际采用版本及哈希、网络与子进程观测、构建体积、安装测试和未覆盖平台。
