## 核心原则

- 新增或修改行为前，先更新对应 spec；目录不存在时按需创建。先明确产品规则、状态所有者、接口和验收场景，再实现代码。
- 以当前检出的源码、`package.json` 和架构策略为准。说明中只保留当前仓库提供的功能、命令和文件；删除功能时同步清理指令和技能中的引用。
- 定位问题时，未明确要求修改代码就先调查原因。结合源码、日志和运行时证据，区分已确认原因与待验证假设。
- 保留与任务无关的本地改动，不自行恢复已移除的模块或内部依赖。
- 已授权的修改完成并通过适用验证后，自动创建功能级 commit；只提交本任务的文件和必要生成物，保留其他改动。推送、合并和发布按用户明确指令执行。
- 用户更正当前推送目标时，按最新指令更新对应计划，沿用原定标签或分支，并核对实际 push URL。只有用户明确要求多目标推送时才保留旧目标。目标连接失败时报告结果。
- 用户明确要求完整三路发布时，依次将主仓库分支推送到 `origin` 的 `main`，创建并将附注发行标签推送到 `code`，再同步 `cfworker-remote` 的 `main`。推送后逐项回查远端实际引用，核对主仓库分支提交、附注标签对象及其解引用提交、产物分支提交是否分别与对应的本地对象一致。用户只授权部分目标时，按当轮授权范围执行和核对，并逐项报告结果。

## 上游项目更新与吸收

- 涉及任何上游项目的拉取、审阅、升级或功能吸收时，使用[上游吸收技能](.agents/skills/upstream-absorption/SKILL.md)，按[执行标准](.agents/skills/upstream-absorption/references/standard.md)执行，并使用其中的轮次记录模板。
- 目标是完整审阅增量、尽可能吸收可证明有价值且符合本仓库边界的能力；不能仅更新版本，也不能直接复制上游架构。每项候选都要有落点、验收和处置结果，暂缓项延续到下一轮。
- 用户只要求拉取或分析时，完成对应阶段；明确要求实施时，再推进代码与交付。普通无关修复不要求额外拉取上游。

## 命令与仓库结构

Node 版本以 `mise.toml` 为准。

- 新开发任务首次修改代码前运行一次 `node scripts/check-workspace-freshness.mjs`。检查正常时不预告、不播报；有警告或失败时说明影响。
- 普通问答、只读分析和讨论不例行检查 Git 基线。仅在任务需要时核对相关源码、分支、HEAD 或工作树。
- 同一任务续接或上下文恢复时复用已有检查结果。仅在切换分支或工作树、发现可能影响基线的外部改动时按需复查，不为确认“是否变化”而例行查询。
- 提交、推送和发行仍按各自流程执行必要检查。

以下命令从仓库根目录执行：

| 用途             | 命令                                      |
| ---------------- | ----------------------------------------- |
| 类型检查         | `pnpm typecheck`                          |
| Lint             | `pnpm lint` / `pnpm lint:fix`             |
| 格式检查         | `pnpm fmt:check`                          |
| 桌面开发         | `pnpm dev:desktop`                        |
| Web 开发         | `pnpm dev:web`                            |
| 提交前检查       | `pnpm verify:pre-push`（Lint 与架构检查） |
| 架构检查         | `pnpm architecture:check --changed`       |
| 模块阅读包       | `pnpm architecture:context <module-id>`   |
| 未使用依赖与导出 | `pnpm knip`                               |
| 导出引用查询     | `pnpm dep:refs --list-exports <file>`     |

根 `pnpm lint` 与 `pnpm typecheck` 包含嵌套 CLI 工作区。类型检查包含 Computer Use 的公开类型声明，其 JavaScript 实现另有包内 lint 和行为测试。测试入口以目标包当前的 `package.json` 和实际测试文件为准。

- `packages/desktop`：Electron main、host、renderer。
- `packages/web`、`packages/server`：Web 客户端与服务端。
- `packages/ui`：共享 React 组件、hooks 与 Zustand store。
- `packages/services`：业务服务；`packages/rpc`：RPC 框架。
- `packages/shared`：共享协议与类型；`packages/client`：Agent 客户端 SDK。
- `apps/lcode-cli`：Agent CLI 与运行时。
- `CONTEXT.md`：插件商店领域词汇；修改相关 UI 前阅读。
- `DESIGN.md`：UI 设计规范；修改 UI 前阅读。

## 实现与验证

