# 工作树准备过程与侧栏会话分叉

后续设计：[工作树创建、环境准备决策与 AI 修复闭环](worktree-preparation-decisions-and-ai-recovery.md)。该方案拟拆分创建/环境/任务状态并补齐用户决策与修复；尚未实现，本文的现有门禁和历史验证不因新文档发布而失效。

## 产品规则

- 首次提交工作树会话时，显示准备工作空间、检出文件、环境准备和就绪的真实阶段；完成后保留可折叠详情。创建就绪不等于任务测试或合并验证通过。
- 阶段展示为五步（spec: worktree-runtime-environments.md §15.1，P2-07a）：空间 → 检出 → 工具 → 依赖 → 就绪。工具/依赖两个环境子阶段来自托管运行环境投影（environmentRef 存在时）；非托管准备保持原三步，不伪造托管阶段。工具来源标注区分"项目声明/应用默认/用户覆盖/部分资源沿用本机环境"，不复用 environmentSource 三态枚举冒充工具来源。
- 准备进度属于聊天消息区，不放入输入框、项目/分支工具栏或设置弹层。首发请求在途时在聊天区展示冻结请求的用户输入预览及其下方的准备卡，隐藏欢迎页和推荐入口，输入框按正常会话布局停靠底部。未发送的附件不创建工作树，也不展示准备卡。未接受的预览没有 rowId、历史操作或持久化记录，不冒充 CLI 已接受消息。
- 会话创建成功后，页面顶部的工作树区域只展示执行目录和管理入口，不再展示准备卡。准备详情由聊天时间线中的首条真实用户消息承载；打开、关闭管理窗口及首次发送后的会话物化均不得在顶部插入第二张卡。管理和审核组件读取绑定的方式不变，不新增准备记录或创建请求。
- 首次发送冻结正文后立即清空可见编辑器；准备预览继续读取冻结的 command envelope。准备期间允许编辑下一条草稿，发送入口仍受原请求在途及失败门禁限制，不能重复创建会话。失败/取消只在草稿未被继续编辑时恢复原正文；原请求的迟到结果不能清掉新正文。程序化恢复相同文本不推进内容 revision，同 scope 的发送中重渲染不重新恢复旧草稿。
- 准备失败继续在同一聊天区域显示原输入和错误；重试复用原 commandId。取消或改用本地必须等 Host 结算取消，保留输入供用户重新发送。请求成功物化后移除待发送预览，展示 CLI 的真实消息；准备详情只跟随实际绑定，在首次真实用户消息之后保留一张就绪卡。长会话未加载到起点时不将卡插入最近消息，同目录分叉不重复展示父会话的创建过程。
- 本地目录不显示工作树准备卡；已有本地会话也不因项目默认切为工作树而改变模式。新的真实会话经原 sessions-index 和 task-index 通路进入左侧列表，工作树图标来自 executionBindingId；准备阶段不另造 accepted 会话或接纳队列。
- 无需填写准备命令。优先使用已有显式项目配置；无配置时根据受支持的项目清单与锁文件选择依赖准备，无法确定时明确跳过，后续由任务 Agent 按项目规则处理。不得猜测任意脚本、复制整个 node_modules 或忽略目录。
- 准备结果、阶段和有界日志由目标 Host WorktreeService 持久化。桌面、Web、手机使用同一事实；UI 查询快照，不以本地计时器生成成功或百分比。重连读取最新记录；日志保留上限且显示截断。
- 取消请求在 Host 登记，正在执行的步骤收尾后结算为取消，不执行 firstInput。改用本地目录仅在后端确认取消后解除原请求冻结，保留输入，用户再次发送；已就绪/已接受的会话不得改 cwd 或补发输入。
- 已取消准备请求不能因工作树归档后恢复而重新执行；恢复仅用于取回文件，原 commandId 继续保持取消事实。
- 侧栏普通、置顶、时间线与分组会话右键及手机更多菜单提供分叉。工作树会话显示“在同一工作树中创建会话分叉”和“在新工作树中创建会话分叉”；本地会话显示“在同一本地目录中创建会话分叉”和新工作树选项。
- 从托管工作树分叉到新工作树时，CLI 在创建前与目标 Host 协商托管执行能力，沿用托管策略。Host 为子工作树准备独立环境，CLI 验证新环境已就绪且与来源不同，再登记子会话。缺少能力、缺少就绪引用或返回父环境时，分叉报错。显式本机策略随来源绑定传递，旧本机会话保持原兼容路径。
- 同目录分叉复用现有稳定历史复制和真实父绑定引用，共享文件，写入仍受 checkout 许可保护；不把分叉称为文件隔离。
- 新工作树分叉从来源会话实际 checkout 的 HEAD 与非忽略工作文件生成独立快照，保留 staged/unstaged/untracked 区别，不修改来源 index、HEAD 或分支。来源写入中、冲突中、归档/目录缺失时拒绝复制；非 Git 项目禁用新工作树。
- 侧栏分叉以最近一个可用稳定 assistant 边界复制对话；不复制正在运行的工具、队列和后台任务，不停止父会话，也不自动调用模型。历史中的消息分叉维持原行为。
- 分叉采用既有 V4 命令 admission、稳定目标解析、原子 fork bundle 与导航路径；commandId 幂等，冷会话先由 Host 恢复。工作树准备失败不提交 child bundle，post-commit 注册失败遵循已有可恢复收据。
- 所有 scope 使用 workspaceIdentity?.trim() || workspacePath；remoteSessionId、原项目归属与实际执行位置贯穿服务和导航。切换会话或 Host 后旧异步结果不能显示或操作新 scope。

