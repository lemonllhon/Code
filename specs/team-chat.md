# LCode 团队群聊（Team Chat）多角色协作规范

> 本文档定义 LCode 将旧版表单式「任务编排」全面升级为独立一等入口 **「团队群聊（Team Chat）」** 的产品规则、状态所有者、数据与协议契约、故障恢复边界及验收标准。
> 历史会话中已提交的旧 `TaskOrchestration` 时间线卡片继续只读/兼容展示；普通单人会话输入框移除表单式任务编排开关，由侧栏一等入口「团队群聊」统一承接多角色协作。

---

## 1. 产品目标与核心原则

1. **对话式活团队，取代填表式流水线**：用户在侧栏独立入口「团队群聊」发起多角色协作，通过自然语言或 `@成员` / `@所有人` 驱动团队，所有成员以带头像、角色名、模型徽标的气泡在同一条群时间线中透明协作。
2. **融合三方优势，保持 LCode 独有研发底座**：
   - **吸收 DS-Bot 协作底盘**：三态消息零回声协议（`visible` / `invite` / `call`）、SQLite 持久化协调与并发汇聚屏障、15 秒长活让出发言权、等待图判环与硬信号无进展暂停、群级 Goal 分阶段证据验收、群任务板、中途挂项目换段不丢历史。
   - **升级复用 LCode 既有能力**：复用 10 个内置研发角色与自定义角色、多供应商具体模型/推理/429 备用模型（Fallback）选择、Worktree 隔离分支、远端 SSH/WSL 连接复用、`lcode-execd`、审批门禁与桌面/手机双端同步。
   - **吸收 Grok Bot 持久自治能力**：角色级独立长期记忆 + 群共享记忆分层、按角色挂载专属 Skills、高风险动作群内审批卡、凭据与记忆硬隔离（Vault 门禁）、阶段完成/卡点通知。
3. **单所有者、零重复状态**：`TeamChatService`（托管模块 `team-chat`）是群实体、群消息账本、协调调用、群 Goal、群任务板、群/角色记忆与群审批映射的唯一权威所有者；UI 仅订阅快照与增量事件，不维护第二套接受队列。

---

## 2. 项目绑定与宿主归属

- **项目身份键**：严格遵循仓库全局约束 `workspaceKey = workspaceIdentity?.trim() || workspacePath`；远端项目同步携带 `remoteSessionId`。
- **两种绑定模式**：
  1. **绑定项目（默认）**：绑定本地单目录、本地多目录或远端 SSH/WSL 工作区，自动继承该项目的角色团队、模型方案、目录规则（`AGENTS.md`）与项目记忆；支持两种协同隔离模式：
     - `shared`（共享当前工作区）：成员共享同一目录实时联调，配合只读角色禁写（`Edit`/`Write`/`NotebookEdit`/`ApplyPatch`）与文件范围分配防冲突；
     - `worktree`（独立 Worktree 分支）：在项目隔离工作树分支上协作，不污染主分支。
  2. **自由群（`workspaceKey = null`）**：不绑定代码仓库，适合写作、头脑风暴与方案讨论；支持随时 **中途挂载项目（或切换项目/Worktree）**，群 `roomId` 与历史时间线完整保留，成员自动推进 `partIndex + 1`（换段）并携带前段摘要切入新工作区上下文。
- **宿主边界**：
  - 群元数据与协调数据库持久化于宿主 Profile 数据目录 `{dataBaseDir}/.lcode/v2/team-chat.sqlite`（随 `sharedSqliteRepos` 统一关闭，自动纳入数据目录迁移备份）。
  - 成员实际执行的子会话运行在目标工作区所属的既有 `ILCodeAgentService`（本地复用 window-scoped Local Host，远端复用已有 Remote Host attachment，绝不另建 Remote Host，也不为手机远控另起协调器）。

---

## 3. 状态所有者与协同事件顺序

