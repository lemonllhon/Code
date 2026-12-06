# 有界调查、证据交接与执行 Shell

状态：2026-10-28 用户批准按 A → B → C → D 实施。承接 agent-execution-efficiency.md；本规格覆盖新的行为，不改变供应商、推理档位、Memory、自动历史召回及 Agent 生命周期。

## A：共同执行指导

主 ContextBuilder 与 SubagentContextBuilder 共享短的聚焦调查规则。先确定 owner、文件候选、符号或规范标题，再阅读相关区间；约 120–200 行为调查起点，短文件、必要完整上下文和用户明确要求允许全文。通用规范与相关章节必须遵守，不能借节省上下文省略必需测试。独立读取可以批量，同文件写入按顺序执行。不设置工具调用总数硬上限。

Explore 保持既有 AGENTS 注入策略与只读工具边界，不复制父会话或长期记忆。优先使用结构化 Glob/Grep；Shell 回落必须按真实方言，路径模式传给搜索参数，不能依赖 Shell 展开。浏览器等阶段性技能在执行对应操作前加载，明确前置要求优先。

## B：结构化范围搜索

复用原 Glob/Grep → 原 project routing/permission → FileSystemPort → search adapter 路径。所有支持的 Shell 下两工具均可直接暴露；保留已有 embedded search 的执行封装，但不再以其启用为由隐藏结构化搜索。工具 allowlist/disallowlist 继续优先，不扩大 workflow actor 权限，不增加模型分类请求。

- Glob 默认 30 项；可选 limit（1–1000）、offset（非负）通过原 searchFiles 端口传递。输出包含 appliedLimit/appliedOffset，保留 truncated，明确可继续读取。不扫描全部结果再在 handler 分页。
- Grep 默认 60 行/条，显式 head_limit/offset 保持，0 仍表示明确要求不限量；默认 files_with_matches，目录、glob 与正则各为独立参数。输出延续原 limit/offset/truncated，不把空结果当作执行错误。
- Bash 不重写任意命令。说明区分 PowerShell 5.1/7、CMD、POSIX、Git Bash、fish/Nushell，推荐确定目录与 `rg -g`，提醒 -m 是每文件限制。完整构建日志沿用原结果预算与 artifact。

### 路径类型错误的恢复

- `Read` 接收具体文件，`Glob` 按名字查找文件，`Grep` 查找内容。`Read` 在已有 `stat` 判断为目录时直接返回可恢复的 `read_target_is_directory`。原生端口实际读取期间返回 `is_directory` 时使用同样反馈，覆盖对象变化和跨进程错误。反馈指出在同一个已授权目录使用 `Glob`，再将具体文件传给 `Read`。保持原 `projectMemberId`，文件读取缓存及编辑授权只接受真实文件读取。
- `Glob` 或 `Grep` 按选定项目成员的路径规则解析目标，由该成员的 FileSystem adapter 核实。Windows 盘符和 UNC 路径沿用原归一化，macOS/Linux 将反斜杠保留为文件名字符。不存在或路径中间分量为普通文件时返回 `search_target_not_found`。目标是有效文件或目录且没有匹配时，返回原空结果。
- 搜索期间 rg 报路径不存在时，adapter 最多复核一次原目标。仍存在时保留扫描 I/O 错误，已消失时交付目标缺失诊断。权限拒绝、取消和其它 I/O 错误保留各自的语义。失败保留目标范围，用户或模型可以用同一成员的已确认目录进行独立查找，也可以将明确缺失作为后续任务的依据。

验收覆盖 Windows 混合及重复分隔符、UNC、macOS/Linux 字面反斜杠、缺失文件、普通文件下的子路径、搜索期间目标或子项消失、成功但无匹配、拒绝访问和取消。错误显示以目标平台的可读路径为准，诊断路径中的控制字符转义。

统一回归入口使用 `node scripts/test-workspace-search.mjs`。独立搜索打包夹具沿用生产 CLI 的依赖外置规则，以实际临时目录验证打包的搜索能力。

- 必须枚举目录项且文件搜索不足时，Shell 说明给出选定方言的目录枚举方式。PowerShell 使用 `Get-ChildItem -LiteralPath`，CMD 使用自己的 `dir` 参数。执行器保留原命令、审批及退出码。
- Bash 工具完成日志增加命令状态、退出码及模型侧是否视为命令错误三个诊断字段。它们来自原 Bash 结果及现有错误分类，工具调用交付结果与命令执行状态分别记录。保留搜索无匹配、超时、取消和后台执行的原语义，日志字段不含命令正文或目录内容。

```text
选定目标与成员 → 原权限/路由 → 文件或目录识别 → 可恢复工具反馈 → 模型选择已有工具重新调用
                        └→ 必要时按真实 Shell 枚举 → Bash 结果 → 模型反馈与命令状态日志
```

