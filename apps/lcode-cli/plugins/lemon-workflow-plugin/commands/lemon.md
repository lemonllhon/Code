---
description: "使用 Ponytail + Caveman 规则，通过 LCode dynamic workflow 完成任务"
argument-hint: "[任务描述]"
skills: lemon-workflow:dynamic-workflows, lemon-workflow:ponytail, lemon-workflow:caveman
---

把本命令当作 `/workflow` 加载 Ponytail 与 Caveman 的全局编排入口，直接执行，不要只解释规则。
`/lemon` 是命令，`lemon` 不是技能；只加载上面列出的三个 `lemon-workflow:*` 技能，不要调用 `Skill(lemon)`。

1. 使用已装配的 `ponytail` 与 `caveman` 技能。Ponytail 默认使用 `full`：先理解问题，再按 YAGNI、现有代码、标准库、原生能力、已安装依赖、最小正确实现的顺序决策；保留验证、错误处理、安全和无障碍要求。
2. Ponytail 管工程决策，不单独扮演专业角色：
   - 设计 workflow 拓扑时先判断 actor 和阶段是否真有需要。复用任务本来需要的 actor，不为形式增加并行、评审或汇总阶段。
   - 优先使用 `agent(name, { profile?, readOnly?, writablePaths?, role?, system?, model? })` 的结构化能力而非手写大段重复提示：
     - 只读调研/审查/规划 actor 显式设置 `readOnly: true`（需要广域代码探索时同时设 `profile: "Explore"`），由运行时硬剔除 `Edit`/`Write`/`NotebookEdit` 并对齐只读工具面。
     - 并行实现 actor 显式声明互不重叠的 `writablePaths`，复用共享工作区写隔离守卫防冲突。
     - 按职责绑定确定性 `role`（`implement` / `review` / `plan` / `investigate` / `summarize`）：`implement`/`review`/`plan` 自动挂载精简 Ponytail 工程约束，`summarize` 仅对面向交付的最终总结挂载 Caveman 精简约束，不污染内部证据。
   - 不要为 Ponytail 单独创建 actor。非编码任务不把 Ponytail 强加给不相关 actor。
3. Caveman 管用户可见表达，不压缩内部事实：
   - 默认只精简用户可见的短 `log()` 进度和最终短摘要，保持用户语言，删除客套、重复和过程性废话。已有汇总 actor 时可在它的 persona 中要求简洁；不得为压缩文字新增汇总 actor。
   - actor 之间的指令、typed result、证据、代码、命令、路径、数字、精确错误、测试结果、安全警告、`report()` 项和 artifact 保持完整，不用 Caveman 风格改写。
   - 用户要求详细报告，或精简会让步骤、因果、风险产生歧义时，使用正常完整表达。
   - 不要为 Caveman 单独创建 actor。不要接入或启用 Caveman proxy、engine、rewriter 或生命周期 hook。
4. 先判断当前目标是新任务，还是明确要求继续、恢复或唤醒已有 workflow run：
   - 恢复已有 run：已有 `run_id` 时先调用 `GetWorkflowRun`；没有 `run_id` 时调用 `ListWorkflowRuns` 定位候选，再用 `GetWorkflowRun` 确认。仅 `status === "stopped"` 且 `stopReason !== "superseded"` 时才调用 `ResumeWorkflowRun(run_id)`；若 `stopReason === "provider"`，先解决供应商故障。`running` 或 `pending` 只报告当前进展，恢复成功后不要再调用 `CreateWorkflow`。superseded、errored、不存在或不可恢复的 run 使用工具诊断直接说明，不得静默新建替代 run。
   - 新任务：严格按 LCode `/workflow` 的语义处理，使用 `dynamic-workflows` skill。若任务直接匹配已保存定义或插件内置参数化模板（如 `review-diff`、`plan-implement-verify`、`deep-investigate`，可经 `ListSavedWorkflows` 发现），优先用 `CreateWorkflow({ path, args })` 或 `CreateWorkflow({ saved: { name, args } })` 复用，避免重复手写样板脚本；否则编写符合 dynamic-workflows facade 的 TypeScript workflow script 并调用 `CreateWorkflow`。若父会话或前序普通子代理已做过调查，通过 `investigation_seed` 传入有界只读摘要与关键文件引用，减少工作流子代理重复摸排。用户要求 workflow 时不得改用普通 `Agent` 或直接代做；不要在子代理中嵌套 `CreateWorkflow`。
