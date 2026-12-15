# P4.9 与 N1～N6 离线服务

延续 [能力矩阵](lsp-priority-matrix.md)。YAML 按文档及声明顺序隔离锚点，同文档 Spring 占位符关联键。XML 只沿可见父 POM 追踪属性，以最近声明为准。模块和 Mapper 跳转只接受已枚举的工作区文件，按 namespace 隔离。验证同名遮蔽、越界与错误结构。

首次接入采用固定版本 Node 分析库与随包 stdio 桥，统一由 language-server-assets 制备，discovery 发现，shared 管理独立开关。按需创建连接。只处理当前版本和授权目录内有界文件，关闭即释放。JSON/CSS 使用 VS Code 语言服务，JSONC 按文件名区分，内置常用配置 schema 子集。TOML 解析和 Cargo 常用字段校验；Markdown 标题、相对链接与坏链；Bash/sh 静态函数、变量、字面量 source 和解析诊断。禁止运行脚本和自动下载。ShellCheck 与 shfmt 属于独立工具，不随查询执行。

Tailwind 使用专用选择，普通扩展名保持唯一主服务。静态检测 v3 配置和 v4 导入，不加载插件。仅验证静态 class、className、@apply 与主题，动态表达式待核查。受限结果不能证明工程无错。独立回退各服务开关。

```mermaid
sequenceDiagram
  participant T as CLI
  participant M as 目标 LspManager
  participant S as 随包服务
  T->>M: 文件和操作，选择主服务或辅助服务
  M->>M: 校验授权、身份、开关、版本
  M->>S: 按需打开并查询
  S-->>M: UTF-16 位置和诊断
  M-->>T: 复核代次与路径后交付
```

验收通过实际管理器逐项测正常与错误样例，检查辅助失败隔离、主服务路由、离线资源清单和设置。

## 首版能力矩阵与验收

Windows x64 本地临时工程，使用真实 stdio 进程。新增六项可单独禁用的内置服务，共 16 个内置开关、3 个可选开关。TS 和 React 共用进程槽，制备清单按 15 个服务入口校验。新服务按需启动。以下范围外的语言特性仍需人工或工具补证。

| 批次                 | 实际接入                                                    | 验收样例                                                                 | 边界                                                                                      |
| -------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| P4.9 YAML            | 多文档、最近锚点、别名及同文档 Spring 键                    | 重名锚点、带默认值的占位符、非法结构                                     | 不求值环境变量和跨配置优先级                                                              |
| P4.9 XML             | 父 POM 属性和模块、MyBatis 命名空间                         | 本地覆盖、空 relativePath、跨 mapper 同名 resultMap、畸形 XML            | 有界枚举工作区；无 parent 时保留原聚合模块定位线索，需核对实际继承                        |
| N1 JSON / JSONC      | VS Code JSON 语言服务，语法、大纲、悬停、listMembers 键候选 | 注释、尾逗号、scripts 与 strict 类型、未知和自引用 schema                | 内置 package、tsconfig 和 jsconfig 常用字段，禁止远程 schema；候选去除插入片段            |
| N2 CSS / SCSS / Less | VS Code CSS 语言服务，单文件大纲、语法、定义、引用、悬停    | 自定义属性、三种变量、嵌套遮蔽、相对路径缺失                             | 独立文件及 Vue 内嵌样式，见下文                                                           |
| N3 TOML              | smol-toml 解析，表和键大纲、Cargo 常用字段规则              | 重复键、依赖类型、workspace 继承写法                                     | 无在线目录，未解析完整 Cargo 工作区继承；不接管 Cargo.lock                                |
| N4 Tailwind          | 固定版本 Tailwind 引擎，静态悬停、同属性冲突、颜色定位      | v3 配置线索、v4 导入、CSS @apply 到 @theme、Vue/TSX/JSX/HTML、无配置子包 | 检查常见入口，v3 项目也按随包 v4 默认规则解释，项目插件、动态类名均需复核，结果标 partial |
| N5 Markdown          | marked 词法树，标题、相对链接和坏链                         | 中文重名标题、同页锚点、跨文件、代码围栏、外链和越界                     | 单次诊断至多核查 32 个不同相对路径，标题重命名暂缓                                        |
| N6 Bash / sh         | unbash 静态语法、函数和变量、直接 source                    | 函数跨文件、变量、未闭合 if、动态 source、外部工具存在性                 | 只追踪前面最近 12 个直接字面量来源；状态页的 ShellCheck 和 shfmt 标记仅反映可执行文件探测 |

