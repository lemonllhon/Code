# 自适应读取、技能阶段与格式化协同

状态：2026-10-28 用户批准 E1 → E2 → E3，已完成实现与本地验证。承接 agent-execution-efficiency-plan.md 第 9 节；规格与失败测试先于实现。供应商、推理档位、记忆、自动历史召回和 Agent 生命周期不变，其他本地改动保留，真实 API 验证另行确认。

## E1：读取契约与所有权

- Read 增加可选 `read_mode: auto | full`、`focus_line`（正整数，仅自动模式）。未指定 offset/limit 时默认 auto；显式范围仍完全沿用原语义，不自动放大。显式 full 与范围/focus 互斥，auto + focus 与范围互斥。媒体不支持新文本参数，原媒体调用不变。新字段仅在支持的 Runtime schema 中出现，旧完成结果重放不重执行。
- 任务模型决定实际问题和目标行，Read handler 只按已有定位与预算选择，不新增模型分类。无定位时明确是从头选取，不能假装识别了任务所需函数。全文有明确入口，保留原 256 KiB 隐式/全文文件上限与 25,000 输出 token 保护；大文件继续使用显式范围，或自动 focus 的有界候选范围，不扩大权限。
- 自动候选在原 FileSystemPort 内一次读取：256 KiB 内复用现有读取，随后在内存选择范围；大文件有 focus 时请求目标前 40 行起、最多原 2000 行的候选。Node adapter 已有完整行数统计/fast path，本轮不额外扫描、不承诺减少磁盘 IO，不拼接多版本片段。
- 自动常规目标为约 24,000 字符，可容纳的完整文件（不超过目标的 1.5 倍且输出 token 安全）优先一次返回；focus 提供时覆盖其前后连贯上下文。由候选的实际字符密度决定行数，扩展到附近空行边界（最多约目标体积的 1/4），不宣称具备语法树能力。长单行不能以行数小绕过 token 保护。
- 同文件同版本已有 range，下一 auto focus 在其附近时可把目标扩大至约 48,000 字符；累计上下文已较大时仍保留至少常规连贯范围，不能机械缩成 200 行。显式范围优先。反馈只借用原 ReadFileState，不建新缓存/长期记忆。
- 当累计读取已经较大时，接近完整、仍可安全容纳的文件允许一次返回最多约常规目标 2 倍的正文，避免为了进一步省字符而触发下一轮补读；此策略不放宽 token/权限边界，实际收益仍需对照。
- 输出新增可选 selection 元数据：实际模式、选择原因、endLine、reachedEOF、nextOffset、ioReadCount。auto/full 给简短模型可见范围与继续说明；旧输出仍可解析，显式范围原正文格式保持。bytesRead 为端口实际值，不伪装为返回片段大小。
- ReadFileState 与恢复元数据记录实际给模型的 offset/limit 和候选返回的 revision，不能以省略参数冒充全文；正常范围可 Edit，token 截断继续 partial 拒绝。自动缓存按实际已读范围核验，改变 mode/focus 不能命中另一范围的旧回执。
- 原 Runtime 请求边界从现有来源统计派生 read 字符预算，经原执行上下文传数字；不传记忆正文、不改变召回。40,000 字符后每 turn 至多一个短的局部调查复核提示，放模型请求临时投影，不写 accepted history/新队列，不阻止继续。compact/重试不得循环插入；新 turn 重置。

```mermaid
sequenceDiagram
  participant M as 任务模型
  participant R as 原 Runtime 请求边界
  participant E as 原 Read executor
  participant F as 原 FileSystemPort
  participant S as 原 ReadFileState
  R->>E: 原冻结请求派生数字预算
  M->>E: 文件 + 显式范围 / auto focus / full
  E->>F: 原权限路径下 stat 与一次候选读取
  F-->>E: 正文、总行数、bytesRead、revision
  E->>E: 同调用选择与扩展连贯范围
  E->>S: 实际范围与读取 revision
  E-->>M: 正文、范围与继续信息
```

## E2：技能与规范入口