```text
用户操作 / 成员回执 → TeamChatService (唯一所有者 · SQLite 原子事务)
                        ├── team_rooms / team_members / team_messages
                        ├── team_calls (汇聚屏障) / team_goals / team_tasks
                        ├── team_memories (凭据硬隔离门禁) / team_approvals
                        ▼
               TeamChatCoordinator (app 层)
                 ├── 通过目标工作区 ILCodeAgentService 驱动成员独立会话
                 ├── 监听 V4 帧流：采集工具摘要、映射待审批交互、检测 429 断点
                 └── 广播 TeamChatChangeEvent (seq, revision, kind, notice?)
                        ├── desktop-continuous: 实时增量推流
                        └── web-remote-replayable: getRoomSnapshot(roomId, afterSeq) 补缺等价
```

### 3.1 三态零回声协议

- **`visible`**：群进度、汇总与普通可见回复。**0 模型唤醒、0 委派、0 等待**。成员正文中的 `@名字` 仅用于渲染带头像的展示胶囊，绝不解析为隐式派活或自动唤醒。
- **`invite`**：用户发出的群消息。未显式 `@` 时按群管理员策略（默认管理员先答；无管理员则轮流）；用户 `@成员A @成员B` 并行唤醒对应成员；`@所有人` / `@all` / `@everyone` 并行唤醒全部非暂停成员。
- **`call`**：管理员通过显式结构化动作（`lcode-team-actions` 中的 `delegate`）发起的委派。落盘 `team_calls`（共享同一 `batchId` 汇聚屏障），被委派成员并行开工；各自结果落盘为 `result` 消息并结算 `team_calls`，同批次全部落定后**单次唤醒管理员**汇总与推进。

### 3.1.1 成员会话冷恢复与故障提示

群成员的 `boundSessionId` 是持久身份，CLI 回收驻留实例或应用重启后仍归原成员所有。成员桥在发送前通过原宿主的 `resumeSession` 恢复或复用该会话，使用返回快照建立本轮基线。已有工作树由会话恢复链路还原，缺少群级绑定时可从权威快照补记。仅未绑定成员允许新建会话，不自动换项目、换树、清空历史或换模型。

同一段的旧工作树群若已有成员会话但缺群级树 ID，首次接到任务的新成员也须先从原成员会话取得树 ID，再以已有树建立自己的会话。并行唤醒时所有成员共用同一工作树。协调器只接受当前段及项目下的一致绑定，恢复失败、换段或绑定冲突时停止该次发送。

```text
群调度器 → 原工作区 Host → CLI 恢复原成员会话 → 校验身份与工作树 → 记录基线
   → sendText 获准 → 观测本轮新增输出 → 结算成员及批次
恢复失败或会话未找到 → 保留原绑定及未读输入 → 会话恢复卡 → 用户重试
实际模型限流 → 既有限流策略及断点卡
```

- 会话恢复失败记为 `session_unavailable`，发送明确因 `proto.sessionNotFound` 拒绝时记为 `session_not_found`。恢复失败不提交消息，发送结果不明确时不自动重发。重试开始只表示正在尝试，不提前宣称成功。真实限流、一般失败、无进展暂停分别展示。
- 历史 `execution_error` 含 `proto.sessionNotFound` 的成员也显示恢复原会话的入口。仅有会话故障时不提示换模，混合故障时换模不能覆盖会话故障成员。操作保留同批已完成结果，不能因旧批次重试错人。
- 失败成员记录 `lastFailureSource`，区分邀请序号、委派 ID 与汇总批次。旧数据缺字段时按目标、状态与错误匹配委派。客户端与协调器共用断点范围，优先展示最近的失败所在批次或同一次直接邀请。重试直接邀请保留原提问及附件，不把后续其他人的任务作为本次输入；汇总重试保留已完成成果。运行中的批次、已结算的重复请求不再派发。显式切换项目后保留历史并清除旧段断点，不能带入旧段的执行请求。
- 验收覆盖重启或驻留回收后再次提问、恢复失败后的手动重试、原工作树和历史回复隔离、远端身份、重复点击、429 及普通错误的差异，并覆盖桌面与窄屏 Web。

