# 语言服务增强设计与分阶段验收

关联 [Vue 离线导航](lsp-vue.md)、[Agent 证据规则](lsp-agent-judgment.md)、[原始能力矩阵](lsp-agent-enhancements-2026-12-15.md)。原矩阵仅记录给定光标和样例。按服务支持、查询命中、覆盖范围和执行权限分别评估。优先消除旧结果和误判，再扩大查询能力。

## P0 可用性和正确性

1. 使用现有目标端授权 owner。区分总开关、根目录授权、已安装服务、当前会话可见性和进程就绪。授权根失效时按不可用处理，向查询 LSP 的模型解释检查入口，保留 Read、Grep、Outline 路径。保留精确 realpath 授权，禁止从历史或项目文件恢复可信目录。验证不存在的授权根、相同路径不同成员、热授权与撤权。
2. 框架判断归属源文件所在包。复用已获准的 Read 输出，从完整 package.json 的直接依赖和构建插件提取固定标签；Vue、Nuxt、React、Next 可并存。根包只有工作区声明时提示定位最近子包，忽略锁文件、覆盖版本和传递依赖。结合 .vue、入口导入和构建配置复核。JSX/TSX 为语法，react 服务名仅代表路由。分段读取、非法 JSON 或缺少依赖时保留不确定性。禁止后台全盘扫描。
3. Vue 只接受当前 URI、递增版本的全文更新。更新 TS 内存快照后才响应，旧通知和异文件不得覆盖当前内容。验证同一连接错误 → 修复 → 旧通知 → 新错误，以及 CRLF、非 BMP 字符、依赖改动和关闭。查询失败时丢弃不可靠状态。
4. TS/JS 与 JSX/TSX 沿用最近工程配置和无配置推断。冷启动查询对照有配置工程与无配置工程，验证首次、复用、批量的引用和实现一致。以协议请求完成及工程覆盖为准，禁止固定休眠或依据命中数量判断已就绪。缺依赖、超过推断上限时提示交叉核验。

## P1 Vue 桥接

沿用内置 TypeScript Session 与固定 Vue 插件，固定协议白名单。先验证签名、成员、文档与工程符号，再验证重命名及快速修复。只输出原文件坐标；虚拟文件、越界、命令、新建文件、重叠编辑及不完整编辑一律禁止应用。验证模板引用、脚本声明、跨文件 composable、同名干扰、不可重命名位置、真实有错误的快速修复样例。声明接口缺失时引导另查定义，单独记录其来源。

```mermaid
sequenceDiagram
    participant A as Agent
    participant T as CLI 工具层
    participant M as 目标 LspManager
    participant V as Vue 桥接
    A->>T: Read 清单与入口，确认包和框架
    A->>T: 查询源文件
    T->>M: 准入与身份校验
    M->>V: 打开、更新或查询当前文档
    V-->>M: 映射到源码的结果
    M-->>T: 复核版本、摘要和代次
    T-->>A: 有界结果、覆盖与后续检查
    A->>T: 完整读取、审批、复核预览后条件写入
    T->>M: 复查已授权文件
```

## P2 框架与多语言补证

- 组件契约依次检查 defineProps、defineEmits、defineModel、defineExpose、插槽与父组件模板。以模板 kebab-case、事件监听、v-model 和动态注册补充静态引用。对 ref、reactive、computed、watch、Pinia、Router、composables、Nuxt 自动导入与别名结合声明、调用点和配置核验。分别验证有无依赖和生成类型的情况。
- 先取 impact，结合调用处补齐文件，再用 workspaceDiagnostics 的 files 模式分组检查，最多 20 个文件一组。记录实际覆盖、部分失败和新增诊断。项目已有 vue-tsc 或测试可用时独立验证。原生工作区诊断只统计 workspace/diagnostic。
- TS、Go、Python、Rust、C/C++、PHP、Java、C#、Dart 分开记录有效样例和错误样例，按能力给出替代路径。YAML/XML 侧重结构、配置引用与诊断。可选 SDK 缺失单列，不自动安装。独立记录冷启动和复用耗时、返回体积及命中数，避免把一次样例当成性能保证。

## 发布和回退

每批先补回归再实现，执行类型、Lint、架构与受影响测试。使用隔离工程与真实随包服务验证，禁止改变用户授权或写入用户工程。按阶段提交，Vue 入口须重新打包后才对安装版生效。桌面连续投递与手机回放消费同一结果，回放不触发二次查询。回退按功能提交撤回，沿用旧协议与配置。