- 主/子共同规则、Skill 工具及目录提示一致：基础治理先于改动；浏览器/桌面手册在对应操作前，若约束测试设计则设计前读。不能因任务最终需要验证就在初始定位展开全部手册；显式用户调用、技能明确前置约束优先。
- 不添加按技能名硬阻断、阶段分类模型或永久加载缓存。第三方技能仍完整加载；本仓库维护的长规范/技能可以分入口和 reference，全部强制规则必须保留并可定位。
- DESIGN.md 保留完整通用规范入口和主题适用导航，原详细规则逐段移入引用，建立逐段一致性用例，不以摘要替代删除。只读入口不触发 UI 交互；未改变任何组件或平台行为。
- 目录只提供阶段使用说明，不自动加载正文。真实模型遵循率需获准后另测；提示夹具不能证明模型一定遵循。

## E3：格式化与版本保护

- 合并已确定编辑后再格式化；等待后台格式化完成，再执行依赖它的编辑/验证。同文件写入保持串行。测试反馈要求继续修改时，先刷新下一替换所需范围，不默认全文。
- Edit/Write 回执仅说明当前提交成功，不暗示未来永远新鲜；用户、formatter、代码生成或其他 writer 改动后需重读。Read/Bash 与共享执行指导表达相同条件。
- 保留旧版本/partial/权限/取消/atomic CAS。formatter 成功不自动推进已读版本；不解析任意 Shell 命令猜测实际写入路径，不盲重试旧补丁。内容相同/换行归一化的既有规则不放宽到真实正文变化。

## 验收

1. 80 行全文、450 行连贯组件一次 Read 完成；大文件 focus 一次调用返回目标，邻近补读可扩大；未知定位不伪造；显式范围精确；full 可选；长单行/token/文件体积保护、EOF、继续位置、取消、跨身份隔离和恢复实际范围。
2. 每个自动候选只有一次 FileSystemPort range IO；统计 bytesRead 不少报。版本来自实际读取，不把 stat 前版本写回；不把多版本拼接。三种供应商 schema 支持可选参数，未知字段/互斥输入严格失败。
3. 原 Read → Edit → 本地 formatter 排版变化 → 直接 Edit 拒绝 → 局部 Read → Edit 成功；正文相同无误报、真实并发拒绝、审批期间变化和冷恢复保持；Desktop continuous / Web replayable 原语义回归。
4. 主/子技能前置规则一致，阶段目录只含元信息；规范迁移逐段可回溯，通用规则仍在入口。原召回 13 项及 Memory 编辑校验回归。
5. 假模型只验证调用和事件，不证明实际提速。局部阅读减少却导致模型补读往返或总耗时系统性上升，不能验收。报告本地调用数/字符/IO与真实对照限制；真实 API 待确认，RSS 不由 token 推导。
6. 执行目标测试、根/CLI typecheck/lint、格式与架构检查。Windows 原生夹具可执行；macOS/Linux 没有原生环境则明确未实测，跨平台纯逻辑/参数测试与原生实测分开。

## 实施与验证记录（2026-10-28）

