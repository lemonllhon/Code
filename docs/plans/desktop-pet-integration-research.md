> 2026-10-24 来源选择已按用户要求变更：当前接入 codeg 使用的 codex-pets.net，产品合同见 [Codex Pets 市场](../../specs/pet-market-codex-source.md)。下文 Petdex 调研保留为早期候选依据。

# 桌面宠物接入前调研

调研日期：2026-10-24（Asia/Shanghai）。源码基线：`db39e344`。模式：`impact-only`。

本文记录现状、外部证据和建议顺序；建议尚未成为实现契约。本轮只新增此文档，不修改产品行为、协议、spec 或功能图，也不安装外部宠物、执行市场安装脚本。

## 1. 结论与范围

建议先把「快捷对话、文件投递、任务状态」做成不依赖宠物形象的能力，再接悬浮窗口和动画，最后接宠物市场。这样可以先用 Mini 入口验证完整任务闭环，后续换宠物只改变呈现。

这里的「把文件给宠物」按拖放或选择文件形成附件草稿理解：先展示目标会话和附件，用户发送后才提交任务。宠物外观、模型配置、工作区权限分别管理，换皮不更换模型、不扩大文件访问范围。

本轮不包含代码实现、宠物素材生成、外部市场写入、发布、购买、账户绑定或实际桌面交互验证。

## 2. OpenAI 公开功能核实

以下为官方文档中的功能摘要，不能据此推断存在可供 zcode-full 调用的宠物业务 SDK。

| 能力        | 公开证据与对本项目的启发                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------ |
| 悬浮与 Mini | 桌面宠物可提供文字/语音入口、活动列表、快捷唤起；Mini 可以只保留控制入口。适合先验证无素材版本。                   |
| 状态提示    | Running、Needs input、Ready、Blocked；多会话提示按待输入、失败、未读完成、运行排序。适合映射既有任务事实。         |
| 对话目标    | 官方快捷入口新建的是项目外会话。zcode-full 有工作区隔离，需要单独定义目标选择规则。                                |
| 自定义外观  | 支持自定义宠物、位置保存、缩放与减少动画。                                                                         |
| 跨平台差异  | Appshot 投递宠物、Computer Use 预览附着的文档说明针对 macOS；Windows 的 Appshot 去主窗口。不能据此承诺三平台一致。 |