## 第一轮实测

Windows 本地构建后，在 apps/lcode-cli 下执行 `node --import tsx packages/adapters/src/lsp/agent-matrix.integration.ts`。每种语言单独建立临时工程，顺序查两次同一位置的定义，再测其他能力。表中耗时为单次观察值（毫秒），字节为第一次定义的序列化结果。TSX 仅测语法路由。修复列分正常样例与拼错方法名的样例，命中表示返回候选，需另查可应用性。部分表示服务结果或预览受限。空表示本次未命中。缺表示当前链路不支持。

| 服务       | 定义首次/重复 | 字节/位置数 | 声明 | 参数 | 成员 | 改名 | 修复正常/错误 | 错误诊断 | 原生工作区 |
| ---------- | ------------- | ----------- | ---- | ---- | ---- | ---- | ------------- | -------- | ---------- |
| TypeScript | 721/7         | 368/2       | 缺   | 有   | 有   | 有   | 空/有         | 有       | 缺         |
| TSX        | 669/9         | 370/2       | 缺   | 有   | 有   | 有   | 空/有         | 有       | 缺         |
| Python     | 537/17        | 267/1       | 有   | 有   | 部分 | 有   | 有/有         | 有       | 缺         |
| Vue        | 669/7         | 370/2       | 缺   | 有   | 有   | 有   | 空/有         | 有       | 缺         |
| Go         | 306/3         | 268/1       | 缺   | 有   | 部分 | 有   | 空/有         | 有       | 缺         |
| Rust       | 2476/2        | 271/1       | 有   | 有   | 部分 | 缺   | 空/空         | 空       | 缺         |
| C++        | 80/30         | 268/1       | 有   | 有   | 空   | 部分 | 部分/部分     | 有       | 缺         |
| PHP        | 88/2          | 269/1       | 有   | 有   | 有   | 有   | 空/空         | 有       | 空         |
| Java       | 3432/66       | 267/1       | 空   | 空   | 有   | 有   | 空/有         | 有       | 缺         |
| C#         | 3519/55       | 265/1       | 缺   | 有   | 部分 | 部分 | 部分/部分     | 有       | 部分       |
| YAML       | 57/2          | 268/1       | 缺   | 缺   | 缺   | 缺   | 缺/缺         | 有       | 缺         |
| XML        | 45/2          | 172/0       | 缺   | 缺   | 缺   | 缺   | 缺/缺         | 有       | 缺         |

Dart 服务未发现。XML 首轮错误样例移除了闭合标签，原光标失效，表中该项采用重算位置后的复测。YAML 和 XML 用不完整结构测诊断。Rust 未返回错误需要结合 Cargo 工程复核。Java 与 C# 的冷启动开销明显，按任务需要发起查询。与回归测试并发复测时，Java 错误修复候选为空，两次结果有波动。Vue 两轮能力一致，复测定义首次 966 ms、重复 9 ms。

### 能力边界

- Vue 文档符号从 SFC 的 script、script setup 顶层命名声明提取。工程符号由当前 TS 工程的 navto 提供。参数和成员按需查询，不发起后台补全。模板与脚本双向改名用同一份源文件补丁验收。快速修复以跨文件声明方法的差异预览验收。
- 框架提示只在 Read 取得完整清单后生成。读取源码仍需复核导入和组件契约。工具缺席时精确搜索 LSP 可获得会话检查提示。现有工程推断、批量请求、授权撤销和路由测试继续作为准入条件。
- 复杂组件契约、Pinia、Router、Nuxt 生成类型和真实远程项目仍需专项工程验证。原生声明和工作区诊断的缺口保留原始状态，分别使用定义定位和有界文件扫描补证。

## P2 第一批实施约定

Vue 桥接在 documentSymbol 请求内解析当前文档，复用现有 SFC 与 TS 语法树。子组件的 script setup 宏展示 prop、emit、slot、model、expose 名称。支持内联类型、本地接口与类型别名、静态对象与数组、withDefaults 和默认 modelValue。父模板单独列出组件绑定、事件、插槽及双向绑定的原文位置。保留 kebab-case，动态参数不推断具体名称。对外部类型、展开、复杂映射和全局组件注册，AI 结合定义、入口和调用点复核。静态候选只进入文档符号，不计入引用或编辑。