## 调用契约

普通查询使用唯一主服务。辅助查询仅接受单次 hover、goToDefinition 或 diagnostics，参数示例为 `{"operation":"diagnostics","file_path":"src/App.vue","query":"tailwind"}`。workspaceSymbol 的 query 始终表示搜索文本。跨目标调用先发送 negotiate 与 acceptTailwind，只有明确返回 supportsTailwind 才发送查询，旧目标返回 unsupported_operation。目标端按已启用的辅助服务和扩展名选择槽位，服务在包边界内检查项目证据。主服务扩展名列表只反映主服务开关。

新服务依赖由 pnpm 锁定，制备时读取实际捆绑包的版本和许可，校验 SHA-256。各桥经同一 stdio 分发器声明已实现的方法。新服务的相对文件访问每个文件上限 512 KiB，核对规范工作区范围。AI 应结合实际文件范围解读空结果。没有提供通用编辑器补全、自动执行修复或原生工作区诊断。

## 复验入口

在仓库根目录构建并运行以下命令。集成用例覆盖路由和文件坐标，资源测试另在临时目录复制、校验并使用 Node 与 Electron 的 Node 模式启动服务。

```powershell
pnpm -C apps/lcode-cli/packages/cli build
pnpm -C apps/lcode-cli exec node --import tsx --test packages/adapters/src/lsp/offline-services.integration.ts packages/adapters/src/lsp/vue-styles.integration.ts packages/adapters/src/lsp/config-lsp.test.ts packages/adapters/src/lsp/discovery.test.ts packages/core/src/tool/project-routing-lsp.test.ts packages/bootstrap/src/lcode-protocol/project-native-lsp.test.ts packages/cli/scripts/lsp-bundle.test.mjs
node --test scripts/language-server-assets.test.mjs
```

## N7 Vue 单文件组件联合查询

Vue 进程独占当前打开的 SFC 快照。Vue 内置桥复用 CSS 语言库，独立 CSS 进程只负责独立文件。每次按块解析 CSS、SCSS 或 Less，所有结果恢复到原始 UTF-16 坐标。模板静态 class 和同一组件内的选择器支持双向引用、定义和来源提示，返回所有同名候选。排除 module 样式的普通类名关联、外部 src、未知方言、动态绑定和注释。变量只在本块解析。组合诊断保留 TypeScript 与样式来源，跳过 Vue 及 Tailwind 合法扩展的未知规则提示。脚本、模板表达式和 CSS v-bind() 内的脚本变量继续使用 Volar。Tailwind 辅助查询复用 SFC 结构，仅处理真实模板属性和样式块。

```mermaid
sequenceDiagram
  participant M as LspManager
  participant V as Vue 桥
  participant C as 内嵌 CSS 库
  M->>V: 打开或更新完整源码与版本
  V->>V: 从当前快照解析 SFC 和模板类名
  V->>C: 按需传入独立样式块
  C-->>V: 块内范围
  V-->>M: 映射到源码，按操作合并结果
  M->>M: 复核代次和源码
```

验收包括 CRLF、非 BMP、同一行块起点、多块、scoped、module、动态模板、脚本伪标签、样式与 TS 同时报错、更新后旧坐标失效。样式库随 Vue 桥打包并按需初始化。Vue 与 Tailwind 在制备期间共用锁定的编译器依赖，运行时分别独立。回退使用上一版 Vue 与 Tailwind 服务资源。
