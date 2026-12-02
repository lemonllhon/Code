# 项目路由能力声明与恢复边界

## 2026-10-23：目标目录参数误暴露

已确认：registry 为所有原生工具无条件增加 `projectMemberId`；Read 的模型能力投影又重复添加。没有 projectNativeCall 或本轮已接受项目快照时，模型仍看到不可用参数，显式填写后在 executor 路由检查失败。失败发生在文件读取和图片解码之前，不能通过吞掉选择器、绕过权限或换设备修复。

范围传递审查另发现：内部后台/子智能体消息使用 model-only 输入，没有新的用户 intent；`prepareTurnProjectContext` 却无条件移除当前项目范围。目录校验最后一次 await 后也缺取消复查，可能提交迟到范围。

## 产品和接口规则

1. Registry 只提供工具基础 contract。每次 Runtime.getTools 的最终模型投影，由当前 `projectContextForTools` 与 `resolveProjectToolScope` 同时存在派生 `projectRoutingAvailable`；不新增持久化标志或路由缓存。没有快照、没有 resolver、普通单目录/独立 CLI 未提供路由时，不发布选择器。
2. 只有原生 Read/Write/Edit/Glob/Grep/Bash/Git 接收该参数；MCP 的自有 schema 不增删同名字段。Read 的 PDF/图像能力投影和 union schema 保持原规则。有路由时仍是可选参数，不改变既有必填项。
3. Runtime 缓存只存基础 contract，不能缓存某一轮增强后的选择器。项目范围清除、替换、恢复后，每次请求都重新派生。选择器缺省/null 继续使用已接受的主要成员；显式但不可用、未知成员、歧义路径和失效 capability 继续明确拒绝，不降级到本机或另一个成员。
4. 新用户输入在原 CommandInbox/admission 边界固定项目快照，携带到 ledger、队列、retry/edit canonical intent、运行时和派生子 Agent。恢复展示历史不授予执行能力；恢复后的新输入由 Host 重新准入。已接受的队列/重试保留原 scope，不能偷偷读取后来修改的项目定义。
5. 没有新项目 intent 的 model-only 内部续跑沿用该 Runtime 当前已接受的项目范围，与活动循环中吸收通知的语义一致；不从通知文本或历史消息反解析范围。不恢复已结束进程的旧 route token。新用户输入即使缺省项目仍清理旧范围；显式新 intent 优先于当前/继承范围。
6. 每次范围准备在修改前及所有异步校验后检查 AbortSignal，取消结果不得发布项目范围、cwd 和模型提示。原 Host generation/lease/身份校验与 CLI branch fencing 保留。

## 所有者与时序

```mermaid
sequenceDiagram
  participant Client as Desktop continuous / 手机 replayable
  participant Host as 项目与 attachment owner
  participant Inbox as 既有 CommandInbox / ledger
  participant Runtime as 会话 Runtime
  participant Model as 模型
  participant Exec as Tool executor
  Client->>Inbox: 新输入或 canonical retry/edit
  Inbox->>Host: 新输入解析 scope；已接受输入保留原 scope
  Host-->>Inbox: 固定成员、identity、execution、capability
  Inbox->>Runtime: 同一 intent（持久化/队列恢复不丢字段）
  Runtime->>Runtime: 准备范围，await 后复查取消
  Runtime->>Model: 基础工具 + 当前真实路由能力派生的选择器
  Model->>Exec: 工具及可选目标成员
  Exec->>Host: 先校验身份/capability，再权限、hook 和原生 IO
  Runtime->>Runtime: model-only 唤醒沿用当前 scope；新用户输入重新准入
```

唯一范围 owner 是 Host 准入事实和 Runtime 的当前执行快照；registry、UI、历史投影不是授权来源。此次不新增协议、数据库字段、鉴权、持久化写入路径或接受队列。

## 验收

