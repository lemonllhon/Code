# pstack 对 LCode 的吸收审查 · 2026-12-30

## 实施结论

初审记录在 `462ad452`。用户随后授权修复和产品增强，沿用相同上游快照。`9f923211` 修复交付、审查和手动技能问题，`01e8e528` 补齐产品入口与验证。以下初审数据描述改动前行为，[实施与验证](#实施与验证)记录本地结果和仍保留的边界。

## 初审结论

**先改 Lemon Workflow 的交付结论和审查覆盖，再把项目里真实可跑的验收步骤保存下来。** 这三项可以沿用现有引擎和工具权限。默认不加模型调用，不要求安装 pstack，不引入新的调度器。

优先级来自本地可复现的结果。在本地夹具中，模拟检查失败后，复核模型仍能让模板给出 `PASSED`。在 13 个文件的审查夹具中，模板跳过了第 13 个文件，最终结果没有告诉用户漏了什么。即使加到三个模型，模板依然容许这两种结果。

## 任务与基线

- 范围仅为审阅 [Cursor 官方仓库的 pstack](https://github.com/cursor/plugins/tree/af458a9b16b38f5777f6961c27cd628910380dfa/pstack) 及其直接关联的 Claude Code 适配树，评估 LCode 可吸收的能力。只交付本记录，未授权实施产品变更。与 Magpie、同名 OAuth plugins 仓库及供应商升级无关。
- 本地为 LCode 7.0.7，`L-GO` 起点 `8c4dbe91ea717de5db1f789415e445d7372e8819`。freshness 为 ahead 3、behind 0。保留原有两份未跟踪 LSP 文档，起始暂存区为空。复现实验及根检查使用 Node 24.21.0、pnpm 10.34.6。
- 本轮首次审阅，未找到历史采用点或遗留清单。通过独立临时 Git 检出核对 `main`、目录历史、文件差异、清单、实现、测试与示例。没有把上游技能注册进用户环境。

| 来源                                                                                                              | 固定版本与实际区间                                                                                                                                                                                                                                                                      | 处置                                                                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cursor/plugins`                                                                                                  | `main` 为 [af458a9b](https://github.com/cursor/plugins/commit/af458a9b16b38f5777f6961c27cd628910380dfa)，最近一次改动 pstack 为 [aa9d1df](https://github.com/cursor/plugins/commit/aa9d1dfec8a1e0a24e6cd71fb4f85d8ce66e75cb)。两处目录树均为 `defc4895e1ba72b7192d051a9560ee9d0c6ad363` | 从首次加入前的 `3347cba` 到固定 HEAD，目录历史 179 次提交，净新增 643 个文件。按能力组审阅，未逐个运行历史版本或每份样例                                                         |
| [pstack 清单](https://github.com/cursor/plugins/blob/af458a9b16b38f5777f6961c27cd628910380dfa/pstack/plugin.json) | 0.15.51，MIT，60 个顶层技能含 24 条独立原则，22 份任务流程，2 个代理。另有未默认启用的 Benny 自动化材料                                                                                                                                                                                 | 无本地 pin 变更，无代码或资源复制。若后续分发原文或实质性代码须保留 [许可和归属](https://github.com/cursor/plugins/blob/af458a9b16b38f5777f6961c27cd628910380dfa/pstack/LICENSE) |

文件数容易误导。643 个文件中有 498 个属于 `statechart`，其中 443 个在其测试目录。[poteto-mode](https://github.com/cursor/plugins/blob/af458a9b16b38f5777f6961c27cd628910380dfa/pstack/skills/poteto-mode/SKILL.md) 主要用提示词把用户意图分派到流程，再调用宿主工具。历史上的编排脚本在 [c742dd6](https://github.com/cursor/plugins/commit/c742dd61706fbacc1b95f1a20b7b988cf096ce6c) 删除，旧的 `orchestrate.md` 在 [2f87c85](https://github.com/cursor/plugins/commit/2f87c854fe3e2fcda44ca86b46ede35aad3c46b7) 移除。最新一轮加入 `no-prose` 并调整盲评对照。实际脚本包括 PR 观察器、工作树盘点、决策记录和形式化验证工具。

## 本地复现

### 工作流模板

参考 [原引擎测试](../apps/lcode-cli/packages/core/src/tool/handlers/workflow-authoring-execution.test.ts)，在内存中读取两个现有 `.dwf.ts`，经真实编译、问答类型检查、脚本转换、`WorkflowEngine` 与 `InMemoryJournalStore` 执行。替身只提供代理回答、Git 变更集、命令结果和产物存储。下列退出码是注入值，不能据此估计真实模型的误判率。

| 用例 | 输入                                                                    | 观察                                                                                                  |
| ---- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 1    | `plan-implement-verify`，不选检查，复核赞成                             | 命令 0 次，返回 `passed=true`，摘要 `PASSED`                                                          |
| 2    | `pnpm-test`，退出 1，复核赞成                                           | 命令 1 次，返回 `passed=true`，摘要 `PASSED`                                                          |
| 3–4  | `pnpm-test`，退出 0，复核分别否决、赞成                                 | 分别为 `ISSUES FOUND`、`PASSED`，表明结论随复核意见变化                                               |
| 5    | 规划返回 3 个独立分工，`maxWorkers=2`，检查成功，复核赞成               | 只返回 2 份结果，仍为 `PASSED`。规划代理违反提示中的数量约束时，第三项被切掉                          |
| 6–7  | `review-diff`，13 个文件，首文件有 1 项仅源码支持的发现，分别确认或否决 | 两次均只分派 12 个文件，无复现命令。确认时计 1 项，否决时 `findings=[]`。返回值不含遗漏路径或否决理由 |

[实施模板第 70 行](../apps/lcode-cli/plugins/lemon-workflow-plugin/templates/plan-implement-verify.dwf.ts#L70) 截取分工，且 [第 95–145 行](../apps/lcode-cli/plugins/lemon-workflow-plugin/templates/plan-implement-verify.dwf.ts#L95) 将退出码拼成文本交给复核者，摘要和返回值采用同一个模型布尔值。[命令驱动](../apps/lcode-cli/packages/bootstrap/src/app/workflow-world-read.ts#L296) 明确将正常非零退出交给脚本判断。[审查模板](../apps/lcode-cli/plugins/lemon-workflow-plugin/templates/review-diff.dwf.ts#L76) 默认取前 12 项，上限 24，初始差异片段最多 12,000 字符，复核者可继续读文件。[汇总](../apps/lcode-cli/plugins/lemon-workflow-plugin/templates/review-diff.dwf.ts#L126) 只传递已确认的发现，丢失复核理由。

**适用边界**　这些结果只描述上述内置模板。LCode 的 [严格目标验收](../apps/lcode-cli/packages/core/src/runtime/methods/target-completion-verification.ts#L118) 另有真实执行记录、输入摘要和独立核验。已有[集成测试](../apps/lcode-cli/packages/bootstrap/src/app/workflow-world-evidence.test.ts#L140) 还覆盖了兼容接口回填 0、真实退出码缺失时严格证据仍为未知的情况。修复模板要区分所选命令成功、任务验收满足与工作流运行结束。

### 整包接入与上下文成本

使用 [loadPlugin](../apps/lcode-cli/packages/adapters/src/plugins/plugin-manifest.ts#L77) 与 [findPluginManifestPath](../apps/lcode-cli/packages/adapters/src/plugins/marketplace-files.ts#L72) 直接读取两个根。用户给出的 `pstack/` 仅有根清单与 `.cursor-plugin`，得到 `plugin_manifest_not_found`。同仓库 [Claude Code 生成目录](https://github.com/cursor/plugins/tree/af458a9b16b38f5777f6961c27cd628910380dfa/harness/pstack/claude-code) 的清单能读取 0.15.51。清单可读只说明发现阶段成立。

对两处 `skills/` 分别显式指定唯一插件根，调用 [NodeSkillAdapter](../apps/lcode-cli/packages/adapters/src/skills/index.ts#L99) 和 [buildSkillsSection](../apps/lcode-cli/packages/core/src/context/sections/skills.ts#L17)，结果相同。按名称显式读取 `pstack:poteto-mode` 在两组均成功，未执行正文。

| 配置                                                                   | 发现 | 默认目录 |   字符 | 本地估算 tokens | 仅名称预算仍列出 poteto-mode |
| ---------------------------------------------------------------------- | ---: | -------: | -----: | --------------: | ---------------------------- |
| 不设置本地模式                                                         |   60 |       60 | 15,333 |           4,385 | 是                           |
| 将声明 `disable-model-invocation: true` 的 59 个路径传给 `manualPaths` |   60 |        1 |    420 |             121 | 否                           |

`setup-pstack` 是唯一未声明该标记的技能。当前解析器会标注未知字段，但 [allowImplicitInvocation 默认仍为 true](../apps/lcode-cli/packages/adapters/src/skills/index.ts#L258)。以上为孤立目录的元数据开销，不含正文、其他技能、缓存和厂商分词差异。目录可见也不代表实际执行。

## 完整审阅与候选处置

### 第一批建议

**P1 · 让执行结果约束交付结论。** 借鉴 [prove-it-works](https://github.com/cursor/plugins/blob/af458a9b16b38f5777f6961c27cd628910380dfa/pstack/skills/principle-prove-it-works/SKILL.md) 和 [swarm](https://github.com/cursor/plugins/blob/af458a9b16b38f5777f6961c27cd628910380dfa/pstack/skills/swarm/SKILL.md)。先收紧 `plan-implement-verify`，不新增模型调用。保留默认不执行额外命令，分别给出分工覆盖、命令结果、复核意见和未解决阻塞。缺项先要求重排或明确列出，不能静默丢弃。并发写入沿用 [子代理写域](../apps/lcode-cli/packages/core/src/subagent/child-runtime-kernel.ts#L144)，分派前校验空范围、父子路径重叠和重复项。

验收用上表 1–5。未选检查可以交付评审意见，但标明未验证。非零退出不得报通过。成功仅证明对应检查通过。并发工作尚未结束、证据过期或没有真实退出事实时，不得宣称严格验收达标。报告、返回值和恢复后的结果必须一致。

**P1 · 让审查报告说明证据和盲区。** [interrogate](https://github.com/cursor/plugins/blob/af458a9b16b38f5777f6961c27cd628910380dfa/pstack/skills/interrogate/SKILL.md) 要求独立重跑，[blast-radius](https://github.com/cursor/plugins/blob/af458a9b16b38f5777f6961c27cd628910380dfa/pstack/skills/blast-radius/SKILL.md) 要求找出改动赖以成立的关键假设。保留 `review-diff` 的只读角色和统一比较基准。先给出已审、未审、片段截断的范围，合并同根因条目，再按实跑复现、静态证据、待验证、已排除分列。仅在获准且可隔离时复现，不能直接执行模型或评论提供的任意命令。

验收用上表 6–7。13 个文件明确显示 12/13 和剩余路径。源码判断保留文件行号与复核理由，实跑项引用命令、预期、实际及绑定版本的原始记录。关键静态风险无法复现时保留原因，拒绝把未验证项全部过滤成零问题。基准或输入变化后重新判定证据。

**P1 · 为项目保存真实验收步骤。** 借鉴 [创建验证技能](https://github.com/cursor/plugins/blob/af458a9b16b38f5777f6961c27cd628910380dfa/pstack/skills/create-verification-skill/SKILL.md) 和 [维护验证技能](https://github.com/cursor/plugins/blob/af458a9b16b38f5777f6961c27cd628910380dfa/pstack/skills/maintain-verification-skill/SKILL.md)。由 [技能创建器](../apps/lcode-cli/plugins/skill-creator-plugin/skills/skill-creator/SKILL.md) 从项目现有命令与测试生成可审阅草稿，按功能记录启动、可用性检查、真实入口、操作、预期、证据位置和清理。先覆盖一个高频功能。只将能准确声明命令、输入与产物的部分转为 [GoalAcceptance](../packages/shared/src/domains/session/goal-evidence.ts#L14)，其余保留人工或交互验证。正式启用沿用目标准入和工具权限。

例如验收“仅手动技能”。先检查普通对话与低预算目录都没有该技能，再从菜单显式加载，最后重启验证设置仍在。仅检查配置文件或截一张最终画面不能覆盖整个过程。生成阶段零执行，至少一次真实运行后才标已验证。脚本改名、输入变化、无环境时分别报告步骤过期或阻塞，清理后证据仍能打开。维护时区分说明过期、测试工具失效、产品回归，禁止为变绿改写预期。

### 第二批与延续项

上游名称均相对固定版本的 [skills](https://github.com/cursor/plugins/tree/af458a9b16b38f5777f6961c27cd628910380dfa/pstack/skills) 和 [playbooks](https://github.com/cursor/plugins/tree/af458a9b16b38f5777f6961c27cd628910380dfa/pstack/skills/poteto-mode/playbooks)。同一行候选共用落点与验收。

| 来源                                                                                                                               | LCode 落点与取舍                                                                                                                                                                                                                                                                                                                                                                            | 验收或重审条件                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `correct`、`reflect`、`no-prose`、`automate-me`                                                                                    | **P2**　[规则候选](../packages/shared/src/node/ruleSuggestions.ts#L113) 已按原文和不同命令积累证据，[学习审阅](../apps/lcode-cli/packages/bootstrap/src/builtin-prompt-command.ts#L36) 已分组。增加“能否用类型、架构检查或回归测试防止复发”的建议。成功经验优先修订已有技能                                                                                                                 | 同一错误有独立证据才提议，重复事件、撤回、更正和已有保障须去重。用历史失败样例证明建议有效。审阅零写入，不扩大记忆命令权限               |
| `poteto-mode`、`figure-it-out`、`architect`、`tdd`、`investigation`、`bug-fix`、`feature`、`refactoring`、`multi-phase-plan`       | **P2**　给 [原任务编排](../apps/lcode-cli/packages/core/src/tool/orchestration.ts#L39) 和 [现有三个模板](../apps/lcode-cli/packages/core/src/tool/handlers/create-workflow-orchestration.ts#L22) 增加按需步骤。调查只读，修复用同一场景先失败后成功，重构先固定行为，功能先明确用户可见结果                                                                                                 | 基于同一假设的两种修复均未通过时，先直接验证假设。只问原因时零写入，普通请求不因识别任务类型启动收费工作流。多阶段按可独立验收的结果分组 |
| `recall`、`ketchup`、`show-me-your-work`、`session-pickup`、`pause-safely`、`autonomous-run`                                       | **P2**　[项目历史搜索](../apps/lcode-cli/packages/core/src/tool/handlers/session-history-search.ts#L15)、[交接摘要](../apps/lcode-cli/packages/core/src/session-context/read-session-context-prompts.ts#L6) 和 [工作流日志](../apps/lcode-cli/packages/dynamic-workflow/src/engine/engine-report.ts#L51) 已有。增加同主题跨会话简报，单列上次消息后变更、已否决方案、证据、待决定项和下一步 | 历史与当前源码冲突时列双方依据。重连不重复计数，暂停不自动提交 WIP，恢复不重放副作用。不记录隐藏推理或扫描外部聊天目录                   |
| `benchmark-checklist`、`perf-issue`、`hillclimb`、`runtime-forensics`、`trace-forensics`                                           | **P2**　用[现有评测](workflow-efficiency-benchmarks.md)和 [/insights](lcode-evidence-and-evaluation.md) 记录固定负载、有效工作量、错误数、交替前后测量及端到端指标。一次改一个假设，区分现场取样与离线诊断                                                                                                                                                                                  | 工作量下降、出错变快、波动覆盖差值时不报收益。停止条件和资源上限先定，单份 trace 不能自动证明因果                                        |
| `authoring-a-skill`、`eval`、`sharpen`、`reframe`、`in-your-own-words`、`poteto-help`                                              | **P2**　已有技能创建器正反例和[隔离评测](agent-task-quality-benchmarks.md)。增加未修改对照、无关任务误触发、去掉单条规则后的效果、匿名调序。需求改写作为可选建议                                                                                                                                                                                                                            | 先运行确定性检查。交换顺序结论反转按不确定处理，失败样本保留。改写请求不能直接执行任务，无授权不额外调用模型                             |
| `arena`、`prototype`、`visual-parity`                                                                                              | **P2 / 暂缓写入竞赛**　先做只读备选方案，统一评判标准，必要时用隔离原型验证。工作流各角色当前[共用工作目录](../apps/lcode-cli/packages/bootstrap/src/app/app-dynamic-workflow.ts#L169)                                                                                                                                                                                                      | 同题改同一文件前须证明独立工作树、相同基线、取消清理和选后重验。视觉对照固定环境与基线，不能跨设备一律要求零像素差                       |
| `statechart`、`create-formal-verification-skill`、`maintain-formal-verification-skill`                                             | **P2 内部试点**　扩展[现有状态枚举器](../packages/formal-proof/src/model.ts#L258)，从队列、暂停和迟到完成中挑一条约束，输出最短反例、来源和可回放测试                                                                                                                                                                                                                                       | 故意去掉版本保护应找到反例，在真实运行时复现后才算产品缺陷。模型要随源码复查。TLC、Java 和固定版 Lean 4 有安装成本，暂不内置             |
| `setup-pstack`、`poteto-agent`、`worker.md`                                                                                        | **已有 / 条件采用**　保留[原角色选模](../apps/lcode-cli/packages/bootstrap/src/app/workflow-actor-model.ts#L111)。若支持导入外部技能，先在导入预览识别仅手动声明，交给 [SkillsService](../packages/services/src/domains/extensions/skills/skillsService.ts#L497) 保存已有模式                                                                                                               | 复用现有覆盖，不把未配置和用户显式选自动混为一谈。验证升级、停用、低预算和热更新。手动模式只控制隐式目录，不能宣称工具层强制限制         |
| `how`、`why`、`teach`、`typescript-best-practices`、24 条 `principle-*`                                                            | **已部分具备**　[deep-investigate](../apps/lcode-cli/plugins/lemon-workflow-plugin/templates/deep-investigate.dwf.ts#L35) 已区分事实与假设。保留源码解释当前行为、提交或讨论解释历史动机的区分。原则按适用步骤加载                                                                                                                                                                          | 动机缺记录则明确未知。通用工程纪律优先落实为检查，不把 24 条原则全部注入每轮                                                             |
| `unslop`、`bro`、`technical-writing`、`no-comments`、`comment-sicko`、`ketchup-video`                                              | **不整包采用**　[/lemon](../apps/lcode-cli/plugins/lemon-workflow-plugin/commands/lemon.md) 已区分精简表达与完整证据。保留仓库要求的修复依据注释                                                                                                                                                                                                                                            | 短摘要保留阻塞和风险。视频仅在单独有需求时考虑                                                                                           |
| `opening-a-pr`、`babysit`、`shipping`、`autopilot-full`、`autopilot-stack`、`worktree-cleanup`、`make-bot-ui`、`automations/benny` | **暂缓外部动作**　可借鉴把分诊与复现分开、结论随版本失效、只读盘点。PR 观察器依赖 Bun 和 GitHub 工具，工作树脚本依赖 Bash，自动化另需宿主与外部服务                                                                                                                                                                                                                                         | 等明确平台需求和授权再评估。技能不能授权发消息、推送、合并、删除、安装依赖或扩大付费范围。排队中不算合并完成，版本变化须复核             |

## 实施边界与行为 spec

以下为建议顺序，未改变产品行为。获准实施后先更新 [Lemon Workflow](lemon-workflow-builtin-plugin.md)、[交付证据](lcode-evidence-and-evaluation.md)、[严格目标](goal-evidence-verification.md) 对应契约，再将上面的用例固化为失败回归。涉及模式或学习时分别沿用[技能模式](skill-usage-modes.md)与[学习配置](learn-project-configuration.md)。

```mermaid
sequenceDiagram
    participant U as 用户
    participant R as CLI 准入与工具权限
    participant W as Workflow 引擎与驱动
    participant S as SessionStore
    participant V as 桌面与手机视图
    U->>R: 审阅草稿，明确选择执行范围
    R->>W: 分派已授权任务，确认覆盖范围
    W->>W: 汇集分工，核对遗漏与阻塞
    opt 已接受严格目标且命令匹配
        W->>S: 经 Runtime 持久登记本次执行，失败则停止
    end
    W->>W: 执行获准检查，记录原始事实
    opt 已登记的严格检查
        W->>S: 经 Runtime 校验目标和绑定后追加证据
        S-->>R: 当前版本证据，缺失或过期不能判通过
    end
    W-->>R: 命令状态、复核意见、覆盖缺口和证据引用
    R-->>V: 展示已有事实，严格目标独立判定
```

原 Host 继续核对 `workspaceIdentity`、`remoteSessionId` 与 owner/lease。暂停、换目标或更换绑定后，迟到结果不得完成新目标。桌面连续链路和手机可重放链路消费同一事实。草稿不自动生效，旧目标不降级或自动切换。现有 [V4 结构化命令](../packages/shared/src/lcode-protocol-v4/command.ts#L130) 可作为后续入口，[图形端斜杠命令](../packages/ui/src/features/conversation/timeline/slashCommands.ts#L65) 当前拒绝本地验收文件语法。

## 初审验证与交付

| 层次     | 结果与限制                                                                                                                                                |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 上游     | 独立检出和静态审阅。核对目录历史、任务流程、技能声明、代理、适配、脚本、测试和依赖。未运行第三方脚本、Cursor 或 Claude Code                               |
| 本地     | 7 组工作流引擎内存用例，两处清单探测与两组技能目录对照。未访问用户历史，未验证应用商店安装、真实厂商、真实远端或 UI                                       |
| 已有回归 | 以下命令共 17 项通过。已有模板编译检查不覆盖上面复现的错误结论                                                                                            |
| 根检查   | `pnpm typecheck` 和 `pnpm lint` 均退出 0。Turbo 提示部分 CLI workspace 不在锁文件，根 lint 提示 `cuaInputTestBridge.ts:81` 既有未使用变量。未修改无关文件 |
| 交付     | 仅新增本轮审查文档。产品实现、依赖、补丁、测试文件与生成物均无修改，无推送或发布。三个 P1 候选和表中后续项都未实施                                        |

```sh
node --import tsx --test apps/lcode-cli/packages/adapters/src/skills/skill-loading.test.ts apps/lcode-cli/packages/core/src/context/execution-guidance.test.ts apps/lcode-cli/packages/dynamic-workflow/src/engine/persona-unification.test.ts apps/lcode-cli/packages/core/src/tool/handlers/workflow-authoring-execution.test.ts apps/lcode-cli/packages/bootstrap/src/app/workflow-world-evidence.test.ts scripts/lcode-insights.test.mjs
```

## 实施与验证

实施基线为 `462ad452812da803b425deb9cfbfb1f39dcbdd47`。按上表候选重新设计，未复制上游代码、提示词、脚本或运行环境。无上游 pin、外部依赖和供应商变更。所有命令沿用原有工具权限，命令中的流程说明仅指导模型，确定性的判定由对应脚本、工作流或运行时负责。

| 初审候选                       | 本轮采用与验收                                                                                                                                                                                                                         | 仍保留的边界                                                                                                           |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 交付结论、分工                 | [交付判定](workflow-delivery-verdict.md) 对整份计划查重与检查写域。独立记录缺项、命令、复核、阻塞。未执行、缺真实退出码、非零退出、越域、缺回执、复核否决均不能判通过                                                                  | 保留原退出字段和旧日志兼容。成功只覆盖选定检查，严格目标仍独立验收                                                     |
| 审查与复现                     | [审查覆盖](workflow-review-coverage.md) 展示漏审、截断、读取失败、续查位置、跨文件假设、同因分组和异议。仅精确匹配授权的受信 Node 单测与断言才计实跑复现                                                                               | 额外只读复核限显式运行该模板。默认不运行单测，不把测试基础设施失败视为复现                                             |
| 技能手动边界                   | [技能使用模式](skill-usage-modes.md) 为第三方声明提供仅手动默认值，原路径上明确设置的自动、手动、停用优先。验证预算、热更和真实组件选择                                                                                                | 不改第三方文件，不向普通轮次注入整套技能                                                                               |
| 项目验收                       | [项目验收](project-verification-recipes.md) 的 `/verify` 提供 draft、save、audit、run。脚本发现 Node、Go、Rust、Python 候选，草稿返回项目技能、严格合同和输入摘要。桌面与 Web 通过 `/goal 目标` 导入或填写，失败保留，未知回执查原命令 | 只为已核对的单项检查生成草案。编辑器沿用 16 项上限。脚本不执行、不写项目，摘要不能替代真实运行。交互和动态依赖另行验证 |
| 调查、修复、重构、功能、多阶段 | [任务工作方式](lemon-workflow-playbooks.md) 在原编排建议和参数化模板中分配按需步骤。how、why、cause 区分现状、历史与反证。无引用结论降为假设，角度超限可见                                                                             | 仅用户选择的工作流经过原审批。不启用常驻意图分类器或固定模型                                                           |
| 纠错与成功复用、跨会话交接     | [学习与交接](skill-learning-review.md) 增强 `/learn --review` 的独立证据和预防建议。`/recall`、`/catchup` 核对历史、当下、变化、风险、待决定项和暂停交接                                                                               | 不自动写规则或记忆，不恢复副作用。已测命令展开与工具契约，未验证真实模型采纳率                                         |
| 技能质量与请求改写             | 创建器增加对照、正反例、单规则消融及匿名调序复核。结果反转时不定胜负。`/reframe` 仅生成任务文本                                                                                                                                        | 离线脚本不自行请求模型。保留失败样本，未评分与失败分列                                                                 |
| 性能调查                       | [性能对照](workflow-benchmark.md) 的 `/benchmark` 提供交替采样计划和离线比较，检查同工作量、错误、预算与噪音                                                                                                                           | 未跑真实产品负载，不宣称提速。现场采样和离线诊断分开                                                                   |
| 方案、原型、视觉               | [只读比较](workflow-arena.md) 的 `arena` 接入编排与原模板发现。独立提案、匿名正反序比较和不确定分支通过真实工作流引擎测试。`/prototype` 提供隔离原型、同状态比较和清理步骤                                                             | 用户显式启动比较时增加 2–4 个提案角色和 2 个评审。共用工作区不开放同题并发写入。未对任意产品承诺视觉一致性             |
| 形式化验证                     | [目标版本试点](strict-goal-revision-proof.md) 复用 formal-proof。6 个抽象状态、9 条边。仅在模型移除版本保护后得到 4 步最短反例，实际 Runtime 与 SQLite 多连接回放确认旧结果无法结束已恢复目标                                          | 源码摘要改变需重审。有限模型只证明指定不变量，不引入 Java、TLC 或 Lean                                                 |
| 交付与外部动作                 | `/catchup` 按需只读核对工作树、版本、证据和交付状态。保留现有简明输出与完整证据分工                                                                                                                                                    | 不自动开启外部机器人、PR 观察器、发布、删除工作树或额外付费任务。后续若需同题写入先验收工作树隔离和取消清理            |

### 实施检查记录

| 检查     | 结果                                                                                                                                                                                                 |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 定向回归 | CLI、工作流、真实目标准入与存储、插件安装和离线脚本 120 项，UI 逻辑与恢复 28 项，形式化模型 3 项，独立 Chromium 9 项，桌面 Agent 同步 8 项，共 168 项通过，无跳过。真实版本回放三例已包含在 120 项中 |
| 项目自检 | 对本仓库执行 scan，再按 typecheck 和指定文件生成严格草稿，仅生成建议。临时项目覆盖技能格式验证、输入变动、脚本重命名、无入口和符号链接                                                               |
| 根检查   | `pnpm typecheck`、`pnpm lint`（均含 CLI）、`pnpm fmt:check` 与 `pnpm architecture:check --changed` 通过，架构零违规。仍有原有 Turbo 工作区锁文件提示和 `cuaInputTestBridge.ts` 未使用 catch 参数警告 |
| 发布材料 | 生成器刷新三个包清单的摘要。无新增第三方内容。许可证门禁、暂存区空白检查及发布输入检查通过，3,128 项输入，保留既有 18 项记录缺口。同期独立的 `6a8e0de9` 与本任务文件没有交集                         |

### 分发与验证范围

- Lemon Workflow 和技能创建器均为 `0.2.0`。同步内置清单、桌面暂存与 Node bundle、CLI SEA、预构建和远端资源校验。兼容性回归从临时目录发现命令，比较原始资源与暂存字节。未推送或发布。
- [交付用例](../apps/lcode-cli/packages/dynamic-workflow-runtime/src/delivery-verdict.test.ts)、[审查用例](../apps/lcode-cli/packages/dynamic-workflow/src/engine/review-coverage.test.ts)、[调查用例](../apps/lcode-cli/packages/dynamic-workflow/src/engine/investigation-modes.test.ts) 和 [方案比较](../apps/lcode-cli/packages/dynamic-workflow-runtime/src/arena.test.ts) 覆盖实际编译与引擎，使用受控模型回答。严格目标另跑真实网关、运行时、执行证据及存储。
- [独立 Chromium](../packages/web/test/goal-acceptance.test.mjs) 覆盖 1280px 中文明色与 320px 英文暗色、无效输入、导入、手填、普通发送、拒绝后重试、工作区切换、丢失回执后仅查询。使用生产组件和受控传输，不等同于真实 Electron、跨主机断线或线上模型验收。
- 测试按包使用各自 tsconfig。UI 测试单独指定 `TSX_TSCONFIG_PATH=packages/ui/tsconfig.json`，formal-proof 使用自身配置。运行 `pnpm --dir packages/formal-proof check:goal` 查看反例与来源，`replay:goal` 重新构建依赖并回放。
