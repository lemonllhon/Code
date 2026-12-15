# LCode 优先语言能力矩阵与分批执行方案

## 范围和测量契约

基线为 L-GO 的 e4277f91。优先处理 Vue、TypeScript、JavaScript、TSX、JSX、Go、Rust、Java、YAML、XML。沿用 [P3](lsp-p3.md) 和 [框架专项](lsp-framework-and-vue.md) 的权限、快照、分页与分组基线。其余已接入语言保留原有探针。新增服务的选型见 [候选记录](upstream-absorption-2026-12-15-lsp-candidates.md)。

P4.1 由 [集成矩阵](../apps/lcode-cli/packages/adapters/src/lsp/agent-matrix.integration.ts) 管理临时样例和结果，沿用目标端服务发现、LspManager 查询和 finally 回收。产品协议及服务开关沿用现状。一次只打开一个隔离工程，区分文件名和服务 ID，保留旧状态字段。首次定义与重复定义相邻测量。普通代码补查引用、悬停、文档符号。JSX、TSX 使用真实标签，Vue 保留脚本探针并单独验证模板。配置文件使用 YAML 别名和 Maven 属性，按结构、导航、诊断验收。

错误样例在替换后重新定位拼错的调用，断言同一行存在声明时光标仍命中错误词。记录单文件与原生工作区诊断、部分原因和修复标题。区分命令、忽略告警、可预览编辑。候选出现只证明列表有内容。工作区空结果按实际文件范围解释。缺服务标 missing，查询错误按错误码记录，其他语言继续。回退只需撤回探针变更。

## 实测基线

Windows x64，在 apps/lcode-cli 下执行 `node --import tsx packages/adapters/src/lsp/agent-matrix.integration.ts`。使用本地 CLI 资源及已安装的 Java 包。本次将临时目录和 Go 缓存指向工作区 .tmp。十个重点文件的首次与重复定义、引用、文档符号均返回 ok。下表“有”表示本样例命中，“空”表示请求成功无结果，“缺”表示 unsupported_operation，“部分”保留服务或适配层限制。单文件诊断按错误样例的返回状态记录，具体错误码及其与光标的关联需专项断言。

| 样例           | 悬停 | 声明 | 参数 | 成员 | 改名预览 | 单文件诊断 | 错误位置建议       | 原生工作区诊断 |
| -------------- | ---- | ---- | ---- | ---- | -------- | ---------- | ------------------ | -------------- |
| TypeScript     | 有   | 缺   | 有   | 有   | 有       | 有         | 拼写命令           | 缺             |
| JavaScript     | 有   | 缺   | 有   | 有   | 有       | 有         | 拼写命令           | 缺             |
| TSX            | 有   | 缺   | 有   | 有   | 有       | 有         | 拼写命令           | 缺             |
| JSX            | 有   | 缺   | 有   | 有   | 有       | 有         | 拼写命令           | 缺             |
| Vue SFC        | 有   | 缺   | 有   | 有   | 有       | 有         | 拼写更正           | 缺             |
| Go             | 有   | 缺   | 有   | 部分 | 有       | 有         | 声明缺失方法       | 缺             |
| Rust           | 有   | 有   | 有   | 部分 | 有       | 空         | 空                 | 缺             |
| Java           | 部分 | 空   | 有   | 有   | 有       | 有         | 拼写更正、创建方法 | 缺             |
| YAML 锚点      | 有   | 缺   | 缺   | 缺   | 缺       | 有         | 缺                 | 缺             |
| XML Maven 属性 | 有   | 缺   | 缺   | 缺   | 缺       | 有         | 缺                 | 缺             |

