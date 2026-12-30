# 工具调用展示增强

## 产品规则

工具调用的呈现由工具身份语义唯一决定。`packages/shared/src/tool-identity.ts` 维护已知工具名与工具族注册表，`Git` 作为独立工具族（`LCodeToolFamily = "git"`）与 `Bash`/`BashBatch` 的 shell 族并列；这是纯联合类型与映射扩展，不改变任何协议字段或 wire schema。UI 侧 `resolveToolCallIdentity` 消费该映射，使 Git 调用解析为 `family: "git"` 而不是 unknown。消费族分的 switch 必须穷举：渲染分发、展示模型、只读时间线呈现共用同一族分映射，禁止各自内联判断导致行为漂移。

Shell 与 Git 工具族统一使用终端命令卡片呈现：命令头可复制、可切换换行，附带 cwd 元信息（cwd 与当前 workspace 相同时不显示）；输出区支持错误/默认两种色调，失败或非零退出码走错误态，运行态展示耗时与运行中文案。命令摘要从结构化 input 生成（Git 的 action/flags/remote/refs、Shell 的 command），不依赖服务端渲染。

内建工具（Memory、SessionHistory、ToolSearch、VideoInspect、Cron）在通用 MCP 分流之前识别，避免被 MCP presentation 吞掉；它们各有图标与文案 key，失败态显示错误文本，JSON 结果格式化为代码块。只读分享时间线与正常会话时间线使用同一套「身份到图标/类型标签/主文本」映射，保证同一工具调用在两处呈现一致。

长 token 行内代码（如 40/64 位哈希、长路径、长标识符）不再强制启用 `break-all`：统一依赖 `[overflow-wrap:anywhere]` 优先整颗胶囊换到下一行，仅在单个 token 超过整行可用宽度（如 320px/390px 手机端）时才在内部折行并配合 `box-decoration-clone` 保留圆角边框；水平外边距收紧为 `mx-px` 以贴合中文标点节奏。代码块头部按钮的换行/复制状态有可访问反馈。工作流程中的过程旁白使用次级色阶与紧凑间距；已完成轮次末尾的纯思考与收口 TodoWrite 并入最后一个折叠阶段，仍在流式中的思考保持独立段落。

## 状态与接口

- `resolveToolCallIdentity(toolCall)`：唯一身份入口，返回族分；Git 返回 `family: "git"`。
- `buildToolDisplayModel(toolCall, workspacePath)`：无副作用的展示模型构造器，`executeToolStrategy` 覆盖 `shell || git`，不再在底部重复输出 kindLabel（标题栏已唯一呈现）。
- `resolveRenderer`：内建工具优先于 MCP 分流；族分 switch 中 `git → GitToolCallBlock`、`shell → ExecuteToolCallBlock`。
- `parseGitToolPresentation(input)` / `normalizeGitToolOutput(output)`：Git 纯辅助函数，前者生成摘要/命令/cwd，后者提取并收束 `Exit code N` / `Git exit code: N`、去重尾行、格式化单行 JSON。
- `resolveReadonlyToolPresentation({ family, toolName, input, statusLabel, formatMessage })`：只读时间线映射器，按 search/shell/file-read/file-write/git/default 分流，default 回退为通用图标与原始工具名。
- `messageInlineCodeClassName`：统一行内代码胶囊样式（`mx-px`、`box-decoration-clone`、`[overflow-wrap:anywhere]`，不再强制 `break-all`）。
- i18n：`chat.toolCall.kind.memory/cron/videoInspect`、`chat.toolCall.git.running/exitCode` 等 key 在 en-US 与 zh-CN 双语同步。

## 验收场景

