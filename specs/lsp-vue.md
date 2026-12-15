# Vue 单文件组件的离线导航

沿用 [LSP 导航](lsp-navigation.md) 的信任、身份、工具权限和结果过滤。目标端只有在随包 Vue 入口和 TypeScript SDK 完整时才发现 `.vue`，不接管任何 TS/JS 扩展名。显式服务器配置仍替换自动发现。缺少资源不回退到项目、全局 npm 或网络。

## 协议和生命周期

```text
目标端 LspManager 单槽 → 一个 stdio Node 进程 → 进程内 TypeScript Session
    initialize / didOpen → 注册 .vue 与固定 Vue 插件 → Volar 生成、映射虚拟文件
    只读请求 → 插件项目就绪检查 → 定义 / 引用 / 实现 / 快速信息 → 原文件位置
    didClose / shutdown / exit，或取消、超时、异常 → 回收整个进程
```

只有现有管理器拥有队列、文档版本、代次和回收。Vue 桥接内置按需 `stat` 校验器（不创建 OS 文件监视器句柄）：复用进程时在每次 `didOpen` 前校验已登记项目源码与依赖文件的 `mtime`/`size`，发现变化立即通知进程内 TS Session 失效重载，从而支持安全复用（`reuse: true`）同时保证外部文件修改在下一次查询立即可见。无额外子进程、后台预热、跨项目缓存或重放队列。迟到响应沿用管理器的取消和代次判定；桌面连续投递与手机快照恢复沿用同一工具结果。不增加 RPC 或配置项。

桥接只接受当前打开的 Vue 文档，同时兼容有 `tsconfig.json`/`jsconfig.json` 与无配置（推断项目）的 Vue 工程。LSP 的 UTF-16 位置与 TS 协议的一基行列在入口转换。TS 会话只加载固定的 `@vue/typescript-plugin`，由其 `@volar/typescript` 实现模板及脚本的双向位置映射。除定义、引用、实现、快速信息外，支持 `textDocument/diagnostic` 拉取诊断（同步返回语法/语义/建议诊断）与 `callHierarchy`（`prepareCallHierarchy`、`incomingCalls`、`outgoingCalls`）；不接受外部命令名、编辑、安装、自动类型获取或任意 `tsserver/request` 转发。插件未加载、项目禁用或协议错误不得当作有效空结果。

## 按需语义查询

同一连接仅接收当前 URI 和递增版本的全文更新。TS 内存快照同步成功后才提供查询。按 [增强方案](lsp-framework-and-vue.md) 提供签名、成员、脚本顶层符号和工程符号，以及重命名和快速修复的纯文本预览。桥接拒绝命令、新建文件和虚拟文件编辑。实际写入沿用工具层审批与摘要复核。

## 构建与验收

构建期在独立临时目录按 `scripts/vue-lsp/npm-shrinkwrap.json` 从 npm 官方源安装锁定依赖并禁用安装脚本，保留许可和来源；复用 `packages/language-servers/typescript`，不另装 SDK。`stageVueServer` 检查 SDK 与 CLI 固定版本匹配，提供实际运行入口的 SHA-256，`vueRequiredFiles` 相对语言包目录。构建失败应明确报错。目标端只运行随包入口，不要求安装 Vue 开发工具；完整项目类型仍取决于工作区已有依赖和配置。

用独立目录中的真实随包服务检查模板到脚本、本地变量的引用与同名排除、导入 composable 的定义、类型与跨文件实现，修改依赖后立即重新查询。验证缺包降级、编译产物摘要和许可、任意命令拒绝、禁用项目插件以及请求取消和关闭释放。平台运行与归档验证分开记录。
