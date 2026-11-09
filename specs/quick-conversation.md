# 快捷对话与文件投递（P1）

## 产品规则

- P1 交付主窗口内的「快捷对话」Mini 面板；Desktop 原生呈现按 `specs/quick-conversation-native-window.md` 扩展，Web/手机保留 Mini。宠物形象与市场后置。
- 主会话与新建会话输入区不再提供快捷对话按钮或空白拖拽唤起栏。Desktop 通过既有全局快捷键或独立桌宠唤起；页内 Mini 保留原生打开失败时的呈现。打开后显示完整工作区路径、远程来源与当前会话标题；只读/辅助 child 观察视图不登记可编辑目标。
- Mini 使用当前 pane 的同一个输入区、草稿、上传控制器和发送处理器。打开/关闭仅移动同一个 React portal 容器，不能重复挂载 Composer 或产生第二条发送路径。文字、附件和上传进度保持；关闭不停止任务。
- 当前目标始终是显示的 pane 绑定。外部改变 workspace identity、remoteSessionId 或 sessionId 时关闭 Mini，避免把已有草稿隐式发给新目标；新会话首发 accepted 后按原导航进入完整会话。
- 用户可查看当前工作区最近 24 个未归档任务，并明确选择在线会话；选择后关闭 Mini，由原 pane 导航接管。主 pane 另提供新对话入口，调用原工作区新草稿动作；分屏不隐式改变其他 pane 或工作区。
- 拖放/选择/粘贴文件仍形成草稿附件，用户发送才提交输入。上限、支持类型、目录处理、远端暂存、移除、重试、Runtime 换代和发送门禁均复用原 Composer。Mini 内整个输入区支持既有 drop controller；不因为文件落下就自动发送。
- 任务列表按待输入、错误、未读完成、运行、其他排序；来源离线优先显示离线，历史 running 不作为在线运行事实。列表是读取事实，不发系统通知，也不把打开 Mini 当作已读。
- Mini 显示当前问题最近的助手正文，随原会话投影更新，不展示 reasoning 或工具原始数据；最多预览 6000 字符，完整内容在原会话查看。
- 列表首次加载、读取失败与离线均有明确展示；失败可重试，不能把失败当成空列表。跳回完整会话使用现有选择/已读路径。
- Mini 支持键盘操作、窄屏滚动、深浅主题、中文/英文。Escape 关闭面板，不能同时触发底层会话的 Esc 停止生成。
- 输入区始终位于面板内容底部，和标题、任务与回复区分开布局；上方内容独立滚动，不滚动整个外壳来寻找输入框。窄屏和低高度下保留输入及发送操作，沿用同一 Composer 与现有输入自身的高度上限，不新增草稿或布局状态。

### 移除固定场景入口（2026-10-31）

- 编程模式的新建会话和快捷对话不再显示输入框下方的「周报总结」「报错修复」「PPT 制作」「闲时任务」场景按钮及其容器，也不挂载其推荐查询和插件操作流程。
- 渲染边界统一在 `SessionPane` 的共享 bottom dock；快捷对话继续移动同一个 Composer，不另设显示偏好或写入用户配置。
- 办公模式的主动任务推荐仍按既有 `proactiveSuggestionsEnabled` 偏好显示。自动化管理页及用户主动输入的能力使用继续由各自入口提供。
- 本次不改变草稿、附件、发送、Host/Runtime owner、错误处理和持久化格式，也不新增异步事件。
- E2E 验收：桌面及手机宽度分别打开新建会话、展开/关闭快捷对话，输入框下方无固定场景按钮或占位；保留同一个编辑根和草稿，Enter/发送按钮仍只发送一次；覆盖中英文、深浅主题。

### 输入区贴底验收（2026-10-24）

- 原生窗口拉高时，输入容器底边贴合内容底部留白；缩小至 360×320 或改变回复后仍保持贴底，滚动上方内容不改变输入位置。
- 预览长回复、任务列表及多行草稿时，上方滚动区可到达末尾，发送按钮在面板内；Web 宽窄屏及低高度 Mini 采用相同分区。
- 布局变化、缩放及展开/隐藏继续使用同一个 contenteditable 根，保留草稿，发送仅一次。覆盖真实 Electron 尺寸调整和 Web 几何断言，不以 CSS 类名代替交互结果。

## 状态所有者与接口