### 3.2 防死循环、15 秒让权与 429 真·断点续跑

- **等待图判环**：`detectWaitCycle` 在 `delegate` 准入前检查活跃 `team_calls` 有向图，拒绝直接或传递成环委派。
- **硬信号无进展暂停**：连续 3 轮委派产生相同 `progressSignature`（成员结果摘要 + 错误码规范哈希）且无有效推进时，自动将群置为 `paused_stagnant` 并写入可见暂停事件行，提供一键「继续」。
- **15 秒长活让权**：成员工具执行超过 15 秒自动在群内展示后台状态，不阻塞用户在群内插话或其他成员发言；完成后照常触发批次汇聚。
- **429 限流断点与续跑（含直接输入「继续」）**：
  - 并行批次中某成员触发 429 限流且耗尽重试（若配置了 `fallbackSelection` 且处于只读/无副作用安全边界，先自动切换备用模型一次）：已完成的兄弟成员保持 `done` 且成果 100% 保留；失败成员标记为 `rate_limited`，群状态置为 `paused_rate_limit`。
  - 恢复入口（三条路径等价）：
    1. 点击时间线断点卡 / 输入框断点条的 **「换模型继续」**（支持单成员换模或一键批量替换所有处于 `rate_limited` 的同供应商成员模型）；
    2. 点击 **「原模型重试」**；
    3. 直接在群输入框发送纯续跑口令（`继续` / `继续执行` / `continue` / `resume`）——当群处于 `paused_rate_limit` 或 `paused_stagnant` 时自动识别为断点续跑而非普通聊天。
  - 续跑只重新执行未完成的 `rate_limited` / `failed` / `paused` 调用，自动向被续跑成员和管理员交接已完成兄弟的交付摘要，绝不重跑已完成步骤。
  - 单群在线换模仅修改 `team_members.modelSelection`，绝不篡改全局或项目默认模型方案。

---

## 4. 一句话智能组队与自定义拉群

- **一句话快速组队（`parseQuickTeam`）**：
  - 依据当前已注册项目列表（本地/多目录/远端）名称与路径关键词自动匹配目标项目（未命中或明确为非代码写作/讨论时推荐「自由群」）；
  - 自动识别隔离方式（提及分支/隔离/Worktree 时推荐 `worktree`）、所需角色（中英文别名覆盖 10 个内置研发角色 + 已有自定义角色）及显式提及的供应商/模型关键词（如 `DeepSeek`、`Claude`、`GPT`、`Gemini`、`WorkBuddy`）；
  - 返回可编辑的 `QuickTeamDraft` 确认卡，支持行内调整项目、隔离方式与每位成员的具体模型、推理强度和 429 备用模型，确认后一步创建并立即发出首轮任务。
- **自定义拉群**：支持手动选择绑定项目（含远端与自由群）、隔离模式（共享工作区 / Worktree）、群管理员、勾选任意内置或自定义角色，并为每位成员独立指定具体 `ModelSelection`、推理强度、429 `fallbackSelection` 及专属 `skills[]`。

---

## 5. Grok Bot 融合能力边界

1. **双层持久化记忆（`team_memories`）**：
   - `group` 记忆：按 `roomId` 隔离，记录群内阶段决策与约定；
   - `role` 记忆：按 `roleName` 隔离，跨群沉淀某专业角色（如 `reviewer`、`frontend`）的长期经验与规范偏好；
   - 成员每轮执行时合并注入（只读背景块），并与既有项目记忆、`AGENTS.md` 互补。
2. **凭据与记忆硬隔离（Vault 门禁）**：
   - 所有写入 `team_memories` 和持久化群摘要的内容必须通过确定性敏感信息校验（复用/对齐 `hasObviousReviewSecret` 规则：拦截私钥、Bearer Token、`api_key`/`token`/`password`/`secret`、`sk-`/`ghp_`/`github_pat_` 等），命中即拒绝写入或强制脱敏，绝不落盘明文凭据。