- TSX/JSX 测标签表达式，React Hooks、Context 另验。Vue 本表测 script setup，模板与组件契约沿用 [专项测试](../apps/lcode-cli/packages/adapters/src/lsp/vue.test.ts)。React 路由表示语法，项目归属需包级证据。
- Go、Rust 成员均报 output_limit，Java 悬停报 scope_filtered。Rust 的方法名错误无诊断，先前语法错误有诊断。Java 同行声明在原坐标断言中读到 lookup(，修正后定位 lookupp。Go 返回创建 A.lookupp，需先核对已有 lookup 的调用意图。
- YAML 与 XML 各有一个定义位置、两个引用位置，文档符号分别为 3 和 12 项，破坏结构后有诊断。配置能力以引用和结构衡量。普通标签、未知键没有普遍可跳转承诺。
- 十项原生工作区请求均缺失。现有显式 files 分组和 impact 扫描可补证，报告仅覆盖已检查文件。矩阵不执行候选命令、不写业务工程。安装版、跨机器和真实模型选择正确率另验。

## 目录变更回归验收

Go 包目录迁出后，gopls 应返回 BrokenImport、partial 和 workspace_incomplete。C# 使用固定的 Program.cs 观察依赖变化，先确认 BuildHelper 缺失，在 build/ 新增源码后诊断清空，移出 Lib/ 后只报告 LibHelper 缺失。由工作区监听器处理目录变化，测试不手动刷新服务。

## 第一阶段 P4 先提高现有语言的判断可靠性

实施顺序为测量 → 框架归属和诊断证据 → 各语言真实工程。P4.1 为测量基线，P4.2～P4.5 的实施边界见文末，P4.6～P4.8 的复测见下文，P4.9 和 N1～N12 已接入，范围及限制见[离线服务矩阵](lsp-offline-config-web.md)。按任务实际需要调用，日常读取、搜索、局部文字修改无需额外启动语言服务。下文路径以 apps/lcode-cli/packages 为基础。

| 批次                      | 代码落点和改动                                                                                                                                                                                         | 验收样例和通过条件                                                                                                                                                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P4.2 Vue 优先、混合包归属 | core 的 Read 证据和 LSP 判断提示。按当前文件最近的包清单、入口、Vite 插件、SFC 和导入组织证据。根清单只标工作区。保留多框架及未知状态。                                                                | 一个根下 Vue 管理端、React 站点、共享 TS 库、Vue JSX。调换读取顺序，缺清单、依赖提升、同包并存均测。禁止仅凭 react 路由、锁文件或相邻包给 Vue 项目标 React。                   |
| P4.3 诊断与建议           | 复用 workspaceScan 和 adapters 的 workspace-diagnostics。影响文件去重，每组最多 20，检查原生返回的覆盖文件。对已知错误、缺失文件按需发起显式文件组，对比同组同服务基线。                               | 构造调用方遗漏、正常空结果、部分失败、撤权、旧版本返回。逐文件有错误而原生为空时保留冲突和路径；只有完整且身份一致的同组可计算增减。                                           |
| P4.4 查询和修复质量       | core 判断提示和 adapters 结果归一化。声明缺失或为空时提示另查定义并标来源。成员保留前缀和服务排序，分别记录服务未穷尽、本地裁剪。建议按原编号关联诊断、命令与补丁。                                    | 拼写更正优先于新建方法；忽略注释、禁用检查不能计作修复。命令只展示。选定文本补丁后完整 Read、审批、复核摘要和版本、ApplyPatch、重查原诊断。截断不推断目标不存在。              |
| P4.5 TS、JS、React、Vue   | tsserver 和 Vue 桥接分工。TS 验证项目引用、路径别名与重载；JS 验证 JSDoc、CJS/ESM。React 验证 props、Hook、Context 与组件别名。Vue 验证泛型 props、emit、slot、model、动态组件及 Pinia、Router、Nuxt。 | 父子组件修改一个公开属性，带同名无关组件、字符串和动态绑定。核对定义、调用、模板原文坐标、预览和漏改诊断。动态项只列待查线索。分别用已安装的 tsc、vue-tsc 和项目测试交叉验证。 |
| P4.6 Go                   | gopls 和 project-root，补测 go.work、多模块、vendor、replace、嵌入接口、泛型及方法集。                                                                                                                 | 同名方法、指针接收者与跨包调用分离；切换工作区后首查命中新定义。缺缓存报告工程不足，核对 go test 的离线结果。                                                                  |
| P4.7 Rust                 | cargo-workspace、native 与 diagnostics，区分 Cargo 元数据、标准库、宏、索引状态及诊断版本。                                                                                                            | 分别注入语法错误、拼错方法、类型不匹配。对照独立获准的 cargo check --offline。记录漏报，宏、构建脚本及外部检查保持独立授权，语言查询不自动运行构建。                           |
| P4.8 Java                 | optional、项目根和 JDT 就绪判断。区分 Maven 聚合根、嵌套 Gradle、缺 JAR 和合成工程，核验接口与实现。                                                                                                   | 已缓存依赖和缺依赖各测一轮。验证跨模块引用、声明空时的定义来源、错误调用建议、重载、同名干扰和冷启动。识别 Gradle 根与导入全部依赖分别验收。                                   |
| P4.9 YAML、XML            | scripts/config-lsp 的 YAML、XML/Maven 解析及引用定位。                                                                                                                                                 | YAML 测锚点、别名、多文档同名键、Spring 占位符。XML 测父子 POM 属性遮蔽、模块、MyBatis resultMap 和 namespace。非法结构报错；外部实体、网络 schema 和根外路径不读取。          |

## P4.6～P4.8 后端工程契约

| 服务          | 行为与验收                                                                                                                                                                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| gopls         | 用双模块 go.work 与离线 go test 对照嵌入接口、指针实现、泛型函数和同名干扰。BrokenImport 表示当前文件缺少可解析的导入，诊断保留原错误并标 workspace_incomplete。核查 go.work、vendor、replace 和缓存后再判断方法缺失。                                        |
| rust-analyzer | 内置服务启用原生实验诊断，保留工程就绪、源码版本、标准库缺失检查。E0599 等结果必须结合 trait、特性开关、宏和生成代码复核。只在隔离测试工程独立执行 cargo check --offline，对照语法错误、E0599、E0308 和修改后清零。语言查询禁用保存时编译、构建脚本和过程宏。 |
| JDT LS        | 最近 Gradle settings 隔离外层 Maven；已有子模块 POM 时继续选择最外层 Maven 根。Gradle 合成工程可导航，因未执行构建脚本而将语义结果标为部分。验证错误位置修复、重载和跨模块实现，空声明独立查定义并标来源。                                                    |

工程根由 project-root 选择，Java 启动准备负责传递不完整状态，连接持有各自工程就绪状态。沿用原协议与授权，旧会话按已有部分原因展示。按服务独立回退配置或适配改动。

```mermaid
sequenceDiagram
  participant M as 目标端 LspManager
  participant S as 工程连接
  participant A as AI 工具
  M->>S: 解析授权工程根，按工程和会话打开源码
  S->>S: 核对工程加载和文档版本
  S-->>M: 语义位置和诊断，附工程限制
  M-->>A: 复核代次后交付当前结果及核查建议
```

### P4.6～P4.8 Windows x64 复测

以下记录更新上方实测基线的三项。使用随包 gopls、rust-analyzer 和已安装的 JDT LS。真实服务测试入口为 [后端专项](../apps/lcode-cli/packages/adapters/src/lsp/backend.integration.ts) 和 [Maven 多模块](../scripts/optional-lsp/maven-multimodule-smoke.mjs)。运行目录为 apps/lcode-cli。

| 语言 | 实测结果                                                                                                                                 | AI 使用限制                                                                      |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Go   | 离线 go test 与双模块调用一致，泛型函数、嵌入接口、指针实现和引用均命中，排除异签名同名方法。覆盖 go.work 切换、vendor 与 replace。      | 缺导入时保留 BrokenImport 并标部分。拼错方法的建议为创建方法，先核实已有方法。   |
| Rust | 同一输入关闭实验诊断只报 E0308，开启后同时报 E0599。单独注入两种错误及语法错误与 Cargo 一致，修复后清零。                                | 拼写诊断由空变为命中，修复建议仍为空。实验诊断可能误报，缺标准库时保留部分状态。 |
| Java | Maven 聚合工程跨模块定义、两个实现、引用、调用方和缓存重启通过；缺 JAR 时可命中 int 重载。嵌套 Gradle 接口定义、参数和拼写修复候选通过。 | 普通声明样例仍为空，独立查定义。Gradle 合成工程的语义结果标部分。                |

三者的原生工作区诊断均未提供，继续按指定文件分组核查。Go 和 Rust 成员候选仍可能未穷尽。此次验证覆盖本地隔离工程。

```powershell
node --import tsx --test packages/adapters/src/lsp/backend.integration.ts
node --import tsx ../../scripts/optional-lsp/maven-multimodule-smoke.mjs
```

## 第二阶段 按收益和依赖接入六组服务

每行按“制备 → 服务发现和开关 → 握手 → 有效样例和错误样例 → 真实包验证”交付。预计优先顺序为 JSON、CSS、TOML、Tailwind、Markdown、Shell。Tailwind 的路由验证可与 TOML 并行。实际验证结果见[离线服务矩阵](lsp-offline-config-web.md)，下表列出目标和扩展验收条件。AI 仅按需查询明确位置的候选。通用编辑器自动补全、格式化写盘不在首批。

| 批次与文件           | 首版目标                                                                | 需要补齐的条件与反例                                                                                                                                                          |
| -------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N1 JSON / JSONC      | 符号、语法、悬停、离线 schema，按需取键候选                             | package.json 严格 JSON；tsconfig\*.json、jsconfig.json 与 .jsonc 按对应方言处理。固定 schema 版本和引用闭包，测试注释、尾逗号、错误类型、循环引用。未知 schema 保留语法结果。 |
| N2 CSS / SCSS / Less | 独立样式文件的结构、语法、变量、悬停和引用                              | 分语言验证自定义属性、嵌套、变量遮蔽、缺导入。Vue style 块需要源坐标映射，后续验证 CRLF、非 BMP、多个块及 scoped。                                                            |
| N3 TOML              | Cargo.toml、其他 TOML 的表、键、语法与已绑定 schema                     | 测工作区继承、依赖表、重复键和类型错。Cargo.lock 按生成物处理。断网验证 schema catalog 与缓存失效，禁止自动更新。                                                             |
| N4 Tailwind          | v3 配置线索、v4 CSS 导入；静态类名悬停、冲突诊断、@apply 和 @theme 定位 | 测 CSS、Vue、TSX、JSX、HTML、混合包及无 Tailwind 工程。动态拼接标未知。缺插件、配置需执行或主服务失败时分别报告。普通 TS 和 Vue 查询不启动辅助进程。                          |
| N5 Markdown          | 标题大纲、相对链接、锚点定位和坏链诊断                                  | 测中文标题、重名、转义、代码块、跨文件移动。外链不联网，根外链接不跟随。标题改名经跨文件差异核验后再开放。                                                                    |
| N6 Bash / sh         | 函数、变量、文档符号、语法和受限 source 导航                            | 分测有无 ShellCheck 和 shfmt。缺工具时分别标能力缺失。脚本、动态 source 和命令替换不执行；Fish 和 PowerShell 独立评估。                                                       |

### 服务选择、时序与撤销

[服务管理器](../apps/lcode-cli/packages/adapters/src/lsp/index.ts) 对主服务之间的重复扩展名直接拒绝。共享 slotId 只适用于相同服务进程。保留每个扩展名唯一主服务，新增显式辅助选择，由目标端校验固定服务 ID、操作、文件类型和项目证据。HTML 可单独走辅助选择。旧端缺少协商能力时仅允许原路径。辅助服务故障只影响本次辅助查询。

```mermaid
sequenceDiagram
  participant A as AI
  participant T as 工具和路由
  participant M as 目标端 LspManager
  participant S as 本次选定服务
  A->>T: 操作、文件、位置、可选辅助选择
  T->>M: 成员身份、远端会话和能力代次
  M->>M: 校验授权根、开关、版本和服务归属
  M->>S: 按需启动或复用，发送最新快照
  S-->>M: 位置、诊断或候选
  M->>M: 复核权限、代次、摘要并过滤路径
  M-->>T: 标明来源、覆盖范围和部分原因
  T-->>A: 交付证据，必要时另查调用方
```

- [设置契约](../packages/shared/src/domains/settings/lspSettings.ts) 管理服务 ID，目标端 discovery 和 live 管理发现、授权和重载。同步设置列表、文案及热撤权测试。自定义 servers 的替换语义保留，旧配置读取不增加信任。跨端新字段先更新共享协议与运行时校验，再协商启用。
- 服务池按 workspaceIdentity（缺失时用路径）、授权根、工程根、remoteSessionId 与服务槽隔离。辅助结果独立标来源，修改文件、配置、断线、撤权后丢弃迟到结果。一次取消只影响本次等待。桌面连续投递与手机回放共享已生成结果，回放不重复查询或申请写入。
- 离线能力以断网实测为准。JSON/TOML 仅访问固定本地 schema 和根内授权引用。Tailwind 静态发现不加载 JS 配置或插件；若服务启动必须执行项目代码，则走独立授权或保持不可用。外部工具、下载与项目脚本不得借查询绕过既有执行权限。

## 第三阶段 跨语言与发布验收

1. P5 优先打通 package.json → tsconfig → Vue/React 入口、Cargo.toml → Rust 成员、Spring YAML → Java 配置、Mapper XML → Java 接口。按符号绑定、配置引用、文本候选分别标注。仅经语义验证的修改才进入编辑预览。
2. P6 使用混合仓库、300 个以上 SFC 和跨模块后端，记录服务版本、依赖、首次与重复 P50/P95、子进程峰值内存、返回字节和 AI 工具次数。每种工程同机测 10 次冷、50 次热。建议门槛为原路径新增启动零次、同名误改零处、遗漏与未知显式报告，既有路径 P95 回退超过 10% 时复测定位。
3. 每批执行类型、Lint、架构与受影响回归。服务新增另跑制备、CLI 包、目标平台安装和断网探针。远端覆盖同路径不同身份、旧端、重连和撤权；本机回环和跨机分别记录。按独立服务开关回退，保留历史结果可读性。

## P4.2～P4.5 实施契约

- Read 只分析当前完整授权输出。工作区清单标记为根线索，入口和构建配置提取静态导入，.vue 提供 SFC 证据。按文件呈现 Vue、React、混用或未知。由模型结合最近清单核对，同一会话切换包不复用推断。JSX 语法、类型导入、注释和动态字符串均不作为运行时框架证明。
- workspaceScan 是唯一诊断基线所有者。原生缺失锚点或锚点没有诊断时，按权限复查锚点。上轮同范围有问题的文件若变空或消失，也有界复查。单次最多补查 20 个文件；缺报、冲突、身份不一致、过滤、失败、超限、源码变化或迟到结果不建立增减结论。冲突保留实际单文件诊断与路径。显式 files 仍按原授权逐个核验，拒绝后续披露。
- 查询不改变协议。服务成员候选未穷尽与本地裁剪分开表达。修复按原序号标记拼写、创建、忽略与阻断，保留原有预览摘要和权限复核。空声明显式另查定义。Vue 仅静态展开本地可解析的继承和交叉类型，限制深度并去环；动态组件记录待查位置，禁止凭静态线索改名。TS/JS、React 使用现有 tsserver 绑定，测试追踪跨文件属性、别名及同名干扰。

```mermaid
sequenceDiagram
  participant A as 工具
  participant S as workspaceScan
  participant P as 目标 LSP
  A->>S: 同会话、成员、锚点、分组，替换旧票据
  S->>P: 原生报告或显式文件诊断
  P-->>S: 文件、问题、服务身份
  S->>P: 缺报时经授权有界复查
  P-->>S: 单文件证据
  S->>S: 再验权限、票据、范围和预算
  S-->>A: 完整同组比较或部分证据
```

桌面实时和手机回放只消费已生成的结果。按批撤回提示、复查及服务包即可回退。

### Windows 验收记录

- P4.2 在 Read 的完整输出内最多检查开头 16384 个 UTF-16 单元的连续静态导入及直接 require。覆盖混合工作区、Vue JSX、Vite 双插件、类型导入、截断、注释和切包。遇到无证据的 JSX 提示继续核查，不增加文件访问。
- P4.3 构造原生漏报、错误消失、补查服务变化、源码版本冲突、撤权和并发迟到。核实冲突路径与诊断保留，失效基线无法用于比较。额外查询只发生在需要核查的原生扫描中。
- P4.4 同一候选序列验证创建、拼写命令和忽略诊断的标记及原编号。成员服务未穷尽时报告 partial，本地丢弃候选时另标 truncated 和 output_limit。
- P4.5 真实 tsserver 配合最小 React 类型声明，跨项目引用追踪共享接口至 TSX 和 JSX，检查改名补丁排除同名无关组件，验证 Hook、Context、JSDoc 和 CommonJS。真实 Vue 包验证泛型继承、交叉类型、循环保护、动态组件坐标、静态 is 绑定、模板、依赖变化及本机协议回环。Pinia、Router、Nuxt 复用既有专项和模拟声明测试。完整应用、实际跨机和在线模型准确率另验。
- CLI 构建及相关 67 项回归通过，类型检查、Lint、架构检查通过。验证命令在 apps/lcode-cli 运行。

```powershell
node --import tsx --test --test-concurrency=3 packages/core/src/tool/handlers/lsp*.test.ts packages/adapters/src/lsp/agent-queries.test.ts packages/adapters/src/lsp/vue*.test.ts packages/adapters/src/lsp/real-*.test.ts packages/adapters/src/lsp/inferred-project.test.ts packages/core/src/tool/handlers/read*.test.ts packages/bootstrap/src/lcode-protocol/project-native-lsp-vue.integration.ts packages/cli/scripts/lsp-bundle.test.mjs
```