| 状态                   | 唯一所有者                                                          | 接口与边界                                                             |
| ---------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Mini 显隐、portal 位置 | QuickConversationSurface 局部呈现状态                               | 不是服务端任务事实；销毁时回收 DOM 容器                                |
| 文本/模型草稿          | 原 SessionPane / Composer Draft                                     | 不复制草稿，不新增命令 builder                                         |
| 草稿附件               | ComposerAttachmentUploadStore；原 useComposerAttachments 管上传句柄 | 继续使用 IPromptAttachmentTransferService 与 V4 attachment transaction |
| 已接受输入、busy queue | CLI / Runtime CommandInbox                                          | 继续使用原 createSession / sendText / stop 与 held disposition         |
| 列表与在线状态         | 原 Window Host Controller                                           | hooks → useGlobalTaskList → 共享 Controller registry；仅派生展示       |
| 选择会话、新建草稿     | 原 Workbench / WorkspaceShell 导航                                  | 回调显式作用于原 scope，不借用删除会话回调                             |

本阶段只修改 UI 模块与 Web 测试夹具，不改变共享协议、Host、Main、Runtime 所有权或持久化格式。`workspaceIdentity?.trim() || workspacePath` 隔离身份，workspacePath 保留文件执行语义，remoteSessionId 用于匹配当前 attachment 代际。

```mermaid
sequenceDiagram
  actor U as 用户
  participant M as Mini 呈现
  participant C as 原 Composer / 草稿与附件 owner
  participant H as 原 window Host
  participant R as 原 CLI / Runtime
  U->>M: 打开快捷对话
  M->>C: 移动同一 portal 容器（不重挂）
  U->>C: 输入 / 拖放文件
  opt 远程附件
    C->>H: stage(operationId, identity, remoteSessionId)
    H-->>C: progress / ready(ref)
  end
  U->>C: 发送
  C->>H: 原类型化命令 / 冻结目标与配置
  H->>R: owner / lease 路由至 CommandInbox
  R-->>C: accepted / rejected / 待对账
  C->>H: 仅 accepted 后 adopt 暂存附件
  H-->>M: Controller 任务投影
  U->>M: 关闭 / 打开完整会话
  M->>C: 放回同一容器（保留草稿与上传）
```

Desktop 保持 `desktop-continuous`；手机保持 `web-remote-replayable`，共享原 attachment 与 Runtime。Mini 不订阅新业务流，不维护 accepted queue；snapshot 恢复、未知 ACK、stale run 和幂等边界沿原链路。

## 验收场景与证据

以下用例先补测试再实现。测试夹具使用真实 Composer/Surface，命令边界按既有浏览器夹具注入可控服务；不能把夹具当成真实平台原生拖放证明。

| 场景           | 操作与断言                                                             | 验证方式                                                                      |
| -------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 同一输入 owner | 输入文字、添加附件、打开/关闭 Mini                                     | 同一 contenteditable DOM 身份、内容和 ready chips 不变；全页只有一个 Composer |
| 新/旧会话发送  | Mini 中 Enter / 按钮发送                                               | 每次只提交一次，配置/附件传到原 handler；失败保留草稿，新输入不被旧 ACK 清掉  |
| 本地文件 drop  | Mini 内投递多文件                                                      | 形成附件草稿，不自动发送，移除有效；发送携带 ready refs                       |
| 远程目录       | Mini 内投递已有远端目录夹具                                            | stage 与冻结目标一致；未 ready 不可发送，取消/失败显示与清理保持              |
| 状态排序与隔离 | 同 id、不同 identity/remoteSessionId，离线 running、等待输入、未读完成 | 只显示当前来源，离线不误报 running，排序确定                                  |
| 列表更新/失败  | Controller delta 更新状态；读取失败后重试                              | 状态更新且不发新通知；错误可见，不显示伪造空态                                |
| 明确导航       | 选择在线任务 / 新建主 pane 草稿                                        | 调用原导航且关闭 Mini，未发送内容按原 scope 保留；离线任务不能误路由到本机    |
| 外部绑定变化   | Mini 打开期间改变 identity/session/remote generation                   | Mini 关闭，迟到的旧列表不展示在新 scope                                       |
| Escape 与隐藏  | 运行中按 Escape 关闭 Mini                                              | onStop 未调用；再次打开草稿仍在                                               |
| 主题与窄屏     | 1280px/390px，中文/英文，深/浅主题                                     | 对话、列表、文件操作可达，无横向溢出；弹层菜单可交互                          |

