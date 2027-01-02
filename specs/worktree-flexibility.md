# 工作树完整管理与恢复（2026-10-29）

## 产品规则

本次替代工作树 UI 中仅能通过首条消息创建、仅选择本地分支的限制；旧会话创建与 fork 继续兼容。

- 管理页可独立创建工作树，不创建伪造会话。绑定使用独立 worktree owner；空白会话引用已有绑定，由 CLI admission 注册自己的 alias。冷恢复必须查询自己的 alias 并核对完整原项目和执行身份。真正 fork 仍验证持久父子关系。
- 管理页新建工作树读取当前 Host 和项目身份的环境偏好。表单允许单次改选，预览展示并冻结实际提交的环境；设置尚未读到时可重试或明确选择环境。切换项目重新填写。接入外部树沿用现有绑定规则。
- 多目录项目新建工作集时，V1 使用目标 Host 的本机环境。项目默认托管时，输入框保留草稿并在首次发送前提供“本次使用本机环境”。确认只作用于这次新建工作集，切换位置后重新判断。选择已有工作集或已有树时复用其绑定。桌面和移动端共用同一个草稿决定。
- 创建可指定本地/远端跟踪分支、标签或提交作为起点，可指定新分支名、根目录和目录名称。未指定沿原规则。起点由 Host 解析为冻结 commit；已存在分支拒绝覆盖。目录必须是规范根下的直接子目录且尚不存在。创建前展示有效起点、分支、目录和准备方式。重试使用同一 requestId 和冻结参数，不创建第二棵树。
- 准备选择自动检测、仅创建目录或自定义命令；自定义可列出要复制的忽略文件白名单。仅创建目录使用 local 策略和显式空 setup。自定义仍沿既有异步 runner、日志、取消/重试和路径校验，不复制未授权忽略文件。从当前工作区复制未提交状态可单独选择，不复制聊天历史。
- 可以接入同一仓库已注册的外部 linked worktree，保留原目录、分支和修改；不得接入原工作区、别库、重定向路径或重复归属。外部绑定标记 external，禁止自动清理、归档和永久删除；接入不运行 setup。其会话仍由原 Host 运行。
- 列表与详情使用同一健康检查，不改写持久生命周期状态；不可用的 ready 树在读取结果中投影为 missing，界面显示“不可用”并按 health.kind 区分目录、分支和归属问题，不将分支变化误报为目录消失。检查失败禁止执行，恢复原 Git 状态后可重新检查。列表按有界并发读取 Git，避免大量工作树同时启动进程。
- restoring 状态提供继续恢复，重用持久 restoration requestId；重开页面仍显示持久错误。archiving 提供继续归档，未结束恢复/升级不能显示可执行归档。不能通过删除或回退本地来掩盖恢复失败。
- 清理明确选择当前项目或整个 Host，先预览、后按预览确认；预览变化必须重新确认。每棵树可设为保留，自动与手动清理均跳过。外部树和受保护树不占可清理配额；忙碌、忽略内容、合并和快照保护继续执行。手动清理不依赖自动开关。
- 管理配置支持按原项目 identity/path 覆盖；未覆盖继承 Host。保存策略不立即归档，自动清理只在新建成功后作用于该项目，界面称自动归档。旧 Host 配置兼容读取，不迁移旧路径。
- 所有界面使用共享组件和 hooks，支持中英文、桌面/390px、键盘。旧端缺新能力显式报错，无本地 fallback。

### 从 LCode 移除目录已不存在的外部工作树

- 外部目录由其他工具管理。仅当独立外部绑定投影为 `missing` 且 `health.kind === "missing"`，或该操作已确认并处于可重试的 `deleting` 时，侧栏菜单和工作树管理提供「从 LCode 移除」。确认框展示登记分支和目录，明确提示永久删除该工作树的全部历史聊天（含同树分叉和已隐藏的聊天），无法恢复。Git 目录和分支保留。取消无写入，操作期间防重复提交，离线、只读或旧 Host 不得回退到本地或调用 Git 删除。
- Host 独占登记状态。`detachMissingWorkspace({ workspacePath, workspaceIdentity?, bindingId, checkoutPath, branch, deleteHistory: true })` 使用原项目作用域。旧客户端曾承诺保留聊天，缺少新确认字段必须拒绝，旧 Host 也不能把新请求当成仅解除登记。绑定锁内复核身份、原项目路径、独立外部归属、登记分支及目录。首次确认时目录已恢复、分支变更、链接、检查失败、存在其他所有者或未完成操作时拒绝。禁止归档、清理 Git 或写入外部目录。
- 绑定 ID 是幂等键。Host 先持久化 `deleting` 与 `deletion.requestId`，拒绝新会话；通过原有会话清理入口按绑定和工作区身份收集、关闭并记录精确 sessionIds，持有独占许可后由 SessionStore 永久清理聊天、输入、关联记录和诊断，完成后才保存 `deleted`。缺少清理能力不得报告成功。重试继续原清理范围，保留上次已收集的 ID，不能误删其他工作树或同路径的其他身份。只保留防重放所需的绑定和别名信息。旧版本已移除的记录不在后台批量补删。
- 首次收集可用同时匹配绑定、原项目和执行身份的别名 ID 找回失去根会话的后代。仍存在的会话必须经 SessionStore 验证，单树最新绑定中明确记录的执行身份与会话或目标身份冲突时排除，兼容未写入该字段的旧数据。别名不能授权删除其他绑定的聊天。
- 桌面和手机复用同一 Host 与列表刷新路径，按回执清理已删除会话的缓存。不得清空其他会话、关闭复用该目录的无关窗口或清理外部文件。目录恢复后用户可重新显式接入，使用新的绑定。