3. **按角色挂载 Skills**：
   - `team_members.skills` 允许为群内成员指定专属技能列表，派发成员会话时透传技能约束并展示在成员配置与状态卡中。
4. **群内审批卡与里程碑/卡点通知**：
   - 成员会话触发权限审批或提问交互时，投影为 `team_approvals` 并在群时间线与顶部胶囊高亮「待批准」，支持桌面与手机 Web 一键批准/拒绝；
   - 阶段完成、429 暂停、待审批、群 Goal 达成时随 `TeamChatChangeEvent.notice` 发出结构化通知信号。

---

## 6. 模块与接口契约（遵守 `architecture-policy.yaml`）

- **新增托管模块**：`packages/services/src/domains/session/team-chat/`
  - `module.ts`、`contract.ts`（≤ 300 行、≤ 12 公开方法、零 `node:*`）、`node.ts`、`CONTRACT.md`、`contract.example.ts`
  - 分层：`domain/`（纯状态机、三态协议、判环、无进展签名、一句话组队解析、凭据拦截门禁，零 IO/定时器）、`app/`（`TeamChatService` 协调器与成员运行桥接）、`adapters/`（`node:sqlite` 持久化仓储、运行期会话适配）
- **RPC 通道**：`ServiceChannels.TeamChat = "team-chat"`，注册至 `packages/shared`、`packages/services`、`packages/client`、`packages/desktop`（Local Host + Remote Workspace Collection）、`packages/server`。
- **桌面与手机双端 UI**：
  - `WorkspaceMainView` 扩展 `"team-chat"`，同步接入 `TaskNavigationHistory` 前进/后退；
  - 左侧栏顶部紧挨「新建任务」新增「团队群聊」（含待续跑/待审批徽标），项目树下以拼图头像展示该项目绑定的群聊；
  - 普通单人对话 `V4ComposerModeControls` / `ConversationComposer` / `ChatPromptEditor` 移除旧任务编排表单开关，保留图片缩略图右上角 `×` 与桌面悬停放大预览（独立抽离至 `composer/core/ComposerImageHoverPreview.tsx`），保留历史 `OrchestrationPlanCard` 时间线兼容渲染；
  - 手机 Web（390px）完整适配群聊大厅、自定义拉群、群聊气泡、顶部 Goal 胶囊、429 换模续跑与群内审批。

---

## 7. 验收场景

1. **三态零回声与并行汇聚**：管理员并行委派 2 名成员，正文 `@` 不触发二次回声；2 名成员均完成后单次唤醒管理员；成环委派被确定性拒绝；连续 3 次无进展自动暂停并支持恢复。
2. **429 限流真·断点续跑**：并行批次中成员 A 完成、成员 B 触发 429 暂停；点击换模续跑或直接发送「继续」后，跳过 A 且保留 A 的交付摘要，仅以新模型续跑 B，完成后自动唤醒管理员推进下一阶段；原项目/全局模型方案不受影响。
3. **一句话自动选项目组队 & 自定义拉群**：输入包含项目名/角色/模型的一句话自动匹配项目、隔离模式与逐成员模型；自定义拉群支持选项目、Worktree/共享模式、多角色及逐成员具体模型/推理/备用/技能。
4. **自由群中途挂载项目**：创建不绑项目的自由群，聊完后挂载到目标项目，群历史完整保留、`partIndex` 递增且右侧状态栏实时展示项目锚点。
5. **Grok Bot 融合能力**：群/角色双层记忆读写与跨群复用生效；包含 API Key/私钥/Token 的记忆写入被硬门禁拦截；群内审批卡可批准/拒绝；里程碑/卡点事件可观测。
6. **旧入口清理与双端回归**：普通单人会话模式菜单不再出现「任务编排」，图片右上角 `×` 与悬停放大仍正常；历史编排时间线测试继续通过；桌面端（1280px）与手机端（390px）无横向溢出、零页面报错，全量 `fmt:check` / `typecheck` / `lint` / `verify:pre-push` 通过。