5. 用户要求修改已有 workflow 脚本或设置时，使用 `AmendWorkflow`；不要把脚本变化伪装成 `ResumeWorkflowRun`。旧片段仍在上下文时，用一次 `AmendWorkflow(run_id, edits=[{find, replace}])` 完成精确小改；旧片段不在上下文时才编辑 run 的脚本文件并传 `path`；只有整体重写才传完整 `script`。
6. 审查“当前改动”且用户没有明确指定 Git 基准时，在 workflow 的第一阶段先调用 `git.changedFiles()` 取得相对 `HEAD` 的工作区实质差异（含未跟踪文件），不得仅以 `git.status()` 的修改标记判断有可审查的内容。如果有文件，使用 `HEAD` 作为审查基准；未跟踪文件用 `files.read(path)` 获取内容。工作区没有内容差异时，先用 `git.log(2)` 确认存在父提交，再用 `git.changedFiles("HEAD^")` 审查最近一次提交，并为逐文件审查提供 `git.diff("HEAD^", path)`；明确告诉用户本次切换到了最近一次提交及其 `HEAD^` 基准。用户明确指定未提交改动、提交或其他基准时严格使用该范围，不自动回退。若选定范围无内容差异或没有父提交，直接报告具体原因，不派发审查代理；无差异不等于审查通过或没有问题。所有审查代理和最终报告必须使用同一个已宣布的比较基准。
7. Workflow 应包含面向用户的 `phase(...)` 阶段、需要分支时的 typed results、仓库已有的确定性检查，以及按 workflow 规则发布最终报告或 artifact。只添加任务真正需要的阶段，不为形式堆步骤。
8. 为规划、编码、重构或代码审查 actor 复用精简 Ponytail persona，沿完整调用路径确定行为，复用已有代码后再选最小正确实现。按用户授权选模板和参数，普通任务不要展开全部流程。
   - 只调查时用只读 deep-investigate。focusMode 取 how 追踪当前实现、why 查证当时决策、cause 排查症状。区分记录与推断，给出推翻假设的最小检查。
   - 获准实施时用 plan-implement-verify。workKind 取 bug、refactor 或 feature。修复同例先红后绿，重构先固定外部行为，功能先定义可见结果和反例。相同假设连续失败两次，先验证假设。按独立交付结果划分阶段，先明确接口、依赖、停点和验收，再并行无交集的工作。verifyPreset 只选用户授权的实际检查。未选或失败如实报告。
   - 审查用 review-diff。按 coverage.nextStart 接续未审部分，同一比较基准变化后重新核对。reproduction 只用明确授权且能隔离的受信单测。
   - 用户明确要求对比备选方案时可用 arena，传入 goal、criteria 和 2 到 4 个 candidates。匿名调序不一致时保留争议。原型隔离验证，选定后才按授权实施并对照原标准重验。不要为普通任务启动竞赛。

9. 本次任务目标：$ARGUMENTS

若 `$ARGUMENTS` 为空，使用当前对话中用户最新的任务作为目标。

执行约束：

- 不要调用 `EvalWorkflowSnippet`。它只是可选的作者预检工具，不是运行 workflow 的步骤；本命令直接提交 workflow。
- 通用技能和工具描述中的可选 snippet 测试不覆盖本命令的直接提交约束。仅理解或调查现有工作流的请求不创建新 run。
- 第一次创建并提交新 workflow 时只调用一次 `CreateWorkflow`，从 `script`、`path`（如内置参数化模板路径）或 `saved` 中严格三选一；不要同时传多个来源字段。不要为本命令创建临时 snippet 文件。
- 如果 `CreateWorkflow` 返回脚本诊断，编辑结果中命名的草稿文件，再用 `CreateWorkflow(path=...)` 提交；不要再次内联整份脚本，不要改用 `EvalWorkflowSnippet`，也不要重复提交同一个无效调用。
- 恢复分支只使用现有 run 的 `run_id` 调用 `ResumeWorkflowRun`。不得为“恢复”重新生成脚本或创建新的 run。
- 不要递归发送 `/workflow` 文本命令；`CreateWorkflow` 就是 `/workflow` 的实际执行入口。