- E1 已沿原 Read/FileSystemPort/ReadFileState 接通；默认 auto、已知 focus_line、显式 full 与旧范围均有契约。读取范围和元数据来源于实际读取版本，恢复不把省略参数冒充全文。累计复核只进入原 provider 请求投影，不写 accepted history，保留原 mid-conversation system 能力和消息顺序策略。
- 初始 9 项新用例全部失败，覆盖旧接口缺失、阶段规则及无条件新鲜性回执。实现中额外复现“目标前超长行吃完预算”问题；修复后按字符约束前置上下文，优先保留已知目标，避免无意义补读。累计阅读增大时不机械缩小连贯文件。
- 最终综合回归 193 项通过，包含原项目/历史召回 13 项、Memory 编辑、三类供应商 schema、权限/取消/审批重判和原连续/可恢复协议。450 行夹具在两种交付语义与流式/非流式组合下均一次 Read、一次合并 Edit、总共三次假模型请求；没有增加补读请求。这证明夹具链路和能力，不是实际模型提速保证。
- Windows 原生 Read/Edit/真实 oxfmt 在中文、空格、方括号和单引号目录中验证：格式化改正文后拒绝旧版本，相关范围重读后成功；完整已读且正文没变、仅 mtime 变更不会误报。该用例包含在上述 193 项中。额外 Shell 回归 13 项通过，fish/Nushell 不可用而跳过 2 项；PowerShell 5.1、用户独立安装 PowerShell 7、捆绑 PowerShell、Git Bash、CMD 参与本机原生验证，仅测试子进程临时 PATH 有变化。
- E2 已统一主/子与 Skill/catalog 的操作前置规则，未裁剪第三方技能。DESIGN 完整原文无损迁至 docs/design/reference.md，通用入口约 37,272 → 12,290 字符，格式化后与迁移前原文仍逐字一致；入口/引用边界回归另 1 项通过。
- E3 已统一 Edit/Write 的有条件新鲜性回执及 Read/Bash/主子执行指导，明确等待格式化完成后继续编辑。未放宽 stale、partial、atomic、expectedRevision 或原权限边界；不根据任意 Shell 命令猜测文件写入，也不替模型自动刷新授权版本。
- 根 typecheck/lint 通过；CLI 最终 typecheck 27/27、lint 14/14 通过。验证中修正了新增原生测试夹具的必需取消信号与 branded ID 类型。CLI 仍有 registry.ts 的既有 no-useless-fallback-in-spread 告警，以及嵌套 Node/lockfile workspace 告警，未改工具链或锁文件。
- 根 fmt:check 全量 5165 个文件通过，CLI 本次 36 个文件显式格式检查通过；本次文件 diff --check 通过。未将根检查对被忽略 CLI 目录的覆盖误当作 CLI 已检查。
- 架构检查 violations=0/new=0；原图 124 个唯一节点、188 条边端点有效，新增 2 个源码 seed 已核验。新职责拆入小模块，未新增状态 owner、独立队列或文件 writer。
- macOS/Linux 没有原生系统实测，只有可跨平台运行的纯逻辑/参数分支及测试入口；本机 sh 仍是 Windows 环境，不作为 Linux 证明。没有真实 API 或浏览器操作测试，不声称实际模型技能遵循率、总完成时间或 RSS 已改善；真实对照仍须用户确认。
- 需要重新构建、安装并重启使用新 Runtime；无新增默认开关、无 Agent 自动回收，也未生成桌面安装包。其他本地改动保持。

## 2026-12-03：read_budget_review 改为缓存稳定的 turn-local overlay

现场长会话分析确认：`beginTurnModelRequest` 此前仅把 `read_budget_review` 临时拼在单次请求的 `reviewedEntries` 尾部，导致该提示在触发当步抢占动态 `cacheControl` 断点，而紧接着的下一步该条目消失并被新的 `assistant` 消息覆盖，造成前缀缓存从该位置截断。

### 规则与所有权

- **原地固定为 turn-local overlay**（所有者：`turn-request-projection.ts`、`turn-loop-state.ts`）：
  - `isTurnRecallOverlayEntry` 纳入 `metadata.source === "read_budget_review"`。
  - 当 `beginTurnModelRequest` 产生 `read_budget_review` 提示（来自 `fileInvestigation.pending` 或 `prepareReadBudget`）时，一次性通过 `appendTurnRequestEntries` 原地写入 `state.turnRequestState.entries`，后续同轮步骤与重试保持原位不变、不重复追加，从而稳定前缀与 `cacheControl` 断点。
  - 依然通过 `filterTurnRecallOverlayEntries` 排除在 canonical `MessageHistory`、持久化 `ModelRequest` 与压缩摘要之外，维持原有“不写入 accepted history / 不阻塞继续 / 新 turn 重置”的产品语义。
  - 在 `withTurnRecallOverlaysDetached` 中：未发生压缩或仅微压缩保留原锚点时按原锚点复原；若全量压缩替换了其原锚点，则随旧阅读上下文自动丢弃，不重新追到压缩后尾部。

### 验收

- 触发 `read_budget_review` 的首次与后续同轮 `beginTurnModelRequest` 在 `supportsMidConversationSystem = true / false` 下均保持同一条 `read_budget_review` 原位稳定（仅出现一次，不因下一步消失而偏移索引）；`recordedMessages` 与 `MessageHistory` 不包含该提示。
- `withTurnRecallOverlaysDetached` 在无变更与微压缩保留锚点时原位保留 `read_budget_review`，全量压缩替换其锚点时自动丢弃。
