# 本地工作区预热与历史会话冷打开

## 产品规则

- 启动仍只预热当前可见的有效本地工作区。切换项目沿用 workspace identity 单飞、现有保温与回收，保留无项目对话策略。预热不发送模型请求。
- Host 启动 Agent 时，让入口摘要、启动目录探测和环境解析重叠。环境解析仍在首次启动准入之后执行。再次准入、stale generation 校验、内存租约和实际 spawn 的顺序保留，进程树和预算继续归 ProcessManager。
- 工作区外观请求读取模式和斜杠命令目录，沿用工作流策略和自定义命令来源。账号同步仍由需要模型或模型投影的操作排队请求，与菜单读取解耦。
- 打开目标会话时，Host 并行发起目标 Agent 取得和 tasks-index 思考等级提示读取。账号配置仍先于同一 client 的会话订阅；CLI 已持久的模型选择优先。索引失败沿原语义继续无提示订阅。各阶段计时记录该阶段的完整时长，重叠阶段不能相加代替总耗时。
- CLI 冷投影沿既有会话 reader 的身份和源水位取数，复用本次 reader 已读的 session 元数据，避免第二次获取分支和标题字段。不可变文件快照摘要与配置及 usage 取数并行，保留配置先于 usage 查询及 usage 内部的持久事实和实时投影顺序。完成后继续原合并、子任务校验和首帧序列，未改数据库和 wire schema。

## 所有者与时序

```mermaid
sequenceDiagram
  participant R as Renderer
  participant H as Host 会话服务
  participant I as Host tasks-index
  participant P as Host Agent ProcessManager
  participant C as CLI 投影所有者
  R->>H: 打开目标会话
  par 启动或复用同身份 Agent
    H->>P: getReadOnlyClient
    P->>P: 初次准入后并行准备摘要、环境和目录
    P->>P: 代际与预算校验后启动
    P-->>H: 原有 client
    H->>C: 等账号配置同步回执
  and 独立读取会话提示
    H->>I: getTaskMeta
    I-->>H: 思考等级提示或缺省
  end
  H->>C: V4 会话订阅
  C->>C: 按原水位读取持久和实时来源
  par 不可变文件摘要
    C->>C: checkpoint artifact
  and 配置和 usage
    C->>C: 原配置及 usage 读取顺序
  end
  C-->>R: 原 ACK 与首帧顺序
```

Desktop continuous 与手机 replayable 使用同一 Host 读顺序和 CLI 冷投影，仍按各自现有首帧、补放和断线恢复规则交付。路由继续绑定请求的 workspace identity 与 attachment；旧代失败继续沿现有重连或错误路径。

## 验收

- 确定性夹具阻塞 Agent 启动和账号配置，验证元数据可提前读取且订阅等两者，菜单读取无需账号就绪。验证同一路径下不同 workspace identity、索引失败降级和两种交付模式。
- 验证启动准备并行仍保留关闭、Helper 恢复与内存预算边界。CLI 夹具证明单次冷投影复用 session 元数据，文件摘要与配置查询能并行，并保留分支、子任务、上下文计量和首帧内容。
- 本地打开链路与供应商首字分别观察。已安装客户端原样本的历史订阅约 3.85 秒，不能作为修改后的实测。采用隔离夹具与 Windows 浏览器验证顺序，生产数据与供应商耗时另行测量。

## 区分启动触发与被动校准

- Host ProcessManager 记录建立启动 single-flight 的请求类型。工作区初始化、读取历史、展示目录、草稿会话创建、执行命令、附件、回执查询、储存准备和工作树维护使用稳定枚举。后来的同代请求共享启动；共同请求的类别与首次启动类别分别出现在既有日志，不写入会话或预算。内存准入成功、拒绝和启动日志带同一来源，有助于区分前台执行与可避免的启动。
- `commands/query` 的时钟探测只复用目标工作区现存 CLI。当前没有 CLI 或该 client 已释放时，返回各 key 的 `unknown`，暂不提供时钟。时钟采样不拉起进程、不等待预热、不伪造跨进程时间；同一传输仍可在后续真实内容到达时校准。命令回执查询走原持久化回查。
- 测试覆盖握手后零进程的时钟校准、同一进程就绪后校准、两种交付模式及首次启动被拒绝时的触发原因。真实发送、历史、菜单和附件 begin 按各自入口取得进程。附件事务收尾只使用现有进程。

## 原会话发送的执行准备

- 普通 `sendText` 可携带 Host 根据当前路由构造的 `activationWorkspace`。当 CLI 中尚无可执行的会话记录时，才使用该参数验证持久化会话归属，读取同一 commandId 的既有回执，并在需要新执行时等现有 READY 单飞恢复。相同 commandId 的已知回执仍由 CommandInbox 判重。消息正文、执行权、队列和 UI 回执维持原 owner。
- 先验证只读子任务及工作流 owner 阻塞；历史读取不触发恢复和写入。已有 `workflowOwnerUnavailable` 时仍需要用户主动重试恢复。旧客户端缺少 `activationWorkspace` 时沿用原行为。带行定位或版本校验的命令沿用原订阅、epoch 和 revision 规则。
- Host 仅在发送端没有同会话的当前代订阅可依赖时附加 `activationWorkspace`，在该路径同步账号配置。桌面连续流和手机补放使用相同的恢复、绑定和命令准入。测试验证冷历史可读且零创建、作用域错误在恢复前失败、并发同 ID 只恢复并执行一次。

## 验证记录

- Windows、Node 24.21.0。Host 定向 28 项通过，覆盖冷态并行、账号回执、两种交付模式、进程预算、回收与工作树准入。CLI 定向 26 项通过。子会话夹具中，冷投影的目标 session 读取由 4 次降到 2 次，并验证 artifact 未返回时已有配置取数。
- Chromium 39 项通过，覆盖切换项目、保温复用、新旧会话发送、桌面和窄屏。远控全量 258 项通过、1 项跳过。
- 根目录及 CLI 类型检查和 Lint 通过，架构无违规。新增冷订阅日志记录启动、账号同步、索引、CLI 与总耗时，只输出阶段和模式。
- 远端基线检查因 SSH 连接关闭未完成。未替换已安装客户端，暂无同一真实会话在新构建的端到端对照。

## 已预热进程上的冷会话计时

- Agent 已启动而 CLI 首次恢复该会话时，Host 也记录冷订阅的阶段与总耗时。沿用 CLI ACK 已有的 sessionRuntimeState，分辨进程冷与会话冷。复用进程且复用会话的普通订阅沿现行日志。
- Renderer 在同代的 initial snapshot 实际应用后记录到达、应用和 ACK 到投影应用总耗时。此指标是投影就绪，完整 React 绘制继续由已有 telemetry 计算。补放、旧代首帧和重复分片不重复计入；保留 desktop-continuous 与 web-remote-replayable 交付规则。
- Host 夹具覆盖两种交付模式，验证冷进程、热进程冷会话均记录，热进程热会话沿通常日志。Renderer 夹具验证只记录同代首帧实际应用，旧代、重复 initial 和 recovery 不增加样本。远控全量 259 项通过、1 项跳过。