验收验证目录误传只进行一次类型查询，模型随后用 `Glob` 定位再读文件。覆盖带空格的绝对路径、带媒体后缀的目录、路由后的类型错误和搜索目标不存在。模拟 Shell 调用检查非零退出、无匹配和后台启动分别产生正确诊断。桌面持续流和手机重放继续使用当前工具结果投影。

## C：有界证据交接

Agent 输入增加可选 investigation：remainingQuestion、knownFacts、excludePaths、searches（父模型声明的搜索摘要）和 evidence（file_path/offset/limit/revisionId 读取引用）。契约限制项数及文本长度；旧输入仍有效。父工具 handler 从当前原 ReadFileState 派生有界证据，不新增 IO、接受队列、文件缓存或长期存储。引用必须匹配当前工作区内已有的完整区间条目；partial、缺失和版本不匹配标明 unavailable/stale，不伪造原文。每项正文最多 1000 字符、最多 8 项，只表示读取当时的快照，不保证文件此刻未变。搜索摘要与 knownFacts 明确是父任务声明，不能当作 Runtime 已验证事实。

证据包是低优先级任务材料，不能授予权限。子 Agent 的 ReadFileState 独立，编辑仍需原校验。交接带工作目录、版本与区间；发生修改、上下文缺失或独立复核时允许重读。父任务不再并行调查已经委派的同一范围；同一问题追加调查优先继续已有子 Agent。重复读取统计只能比较相同目标、版本及重叠区间，不阻止合法读取。

声明总字符最多 6000，引用正文另外最多 8000 字符。现有来源统计新增 search_output、investigationHandoffs、investigationEvidenceReferences 数字字段，不记录路径或正文，不增加检索。交接声明不计为实际复用成功；版本/区间重叠评估仍从原读取记录验证，不能把相同路径直接标为重复浪费。

读取引用可带 projectMemberId。Executor 从原 project routing 的 Read 解析入口取得对应目标的读状态和 workspaceIdentity/path，不访问文件或网络；无法解析的 selector 标为 unavailable，不能回落另一目标的同路径快照。无项目路由的独立 CLI 不接受伪造的成员 selector。

## D：Shell 所有权和可见性

SettingsService 是用户选择 owner；Runtime 是当前任务 Shell 快照 owner。显式选择与现有自动选择顺序保持，不自动改为 PowerShell 7。任务开始前采用当前配置，主/子提示与 ExecutionAdapter 使用同一快照；运行中不切换，恢复优先当前配置，原 entry 仅作 fallback。远端使用远端 Host 解析，不能复制本机路径。

界面显示 Runtime 已采用的 Shell 名称、路径、方言与来源，未采用时明确为空/未知，不把设置草稿冒充执行事实。沿既有会话投影/协议提供可选字段；旧记录和旧 Host 缺字段仍可使用。展示不启动 Agent、不探测版本、不阻塞首次发送。Shell 选项按绝对可执行路径归一化去重，不能仅按标签合并不同安装。

实际信息放在原 TurnStarted.executionShell 可选字段，由原 Runtime 在事件创建时复制。V4 投影同步到 config.executionShell；同一增量/重放链路驱动输入工具栏 Agent Shell 弹层。展示“上次任务采用的环境”，缺字段显示未知；不新增设置写入或 Runtime 查询轮询。

Windows 原生回归确认：PowerShell 5.1 在含方括号的 cwd 启动时可能回落到 powershell.exe 所在目录。ExecutionAdapter 必须在用户命令之前通过 LiteralPath 显式初始化请求 cwd；初始化失败立即退出，不在错误目录继续执行。该 prologue 在最终 EncodedCommand 重建时也必须保留，适用于带空格、中文、方括号和单引号的路径。PowerShell 7 同样走这一确定性初始化；不加载用户 profile，不改变配置选择。

```mermaid
sequenceDiagram
  participant H as Host SettingsService
  participant R as Session Runtime
  participant P as 原会话投影
  participant E as ExecutionAdapter
  H->>R: user-execution 偏好（任务边界）
  R->>R: 解析并冻结 Shell
  R->>E: 同一 Shell 快照与命令
  R->>P: 派生实际 Shell 信息
  P-->>P: Desktop continuous / Web replayable 原序列恢复
```

## 验收

1. 主/子共同指导一致；Explore 不再鼓励无范围 find/grep，不注入父完整对话。
2. 结构化搜索在 win32/darwin/linux 参数分支和不同方言可见；原授权、项目 selector/identity、取消及空结果语义保持。分页无丢失/重复，显式扩展可用。
3. 交接覆盖正常、缺失/过期引用、大小预算、取消、后台启动、冷恢复、隔离与 child 自身读状态保护；不更改记忆实现。
4. Shell 投影覆盖未知、显式/自动、切换、恢复、远端身份；UI 桌面/手机、主题、国际化和无旧字段场景。
5. Windows 使用 PowerShell 5.1、可用 PowerShell 7、Git Bash、CMD 做本地无网络命令夹具。macOS/Linux 未原生运行时只报告模拟参数测试；不得写成原生通过。
6. 执行目标回归、根/CLI typecheck 与 lint、格式及架构检查。真实性能与模型遵循率待用户批准后的真实 API 对照；本地假模型不能证明实际提速或 RSS 降低。