- 普通本地/无路由、多目录本地、跨设备：分别验证模型参数可见性及真实 executor 的范围选择；读取图片仍沿原 Read contract，PDF 模型差异保持。
- 缓存预热后无→有→无→不同 scope，基础 schema 不变；原生工具和 MCP 自有字段相互独立。
- 冷恢复只加载历史不发布路由；新输入恢复正确 scope。队列提升、canonical retry/edit、子 runtime 继承保留成员、revision、execution、identity，不按裸路径替换。
- model-only 后台/子智能体唤醒不清除范围；新用户输入不继承上一轮授权；取消发生于最后一次 stat 或 MCP 准备期间时不提交迟到状态。
- 现有路径歧义、跨设备同路径、未知成员、失效 token、shell、权限、后台任务 owner 和连续/可重放链路回归通过。真实远程设备未实测时明确记录。

## 传递审查与验证记录

审查路径：Host project-admission → `v4-bridge-admission-host` ledger → `input-intent` / canonical retry/edit / queue promotion → `prepareTurnProjectContext` → 最终工具投影和 executor；普通子 Agent 使用父 Runtime `inheritedProjectContext` 的结构化副本。冷订阅/恢复不恢复执行 capability，恢复后新输入重新准入；历史 retry/edit 与已接受队列保持原逻辑范围，失效的 route token 仍由原 Host 校验明确拒绝。本轮没有新增把历史内容转换为授权的路径。

- 新增 13 项红灯先复现无范围暴露选择器、model-only 清空范围、最后一次目录探测取消后仍提交；修复后这些用例通过。真实 Runtime 的模型请求（合成模型，无外部调用）验证后台消息和子智能体消息连续两轮使用同一范围，下一条无项目用户输入清除范围。
- 项目路由和恢复共 51 项通过：包含新增队列/序列化/retry/edit 5 项、真实冷恢复、子范围继承、原多设备路由和图片 Read 执行、MCP scope 及恢复事务、原生桥和远程序列化订阅。图片用例验证目标设备二进制经现有 ImageProcessorPort 生成模型图像；无 resolver/无快照仍在 IO 前拒绝，没有静默本机 fallback。
- 根 typecheck/lint、CLI typecheck/lint、目标格式及 changed architecture 通过；架构 baseline=0/new=0。CLI lint 仍有 registry 原有 `no-useless-fallback-in-spread` 警告，不写成零警告。Core 测试单独做类型检查，避免其默认 tsconfig 排除测试导致漏查。
- 验证使用合成目录、身份、路由和内存端口；没有访问用户项目、调用真实供应商或连接真实 SSH/WSL/Docker 设备。没有替换安装版；macOS/Linux 平台未做实机验收。

## 2026-10-23：执行器对 MCP 同名参数的所有权补查

后续日志中的应用版本为 3.20.6，早于上述源码修复；该 Main 日志没有 `Target folder routing is unavailable for this tool` 的原始工具参数，不能据此认定修复失效。只调查当前代码仍存在的缺口，不重复更改已修复的 schema/恢复路径。

补查确认 executor 仍对所有工具解构并解释 `projectMemberId`。MCP 或其他扩展可以合法声明同名业务字段，非 null 值被错误拒绝，绕过了该工具自己的 schema 和 handler。这与模型投影中的 MCP 不改写规则不一致。

- Executor 只对 canonical 原生工具白名单解释目录选择器。MCP、扩展与其 alias 的整个输入继续交给自身 schema、权限、hook、handler；不调用项目 resolver，不移除字段，不把 MCP 的业务字段解释为设备选择。
- 原生工具显式选择器且路由不可用时仍在任何权限、hook、IO 之前拒绝，不能通过移除/忽略参数规避范围校验。null/default、本地、多目录、跨设备及 stale owner 规则保持。
- 在原生路由拒绝的现有 Service/Agent Logger 中增加安全 warn：固定 event、已注册原生工具名、trace/turn/tool-call 关联、是否存在 resolver 和显式选择器。不记录输入、成员 ID、路径、capability 或凭据；错误仍按原 `ToolCallError` 交付连续/可重放链路，不另建 UI 状态。
- 验收：MCP 的 string/number/null 同名字段在有无 resolver 下原样执行；MCP alias 不触发项目路由；自身 schema 错误仍失败；既有原生无路由、歧义、目标图片、跨设备和恢复测试不变。

该补查不修复安装版、不发布新包；真实用户机器需要包含修复的新构建才能验收。