Read 在完整包清单声明 Pinia、Vue Router、Nuxt 时给出依赖专项检查路径；批量 LSP 结果中的 Vue 项也参与提示。保持现有权限、结果预算和状态所有者。验收使用独立父子组件、中文及非 BMP 前缀、同名普通函数、动态绑定和缺失/已有生成声明的工程。检查结果经真实服务与 CLI 解析后的名称、位置和诊断，模拟依赖类型与完整框架应用分别记录。

### 第一批验证结果

随包 Vue 服务在临时工程中返回了 `prop.displayName` 和 `UserCard.bind.display-name` 各自的 UTF-16 坐标。查询时使用返回位置与原文标识符。命名模型同时核对 `model.title`、`UserCard.model.title` 和 `update:title`。普通 script 中的同名调用、原生输入控件事件、动态参数均未计入组件契约。

缺失声明时，诊断包含 pinia、vue-router 和 useRuntimeConfig。增加最小模拟声明并通知工程后，错误清零，三个定义可回到声明文件，路径别名可回到 stores/account.ts。此项验证覆盖 TS 工程加载与变更失效。实际 Nuxt 构建、Pinia 状态传播、路由守卫和真实远端工程仍待应用级验证。

## P2 第二批实施约定

真实工程中 storeToRefs 常经解构读取。文档符号保留对象、数组、重命名及嵌套解构的本地名称与位置。定义查询落在 .nuxt 或 node_modules 时提示核对项目源文件，避免将生成文件当作修改入口。

沿用 documentSymbol 的有界静态候选。支持普通 script 默认导出的 Options API 对象和从 vue 导入的 defineComponent（含别名），提取 props、emits、expose。识别直接导入及别名形式的 Vue 响应式调用、Pinia storeToRefs、Router 组合函数与守卫。保留原变量名与调用点坐标，跳过本地同名函数、动态名称、展开和嵌套作用域。父模板补充字面量属性。所有候选仅供核查，禁止据此自动重命名。

隔离验收使用真实 Pinia 状态与计算属性、内存路由守卫、Nuxt 生成类型和大批组件。通过 ProjectNativeServer 调用已构建 Vue 入口，验证不同远端身份与会话参数和批量结果。测试配置只写入临时目录。远端实机与本机协议回环分别记录。

```mermaid
sequenceDiagram
    participant R as 远端调用方
    participant P as ProjectNativeServer
    participant M as 目标 LspManager
    participant V as Vue 桥接
    R->>P: owner 与 workspace 身份、会话、请求
    P->>M: 绑定目标目录与身份，按代次准入
    M->>V: 打开当前版本并查询
    V-->>M: 原文符号与语义结果
    M-->>P: 校验来源和失效状态
    P-->>R: 协议编码结果
```

### 第二批验证结果

- 在 Windows 临时工程安装 Nuxt 4.2.2、Vue 3.5.26、Pinia 3.0.4、Vue Router 4.6.4、TypeScript 5.9.3。生成 300 个简单 SFC，根 tsconfig 引用 .nuxt/tsconfig.app.json 和 .nuxt/tsconfig.server.json。nuxt prepare 与生产构建通过。组件数量用于观察工程加载，单页业务逻辑只覆盖一个 store 和一个 composable。
- 实际 Pinia action 让 storeToRefs 取出的 double 从 2 更新到 4。内存 Router 动态注册 cart，beforeEach 在更新前重定向至首页，更新后允许进入 cart。Vue 入口能从模板 inc 定位到 stores/cart.ts，自动导入 useTag 同时定位到生成声明和 composables/useTag.ts。页面诊断仅提示未使用的 router。修复后 documentSymbol 包含解构变量 double，其悬停为 ComputedRef<number>。
- 最终构建在上述工程冷查文档符号 4846 ms，接着诊断 715 ms，后续定义 34–50 ms、悬停 37–103 ms。与回归并行运行的单次采样，冷查包含工程加载。
- CLI 构建后，在 apps/lcode-cli 下运行 `node --import tsx --test packages/bootstrap/src/lcode-protocol/project-native-lsp-vue.integration.ts`。同路径、不同 owner 和远程身份的批量请求返回组件属性和悬停信息，目标端收到各自身份和会话。此项覆盖本机协议回环。跨机传输、网络断线恢复和 Dart SDK 仍待有对应环境时验证。