## 契约示例

```json
{
  "description": "Locate remaining owner",
  "prompt": "Resolve the remaining loading path",
  "investigation": {
    "remainingQuestion": "Which surface paints during loading?",
    "knownFacts": ["The owner is already located"],
    "excludePaths": ["unrelated/module"],
    "evidence": [{ "file_path": "/fixture/src/view.tsx", "offset": 1, "limit": 100 }]
  }
}
```

## 实施与验证记录（2026-10-28）

- A–D 已接通：共同调查规则、跨 Shell 原生搜索与分页、可选有界交接、任务事件中的实际 Shell 和工具栏展示。交接沿原项目路由借用对应目标的读状态，缺失/partial/版本不匹配不回落到其他目标；POSIX 路径额外按大小写核对。
- 初始测试证明主/子指导分叉、embedded 分支隐藏搜索、默认范围和 Shell 投影缺失；实现后相关用例通过。Windows 原生夹具另外发现并修复 PowerShell 5.1 对含方括号 cwd 的回落问题，覆盖中文、空格、单引号及初始化失败不执行后续命令。
- 最终综合本地回归 211 项通过，包含原记忆与自动历史召回 13 项、三类供应商 schema 和 POSIX 大小写隔离用例。Shell 服务/路径/选择契约另 18 项通过；原生 Shell 组 13 项通过、2 项因 fish/Nushell 不可用跳过。用户指定独立安装 PowerShell 7.6.9、Windows PowerShell 5.1、Git Bash、CMD 与本机捆绑 PowerShell 7 均参与原生测试。未调用真实供应商 API。
- 浏览器 3 项通过（父测试与两个场景），覆盖桌面英语暗色、手机中文浅色、未知环境、已采用 Windows 环境和远端 POSIX 环境切换，未启动用户应用的 Agent。
- 根 lint 通过；根 typecheck 在实施中通过，最终全仓复核出现范围外并行供应商新增测试的声明/类型错误（pngjs、图像模块声明及额度 expiringAt 字段），不能记为最终通过。CLI typecheck（27 tasks）与 lint（14 tasks）通过，新增测试告警已修正，仅保留 registry.ts 的既有告警；嵌套 Node 与 workspace lockfile 告警未改写。架构 violations=0/new=0；图 124 个唯一节点、188 条有效边，新增 6 个源码 seed 已验证。
- 本次 50 个文件独立格式检查与 CLI 全量格式检查通过；根 fmt:check 最后一次报告范围外并行供应商改动的 17 个文件有格式问题，保留其内容，不将全仓检查记为通过。
- macOS/Linux 仅有模拟平台选择/路径契约验证与可跨平台执行的测试入口，没有原生系统实测。模型实际遵循率、首个代码修改时间、端到端耗时和 RSS 尚未测量，真实 API 对照仍需用户确认。
- 其他本地改动保留。供应商配置、推理档位、记忆及自动历史召回实现和设置均未调整；无 Agent 自动回收、无新增开关、无安装包生成。重新构建安装并重启后，新 Runtime 与界面生效。

## 后续真实运行反馈与 E1–E3

2026-10-28 的只读会话核验确认：结构化范围搜索与实际 Shell 已生效，但默认文本读取和长规范全文仍使工作上下文快速增长，浏览器技能仍会提前展开；另一次 Edit → oxfmt → Edit 因两个断言被重新换行而正确触发 stale，重读后恢复。上述反馈已统一纳入 [执行效率方案第 9 节](agent-execution-efficiency-plan.md)，用户随后批准完整实施。

E1–E3 实施契约见 [自适应读取与阶段执行](adaptive-read-and-stage-execution.md)。文本未指定范围时自适应选择，不固定为 200 行；显式范围精确，full 和已知 focus_line 可用，2000 行仅保留为续读建议/大文件候选范围。原规范完整保存在详细引用中，入口保留通用规则和主题必读导航；主/子技能前置及格式化后重读条件一致。版本保护继续保留；记忆、自动历史召回、供应商、推理档位及 Agent 生命周期不调整，真实 API 对照另行确认。

## 子智能体委派口径统一（2026-12-06）

配合 [能力按需召回方案](on-demand-capability-recall-plan.md) 将 `Agent` 恢复为常驻基础入口，统一主会话 `Session-specific guidance`、共享 `FOCUSED_EXECUTION_PROMPT`、`Agent` 工具说明及内置 `Explore` 描述的口径：鼓励对多文件广域探索（超过 3 步搜索/读取）、可并行独立子任务、重上下文分析及匹配专长子代理的场景主动委派，同时保持单文件/已知符号直接用 `Read`/`Grep`/`Glob` 处理、通过 `investigation` 传递有界证据、禁止重复调查已委派范围、以及优先通过 `SendMessage` 续聊已有子智能体的全部纪律。