- 代码改动使用 `.agents/skills/architecture-governance/SKILL.md`，先运行架构检查，再读取目标模块的受控上下文。
- 避免重复状态和多条写入路径。明确唯一所有者、接口、依赖方向、事件顺序与幂等边界，不能用超时掩盖同步问题。
- 有行为改动时先补充对应测试；交互改动需要 E2E 场景。检查测试与实现是否一致，并实际执行可用的验证。未执行或环境受限时如实说明。
- 验证本仓库 Web 交互优先复用独立 Chromium 测试。验证 Electron 和内置浏览器使用独立进程与临时用户数据目录，只清理测试自己创建的资源。仅在用户明确要求时使用其日常运行的正式版进行验证。
- 修复 bug 时用中文注释说明原因和修复依据。发现设计缺陷时先与用户对齐，不不断增加兜底分支。
- 涉及状态、时序、远端或异步同步的方案，用图展示所有者及事件顺序。
- 必须执行 `pnpm typecheck` 和 `pnpm lint`，报告真实结果，不将已有失败写成通过。
- 使用异步文件和网络 IO；跨包导入使用公开入口，遵守现有路径别名。
- 禁止 UI 直接调用 Repo、Service 引用 Runtime 具体实现、跨域导入实现细节及循环依赖。

## UI 与平台边界

- 遵守 `DESIGN.md`，复用已有组件，兼顾桌面与手机 Web 的布局、交互、主题和国际化。
- 组件通过 `packages/ui/src/hooks/` 访问服务；平台操作通过 `IPlatformService`（`packages/shared/src/domains/ui-platform/platform.ts`），不直接调用 `window.lcode`。
- 通过依赖注入处理 Desktop、Web、本地和远程环境的差异，并兼顾 Windows、macOS 和 Linux。
- Zustand 状态位于 `packages/ui/src/store/`。广播同步的主题、语言等字段需要防止回环；UI 局部状态不应被误当作服务端事实。
- hooks 中含 JSX 的文件使用 `.tsx`。

## 进程、协议与远程控制

- Desktop app 通过 stdio 与 Agent 通信。协议改动同步更新 `packages/shared/src/lcode-protocol/index.ts`，提供严格类型与运行时校验。
- Main 负责窗口、原生操作、进程调度和消息转发，不承载 task/session 业务状态。
- 每个窗口使用一个 window-scoped Local Host；本地 workspace 共享该 Host。远程 workspace 由窗口内的连接注册表管理，不另建 Desktop Remote Host。
- 手机远控连接桌面已有 Host attachment，复用会话运行时；不为手机另起 Agent、Local Host 或远程会话。
- Desktop 的 `desktop-continuous` 实时链路与手机的 `web-remote-replayable` 恢复链路必须明确区分。修改 stream、snapshot、queue 或重连时，同时验证两种语义。
- 外部 relay 与 Main 只做鉴权、配对、心跳、转发及 attachment 调度，不保存任务队列、快照等业务状态。
- 已接受的 busy/running 输入由 CLI/runtime `CommandInbox` 串行 admission；Renderer 只保留未提交草稿与 pending optimistic overlay，Host owner/lease 负责路由。
- 保留 owner/lease、跨 Host 路由和 stale run 防护，不能仅根据单一路径删除边界判断。

## Workspace Identity

- `workspaceIdentity` 用于身份隔离，`workspacePath` 用于文件操作、命令 cwd、Git 和路径展示。
- 身份 key 统一为 `workspaceIdentity?.trim() || workspacePath`，适用于去重、绑定、缓存、队列、持久化和请求关联。
- 远程链路贯穿传递 `workspaceIdentity` 与 `remoteSessionId`，不得仅按路径匹配。
- 新接口保留本地路径 fallback；远程 identity 复用现有构造和解析工具，不在业务代码中手写格式。

## 日志

- UI 使用 `packages/ui/src/logger.ts`，不直接使用 `console.log` 或 `window.lcode?.log`。
- Agent/session/runtime 相关服务日志使用 `createServiceLogger(scope)`（`packages/services/src/foundation/logger/serviceLogger.ts`）。
- `debug` 用于协议原始数据、流式 chunk 和逐条工具更新等高频诊断，生产环境不落盘。
- `info` 用于进程和会话生命周期、权限结果、一次性初始化等生产可用事件。
- `warn` 用于可恢复异常；`error` 用于崩溃、握手失败、鉴权丢失等不可恢复错误。
- 不在日志、示例或提交中写入凭据、真实用户数据和内部服务地址。