## 所有者与接口

WorktreeService 拥有绑定、准备阶段/日志、取消记录、文件快照和许可；CLI 拥有会话/历史及原子分叉结果；项目设置拥有显式准备配置；UI 只拥有展开状态、未接受草稿和待确认的操作意图。协议 schema 与服务 contract 同步更新，不新增 Renderer 接受队列或另起手机 Agent。

聊天区从 `draftExecutionStore.creationEnvelope` 派生首发预览，沿 `useWorktreePreparation` 读取同一 Host 的准备记录。就绪卡按实际 session/task binding 查询，不另存日志副本。桌面 continuous 与手机 replayable 的消息及侧栏仍由同一 CLI 会话投影驱动；UI 位置调整不改变 ACK、写入许可或恢复语义。

相同 commandId 的重试可能先读到上次失败的 Host 快照；原请求在途期间继续读取，不把旧终态误当作新尝试已结算。ACK 收口后按 Host 最新终态停止读取，仍不重放命令或用计时器推进阶段。

```mermaid
sequenceDiagram
  participant UI as 桌面/Web/手机
  participant CLI as CLI V4 owner
  participant WT as Host WorktreeService
  participant Store as 原子 SessionStore
  UI->>CLI: createSession 或稳定历史 fork（commandId）
  UI->>UI: 聊天区显示冻结输入预览与准备卡
  CLI->>WT: 准备唯一工作树（真实来源与固定起点）
  WT->>WT: 持久阶段/日志；检出；环境准备
  UI->>WT: 读取准备快照 / 请求取消
  WT-->>CLI: ready 或 cancelled/failed
  CLI->>Store: ready 后物化会话 / 原子提交 fork bundle
  CLI-->>UI: 既有 ACK 与会话目录投影
  UI->>UI: 移除预览，显示真实消息及绑定就绪详情
  UI->>UI: 在原项目内导航到子会话；文件操作使用子会话执行绑定
```

## 准备命令失败诊断（2026-10-29）

- `npm ci` 等准备命令失败时，WorktreeService 返回的错误必须包含失败命令、真实退出码和最近最多 4096 字符的命令输出；截断时明确提示。无输出时明确说明没有诊断输出，不能只返回 `Worktree setup failed`。
- 该错误同时写入既有 `binding.error`，沿原 RPC / CLI 错误通路传给桌面 continuous 与手机 replayable；`setup.results` 和 `preparation.log` 仍由 Host 持久化，保持原有日志上限。重启查询与即时错误使用同一事实，不新增 UI 状态或协议字段。
- runner 抛出的执行错误按现有失败结算路径保留其原因。即使 runner 在抛错前已经输出内容，最终异常也必须进入准备日志，不能因为已经流式输出而丢失。
- 失败仍阻止 firstInput。保留原 checkout、已完成步骤与失败步骤的 `nextCommand`；显式重试从失败步骤继续，成功后清除 `binding.error`。不自动改用 `npm install`、关闭锁文件校验或将失败标记为就绪。
- 已持久化的旧失败记录不迁移、不重跑；新尝试生成上述诊断。此修复用于让真实失败原因可见，不根据主日志缺失的输出推断具体项目的依赖故障。

```mermaid
sequenceDiagram
  participant Runner as 准备命令适配器
  participant WT as Host WorktreeService（唯一所有者）
  participant Disk as 绑定与准备日志
  participant Caller as CLI / 桌面 / 手机
  Runner-->>WT: 流式输出，然后非零退出或执行异常
  WT->>Disk: 保存失败步骤、输出、退出码与诊断错误
  WT-->>Caller: 原错误通路返回同一诊断（不执行 firstInput）
  Caller->>WT: 重连读取原绑定 / 显式重试
  WT->>Runner: 仅在显式重试时继续失败步骤
```