1. Git 工具调用（push/fetch/ls-remote/inspect/bind 等 action）解析为 git 族，渲染为终端命令卡片，生成可读摘要与可复制命令；cwd 与 workspace 相同时不显示 cwd；inspect/bind 生成正确摘要。
2. Git 输出含失败退出码（128）时切换错误态并收掉重复的 `Git exit code` 尾行；成功码 0 同样清除尾行；运行态显示耗时与运行中文案。
3. Memory / SessionHistory / ToolSearch / VideoInspect / Cron 调用被识别为内建工具而非 MCP，显示各自图标与文案，失败态显示错误文本。
4. 同一工具调用在只读分享时间线与正常会话时间线得到一致的图标、类型标签与主文本。
5. 长路径与 40/64 位哈希行内代码使用 `[overflow-wrap:anywhere]` 与 `box-decoration-clone`（不携带 `break-all`），宽屏优先整颗换行不劈词，窄屏超整行宽度仍可安全折行不横向溢出。
6. 已完成轮次末尾的纯 reasoning 与收口 TodoWrite 并入最后一个折叠阶段，仍 stream 的 reasoning 保持独立 plain 段；dev/office 标签折叠行为不变。
7. `packages/ui/src/ToolCallBlocks/renderers/git.test.ts` 与 `packages/ui/src/v4/conversationWorkCollapsibleSections.test.ts` 覆盖上述场景并通过。

## AskUserQuestion 回答文本回退解析

- **背景与唯一口径**：CLI 工具执行完成后（`apps/lcode-cli/packages/core/src/tool/handlers/ask-user-question.ts`），会话库与回放载荷中 `state.output` 保存的是 `formatAskUserQuestionModelContent` 生成的固定英文包装文本，而非结构化 `{ answers }` 对象。若 UI 仅解析 JSON，历史与新会话中的已回答卡片都会误显示为「未提供回答」。
- **解析优先级与边界**：`readAskUserQuestionAnswers` 仍优先解析结构化 JSON（`{ answers }`、`{ type: "answered" | "answered_custom" }` 及 `input.answers`）；未命中时，再由纯函数 `parseFormattedAskUserQuestionOutput`（`packages/ui/src/features/conversation/model/askUserQuestionTextParser.ts`）识别以下三种精确包装格式：
  1. 空答复 / 自动继续：`The user did not provide answers to these questions. Continue using your best judgment; do not treat this as a rejection or invent a user preference.` → 返回 `{}`，由 `AskQuestionToolCallBlock` 渲染为「未回答，已自动继续」。
  2. 全部回答：`User has answered your questions: ... . You can now continue with the user's answers in mind.` → 基于 `input.questions` 中的题面作为精确锚点逐项提取 `{ [question]: answer }`，允许题面与答案包含未转义双引号、逗号与换行，并剥离可选的 ` selected preview:\n...` 与 ` user notes: ...` 附加说明。
  3. 部分跳过：`The user answered some questions and skipped N. Provided answers: ... . Continue with the provided answers and use your best judgment for the unanswered questions; do not invent user preferences.` → 仅返回已回答项，未回答项仍显示「未提供回答」。
- **兼容性约束**：不解析无固定包装句的裸键值对文本（如旧版 Claude ACP 的 `"Choose"="One"`），保持 `packages/ui/test/nonCliAcpRetirement.test.ts` 约束；`raw.rawOutput`、`raw.output` 与 `content` 数组中的包装文本沿用同一解析函数，不新增状态或协议字段。
- **验收场景**：`packages/ui/src/features/conversation/model/askUserQuestion.test.ts` 覆盖线上真实输出、题面含未转义引号、多题（含答案内 `, "q2"=` 干扰）、部分跳过、空答复自动继续、`selected preview:` / `user notes:` 附加说明、嵌套 `content` 文本、既有 JSON 格式与裸文本拒收。

## 生成物

`tool-identity.ts` 属于 OAuth Worker 的内嵌输入。新增 Git 族后，按 `node scripts/build-auth-plugin-worker.mjs` 重建 `worker-source.ts`（产物由 3068216 字节增至 3068222 字节）。重生成须确定性：连续两次重建产物一致，且库存中 Worker 条目哈希同步为最终产物。