```mermaid
sequenceDiagram
  participant UI as 侧栏与管理页
  participant Host as WorktreeService
  participant Store as 绑定存储
  participant CLI as 会话存储
  UI->>Host: 确认移除外部记录，传原项目和登记信息
  Host->>Store: 加锁核对身份与目录是否仍缺失
  alt 确认缺失
    Host->>Store: 写入删除中状态，阻止新会话
    Host->>CLI: 收集并关闭同一绑定的聊天
    Host->>Store: 保存会话 ID 并取得独占许可
    Host->>CLI: 校验并永久删除这些会话和诊断
    Host->>Store: 成功后写入删除墓碑
    Host-->>UI: 返回删除结果，清理聊天缓存并刷新列表
  else 已恢复或不匹配
    Host-->>UI: 拒绝并重新读取，不更改登记
  end
```

验收覆盖真实外部工作树消失、精确删除聊天并保留 Git 数据、身份和确认错配、旧版请求、缺少能力、健康状态过期、并发重复确认、失败重试、重启再接入、受管树原有删除路径，以及桌面与窄屏的取消和确认。

### 受管会话的分支保护与发送失败

- 工作树会话的执行目录和登记分支由 Host WorktreeService 持有。其他进程切走分支时保留原绑定和全部 Git 数据，不自动认领新分支、不切换原项目、不重发失败输入。确认登记分支在其他目录未被占用、检查未提交修改后，在任务工作树切回登记分支。再次提交时以实时健康检查为准。
- CLI 从当前运行时的 `workspaceBinding.executionBindingId` 或 `executionSetRef` 派生分支保护，子智能体沿用同一绑定。Bash 和 BashBatch 执行前对已有命令解析器能识别的直接 Git 操作做预检。拒绝在绑定环境中切换或重命名当前分支，提示可用 `git branch <name> HEAD` 单独创建分支。复合命令和整批命令先检查再派发，即使后台执行也不能先跑前缀。普通项目、查询、仅建分支和明确指定文件的检出保持原语义。该检查只预防可识别的误操作，不能取代 Host 对外部程序、脚本等造成的实际漂移的复核。
- 单工作树项目输入准入确认会话、绑定及路径一致后，按已有健康事实返回严格校验的 `{ reasonCode, message }`。错误码为 `guard.worktreeBinding.` 后接 `branch-changed`、`missing`、`ownership-changed` 或 `unavailable`。不匹配的身份、未验证的错误数据不携带其他项目的分支信息。原有工作集恢复和普通源目录切换流程保持独立。
- 桌面及手机通过现有 V4 命令回执保留拒绝原因。UI 根据错误码本地化恢复指引，保留未接收的草稿，不开放源目录切换、采用或工作集恢复操作。旧端仍可显示英文诊断。无持久化、流式投递、消息重放或队列协议迁移。
- 重启后发送触发冷恢复时，CLI 先验证落盘会话的 owner、绑定 ID、执行路径和来源身份。仅当单树绑定匹配且有健康异常时，命令回执才从订阅失败原因中提取同一组错误码。身份不符不携带分支详情，不授予采用源目录分支的权限。

```mermaid
flowchart LR
  Runtime[CLI 运行时绑定] --> Tools[Bash 与批量命令预检]
  Tools -->|切换当前分支| Stop[拒绝整次派发并提示安全建分支]
  Tools -->|其他命令| Port[现有执行入口]
  Input[用户提交] --> Host[Host 校验绑定与 Git 现状]
  Host -->|就绪| Inbox[原输入准入流程]
  Host -->|绑定异常| Ack[CLI 校验并返回 V4 失败回执]
  Ack --> Draft[桌面与手机保留草稿并提示]
```

验收覆盖单条及复合建分支并切换、批量中途切分支、普通目录和文件检出、外部切换后拒绝、切回后重新准入、跨身份保护，以及中英文失败提示和未触发自动重放。

## 所有者与时序

自定义分支先保留名称，只有 Git 创建成功后才持久记录分支归属。创建失败时外部新出现的同名分支不能被归档删除流程认领；若在 Git 成功与归属落盘之间中断且证据不足，拒绝删除并保留现场。旧记录保留已有受管分支兼容边界。

WorktreeService 唯一持有绑定、创建与恢复 journal、清理计划和设置；Git adapter 执行文件/Git IO；RuntimeEnvironmentService 保留环境所有权。UI 只保存未提交表单和稳定请求 ID，CLI CommandInbox 持有已接受会话命令。独立创建经同一 Host RPC 服务直接进入 WorktreeService，不新增运行时、队列或 Main 状态。