验收覆盖真实子进程 stderr 与非零退出、重启后读取、长输出截断、无输出、流式输出后抛错，以及重试不重复已成功步骤且成功后清除当前错误。

本次验证（Node 24.21.0）：新增 4 条诊断回归在修复前均失败；修复后与 `worktreeSetup.integration.test.ts`、`worktreePreparation.integration.test.ts`、`validationAdapter.test.ts` 合计 19/19 通过。根 `pnpm typecheck`、`pnpm architecture:check --changed`（0 violations / 0 baseline / 0 new）及本次 TypeScript 文件的 Lint、格式检查通过。根 `pnpm lint` 执行失败，原因是本次未修改的 `packages/desktop/scripts/macos-cua-helper-app.test.mjs` 超出 400 行限制；未将全仓检查记录为通过。远端基线 fetch 因连接失败未完成，本地 `--no-fetch` 检查通过；未访问报错的 macOS 项目，不能确认其 `npm ci` 失败原因或安装结果。

## 验收场景

1. 真实 Git 创建阶段、日志、重试幂等与重启读取；准备失败不执行输入，取消与就绪竞争不会转为两次执行。
2. 默认环境识别只使用受支持的清单/锁文件；显式配置优先；未知项目明确跳过，准备与验证结果不混同。
3. 新工作树分叉包含修改/删除/新增文件和 index 状态，原 checkout 完全不变；来源 busy/冲突拒绝；绑定恢复与父子归属正确。
4. 稳定历史分叉不复制 active work/queue；相同 commandId 不生成第二个 child，旧消息分叉兼容。
5. 实际右键/更多菜单、两种模式说明、成功导航、错误可见、中英文、桌面/390px、键盘、长路径与日志上限。
6. 桌面 continuous 与手机 replayable 均读取 Host 同一持久准备记录；不同远程 identity 同路径不能串状态。
7. 桌面/390px、中英文：准备卡在聊天消息层、首发预览下方，与输入框工具栏无包含关系；准备时欢迎页与推荐隐藏，输入框停靠底部，长输入/路径/日志不撑宽页面。成功后首条真实用户消息只出现一次，详情在它之后；续发及长历史不重复插卡。本地首发与旧会话无准备卡，真实 sessions-index 在两种模式下均含新会话且身份正确。
8. 同时挂载真实工作树管理组件和聊天时间线，覆盖首次发送后的会话物化：整个页面只有一张就绪卡，位于首条用户消息内；顶部目录与管理入口可用，管理窗口关闭和再次打开不增加卡。同目录分叉及未加载到历史起点时，顶部也不能补出父会话或最近消息的准备卡。
9. 本地/工作树首次发送立即清空编辑器；工作树准备中可以编辑下一条草稿，但不能再次发送。准备成功物化和同 scope 重渲染不会恢复原正文或清除新草稿；失败/取消恢复未继续编辑的原正文。运行及连接仍使用既有权威状态，不新增 timeout 解锁或第二份已接纳输入。

## 验证记录

2026-10-03，在实际检出的 `L-GO` 工作区验证，保留此前的项目管理和终端改动。以下结果属于本次准备过程及侧栏分叉增强；早期方案的验收记录不替代本表。