来源：[OpenAI Pets 文档](https://learn.chatgpt.com/docs/pets)。

官方还公开了宠物安装深链 `codex://pets/install`，接受名称、HTTPS 图片 URL、描述与 `spriteVersionNumber=1|2`。它打开 OpenAI 应用的安装流程，不能承担 zcode-full 内部安装或对话路由。来源：[OpenAI Commands 文档](https://learn.chatgpt.com/docs/app/commands)。

**证据缺口：**已查阅的官方说明没有建立「任意文件直接拖到宠物后如何选会话、是否立即发送」的完整行为，也未建立第三方应用可调用的宠物聊天 API。这部分需要本项目自己制定 spec，不能标成已兼容的 Codex 行为。

## 3. 当前仓库可以复用什么

对 `packages/desktop/src`、`packages/ui/src`、`packages/services/src`、`packages/shared/src`、`specs`、`docs` 搜索宠物相关术语，未找到现有产品宠物模块。以下是经当前源码核实的接入点；文件存在不代表宠物链路已经可用。

| 范围           | 当前源码 / 符号                                                                                                                                                                                  | 已有能力与接入缺口                                                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 输入与发送     | `packages/ui/src/v4/ConversationComposer.tsx`；`packages/ui/src/v4/SessionPane.tsx` 的 `dispatchCommand`、发送处理                                                                               | 文本、附件、模型和权限配置、busy 输入、停止、accepted ACK 已有。发送编排仍与完整 pane 绑定，需要提取共同入口；不能复制精简发送逻辑。                      |
| 工作区服务     | `packages/ui/src/hooks/useLCodeSessionService.ts`；`packages/ui/src/hooks/useWorkspaceServices.tsx`                                                                                              | 按 workspace 与 remoteSessionId 解析服务。宠物必须沿这条依赖注入路径访问服务。                                                                            |
| 命令接纳       | `apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/command-inbox.ts` 的 `CommandInbox`；`commands/handlers/session-flow.ts`                                                                | 会话命令接纳、幂等、busy 输入路由属于原链路。宠物不新增 accepted queue。                                                                                  |
| 会话投影       | `packages/ui/src/v4/conversationProjectionStore.ts`；`sessionDataLayer.ts`                                                                                                                       | snapshot / delta 和订阅已有。宠物只消费派生状态。                                                                                                         |
| 文件拖放       | `packages/ui/src/v4/composer/useComposerAttachments.ts` 的 `handleDropComposer`、`addAttachmentFiles`；`packages/shared/src/platform.ts` 的 `getPathForFile`                                     | 原生文件经平台接口解析路径，不在 UI 使用非标准 File.path。当前处理依赖 composer 上下文。                                                                  |
| 草稿附件       | `packages/ui/src/store/composerAttachmentUploadStore.ts`；`packages/ui/src/v4/composer/attachmentUpload.ts`                                                                                      | Store 是附件草稿唯一 owner；File/object URL 不持久化。独立 Renderer 不会自动共享这个内存 Store。                                                          |
| 跨机附件       | `packages/services/src/prompt-attachment-transfer/promptAttachmentTransfer.ts` 的 `IPromptAttachmentTransferService`；`packages/desktop/src/host/promptAttachmentTransferService.ts`             | stage / progress / adopt / cancel / cleanup 已有，远程物化支持文件和目录。上传完成与会话接纳是不同边界。                                                  |
| 任务列表与状态 | `packages/services/src/window-controller/windowController.ts` 的 `IWindowControllerService`；`packages/desktop/src/host/windowHostControllerProjection.ts`；`windowHostSessionsIndexObserver.ts` | window-scoped Host 已有跨 source 列表投影、在线事实、pending interaction、activity 与 read mutation。适合作为宠物活动列表来源；它不提供新的会话发送通道。 |
| 通知           | `packages/ui/src/hooks/useTaskNotifications.ts`；`packages/ui/src/lib/taskNotificationOrchestrator.ts`；`packages/desktop/src/main/desktopNotifications.ts`                                      | 已有完成、失败及阻塞交互提示。首次 snapshot 作为基线，防止恢复时重放通知；宠物列表展示当前待处理事项，弹出提示继续遵守边沿去重。                          |
| 独立工具窗口   | `packages/desktop/src/main/desktopToolWindows.ts`；`packages/desktop/src/renderer/src/desktopToolWindow.ts`；`packages/ui/src/hooks/useSidePaneToolWindows.ts`                                   | 既有 about:blank 子窗口由原 Renderer 的 React portal 呈现，可保留服务与 Store；当前是带框、最小 360×240 的工具窗口，不能直接充当透明宠物。                |
| 透明悬浮技术   | `packages/desktop/src/main/windowsCuaOperationIndicator.ts`                                                                                                                                      | 已有透明、置顶、不抢焦点、鼠标穿透的 Windows 指示器参考；它不可交互且仅针对 Windows，不能直接作为宠物实现。                                               |
| 生命周期与托盘 | `packages/desktop/src/main/desktopWindowLifecycle.ts`；`desktopTray.ts`                                                                                                                          | 普通应用窗口会建立自己的 Host 链路；Windows 托盘已有。宠物应附着既有 owner，不调用普通窗口创建流程另建 Host。                                             |
| 设置与设计     | `packages/services/src/setting/settingService.ts`；`packages/shared/src/protocol.ts` 的 `AppSettings`；`DESIGN.md`                                                                               | 外观/显示偏好应经既有设置 owner；UI 复用主题、字号、国际化，不能把系统窗口位置或原生 handle 当作会话事实。                                                |

相关现行契约：`specs/worktree-draft-attachments.md`、`specs/remote-directory-attachments.md`、`specs/side-pane-tool-windows.md`。

## 4. 建议先定义的产品规则

| 场景            | 建议交互                                                                                                    | 事实 owner / 提交点                                                                  | 模式边界                                                               |
| --------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| 新建快捷对话    | 展示明确的项目/工作区；允许显式新建会话。已有草稿时不随主窗口焦点自动换目标。                               | 原 Renderer 草稿；首次发送走现有 createSession / firstInput 或已有 provenance 路径。 | Desktop 提供悬浮入口；Web 可复用页内 Mini。                            |
| 继续已有对话    | 选择会话后显示来源，发送时冻结完整目标。                                                                    | 原 workspace-scoped 服务和 CommandInbox。                                            | 保留 remoteSessionId、workspaceIdentity、sessionId；禁止只按路径匹配。 |
| 拖放文件/文件夹 | 形成可删除的附件列表，显示目标、进度及错误；仅 ready 附件可发送。无目标时先保留待分配输入，不开始远端暂存。 | 同一个 composer 附件 owner；跨机使用既有 stage / adopt。                             | 本机路径只对本机有效；远端先物化，发送携带远端 ref。                   |
| 运行中追问      | 复用既有 guide / queue / held disposition 行为和文案。                                                      | Runtime 接受输入；入口只保留 pending overlay。                                       | 不在宠物窗口建立第二个执行队列。                                       |
| 状态与待办      | 展示所属 owner Host 的任务；建议优先提示待输入、错误、未读完成、运行。点击跳回完整会话。                    | Controller / sessions-index / conversation 投影；已读修改走既有命令。                | 离线与 stale running 单独标识，不能用历史 running 推导仍在执行。       |
| 审批与复杂交互  | 首版点击定位完整会话处理，宠物展示等待原因。                                                                | 原 pending interaction 及原响应接口。                                                | 后续如支持浮层审批，需要处理 interactionId 失效与重复响应。            |
| 隐藏和关闭      | 隐藏入口不停止任务；退出应用仍走现有退出策略。owner 真正关闭时解除附着并回收宠物窗口。                      | Main 管原生生命周期；运行状态仍在原 Host / Runtime。                                 | 首版只承诺 owner 窗口存续期间可用；跨 owner 自动迁移另定规则。         |
| 切换宠物        | 替换外观，不清空草稿、不切目标、不修改模型或权限。                                                          | 设置 owner + 已安装素材目录。                                                        | 素材市场不接收任务、提示词或工作区信息。                               |

建议首版采用「一个宠物入口绑定一个明确的 owner 窗口，观察该 Host 已附着的工作区」。多窗口全局汇总可后续扩展；不能在 Main 累积全量 task/session 业务缓存来实现。

### 所有者与事件顺序

```mermaid
sequenceDiagram
    actor U as 用户
    participant P as Mini / 宠物呈现
    participant R as 原 Renderer 草稿与共享发送入口
    participant H as 既有 window-scoped Host
    participant A as CLI / Runtime
    U->>P: 输入文字或拖入文件
    P->>R: 交付输入意图与冻结目标
    R->>R: 校验 owner / workspace / 附件状态
    opt 本机文件发送到远端
        R->>H: stage(operationId, identity, remoteSessionId)
        H-->>R: 进度 / ready(远端 ref)
    end
    U->>P: 发送
    P->>R: 提交当前草稿
    R->>H: 既有类型化会话命令
    H->>A: 按 owner / lease 路由到 CommandInbox
    A-->>R: accepted ACK / rejected / 待对账
    opt 已接受
        R->>H: adopt 已暂存附件
        R->>R: 清空已接受草稿；overlay 沿既有对账规则收口
    end
    A-->>H: 原会话事件与列表投影
    H-->>P: 派生任务状态
```

图中的「共享发送入口」是待提取的能力，当前不是可直接调用的新服务。其职责应包含模型配置冻结、held queue 确认、commandId 幂等、未知 ACK 对账、附件所有权移交；不能把这些步骤留给每种 UI 自行实现。网络和文件 I/O 继续由现有 Host/服务负责。

Desktop 继续使用 `desktop-continuous`，手机仍通过原 attachment 使用 `web-remote-replayable`。新增呈现不能引入新的 Agent、Local Host 或手机会话。

## 5. 窗口实现路线比较

| 路线                                | 适用阶段                             | 代价与限制                                                                                                                                         |
| ----------------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 主窗口内 Mini                       | 第一阶段，验证对话、目标、文件和状态 | 可直接复用服务、Store、主题和交互；没有桌面悬浮。                                                                                                  |
| 原 Renderer portal → 专用轻量子窗口 | 建议优先做桌面技术验证               | 复用现有独立工具窗口思路，草稿和服务无需复制；仍需新增受控宠物窗口策略、全局唤起、焦点、位置与跨 document 处理。普通工具窗口参数不满足宠物。       |
| 独立宠物 Renderer + 最小平台桥      | portal 方案受平台限制时再选择        | 有更独立的呈现生命周期，但必须明确输入交付 ACK、File/路径转换、草稿唯一 owner、主题同步和重载恢复；导入同一个 Zustand 文件不能获得跨进程共享状态。 |

透明与鼠标穿透需要单独验证。Electron 的拖动区域会忽略指针事件，整窗穿透也收不到正常鼠标交互；拖动、点击、文件 drop 不能在同一区域全部假定可用。应验证明确的可交互区域及输入浮层，隐藏时停止不必要动画，并支持减少动画。依据：[Electron Custom Window Interactions](https://www.electronjs.org/docs/latest/tutorial/custom-window-interactions)。当前仓库 Electron 版本为 `41.10.7`，三平台行为需在该版本实测。

## 6. 宠物市场放在最后如何接

### 候选与实测

| 候选                | 本轮证据                                                                                                                                                 | 建议                                                                  |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Petdex              | 官方项目 README 公布目录 API 和素材包；本轮只读请求 `/api/manifest` 与 `/api/manifest/v2` 均返回 200，最终重定向到素材 CDN 的 JSON；目录快照含 5089 项。 | 首个外部 catalog adapter 候选；先做浏览、预览、安装，再考虑作者上传。 |
| AgentBro Pet Market | 站点公开提供 Codex 兼容宠物市场入口；本轮抓取未取得可读正文，未核实稳定 API、分发许可和安装包格式。                                                      | 保留为后续来源；当前不据搜索摘要承诺 API 接入。                       |
| 本地素材包导入      | CodexPetDesk 项目 README 明确描述 `pet.json` + PNG/WebP 结构及渲染方式。                                                                                 | 先验证少量明确授权素材的本地导入；市场故障不影响已安装宠物。          |

来源：[Petdex README](https://github.com/crafter-station/petdex/blob/main/README.md)、[Petdex API](https://petdex.dev/api/manifest)、[Petdex compact API](https://petdex.dev/api/manifest/v2)、[AgentBro](https://www.agentbro.net/pets)、[CodexPetDesk README](https://github.com/fangbm/CodexPetDesk/blob/main/README.md)。目录数量只是 2026-10-24 的快照，不代表可再分发或已经验证兼容的数量。

### 已确认的兼容细节

- Petdex compact 目录的字段为 `slug / displayName / kind / submittedBy / spritesheet / petJson / zip / spriteVersionNumber`，素材路径相对 `assetBase`；legacy 目录返回完整 URL。目录版本 `v=2` 与素材 `spriteVersionNumber=2` 是两个维度。
- 本轮目录同时含素材版本 1 和 2；读取一个版本 2 的 `pet.json`，确认包含 `id / displayName / description / spriteVersionNumber / spritesheetPath`。只读取了 JSON，未安装或验证该素材动画。
- Petdex README 将素材网格描述为 8×9 和 v2 8×11；CodexPetDesk README 描述 1536×1872、8×9；OpenAI 的 Web 上传入口也有固定尺寸要求。它们不构成同一套完整桌面 v2 契约。需要按版本、实际图片尺寸、动画行定义分别验证，不能看到「Codex 兼容」就直接接受。
- Petdex 文档仍有安装到 `~/.codex/pets` 的说明，当前 README 则写 `~/.petdex/pets`；本项目应维护自己的已安装目录与迁移规则，不依赖外部 CLI 的默认写入位置。
- Petdex CLI 源码已做 HTTPS 素材域校验；其源代码 MIT 许可与每个用户上传素材的许可分开。目录字段未提供完整许可信息，不宜直接把整个目录变成本项目内置素材。

依据：[Petdex manifest parser](https://github.com/crafter-station/petdex/blob/main/packages/petdex-cli/src/manifest.ts)、[素材域校验](https://github.com/crafter-station/petdex/blob/main/packages/petdex-cli/src/asset-hosts.ts)、[目录重定向实现](https://github.com/crafter-station/petdex/blob/main/src/app/api/manifest/route.ts)、[Petdex Docs](https://petdex.dev/docs)。

### 建议的安装边界

市场只供给元数据和图片，不供给可执行宠物逻辑。对话、Agent、工具和权限沿 zcode-full 原体系运行。复用现有下载、设置和 RPC 基础设施；`CONTEXT.md` 中插件目录与已安装插件的区分可借鉴，但宠物素材不应伪装成插件执行包。

安装流程建议为：选中条目 → 获取并校验元数据 → 下载到隔离临时目录 → 校验图片/尺寸/版本/文件路径与字节上限 → 原子安装 → 更新已安装索引 → 用户选择激活。下载失败不替换当前宠物，卸载当前宠物回到内置外观或 Mini。

第三方素材包应拒绝路径穿越、符号链接与可执行内容；下载目标及重定向需做来源约束。按来源记录外部 id、作者、许可来源和版本；外部 slug 不直接充当磁盘路径或覆盖其他来源的 id。上架、支付、评价和跨端同步后置，本轮不假定已有相应接口。

## 7. 分阶段交付与退出条件

| 阶段              | 交付                                                                                       | 完成条件                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| P0：产品契约      | 先写对应 spec：目标选择、草稿/发送唯一 owner、附件交付、活动状态、窗口生命周期与失败语义。 | 产品规则和验收案例明确；提取边界经当前架构检查与模块上下文确认。                 |
| P1：Mini 能力入口 | 共享发送编排、快捷对话、选择会话、文件投递、进度、任务活动与跳回完整会话。                 | 主会话与 Mini 走同一命令链路；busy、unknown ACK、附件重试和远端隔离场景通过。    |
| P2：悬浮壳        | 专用轻量窗口、置顶、拖动、交互区域、唤起/隐藏、缩放、位置恢复和 owner 生命周期。           | 不新建 Host / Agent；不抢焦点或遮挡工作；owner reload/关闭行为明确，三平台验证。 |
| P3：宠物呈现      | 一个明确授权的内置宠物、状态到动画映射、本地素材导入、减少动画。                           | 换皮不影响会话与附件；格式校验拒绝坏包；空闲资源使用符合桌面要求。               |
| P4：外部市场      | Codex Pets adapter、目录与缓存、素材详情/来源、下载安装/卸载与失败恢复。                   | 市场不可用仍能使用已安装宠物；不同来源隔离，格式和许可信息可追溯。               |

语音、Appshot 和 Computer Use 预览附着另做能力评估，不与首版基础闭环捆绑。

## 8. 需要先写入 spec 的代表性验收场景

以下均为建议测试，未实现或执行宠物 E2E。

| 案例           | 前置 / 动作                                                | 断言与所需证据                                                                                                    |
| -------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 首发与继续     | 空草稿新建会话；已有会话发送                               | 首发只产生一个目标会话；后续发到原会话；观察 commandId、accepted ACK 与实际历史。                                 |
| 双入口并发     | 主窗口与 Mini 指向同一会话，分别输入并提交                 | 输入各一次，Runtime 串行接纳；无第二业务队列、重复消息或错清对方草稿。需集成测试和 UI 场景。                      |
| busy / held    | 目标正运行或 held，快捷入口追问                            | 与原 Composer 的 guide/queue/确认语义一致；过期确认不可提交。                                                     |
| ACK 丢失       | 后端已接纳，客户端未收到响应                               | 原 commandId 对账，不再次创建会话或重复发送；附件不因超时提前释放。                                               |
| 本地文件与目录 | 资源管理器拖入多文件、中文名/空目录                        | 正确展示与交付；移除只影响未发送附件；原生拖放需要 Electron E2E。                                                 |
| 远端隔离       | 两个 remoteSessionId 使用同一路径，分别投递本机文件        | 远端 ref 属于冻结目标；切窗口、切工作区或迟到 stage 不能串线。                                                    |
| 上传失败与取消 | 上传未完成、失败、移除、Runtime 重启                       | 未 ready 不发送；可见错误；正确 cancel/cleanup；已 adopt 内容保留。                                               |
| 任务状态与恢复 | 已有待审批任务，之后产生新的完成/失败边沿并重连            | 当前状态可见；旧 snapshot 不弹重复提示；已读修改走原 owner；离线不显示为仍在运行。                                |
| 两种 delivery  | Desktop 实时输出期间手机断连恢复                           | Desktop continuous 不被改成 replay；手机 snapshot/queue 与原会话一致，不新增 Runtime。                            |
| 窗口与输入     | 主窗口隐藏、owner reload/关闭、多屏 DPI 变化               | 任务不因隐藏停止；owner 重载后不残留旧订阅；宠物位置在可见区域；点击/拖动/drop 不冲突。Windows/macOS/Linux 实测。 |
| 素材与市场     | v1/v2 样本、损坏图片、越界路径、同 slug 不同来源、下载中断 | 版本映射明确；拒绝无效包；失败保留旧宠物；市场不可用可离线使用。                                                  |

已存在的回归入口包括：`packages/web/test/conversation-send.test.mjs`、`packages/web/test/draft-attachment-and-branch-cases.mjs`、`packages/web/test/remote-directory-attachments.test.mjs`、`packages/desktop/scripts/tool-windows.e2e.test.mjs`、`packages/desktop/src/host/windowHostControllerProjection.test.ts`。它们是扩展测试的参考，不是宠物功能的覆盖证明。

## 9. 证据状态与后续设计决策

- 已执行 `node scripts/check-workspace-freshness.mjs`：基线新鲜；相对 origin/main ahead 231 / behind 3。未调整分支或工作区。
- 已执行根目录 `pnpm typecheck`、`pnpm lint`：均通过。它们只说明当前基线检查结果，不证明未实现的宠物功能。
- 未启动产品做 UI 操作，未执行宠物 E2E、三平台验证、动画解码或性能测试；现状判断来自源码、现行 spec 和公开来源。
- `graph-drift-candidate`：现有 feature graph 有 conversation runtime、CommandInbox、projection 与 delivery 边界；缺少宠物/快捷入口、全局活动聚合、宠物素材市场节点。本轮只报告候选，不修改功能图。

进入 P0 时需要决定：快捷入口默认新建还是继续选中会话；单 owner 还是跨窗口汇总；owner 关闭后隐藏还是转移；首版以 Windows 验证起步还是三平台同步。本文给出了单 owner、显式目标、关闭解除附着的建议，不将其当作用户已确认规则。