补查验证：新增 MCP 参数透传与自有 schema 两项用例在修复前均复现相同英文错误，修复后通过；增加原生拒绝和日志隐私验证。目录路由、真实 Runtime 恢复、executor 生命周期/并发及输入快照序列化共 42 项通过。Core 测试单独 tsc 通过；根与 CLI typecheck/lint、目标格式、verify:pre-push、changed architecture 通过，架构 baseline=0/new=0。CLI lint 保留 registry 的原有 warning，Turbo 仍提示已有 lockfile workspace 图不完整；本次没有改依赖或刷新基线。仅 CLI executor 的原有 app/service 层和测试、本文档有本功能改动，新增状态只限原日志投影，不修改路由 owner 或 delivery kind。

### 同份日志的其他观察

- 09:38 差分 blockmap 404 后回退全量下载，09:40 已运行新版本；更新安装期间的 Program Files 写权限探测失败没有阻止这次更新，不与工具路由混为一因。
- 09:40、10:04 各有一次重启后的 `Session is not active` 只读查询失败；缺少 Agent 端日志，无法据此认定会话已损坏。
- 11:08 文件变更查询返回一次 `proto.staleRevision`；当前 UI 已有 same-sub authority resync，保留版本/epoch fencing，不为了消除日志跳过校验。
- 启动时原生二进制缺失告警与随后 `lcode.cjs` 成功启动、ready 并存：启动诊断只查原生入口，而实际 Agent 可以使用 Node bundle。属于诊断口径缺口，不是该日志中 Agent 启动失败的证据；本次未扩大到启动流程改动。
- 无崩溃或未处理异常证据；关闭过程的 disposed 订阅清理、已禁用 CUA 的事件丢弃、一次 CDP release pending timeout 和无效远控配置校验需按各自生命周期核对，不能仅凭 warn 判定为当前路由根因。

## 2026-12-03：project_scope 跨轮前缀缓存稳定化

已确认：长会话中 `prepareTurnProjectContext` 在每轮用户输入开始时先调用 `entries.filter(source !== "project_scope")` 删掉早期历史里的 `project_scope` 消息，再在尾部重新追加相同正文。即使项目协作范围未变化，删除早期条目仍会让其后全部消息下标前移一位，导致跨轮前缀缓存大面积失效（实测单次失效 154k tokens、TTFT 达 114.5s）。

### 规则与所有权

1. `prepareTurnProjectContext` 仍是 `runtime.projectContextForTools` 与 `source === "project_scope"` 历史条目的唯一所有者；`steerTurn` 通过查找最新一条 `project_scope` 条目（`findLast`）比较范围是否变更。
2. 新用户输入携带有效项目范围时，先完成目录 `stat`、本地文件系统 MCP 准备与 `AbortSignal` 复查，再更新 `messageHistory`：
   - 若格式化后的快照正文与当前历史中最新一条 `project_scope` 条目完全一致，则**原地保留**该条目，不删除、不重复尾插，保持既有消息前缀下标不变。
   - 若快照正文发生变化（例如成员列表、主目录或 `revision` 变更），采用**只追加（append-only）**在当前历史末尾写入新快照，不回删早期条目（快照正文已声明新版本覆盖旧版本），避免改写既有历史前缀。
3. 新用户输入无项目范围、目录校验失败或准备期间被取消时，仍清空 `runtime.projectContextForTools` 并移除已有的 `project_scope` 历史条目，防止失效或未准入的范围残留。
4. 完整压缩后历史被摘要替换，下一轮自然重新追加当前有效快照；`model-only` 内部续跑仍沿用原有 `preserveCurrentScope` 规则。

### 验收

- 同项目多轮输入之间 `project_scope` 保持在原下标且数量仍为 1，不引起其后消息移位。
- 项目范围实际变更（revision 或成员变化）时，新快照仅追加到末尾，早期消息下标不变，且后续 `steerTurn` 的 `guide` 校验以最新一条 `project_scope` 为准。
- 无项目新输入、目录缺失报错或 `AbortSignal` 取消时，旧 `project_scope` 与工具路由均被清理，不留陈旧范围。
