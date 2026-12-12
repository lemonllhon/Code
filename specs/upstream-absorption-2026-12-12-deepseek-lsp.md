# LCode 语义导航工具 LSP 执行方案

2026-12-12 · 执行方案与实施记录 · 对应 [execd 首期记录第 7 节](upstream-absorption-2026-12-12-deepseek-execd.md#7-后续候选与重审条件)

## 1. 用户能得到什么

建议先交付一个名为 `LSP` 的只读工具，用 TypeScript / JavaScript 真实工程跑通定义、引用、实现、悬停四项操作。首个试点由用户在目标设备配置已安装的语言服务器。对普通目录探索继续用 Outline、Grep 和 Read。遇到同名、别名、接口分派或准备改签名时，再按源码位置查询 LSP。第一条可发布链路须覆盖工具可见性、目标端进程、真实语义结果及退出清理。

| 用户任务                          | 当前工具可观察的事实                                      | 预期改进和判定方式                                                                |
| --------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 找到 `service.getUser(id)` 的定义 | Outline 按符号名找候选，Grep 同时命中其他类、注释及字符串 | 在调用点查 definition，返回正确声明的文件与范围。另一同名类不出现                 |
| 调整导出函数的参数                | 搜索原名可能遗漏 `import { load as fetchUser }` 的调用    | 在声明上查 references，保留声明与别名使用点，用真值表核对；只返回一部分时明确标注 |
| 找到接口的具体实现                | 文字搜索依赖命名和显式 `implements`                       | 在接口方法上查 implementation；返回多个实现，能力缺失与确实没有实现分别展示       |
| 判断泛型推断后的返回值            | 模型阅读声明、上下文后推断                                | 悬停返回当前项目推断出的类型和文档，有歧义时可再 Read；修改后仍执行项目类型检查   |

**交付判据**：同一夹具中两个同名方法、一个重命名导入、两个接口实现及一个含 emoji 的调用点均能按预期定位。真实服务器版本、项目配置、冷启动和热查询数据随结果归档。动态调用、反射、工程外引用和服务端索引范围会影响召回，工具文案只描述本次服务端返回的集合。

## 2. 基线与上游吸收记录

本轮为源码分析与执行设计。LCode `L-GO@1ac5c931`，版本 6.3.0，开始时工作区干净，freshness 相对 `origin/main` ahead 0、behind 0。仓库指定 Node 24.21.0、pnpm 10.34.6。前轮已快进并核对 deepseek-harness `master`，本轮按本地固定对象复核。上次审阅点和本轮检查点均为 `741a7ae1a5`。

| 来源                                                    | 审阅范围                                                                                             | 当前采用情况                                         | 本轮处置                                                                           |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `@deepseek-ai/dsh-lsp`、`dsh-lsp-stdio`、`dsh-tool-lsp` | `da0d984253..741a7ae1a5` 的 `packages/lsp` 只有三个包的版本从 `0.2.3-alpha.4` 更新到 `0.3.0-alpha.1` | LCode 尚未引入这三个包                               | 继续审阅目标快照中已存在的实现和测试，采用行为契约。依赖和许可核对在新增依赖前完成 |
| LCode 现有能力                                          | 上一阶段 `ce81e7f7` 及当前检出                                                                       | 已有 execd、VFS、Outline、Grep、工具预算和跨设备路由 | 复用工具和路由框架，长驻双向会话归目标 Agent 的独立适配器                          |

| 候选与上游证据                                                                                                                                                                                                                                                                                                                                          | 拟采用的行为                                                                | 优先级与取舍                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [服务注册表](https://github.com/deepseek-ai/deepseek-harness/blob/741a7ae1a5/packages/lsp/lsp/src/index.ts)                                                                                                                                                                                                                                             | 唯一 provider ID，按最终扩展名小写匹配，冲突整组拒绝，释放后可重新注册      | P0。首期只发布已验证的 TS/JS 映射，后续按语言扩展                                                    |
| [工具入口](https://github.com/deepseek-ai/deepseek-harness/blob/741a7ae1a5/packages/lsp/tool-lsp/src/index.ts) · [渲染](https://github.com/deepseek-ai/deepseek-harness/blob/741a7ae1a5/packages/lsp/tool-lsp/src/render.ts)                                                                                                                            | 四项操作、1 基 UTF-16、引用含声明、结果限额、按需使用的提示                 | P0 定义、引用和 hover，P1 实现。四项都进入首期验收。LCode 同时约束 UTF-8 字节                        |
| [实例池](https://github.com/deepseek-ai/deepseek-harness/blob/741a7ae1a5/packages/lsp/lsp-stdio/src/index.ts) · [查询生命周期](https://github.com/deepseek-ai/deepseek-harness/blob/741a7ae1a5/packages/lsp/lsp-stdio/src/instance.ts)                                                                                                                  | 首次并发合并启动，同实例串行，单次打开文档，结束关闭文档，复用进程          | P0。加上 LCode 的资源所有者、远端代次和项目变更规则。只读传输故障限一次恢复                          |
| [主机文件](https://github.com/deepseek-ai/deepseek-harness/blob/741a7ae1a5/packages/lsp/lsp-stdio/src/host.ts) · [协议转换](https://github.com/deepseek-ai/deepseek-harness/blob/741a7ae1a5/packages/lsp/lsp-stdio/src/translate.ts) · [连接](https://github.com/deepseek-ai/deepseek-harness/blob/741a7ae1a5/packages/lsp/lsp-stdio/src/connection.ts) | 规范路径、边界和字节校验，协商编码与能力，处理 LocationLink、Hover 和异常帧 | P0。目标端执行，跨设备只返回归一化 DTO。上游服务依赖部署方配置，仓库中的实现不能证明机器已有可用服务 |
| [构建后冒烟](https://github.com/deepseek-ai/deepseek-harness/blob/741a7ae1a5/packages/lsp/lsp-stdio/tests/built-lib.e2e.ts)                                                                                                                                                                                                                             | 经公开包入口验证协议、进程和清理                                            | P0。再增加真实 TS 工程、旧节点和双端恢复；夹具验证与语言语义验证分别记录                             |

## 3. 现有落点和必须补齐的接口

以下路径相对 `apps/lcode-cli/packages/`，带仓库链接者除外。表中的 `LspPort`、`LspManager`、`includeLsp`、配置字段及新文件均为拟新增项。

| 层         | 已核对的入口                                                                                                                                                                                                                                                                                                                             | 实施要求                                                                                                                                                    |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 工具注册   | [handlers/index.ts](../apps/lcode-cli/packages/core/src/tool/handlers/index.ts)、[排序](../apps/lcode-cli/packages/core/src/tool/provider-visible-order.ts)、[初始装配](../apps/lcode-cli/packages/core/src/runtime/helpers/runtime-tools.ts)、[分支刷新](../apps/lcode-cli/packages/core/src/runtime/methods/embedded-search-branch.ts) | 排序已有 `LSP`。新增 `lspToolEntry`，两次注册使用同一能力决策，覆盖按组发现、允许/禁用列表和 `cachedTools` 刷新。关闭时旧注册项和提示也须撤销               |
| 既有定位   | [Outline](../apps/lcode-cli/packages/core/src/tool/handlers/outline.ts)、[符号搜索](../apps/lcode-cli/packages/core/src/tool/handlers/outline-symbol-search.ts)、[路径策略](../apps/lcode-cli/packages/core/src/tool/path-policy.ts)                                                                                                     | 现有符号搜索按名称、kind、glob 排序，返回行范围。LSP 必须有精确列。`resolveWorkspacePath` 只解析路径，目标端另做根目录及真实路径检查                        |
| 工具契约   | `contracts/src/tools/outline.ts`、`contracts/src/tools/index.ts`、`contracts/src/index.ts`                                                                                                                                                                                                                                               | 新建 `tools/lsp.ts` 和 `interfaces/lsp.port.ts`，从公开入口导出。模型输入保持简单扁平对象，运行时严格校验，区分可恢复业务错误与取消                         |
| 工具执行   | `core/src/runtime/types.ts`、`tool/execution-context.ts`、`tool/executor/{types,impl,call-execution-context,call-handler-execution}.ts`                                                                                                                                                                                                  | `AgentRuntimeDeps → ToolExecutorDeps → ToolExecutionContext` 传可选查询端口。按原权限和工具准入执行，沿用 trace、signal、deadline。子任务只借用查询能力     |
| 本地资源   | [app-adapters.ts](../apps/lcode-cli/packages/bootstrap/src/app/app-adapters.ts)、[session-resource-close.ts](../apps/lcode-cli/packages/bootstrap/src/app/session-resource-close.ts)                                                                                                                                                     | 新建 `adapters/src/lsp/`，在 adapters 包 exports 开公开子路径。bootstrap 创建或接收外部实例，记录 `ownsLspPort`。覆盖装配失败、正常关闭、重复关闭和失败重试 |
| 项目与远程 | [工具路由](../apps/lcode-cli/packages/core/src/tool/project-routing.ts)、[共享契约](../packages/shared/src/domains/workspace-git/projectNative.ts)、[目标 Agent](../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/project-native-server.ts)                                                                                       | 加入 `PROJECT_NATIVE_TOOLS`。目标 Agent 管理语言服务器，首期通过已有 Project Native 通道增加专用操作。见第 7 节                                             |
| 插件与界面 | [插件诊断](../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/plugins.ts)、[会话摘要](../packages/ui/src/features/conversation/timeline/conversationToolLiveSummary.ts)                                                                                                                                                             | `lspServers` 当前属于 `diagnosticOnly`。首期由用户级配置提供进程定义。复用工具卡片显示操作、相对路径、行列和截断状态，补中英文、手机窄屏与深浅色验收        |

## 4. 工具契约与用户体验

### 4.1 位置、输入和权限

示例文件第 12 行为 `const x = service.getUser(id)`，其中 `getUser` 从第 19 个 UTF-16 码元开始。先通过 Read 确认当前行。工具调用示例：

```json
{ "operation": "goToDefinition", "file_path": "src/use.ts", "line": 12, "character": 19 }
```

`operation` 严格四选一，`file_path` 为非空文件路径，`line` 和 `character` 为从 1 开始的正整数。项目选择器由现有 `model-contract.ts` 和 `registry.ts` 在多成员能力可用时附加，调用前消费。拒绝额外字段、目录、越界行列、代理对中间和非 UTF-8/二进制源。行尾后一位可作为光标，空行只允许第 1 列。CRLF 作为一个换行，制表符计一个码元，emoji 通常计两个；读取和下发采用同一份解码文本及 BOM 规则。工具层只做一次 1 基到 0 基转换，服务端范围还原为 1 基、尾端不含。未声明编码按 UTF-16；其他协商结果明确报错。[LSP 3.17 规范](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/)

| operation            | wire 方法                     | 必须验证的结果                                                                                                  |
| -------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `goToDefinition`     | `textDocument/definition`     | 单个 Location、数组或 LocationLink 数组。链接用 `targetUri` 和 `targetSelectionRange`                           |
| `findReferences`     | `textDocument/references`     | `context.includeDeclaration=true`，声明也计入位置数。不能把条目数当成调用次数                                   |
| `goToImplementation` | `textDocument/implementation` | 保留所有可见实现，按位置去重；无 capability 时提示查找接口名和实现候选                                          |
| `hover`              | `textDocument/hover`          | 兼容字符串、带语言的代码块、数组和 MarkupContent，输出受限纯文本和可选范围。禁用可执行链接、HTML 和远程资源加载 |

### 4.2 成功、部分结果和失败

示例响应为设计样本。wire URI 由目标操作系统解析，回到模型的路径相对于选中成员根。`projectMemberId` 由路由层关联，可继续用于 Read。

```json
{
  "operation": "goToDefinition",
  "status": "ok",
  "locations": [
    {
      "file_path": "src/service.ts",
      "range": { "start": { "line": 8, "character": 3 }, "end": { "line": 8, "character": 10 } }
    }
  ],
  "truncated": false,
  "omitted": 0
}
```

- 成功结果按操作校验。位置型只带 `locations`，hover 只带 `hover: {text,range?}` 或 `null`。合法 `null`、空数组或无悬停内容记 `empty`，建议确认光标。命中按规范路径和完整范围去重、稳定排序。非法范围、损坏 JSON 或响应类型错误走 `malformed_response`。
- 先过滤不可读、根外、错误设备和非文件 URI，再按条数与字节裁剪。返回 `status: partial`、`reasons`（`scope_filtered`、`location_limit`、`output_limit`）、`truncated` 及已授权范围内因预算省略的 `omitted`。全部被过滤仍为 partial，隐藏路径、内容和被拒绝数。只对实际截断置 `truncated=true`。额外结果通过更窄的符号查询或 Read 核实。
- 建议首期最多 100 个位置、16,000 字符且最终模型文本不超过 20 KiB，结构化结果序列化最多 64 KiB。提示和截断说明计入预算。按完整位置或 Unicode 边界截断。会话只留受限结果，不保存原始 JSON-RPC、源码全文和 stderr。
- 失败走原工具失败通道，带可序列化 `code`、短原因、`recoverable` 与建议。`invalid_position` 提示重读定位；`unavailable`、`unsupported_operation` 使用同目标 Outline/Grep；`permission_denied` 停止；`source_changed` 要求重读；`timeout`、`server_exited`、`protocol_error` 记录阶段；用户取消映射 `ToolCancelled`。替代工具另行调用并执行各自权限，结果标明真实来源。导航与 hover 均不建立 Edit 所需的 Read 证据。

## 5. 语言服务器配置、信任与交付

**试点默认关闭**。配置入口采用目标设备的 `getDefaultConfigPath()` 所指用户文件，默认 `~/.lcode/cli/config.json`，遵循已有数据目录重定向。下列 `lsp` 节点为拟议格式，路径仅示意。首期选 TypeScript 与 JavaScript，原因是本仓库能提供多包、路径别名、TSX 和接口的真实夹具。项目的 TypeScript 编译依赖不能证明已安装独立语言服务器。

```json
{
  "lsp": {
    "enabled": true,
    "trustedRoots": ["/work/team-app"],
    "servers": [
      {
        "id": "typescript",
        "command": "/opt/devtools/node",
        "args": ["/opt/devtools/typescript-language-server/lib/cli.mjs", "--stdio"],
        "extensions": {
          ".ts": "typescript",
          ".tsx": "typescriptreact",
          ".js": "javascript",
          ".jsx": "javascriptreact",
          ".mts": "typescript",
          ".cts": "typescript",
          ".mjs": "javascript",
          ".cjs": "javascript"
        }
      }
    ]
  }
}
```

1. 在 `adapters/src/config/{schema,file-config.adapter,config-factory,project-config.adapter}.ts` 验证来源。只从已确认的用户层提取可执行配置，进入项目合并前剥离，拒绝项目文件覆盖或启用，忽略来自模型、插件清单及工作区的启动参数。无效配置隔离为 LSP 诊断，保留其他工具。以使用新配置创建的资源 owner 为生效点，首期不做热更新。
2. 启动前验证命令及入口为目标端已授权的绝对文件，按参数数组直接启动。Windows 选显式 `node.exe` 与已安装包真实 JS 入口，避免依赖 `.cmd` 和 shell 解析。macOS/Linux 校验可执行性。先在试点记录 Node、语言服务器、TypeScript 实际版本、入口与许可。语言服务器和 TS SDK 由目标设备准备，首期不自动安装、下载或扫描仓库脚本。
3. 启用配置表示允许使用该程序；还需明确允许其分析对应项目。在用户配置中新增 `trustedRoots` 绝对路径列表，按目标端规范化根精确匹配，空列表默认拒绝。普通文件读取权限与工具禁用规则照常生效。语言服务器可能自行读取依赖、加载工程插件、启动编译子进程或写缓存，路径过滤仅限制工具输入输出。使用受信 SDK 和明确的工作区授权，配置受限、无法满足执行隔离策略时隐藏该能力。最小环境仅带平台必需项、语言运行所需路径和区域设置，清除凭据、启动注入和无关代理配置。
4. 第一阶段使用受控 stdio 测试服务验证协议，再在固定版本的真实 `typescript-language-server` 和 TypeScript 上验证语义。若考虑引入 JSON-RPC 库，先验证消息字节上限、取消、跨平台子进程关闭、依赖许可证及 CLI 打包；未满足前把选型留在第 0 步。`tsserver` 本身使用不同协议，不能直接替换 LSP stdio 入口。

## 6. 资源所有权、文档一致性与恢复

```mermaid
flowchart LR
  M[模型或 Explore] --> T[Core 工具注册和权限]
  T --> R[本轮已接受的成员范围]
  R -->|同端| A[本地 App 的 LspPort]
  R -->|跨端| H[窗口 Host 核验签名和连接代次]
  H --> P[目标 ProjectNativeServer 的 LspPort]
  A --> L[对应目标的 LspManager]
  P --> L
  L --> F[目标文件系统及用户配置]
  L --> S[stdio 语言服务器]
  T --> O[Outline / Grep / Read]
  O --> E[原有执行及文件系统端口]
  T --> V[工具事件和会话投影]
  V --> D[桌面实时]
  V --> W[手机快照和缺口恢复]
```

`LspPort` 对工具只公开 `query(request, {signal, trace})`。内部 request 包含 `operation`、选定目标上的绝对 `filePath`、0 基 `position` 和由调用上下文绑定的工作区范围。可执行路径、环境、原始方法名、任意 JSON-RPC 参数均不属于工具输入。资源管理侧增加 `invalidate(scope, paths?)` 和幂等 `close()`，通过单独的管理接口只交给 bootstrap。实现只依赖公开 contracts 和目标适配器。Rust execd 继续承担一次性命令、VFS、Outline；现有 `exec_run` 的结果帧和后台日志接口缺少双向协议所需的持续写入及请求关联，首期无需改变 Rust wire。

每个资源所有者维护自己的实例表。key 按 `owner → workspaceIdentity?.trim() || workspacePath → 目标规范根 → providerId → 配置代次` 分层，远程同时绑定实际 `remoteSessionId` 和 attachment 代次。初始化时使用选中成员根作为 `rootUri`、`workspaceFolders` 和 cwd，让 TS 服务按工程配置发现子项目；同一工作区内先用 monorepo 夹具验证 project references。不同工具调用的临时 cwd 只参与解析输入。一个实例只保存进程、连接、协商能力、串行队列和失效代次。索引由语言服务器持有。

```mermaid
sequenceDiagram
    participant C as Core 与权限
    participant A as 目标 LspManager
    participant F as 目标文件系统
    participant S as 语言服务器
    C->>A: query + scope + signal + trace
    A->>A: 选 provider，按实例排队，轮到时复核授权
    A->>F: realpath，限长读取，记录文档版本和工作区代次
    alt 首次或旧实例已失效
        A->>S: 启动，initialize
        S-->>A: 编码、同步方式、操作能力
        A->>S: initialized
    end
    A->>S: didOpen 当前磁盘文本
    A->>S: 仅发送选定的 textDocument 请求
    alt 正常响应
        S-->>A: locations / hover / null
        A->>A: 校验范围，过滤路径，复核代次并裁剪
    else 调用取消
        C->>A: abort 当前调用
        A->>S: $/cancelRequest 对应请求 ID
        A->>A: 拒绝迟到结果，必要时回收该实例
    end
    opt 已成功打开且连接仍可用
        A->>S: didClose
    end
    A-->>C: 唯一结果或类型化失败
```

### 6.1 实例与资源预算

- 单实例状态为 `absent → starting → ready → closing → absent`。启动 Promise 在首次等待前登记。失败、取消或旧进程退出只删除对应代次。已关闭的 owner 拒绝新请求。并发请求共享启动，排队取消只移除自己。不同根或 provider 可并行。首期建议每个 owner 最多 2 个活跃实例、每实例最多 8 个等待者、空闲 5 分钟回收。达到上限先关闭空闲最久实例，全忙返回 `busy`。压力测试同时报告多会话总进程数。
- 建议沿用上游单文档 4,000,000 字节、单消息 16,000,000 字节，诊断尾部单独限 64 KiB。按字节解析 `Content-Length`，覆盖分包、粘包、背压、乱码、重复头、超大帧和 EOF。stdout 只承载协议，stderr 有界消费。每个请求 ID 仅结算一次，回收定时器、监听器和 pending 表。仅实现确需的服务端请求，如受限 `workspace/configuration`、`workspace/workspaceFolders`，拒绝 `workspace/applyEdit` 以及未经支持的动态注册或命令，未知请求按协议回复。
- 建议工具时限 60 秒。沿用 `call-handler-execution.ts` 在准入后启动的 `ToolDeadline`，统计权限等待、工具准入、实例排队、初始化和查询各阶段。初始化建议最多 15 秒，单次请求最多 30 秒，均受剩余总时限约束。超时与显式取消分别结算。已发请求取消后仅给清理留有界宽限，失去同步时销毁实例再服务后续队列。普通等待者退出不能终止其他调用持有的启动。
- 仅复用中的进程异常断开且原调用仍有效、旧进程树已确认退出、原目标代次和文档版本一致时，允许同目标重建一次。初始启动失败、权限拒绝、无能力、坏帧、取消、超时和清理失败均直接返回。新建实例不重放旧队列已完成请求。既有 Bash/Git 的 `outcome_unknown` 规则独立生效。
- 关闭先停止准入，终止排队和活动请求，发送 `shutdown`，收到响应后 `exit`，在剩余预算内清理受管子进程树。当前 session 默认关闭预算为 6 秒，建议正常关闭 2 秒、进程树回收 2 秒，多个实例并行清理并共享同一关闭 Promise。超出预算记录待清理资源，沿用原关闭重试路径，确认退出前阻止复用。覆盖 Win32 子进程和 POSIX 进程组。

### 6.2 如何避免修改后仍查到旧代码

1. 以目标磁盘已保存内容为依据。单次查询轮到时读取源文件，使用 `didOpen → 请求 → didClose`，只复用服务进程。旧式 `textDocumentSync=1/2` 或对象 `openClose=true` 可用，其他返回不支持。文档在同一连接内分配递增版本。首期不维护编辑器未保存缓冲区，后续接入编辑器时另定版本所有者与 `didChange` 协议。
2. 在 `app-adapters.ts` 和远端同一 `onPathsMutated` 回调分发 VFS 与 LSP 失效，先同步提升该根的失效代次，再分别异步清理。LSP 属于工作区级读操作，沿用 [工作流工具准入](../apps/lcode-cli/packages/bootstrap/src/app/workflow-tool-operation-admission.ts)，避免只锁查询文件而漏掉依赖写入。能力不完整时使用冷重建保证下一次已知变更后的查询；不靠固定延时等索引。
3. 对 Edit、Write、删除、配置和依赖变更，首期保守标脏该根。Bash/Git 有潜在写入、批次、后台完成及结果未知时接入原执行完成和失效路径，路径不明按工作区处理。显式穿过 `invalidatePaths` 的调用与文件写穿透汇聚到同一管理方法。后台执行期间、其他窗口或外部进程写入可能绕过回调，查询前后校验源文件摘要和代次，变化返回 `source_changed`。外部依赖的一致性依赖语言服务器的文件监视；强制测外部依赖变化，不能稳定观测的 provider 限制为单次实例或暂缓启用复用。
4. 按[既有读取状态所有者](../apps/lcode-cli/packages/core/src/tool/read-file-state.ts)验收。LSP 内部读取不写 `readFileState`，跳转结果不能解除 Read-before-Edit。返回前校验源、目标范围和权限，过滤根外符号链接、非文件 URI 及不可公开路径。对绝对路径、空格、中文、URI 转义、Windows 盘符、UNC 和大小写分别验证。

## 7. 跨设备、工具发现与交付

1. **选择目标**。沿用 `selectProjectToolMember`。先看显式成员，再按绝对路径匹配，最后使用已接受的主要成员。同路径不同设备有歧义时要求 `projectMemberId`。同端多目录也必须使用选定成员的根、身份和权限。`workspaceIdentity` 用于隔离，文件操作用 `workspacePath`。目标缺少服务时直接提示在该设备配置。
2. **传输契约**。扩展 `projectNativeOperationSchema`，新增 `port: lsp` 与 `method: capabilities | query` 两个受限组合，前者空参数，仅返回可配置的扩展名和协议版本，后者只接受一个严格对象 `{operation, filePath, position}`，内部位置为 0 基。用共享 schema 限定字段、数值范围、结果及错误，并从 [共享协议入口](../packages/shared/src/lcode-protocol/index.ts) 对齐 `project/native` 和 `project/routeNative`。保留旧端口现有合法组合，拒绝拼接错误的 port/method，双端解析。调用方只发送路径及坐标，目标从已验证的 envelope 取根、身份与配置。
3. **路由与回收**。复用 [窗口路由](../packages/desktop/src/host/workspace-runtime/windowProjectNativeRouter.ts) 的签名与 attachment 校验。`project-routing.ts` 的远端覆盖当前会清空源 `remoteSessionId`，应从签名 endpoint/目标 workspace 取真实远端值，严禁借用源值。目标 `ProjectNativeServer` 当前按 `ownerId` 建表，一个 owner 可访问多个成员，需在其内部按目标范围再分区。新端口在通用 exec 分派前显式处理，沿用 `owner.calls`、`callId`、`cancelCall` 和 `close`，会话结束、路由淘汰、目标关闭都要触发释放。旧 attachment 的回包不得应用到新一轮。跨端失联不回送源机器执行。
4. **能力发现**。本地根据用户配置、受信根、程序可解析性和原工具策略决定可见性。混合项目在已签名的成员上下文里按需做无启动的能力查询，同一目标代次共享结果，探测失败仅隐藏相应能力。任一准入成员可用才发布 `LSP`；实际调用重验选中成员。取消、切项目、配置代次或重连使旧快照失效。旧节点拒绝新方法，常规 Read、Outline、Grep 和会话 admission 继续可用。服务初始化才确定的 operation 能力在请求时检查。
5. **模型和子任务**。工具简述明确首选使用时机、定位规则、返回限制和 Read 要求。检查 `runtime/helpers/tool-allowlist.ts`、`subagent/{explore-tools,profile,explore}.ts` 和 `tool/scheduler.ts`。主会话先行，Explore 的两种搜索分支都只在继承已授权查询端口后开放，子任务退出不关闭父进程池。工作流和其他 profile 沿用明确的允许集合。分组搜索、工具刷新、模型切换后不产生重复条目。
6. **显示**。仅复用现有工具事件与快照。卡片示例 `LSP · 查找引用 · use.ts:12:19`，展开显示 `src/service.ts:8:3`、匹配文件和有限文档，空结果、裁剪、权限不足、服务缺失、超时分别展示。Desktop `desktop-continuous` 消费一次终态，手机 `web-remote-replayable` 通过快照和补差恢复同一条记录。恢复、展开和历史回放都不启动语言服务器。使用现有文件打开能力并核对成员归属，缺少目标跳转能力时只展示位置。UI 改动前读 `DESIGN.md`。

## 8. 实施顺序与可独立验收的提交

建议按下表拆分，先完成 0 和 1 的共享接口。随后 2、3 可用同一假端口并行开发，4 在两者合并后进入，5 和 6 共同决定是否扩大试点。每个行为改动先更新领域 spec，记录一条在原实现下失败的回归，再提交实现和验证证据。各步只有通过正常入口的用例才计为完成。

| 步骤                 | 工作项与产物                                                                                                                                                                                                                                                                                                                              | 退出条件                                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 0 · 验证技术选型     | 固定 TS 语言服务器、SDK、Node 和实际启动入口；对照 [上游 TS 四操作用例](https://github.com/deepseek-ai/deepseek-harness/blob/741a7ae1a5/packages/lsp/lsp-stdio/tests/typescript-server.e2e.ts)。上游 lockfile 的 `typescript-language-server@5.3.0` 仅作候选。测 Win32、Linux 和 macOS 的启动、初始化、查询、退出、子进程回收和构建后装载 | 生成版本矩阵、真值文件、冷/热原始数据；确认真实服务适配性和 JSON-RPC 库选型。未通过的平台维持关闭          |
| 1 · 契约与基线       | 新建拟议 `specs/lsp-navigation.md`，补远程与权限相关 spec，定义 shared DTO、contracts 工具 schema、LspPort、错误表、配置来源、夹具和接口示例                                                                                                                                                                                              | schema 严格往返，模型端 schema 可用，缺端口默认关闭；记录现有 Outline/Grep + Read 的准确率、调用数和字节数 |
| 2 · 服务端与生命周期 | 新建 `adapters/src/lsp/` 的配置注册、进程连接、协议转换和实例管理。接本地构造、关闭和失效。保留 adapter 公共入口和依赖声明                                                                                                                                                                                                                | 假服务故障矩阵通过，真实服务可查询，单实例并发只启动一次，清理后零存活子进程                               |
| 3 · 工具与执行器     | 注册、模型描述、权限、预算、读取状态和 Explore。先使用假端口，通过工具执行器和模型 schema 走一轮                                                                                                                                                                                                                                          | 禁用、刷新、聚合发现和子代理可见性一致，真实拒绝时零进程，点击或重放零调用                                 |
| 4 · 集成与远端       | 本地真实端到端，再接 Project Native 端口、目标配置、owner 释放和版本兼容。覆盖同端多根、跨端同路径、旧节点和重连                                                                                                                                                                                                                          | 源设备无服务、只有目标可用时仍可准确查询。切换和取消不会跨设备，旧目标无法静默误用本地能力                 |
| 5 · 用户可见交付     | 会话摘要、详情、国际化和帮助提示；补协议投影、桌面与手机 E2E。重新构建 CLI 和目标 Agent，用产物执行一次真实导航                                                                                                                                                                                                                           | 桌面和手机结果一致，恢复时工具调用计数不变；已安装版本与源码版本分别记录                                   |
| 6 · 试点与回滚演练   | 同一固定工作区完成语义对照、资源压力、开关切换、旧数据回放，更新本轮记录                                                                                                                                                                                                                                                                  | 通过第 9 节门槛，附平台差异和未解决项，明确可启用的语言及设备组合                                          |

## 9. 回归矩阵与测量方法

### 9.1 一份可重复使用的语义夹具

建临时工程，固定 `tsconfig.json` 开启 strict、JS 检查和路径别名。`src/contract.ts` 定义 `UserReader.getUser`，`src/local.ts`、`src/remote.ts` 显式实现；`src/unrelated.ts` 定义同名无关方法并放入注释和字符串。`src/service.ts` 导出 `load`，`src/use.ts` 以 `fetchUser` 别名调用两次，在其中一处前面加入 emoji。另设一个 TSX 调用者、一个 JS 调用者与一个 project reference 子工程。为每个查询存放文件、输入位置、必须包含和必须排除的范围。对接口分派允许服务端返回合法额外项，按已锁定版本分类说明。真值由源码手工标注，不能直接把首次运行输出当期望值。

| ID  | 触发方式                                                                                  | 断言与证据                                                                                   |
| --- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| T01 | 未配置、禁用、无可执行文件、重复扩展名、项目覆盖、未授权根，刷新工具两次                  | 无可用目标时模型看不到 LSP，无启动；其他工具仍可用，诊断能定位配置项                         |
| T02 | 有效配置，主会话、Explore 两分支、受限 child、禁用列表及 grouped ToolSearch               | 注册数量与描述一致。权限拒绝时没有读正文、语言服务器启动或结果回传                           |
| T03 | 中文、emoji、CRLF、制表符、空行、代理对中间、越界、空格路径及 URI 编码                    | 对合法位置验证正反映射和精确范围。非法位置发往服务器的查询数为 0                             |
| T04 | 真服务跑四操作，另测空白位置、缺失能力、返回 LocationLink、Markdown、混合 Hover           | 对照真值，声明和调用分开计。未命中、不支持与协议损坏严格区分，hover 提取关键类型             |
| T05 | 同实例并发 8 次，取消排队者和运行者；另一个根同时查询                                     | 单次 initialize，打开与关闭成对，其他任务继续，旧代次回包无法结算新任务                      |
| T06 | 进程预先退出、发出后退出、拒绝取消、帧拆分或超长、服务请求写文件、关闭超时                | 重建最多一次且遵守原时限，协议损坏时立即停用，磁盘无服务请求引发的写入，队列和子进程最终清空 |
| T07 | 先查询，再 Edit/Write、Bash 生成依赖、修改 tsconfig、外部重命名、删除和后台写入；在途改动 | 下一次定位反映新内容或明确失效；旧结果不覆盖新版本；只有 LSP 证据时 Edit 仍要求 Read         |
| T08 | 目标文件为目录、二进制、超限、非法 UTF-8、符号链接越界，返回外部依赖和非文件 URI          | 入口拒绝或过滤，全部过滤不冒充零命中；跨设备载荷、日志和 UI 不含被过滤路径与内容             |
| T09 | 101 个位置、长中文 hover、重复位置、乱序、只有末项超限                                    | 稳定排序去重、标明省略及原因，JSON 可解析，结构化与模型字节均合规                            |
| T10 | 两设备同路径不同代码，同端两个根；显式选择、路径歧义、旧协议端、断连后新 attachment       | 精确命中原目标或显式失败。源机器无替代查询，旧代次无回写；取消、关闭只影响归属资源           |
| T11 | 正常关闭、初始化中关闭、启动失败、重复关闭、子任务关闭、空闲回收                          | 无泄漏、无重复启动、无已关闭 owner 复活。子任务释放后主任务仍可查询                          |
| T12 | 桌面实时，手机在查询过程中断网再恢复，二次展开，禁用后重开历史                            | 一次调用一个终态，快照与增量内容一致，重放新增查询数 0，手机小屏可读                         |

现有回归入口包括 `core/src/tool/{scheduler,project-routing}.test.ts`、`core/src/runtime/methods/project-routing-recovery.test.ts`、`bootstrap/src/app/{workflow-tool-operation-admission,session-close-retry,native-execution-e2e}.test.ts`、`bootstrap/src/lcode-protocol/{project-native-server,transport-project-native}.test.ts`、`bootstrap/src/lcode-protocol-v4/execd-result-delivery.test.ts` 和 `packages/ui/src/features/conversation/timeline/conversationToolLiveSummary.test.ts`。新增测试建议分成纯转换、假 stdio、真实 TS、跨 Host 和用户交互五组。CLI 使用当前 `node --import tsx --test` 入口，先更新所依赖包的 dist；真实服务不可用时明确记录跳过，发布矩阵不得将跳过项判为通过。

### 9.2 量化价值及回滚

- 对照组用 Outline + Grep + Read，实验组允许调用 LSP。固定提交、工具预算、同一批问题和预期位置。记录正确命中、误报、漏报、Read 次数、工具往返、模型可见 UTF-8 字节和端到端时间。仅在相同模型和 tokenizer 实测时报告 Token。没有实测数据的栏目保留待测。
- 小工程和本仓库各做 5 次冷启动、30 次复用查询，分别统计首次可用时间、热查询 p50/p95、排队时间、峰值 RSS、进程数量及回收时间。记录设备、操作系统、版本、文件数和缓存状态。首轮建议目标为小工程冷启动每次在 15 秒内、热查询 p95 在 2 秒内。大型工程先拿基线再定阈值。阈值是验收建议，尚无性能结论。
- 放行条件为锁定夹具必选位置全部命中、无关同名误报为零、取消和越权用例无泄漏、会话恢复重复派发为零。比较同名与别名任务的阅读字节和时间，若新增延迟抵消收益，调整工具提示或缩小适用任务，保留按需启用。
- 观察事件只记录操作、语言、阶段、延时、数量、字节、复用/冷启、错误码与已有追踪标识。关闭 `lsp.enabled`，重建相关 owner，确认工具和提示退出、旧池销毁，历史结果继续显示。升级先发布能读新 DTO 的消费端和目标适配器，最后开放模型工具。回退先停止新调用，再降级生产端。

## 10. 后续候选与本轮交付状态

| 候选                          | 重审条件                                                         | 下一阶段验收                                                                 |
| ----------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Python、Rust、Go              | Pyright、rust-analyzer、gopls 各自有可重复工程和目标端版本矩阵   | 每种语言单独验证四操作、根发现、工具链、启动副作用、冷启和退出；按通过项发布 |
| 服务发现与插件 `lspServers`   | 来源信任、跨平台入口、插件更新和卸载时的进程撤销规则明确         | 先展示候选，用户确认后再启用；更新不沿用失效授权                             |
| Diagnostics                   | 明确文档版本、推送/拉取归属、发布时机与陈旧诊断清理              | 同一次编辑后只展示当前版本的错误，记录语言服务与 typecheck 的覆盖差异        |
| Call Hierarchy                | 真实服务器支持 prepare/incoming/outgoing，确定深度和预算         | 循环图去重、分层裁剪、多个根隔离                                             |
| Rename                        | 有跨文件 diff 预览、明确写权限、版本冲突、部分失败恢复与撤销设计 | 单独评审写入工具，覆盖多文件、文件创建/移动、取消与并发修改                  |
| execd 长行 IPC 和后台日志游标 | 继续按上一轮第 7 节的基准与长任务用例排期                        | 分别看实际传输字节、匹配片段完整性、日志缺口和重连读位置                     |

## 11. 实施记录与复测入口

实施基线为 `L-GO@29aaa6b0`，沿用第 2 节固定的 `deepseek-harness@741a7ae1a5`。实际配置和所有权见[语义导航规范](lsp-navigation.md)。上游三包的注册、四操作、stdio 调度、协议转换和构建后验证均采用 LCode 原有端口、工具和 Project Native 路由适配。stdio 连接使用 Node 内置流和有界 Content-Length 解析。CLI 运行时、桌面暂存、独立目录发行包、远端预构建及开发部署共用资源清单，第三方声明进入 `THIRD-PARTY-NOTICES.md` 和 `third-party/inventory.json`。

### 11.1 启用、停用与支持范围

在目标设备 `~/.lcode/cli/config.json` 中合并下列配置，路径换成实际信任的工作区绝对路径。设置 `LCODE_DATA_BASE_DIR` 时沿用原配置目录重定向。保存后重建会话资源。将 `enabled` 设为 `false` 并重新建立会话即可停用，历史卡片继续从快照读取。

```json
{
  "lsp": {
    "enabled": true,
    "trustedRoots": ["/work/team-app"]
  }
}
```

| 服务                                                         | Windows x64 已验证行为                                              | 复用策略                                                     |
| ------------------------------------------------------------ | ------------------------------------------------------------------- | ------------------------------------------------------------ |
| `typescript-language-server@5.3.0` 与 TypeScript SDK `6.0.3` | TS/JS 定义、引用、实现、悬停，含路径别名、TSX 和 emoji              | 同根、同身份和同服务复用。已知写入使实例失效，空闲五分钟回收 |
| `basedpyright@1.40.2`                                        | Python 定义、引用、悬停和查找实现，含抽象基类及显式继承的 Protocol  | 每次结束时回收，外部修改依赖后产物复测通过                   |
| 用户配置的 `servers`                                         | 显式列表替换随包发现，需填写绝对程序路径。单文件 SEA 通过该路径接入 | 未实测外部依赖监视的服务使用单次进程                         |

语言服务使用本机 stdio。真实查询时无需在线安装工具。跨设备连接和模型服务各自沿用已有网络要求。Linux、macOS、真实 SSH 主机、物理手机断网重连和 SEA 单文件装载仍待实机验证。本轮未更改个人配置或发布产品。

### 11.2 证据与限制

| 对应场景      | 本轮证据                                                                                                                                                                                                    |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T01、T02      | 用户配置解析、根匹配、冲突、显式禁用、分组发现、两种 Explore 描述、旧节点和工具刷新。禁用时跳过远端探测，拒绝后查询计数为零                                                                                 |
| T03、T04      | `adapters/src/lsp/real-servers.test.ts` 与协议夹具。声明和别名消费者、同名排除、两个实现及泛型类型通过。未单独量化 project reference 跨工程召回                                                             |
| T05、T06、T11 | 并发串行、取消、异常帧、只读恢复、实例淘汰、空闲关闭、拒绝客户端写入、关闭超时重试、同 owner 并发释放与迟到请求拒绝                                                                                         |
| T07           | `cli/scripts/lsp-bundle.test.mjs` 从构建后的 `lcode.cjs app-server --stdio` 调用。TS 依赖经文件端口与外部写入依次从 `123` 变为 `456`、`789`，Python 外部修改从 `int` 变为 `str`。命令与后台失效另有端口测试 |
| T08、T09      | 非 UTF-8、超限、越界、非文件 URI、部分结果、重复位置和 Unicode 字节裁剪。模型文本与结构化结果分别有 20 KiB 和 64 KiB 上限                                                                                   |
| T10、T12      | 目标路由、取消及过期回包使用协议夹具。桌面增量和手机快照恢复复用同一结果。Chrome 在桌面浅色及手机尺寸深色下验证展开和恢复。当前卡片展示位置，成员身份无法核实时不触发文件跳转                               |

本轮定向验证包括 CLI 综合 83 项、UI 21 项、浏览器 1 项、发行资源与许可 20 项、远程发行与部署夹具 33 项和构建后冒烟 1 项。`pnpm typecheck`、`pnpm lint` 和 `pnpm architecture:check --changed` 通过。构建时 esbuild 对 ESM 源码发现分支中的 `import.meta.url` 给出 CJS 警告，实际 CJS 入口走 `__dirname`，独立目录 Node 和 Electron 均通过发现测试。

### 11.3 TypeScript 性能实测

Windows x64，计时脚本使用 Node 24.14.1 与 tsx，固定随包语言服务器和 SDK。每轮创建新管理器，顺序执行同一位置的 1 次冷查询和 6 次复用 `hover` 后关闭，共 5 轮。保留系统文件缓存。小工程为一个 TS 文件和 strict 配置，仓库入口为 `packages/shared/src/domains/workspace-git/lsp.ts` 的 `lspOperations`。下表单位为毫秒，分位数采用最近秩法。

| 工程   | 5 次冷查询                   | 热 p50 | 热 p95 | 5 次关闭       |
| ------ | ---------------------------- | -----: | -----: | -------------- |
| 小工程 | 696, 680, 698, 683, 691      |      3 |     10 | 9, 8, 8, 8, 8  |
| LCode  | 1646, 1736, 1669, 1667, 1714 |      4 |     60 | 8, 8, 9, 9, 23 |

小工程复用原始值为 `5,3,3,3,3,11,5,3,3,2,8,2,5,3,3,2,2,9,6,3,3,9,3,3,5,3,2,2,2,10`。仓库复用原始值为 `58,4,14,4,4,4,60,14,4,4,3,3,58,4,4,4,11,4,60,13,4,4,3,3,59,5,4,4,4,3`。计时覆盖适配器调用，峰值 RSS、独立排队时间、模型回合成本和相对纯文本工具的端到端收益待测。

### 11.4 候选处置

第 10 节中 Python 已进入随包试点。Rust 和 Go 可接入用户安装的服务，本机缺少可验证的 rust-analyzer 组件与 gopls，未列为已验证语言。插件声明保持诊断用途，自动启动还需用户授权撤销机制。诊断和调用层级等待文档版本与真实服务能力验收。跨文件重命名按独立写入工具评审，需要预览、版本冲突和回滚验证。execd 长行 IPC 与后台日志游标继续沿用首期记录的基准和长任务准入条件。

### 11.5 Python 实现查询补测

`6658dbb9` 随包的 Pyright 1.1.414 对 ABC 和 Protocol 均返回 `unsupported_operation`。替换为 [basedpyright](https://github.com/DetachHead/basedpyright/blob/main/docs/benefits-over-pyright/pylance-features.md) 1.40.2 后，按当前文档的分析通知同步首次跨文件请求。独立测试中，两组样例均精确返回两个跨文件实现，第 3 行第 9 列，排除接口自身和同名无关方法。构建后 `project/native` 查询也已验证。该结果覆盖显式继承，动态生成和隐式结构匹配仍由语言服务决定。

Windows 小型夹具的一次单独运行中，单次进程的定义查询 577 ms、引用 547 ms、悬停 566 ms，ABC 和 Protocol 实现分别 583 与 593 ms，含进程启动与回收。同时运行全仓检查时同组操作为 1354–1498 ms。延时随负载与项目大小变化。21 项导航和工具测试、21 项打包与远程部署测试、构建后冒烟、类型检查、Lint、架构及许可检查均通过。