```mermaid
sequenceDiagram
  participant UI as UI hooks
  participant W as Host WorktreeService
  participant G as Git / checkout writer
  participant CLI as CLI admission
  UI->>W: inspect options / preview cleanup
  W-->>UI: resolved facts / plan token
  UI->>W: create or attach (stable requestId) / confirm plan
  W->>G: validate scope, acquire writer, perform
  W->>W: persist binding / recoverable journal
  W-->>UI: authoritative result
  UI->>CLI: createSession(existingBinding)
  CLI->>W: prepare(parentBinding, own taskId)
  W->>W: register exact alias
  W-->>CLI: same binding and execution scope
  CLI-->>UI: ACK / snapshot
```

Desktop continuous 与手机 replayable 继续通过同一服务事实和既有 ACK/snapshot 恢复；workspaceIdentity 用于隔离，workspacePath 用于 IO，remoteSessionId 路由保留。新字段 additive、严格校验，旧 session owner 和 execution-set owner 不改写；无数据库结构变更。

## 验收

1. Git 恢复故障注入后保留 restoring；重开管理页可继续原请求，文件/index/环境引用正确，无重复准备。
2. 外部改分支、移除目录时 list/getBinding 健康结果一致；恢复原分支后恢复可用；原项目和另一 identity 不受影响。
3. 独立创建无 taskId，任意 ref 冻结、指定分支/目录、重复请求幂等；路径穿越、已有目录/分支、作用域变化拒绝。
4. 独立树/外部树注册多个会话 alias；冷恢复必须有自身 alias；同树 fork 验证真实父子关系；无原目录 fallback。
5. 外部接入保留 dirty 文件；同请求重试、并发重复接入不双写；跨库/主树/外部身份拒绝；归档、删除、自动清理不能移除外部内容。
6. 仅目录不执行 setup，自动准备保持原检测，自定义命令及复制白名单复用安全边界；文件复制独立于历史复制。
7. 清理预览无副作用、项目隔离、保留保护、设置保存无清理副作用；预览过期拒绝，确认执行后仍复查 writer/快照。
8. 浏览器覆盖独立创建/接入、配置预览、准备选择、保护、项目/Host 清理、失败重试和 restoring；中英文、390px 和键盘。

## 实施与验证（2026-10-29，Windows）

- WorktreeService 继续作为唯一 owner，新增的创建、接入、清理和健康检查使用既有绑定存储、RPC 白名单、checkout writer 和会话 alias；没有新增 Host 或修改数据库结构。改动模块为 worktree、shared、UI、client 和 CLI，浏览器夹具位于 Web 包。
- 工作树服务模块相对本轮基线新增 966 行、删除 164 行，净增 802 行，包含契约与回归测试；其余模块和生成产物单独保留在同一功能提交中。
- 使用 Node 24.21.0（Volta）。基线检查本地 ahead 6 / behind 0；远端 fetch 因连接失败未完成，`--no-fetch` 检查通过。
- 工作树服务完整回归 143/143 通过；随后新增/修订的目录生命周期、分支竞争、清理作用域及创建恢复连同旧命名/删除回归 22/22 通过。远端路由、identity、独立会话冷恢复、fork、管理与 execution-set 边界专项 38/38 通过；独立树多层 fork 专项 1/1 通过。这些批次有重叠，不相加为独立用例总数。
- 浏览器旧侧栏、设置、右键菜单、创建、归档、恢复、删除、合并及分叉场景通过；新增 5 个场景（标签基线键盘输入、restoring 继续、双宽度创建预览、创建失败重开、英文外部接入）专项含父测试 6/6 通过。新增场景使用真实共享组件与 hooks，Host/Git 由确定性服务替身替代；真实 Git 行为由服务集成测试覆盖。已查看 390px 创建预览与设置截图。
- 首轮并行浏览器测试触发页面加载/套件总时限；串行重跑通过原有场景，新增键盘用例因未先切换工作树模式失败。补齐该前置操作后新增专项全部通过；未修改产品超时或添加延时来掩盖同步。
- 根目录 typecheck、lint、verify:pre-push，CLI typecheck、lint，架构检查和定向格式检查通过。CLI Lint 原有两处警告位于 `background-compact-durable.integration.test.ts` 和 `core/src/tool/registry.ts`；Turbo 提示已有 workspace/lockfile 不一致，未改无关依赖。架构 baseline 0 / new 0。
- 共享协议变更要求同步生成 provider-node 的内嵌 worker。已运行 `scripts/build-auth-plugin-worker.mjs` 和 `scripts/licenses.mjs notices`；inventory 仅更新该产物的哈希，声明文本未变。发行同步测试 7/7 通过，首次 stale-worker 失败已修复。
- 未做 macOS/Linux 实机、打包安装或真实手机跨 Host 端到端验证；远端验证覆盖 Host 通道路由、身份透传与既有 continuous/replayable 合同，未把服务替身测试记为真实远控测试。