首版不承诺全局快捷键、跨窗口任务汇总或原生资源管理器拖放的三平台覆盖；这些属于后续悬浮窗口阶段。现有命令接纳与远端传输回归另执行当前仓库可用测试。

## 实现与验证记录（2026-10-24）

- `QuickConversationSurface` 以稳定 portal 迁移原 bottom dock，原 SessionPane 继续持有发送和队列，Composer 继续持有上传控制器；没有新增业务服务、Host、协议或持久化字段。
- 切换既有任务通过 Workbench 的原 scope 导航回调，最终复用 `WorkspaceShellLayout.handleSelectTaskInChat`；新草稿通过独立 `onStartDraft` 回调，不复用删除会话处理器。
- 状态读取复用 `useGlobalTaskList` 和原共享 Controller registry；读取错误新增可读状态供 Mini 重试，现有列表继续保留最后可信数据。
- 代码变更模块为 `ui`，浏览器夹具与回归位于 `web`；架构检查为 baseline 0 / new 0。功能图新增一个能力节点及三条已核实关系，YAML 解析、节点唯一性、边端点、rank 与新增源码种子校验通过。
- 本轮新增/修改 19 个文件，新增 1019 行、删除 33 行，净增 986 行（不含此前调研文档；含本 spec、功能图与测试）。

| 实际执行                                                                                                                                                                                                                                     | 结果                                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `pnpm typecheck`、`pnpm lint`                                                                                                                                                                                                                | 通过；最终 Lint 无告警                                         |
| `pnpm architecture:check --changed`                                                                                                                                                                                                          | 通过，0 违规                                                   |
| 变更文件的 `pnpm exec oxfmt --check`                                                                                                                                                                                                         | 18 个目标文件通过                                              |
| `pnpm exec tsx --tsconfig packages/ui/tsconfig.json --test packages/ui/src/quick-conversation/quickConversationTasks.test.ts packages/ui/src/v4/windowControllerTaskListRegistry.budget.test.ts`                                             | 6 项通过                                                       |
| `node --import tsx --test apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/command-inbox-contract.test.ts packages/desktop/src/host/remotePromptAttachments.test.ts packages/desktop/src/host/windowHostControllerProjection.test.ts` | 15 项通过                                                      |
| `node --import tsx --test packages/web/test/quick-conversation.test.mjs packages/web/test/conversation-send.test.mjs`                                                                                                                        | 48 项通过，包含原有多窗口、工作树与新旧会话发送                |
| 最终 `node --import tsx --test packages/web/test/quick-conversation.test.mjs packages/web/test/remote-directory-attachments.test.mjs`                                                                                                        | 13 项通过，含 Mini 远端目录上传、取消、失败门禁与新建/继续对话 |

浏览器已验证 1280px/390px、中英文、深浅主题，并人工检查两种宽度的截图；回复使用现有 AI Elements MessageResponse。证据截图位于本地忽略目录 `packages/web/artifacts/quick-conversation/`。夹具使用真实 Composer、Mini、Controller registry 和远端附件 Host service；没有将其声明为真实模型响应、手机设备或三平台原生拖放验证。

收尾时一次 formatter CLI 写入失败并截断新增测试夹具，已恢复，随后使用同版本 formatter API 先验证内容再原子写入；最终格式检查和两组浏览器回归通过。一次直接从根目录运行 UI registry 单测未加载 UI alias，改用上述 tsconfig 后 6 项全部通过。未调整架构 baseline 或恢复无关本地改动。

## 输入区贴底验证记录（2026-10-24）

本次仅调整 UI 呈现布局及 Web/Desktop 交互测试，不改变原 Composer、草稿、附件、Controller 或 Main 窗口状态所有者与事件顺序。输入区域不缩小，上方信息区域吸收剩余高度并独立滚动。

`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`（baseline 0 / new 0）及目标格式检查通过。Windows 原生 E2E 1 项、Web 回归 13 项通过，包含 360×320、520×700、640×820 原生窗口，以及 390×420 Mini 的长回复、多行草稿、滚动后输入位置、发送可达性和同一编辑根断言。Windows 截图位于 `packages/desktop/.e2e-artifacts/quick-conversation-native.png`；macOS/Linux 未实测。

相对本轮开工基线，8 个范围路径净增 103 行；保留之前阶段及其他任务的本地改动。