| 检查                                         | 实际结果                                                                                                                                                                                                            |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node scripts/check-workspace-freshness.mjs` | exit 0；相对 `origin/main` ahead 56 / behind 0；没有上游跟踪分支，未核实实时远端 `L-GO`                                                                                                                             |
| 根 `pnpm typecheck`                          | exit 0；shared/services/UI/Web/Desktop Host 等项目通过                                                                                                                                                              |
| CLI core/bootstrap/adapters `typecheck`      | exit 0；以 `pnpm --dir apps/lcode-cli --filter @lcode/core --filter @lcode/bootstrap --filter @lcode/adapters typecheck` 执行                                                                                       |
| 根 `pnpm lint`                               | exit 0；0 warnings、0 errors；格式化后将浏览器测试文件控制在现有行数边界内                                                                                                                                          |
| `pnpm architecture:check --changed`          | exit 0；0 violations、0 baseline、0 new                                                                                                                                                                             |
| 定向真实 Git、协议、事务与策略测试           | 34/34；准备持久化与取消、取消后归档恢复、锁文件识别、来源 HEAD/index/工作文件、busy 拒绝、失败重试、候选检查、日志上限、稳定历史与原子 fork bundle、旧设置兼容                                                      |
| 工作树服务与 CLI 既有回归                    | 54/54；创建/设置/多根/别名、跨进程许可、冲突隔离、精确候选审核、过期目标、发布响应恢复、归档恢复、执行路径/MCP、原子绑定与冷恢复                                                                                    |
| UI 命令恢复测试                              | 1/1；`pnpm exec tsx --tsconfig packages/ui/tsconfig.json --test packages/ui/src/v4/taskForkRecovery.test.ts`；响应丢失后按原 scope 查询，不重放创建                                                                 |
| 工作树浏览器回归                             | 25/25（含顶级测试）；`pnpm --dir packages/web exec node --test test/worktree-ui.test.mjs`；实际组件和 hook，Host 使用服务桩。覆盖准备/取消/重试、各侧栏菜单、键盘、非 Git、重复点击、切项目迟到结果、中英文和 390px |
| 提交审核浏览器回归                           | 40/40（含顶级测试）；`pnpm --dir packages/web exec node --test test/git-commit-dialog.test.mjs`；首轮有一个导航加载超时，完整重跑后全部通过                                                                         |
| 本次涉及文件定向格式                         | 98 个文件通过只读比较；先按当前 oxfmt 输出安全格式化，再比较文件原文与格式化结果                                                                                                                                    |
| 根 `pnpm fmt:check`                          | exit 1；2616 个文件。抽查未改动的 `DESIGN.md`、provider/rpc 入口，与 HEAD 去除 CRLF 后一致，且仅换行与 oxfmt 不符；未批量改写无关文件                                                                               |
| `git diff --check`                           | exit 0；沿仓库当前换行设置执行，关闭 safecrlf 提示，不更改配置                                                                                                                                                      |

实测为 Windows、Node 24.14.1、pnpm 10.33.2；mise 要求 Node 24.14.0，未切换工具链。浏览器使用本机 Chrome，无模型调用或用户仓库提交。macOS/Linux、真实手机及 SSH/WSL/Docker 连接未作端到端实测；远程身份与重连通过边界测试验证。以上为提交前验证记录，后续提交状态以 Git 历史为准。

## 2026-10-03 聊天区准备与发送回归

- 将准备步骤、日志、取消及重试从输入框工具栏移到共享 ConversationTimeline 的消息层。首次请求在途时按冻结输入展示只读预览并隐藏欢迎页/推荐；ACK 物化后使用真实用户行，在历史起点的首条用户消息下显示同一 Host 的就绪详情。同目录分叉不重复显示父工作树创建过程；未加载到会话起点不向最近续发插卡。
- 相同请求失败重试期间继续读取 Host 阶段，避免第一次读到旧失败快照后停止轮询。请求 ID、首发文本、实际绑定和原项目身份保持原有所有权，没有新增接纳队列。
- 新增真实严格服务/Git/V4/Core 集成中的 sessions-index 验证：发送前桌面 continuous 已订阅的索引会推进，发送后手机 replayable 快照包含原项目的新会话；本地摘要无绑定，工作树摘要携带实际 executionBindingId。发送故障的原因与修复见 [发送与目录写入许可回归](checkout-writer-send-regression.md)。
- 相关 CLI 许可、严格服务桥接、进程清理与真实执行回归 26/26 通过。`pnpm --dir packages/web exec node --test test/conversation-send.test.mjs test/worktree-ui.test.mjs` 在本机 Chrome 下 50/50 通过（两个顶级测试各 25 项）；覆盖实际 Composer/Timeline、回车/按钮、新旧会话、失败保留输入、等待 ACK、聊天区准备、取消及重试、长历史和同目录分叉，以及既有审核/管理/侧栏流程。1280px/390px、中英文均验证，准备截图保存在 desktop 的 `.e2e-artifacts/chat-preparation/`。浏览器的 Host、消息和会话注册由 fixture 驱动，真实后端及索引另由集成测试覆盖；未调用真实模型。
- `pnpm typecheck`、`pnpm lint` 通过；架构检查 0 violations / 0 baseline / 0 new。初次 Lint 发现 fixture 超过 400 行，提取已存在 fixture 模块中的首发构造后通过，没有放宽规则。特性图 YAML、节点唯一性、关系端点和新增导出种子验证通过。
- `pnpm --filter @lcode/desktop build:no-runtime-assets` 成功，沿当前 test/Preview 后端配置生成桌面构建；直接检查新的 Host bundle 确认 acquireCheckout 仅包含服务字段，Renderer 也包含聊天区准备组件。未产出安装包、未替换正在运行的 `D:\LCode`；该安装包中仍是旧的整包传参。未进行完整安装版 UI E2E、实体手机、macOS/Linux 或真实远程连接验证。

## 2026-10-06 准备卡阶段与 Windows E2E 探测修复

- 非托管绑定没有 `runtimeStage` 时，`preparation.activeStep: "environment"` 必须映射到三步卡的 `environment`；只有存在托管运行环境子阶段时，通用 `environment` 才按 `runtimeStage` 映射到 `tools` 或 `dependencies`。UI 不得把已经进入环境准备的事实显示为仍在检出。
- Web 浏览器夹具启动 Vite 后，测试先用 `stripVTControlCharacters` 归一化 stdout/stderr，再查找 `Local:`。该归一化只属于测试启动探测，不改变产品协议、日志或页面事实。
- 验收：非托管准备卡显示 `workspace=done`、`checkout=done`、`environment=running`；Windows Vite ANSI 输出下三个受影响的 E2E 测试能够进入页面；托管五阶段卡、时间线深度测试与根 typecheck/lint/architecture 检查不回归。
- 验证记录（2026-10-06，Windows、Node 24.14.1、pnpm 10.33.2、本机 Chrome，未调用真实模型）：`conversation-send` 36/36、`conversation-queue` 7/7、`session-output-speed` 1/1、`worktree-ui` 36/36、`conversation-timeline-depth` 3/3；全部在默认终端颜色下运行，不再依赖 `NO_COLOR`。根 `pnpm typecheck` 通过、`pnpm lint` 0 warnings/0 errors、`pnpm architecture:check --changed` 0 violations / 0 baseline / 0 new、本次 5 个改动文件 `oxfmt --check` 通过。
- 修复实现：`WorktreePreparationCard` 仅在 `runtimeStage` 存在时才把通用 `environment` 映射到工具/依赖子阶段，非托管三步直接使用 `environment` 索引；`conversation-send` 改为复用既有 `startWorkflowProgressBrowser` 启动辅助（已含 ANSI 归一化与进程清理，避免重复实现并守住 400 行上限），`conversation-queue`/`session-output-speed` 各自在就绪探测前调用 `stripVTControlCharacters`。

## 2026-12-03 工作树就绪横幅样式与单行紧凑排布优化

### 产品规则

- 遵守 `DESIGN.md` 语义 token 与字号层级：`WorktreePreparationCard` 使用柔和表面底色与轻边界（`bg-surface/55 border-border/75`），消除原先无底色框体的生硬感，并兼容深色、浅色及暖纸（`sepia-light`）主题。
- **就绪态（`stage === "ready"`）单行紧凑展示**：
  - 将原先位于标题下方、占用两行的冗长说明（“执行目录已就绪。任务检查与合并前验证分别进行。” + “未识别到依赖准备规则，Agent 将在任务中按需处理。”）精简为短摘要，直接紧跟在「已创建工作树」状态标题之后利用右侧富余横向空间单行呈现：
    - `environmentSource === "none"`：中文「目录已就绪，依赖将按需处理」/ 英文「Directory ready; dependencies handled on demand」；
    - 其余就绪场景：中文「目录已就绪」/ 英文「Directory ready」。
  - 窄屏（390px / 320px 手机 Web）允许头部自然换行且单行省略不撑宽页面；保持「已创建工作树」/「Worktree created」独立文本节点及「更多详情」/「More details」按钮名称不变。
  - 完整说明（`readyDescription`、`noEnvironment`、`toolSource`）与 `checkoutPath`、准备日志统一收纳入点击「更多详情」后的展开区域，信息不丢失；准备中/失败/取消态保持原有步骤与工具来源实时展示。
  - 当底部无可见操作按钮（重试/改用源目录/取消均不展示）时，不渲染多余空白按钮栏容器，减少垂直冗余留白。
- 所有者不变：Host `WorktreeService` 仍为绑定与日志唯一所有者，`WorktreePreparationCard` 仅拥有局部 `expanded` 展开态，桌面与手机 Web 共用实现。

### 验收补充

1. 单元/渲染测试验证就绪态（含 `environmentSource === "none"` 与普通就绪）将精简摘要内联紧跟「已创建工作树」、无空操作栏容器、点击展开后可见完整说明与路径日志；准备中态继续直接展示工具来源标注与五步/三步状态。
2. 既有浏览器 E2E（`conversation-send.test.mjs`、`worktree-ui.test.mjs`）在 1280px 与 390px 及中英文下全部通过，无横向溢出。
