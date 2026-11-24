# 原生快捷对话悬浮窗口（P2）

## 产品规则

- Desktop 的全局快捷键与独立桌宠打开轻量原生窗口；原生打开失败保留 P1 窗口内 Mini 呈现。主会话、新建会话及 Web/手机均不提供会话内快捷入口栏。悬浮窗口包含原快捷对话、文件投递、回复预览和近期任务状态。后续接入的 Petdex 市场与下载宠物外观按 [宠物市场合同](pet-market.md) 增量扩展，继续使用本合同的原生 owner 和窗口生命周期。
- 原生窗口默认置顶，可用图钉按钮切换，真实置顶状态由 Main 返回。标题区支持系统拖动，按钮、输入区、列表和文件投递区均为 no-drag；保留系统缩放、调整大小与工作区可见范围约束。
- 默认全局唤起键为 `CmdOrCtrl+Alt+p`；用户覆盖与禁用沿现有 `shortcutBindings` 和设置页生效。独立 `system` 分发通道仅由 Main 注册，不进入 Renderer window/menu 分发，防止一次按键双触发。设置录制期间暂停该全局绑定；注册冲突明确显示，不能把失败报成可用。
- 多个自定义绑定中任一注册失败都显示快捷键提示；成功的绑定仍可唤起，不将部分成功展示为全部可用。
- 快捷唤起选择最近活跃且登记了可编辑目标的原窗口。目标登记仅携带 opaque UUID，不把 task/session/workspace 业务状态搬到 Main。没有可编辑目标时只显示原主窗口，不隐式创建会话、项目或 Runtime。
- 每个原窗口最多一个快捷对话悬浮窗口；重复打开/唤起显示同一窗口并聚焦同一输入区，不抢占其他 owner 的草稿。主窗口隐藏或最小化时仍可唤起已有可编辑目标。[透明宠物窗口](desktop-pet-window.md) 作为同 owner 的独立 pet 角色分槽管理，不占用 chat 窗口或新建业务状态。
- 悬浮窗口是原窗口的呈现附件，不计入主应用窗口选择、最后窗口关闭策略与托盘主窗口路由；不能因悬浮窗口仍存在而改变原窗口的退出/隐藏策略。
- 系统 ×、面板隐藏按钮和 Escape 均隐藏悬浮面板，把同一输入区放回原处；不停止任务，不取消上传，不清空草稿。再次唤起复用窗口的本次运行期位置、尺寸和置顶状态。
- 打开完整对话时显示并聚焦原主窗口；选择已有任务、新建草稿仍走现有导航。原 pane 身份、remoteSessionId 或会话绑定变化时关闭旧呈现，不把未发送输入发给新目标。
- 原窗口真正关闭、Renderer 主文档真实导航/reload/crash 或呈现 owner 卸载时销毁原生窗口与事件监听。同文档导航和子 frame 加载不改变呈现 owner。隐藏原窗口不销毁 Host。位置、DOM/native handle 不写入会话或持久化设置。
- 按显示器 workArea 限定初始与重新唤起位置；显示器移除/缩放变化后重新约束位置。Wayland 等窗口管理器不支持的置顶/快捷键行为按原生实际结果展示，不伪造成功。
- 主题、字体、语言、弹层和文件预览继承原服务与上下文；弹层挂到实际 ownerDocument，关闭工具栏菜单后回焦同一 document 内的输入区，Escape 优先关闭已打开的菜单。输入和文件选择均通过 IPlatformService。不得为悬浮窗口启动 Host、Agent、业务连接或接受队列。
- 跨 document 移动之后，必须沿 Lexical 公共根接口重新绑定 editor 的文档、选区与事件监听；保留 editor state、history 和同一个 contenteditable 根。不能只移动 DOM 后仍读取原窗口的选区。
- Composer 的模型菜单、模式与思考深度快捷键随实际 ownerDocument 绑定/解绑，不同时保留原窗口与悬浮窗口的监听；关闭选择器时回焦当前 document 内的同一输入区。
- 流式回复或 head 中动态样式变化时，未变化的基础 style/link 保持同一节点和已加载 CSS；只同步实际变化的资源，禁止全量删除重建导致窗口短暂失去样式。主题、字号、语言同步与卸载清理仍由原呈现 owner 负责。
- 全部显示模式展开快捷对话时，宠物只出现在快捷对话顶部；独立桌宠暂时收起，主会话不呈现宠物，关闭后恢复。单位置及关闭模式按 [宠物显示位置](pet-display-preferences.md) 门控，不预留宠物空白。仅任务运行中左右走动，其他状态原位待机；悬停暂停位移并挥手，离开后仅在任务仍运行时恢复。复用原窗口和 Composer。
- 快捷输入区占据窗口内容底部，窗口变高时由上方信息区吸收剩余空间；窗口缩小或任务/回复变长时只滚动上方内容。标题与输入保留在窗口内，禁止整窗滚动把输入推离视口；尺寸变化只由 CSS 布局响应，不增加 ResizeObserver 或业务状态。与 Mini 的共同验收见 [快捷对话 spec](quick-conversation.md)。

## 所有者、平台接口与顺序

| 状态                          | 唯一所有者                       | 访问边界                                                                               |
| ----------------------------- | -------------------------------- | -------------------------------------------------------------------------------------- |
| 原生窗口/位置/置顶/全局键注册 | Desktop Main                     | 平台控制请求运行时校验 UUID、动作和原窗口所有权；普通工具窗口不获得此权限              |
| 可编辑目标登记                | 原 Renderer 呈现 hook            | Main 只持有 owner webContentsId + opaque target token；过期 token 的注销不能清掉新目标 |
| 原生呈现与稳定 portal         | 原 QuickConversationSurface/hook | 移动同一 Composer 容器，显示后聚焦；回收前放回原 DOM anchor                            |
| 草稿、附件、发送、任务状态    | P1 的原所有者                    | 既有 hooks/Controller/CommandInbox，协议和持久化格式不变                               |
| 快捷键用户配置                | SettingService                   | 现有 shortcutBindings，Main 只应用其原生注册投影                                       |

IPlatformService 提供可选 `openQuickConversationWindow` 和 `registerQuickConversationTarget`。前者返回仅供 Desktop 的 document/native handle（show、hide、dispose、置顶、聚焦原窗口、关闭请求订阅），kind 缺省为 chat；后者登记 opaque token 与唤起回调并返回 `{ready, dispose}`，ready 在 Main ACK 后完成。登记可附带主窗口持有的独立 pet UUID，供 [桌宠透明窗口换绑](desktop-pet-window.md)。preload/Main 使用类型化且带运行时 schema 的控制/目标登记/唤起频道。同步 window.open 只允许专用 UUID 名称与 about:blank，禁止子窗口任意导航或打开新窗口。

```mermaid
sequenceDiagram
  actor U as 用户 / 系统快捷键
  participant M as Main 原生窗口与键位 owner
  participant P as 原 Renderer / 呈现 hook
  participant C as 原 Composer / 附件 owner
  participant H as 原 Host / Runtime
  P->>M: 登记可编辑目标 UUID（无业务状态）
  U->>M: 全局快捷唤起
  M->>P: request(target UUID)
  P->>P: 校验当前目标、创建/复用受控子窗口
  P->>C: 移动同一稳定容器，继承服务与 ownerDocument
  P->>M: DOM 安装后 show(id)
  M-->>P: 真实置顶与快捷键状态
  U->>C: 输入 / 拖放 / 发送
  C->>H: 原 stage、类型化发送命令与幂等 admission
  H-->>P: 原任务状态投影
  U->>P: × / Escape / 隐藏
  P->>C: 同一容器放回原 anchor
  P->>M: hide(id)
  U->>M: 原 owner reload / 关闭
  M->>M: 清除目标与销毁子窗口
```

异步 show/置顶结果只更新同一 native handle 的代际；失效结果不能改变后来的窗口。多个 owner 的路由只按登记与原生焦点决定，不按 workspacePath 猜测。Desktop 保持 `desktop-continuous`，手机保持 `web-remote-replayable`；owner/lease、跨 Host 路由、stale run 防护均沿原接口。

## 测试与验收

测试先覆盖原生策略与授权，再实现接线；UI 场景使用独立测试 Electron/profile，不操作用户客户端或真实模型服务。

| 场景             | 断言 / 证据                                                                                               |
| ---------------- | --------------------------------------------------------------------------------------------------------- |
| 窗口所有权       | 错误 UUID、非法动作、其他 owner/普通工具窗口不能控制悬浮窗；旧注销不清除新 token                          |
| 单例与回收       | 每个 owner 只创建一个窗口，关闭/重载/崩溃回收；不进入普通 createWindow Host 初始化                        |
| 全局快捷键       | 默认、覆盖、空绑定、注册冲突、录制暂停/恢复、退出注销；未匹配 owner 时只显示原窗口                        |
| 置顶/拖动/位置   | 真实 Electron isAlwaysOnTop 与图钉一致；drag/no-drag 区域正确；窗口移动和重新显示仍在 workArea            |
| 输入与文件       | 打开/隐藏后编辑 DOM 与附件身份不变；真实 Electron native picker/File 路径可用；发送一次，远端传输回归不变 |
| 跨 document 交互 | Enter、Escape、菜单、文件选择、主题/语言同步；弹层出现在悬浮窗口而非被隐藏的主窗口                        |
| 任务状态与导航   | Controller 实时更新、失败重试、离线门禁、回复预览；完整对话/任务选择回到正确原 scope                      |
| 最小化与多 owner | 原窗口隐藏/最小化时可唤起，焦点切换路由正确，不能读取或修改另一 owner 的草稿                              |
| Web/mobile 回归  | 没有原生能力的适配继续走原 Mini，宽/窄屏无新增原生按钮                                                    |

必须执行根 typecheck、lint、架构与变更文件格式检查，并执行真实 Windows Electron E2E。macOS/Linux 原生未实测时单独说明，不将浏览器模拟当作三平台通过。

原生 API 依据：[Electron globalShortcut](https://www.electronjs.org/docs/latest/api/global-shortcut)、[自定义拖动区域](https://www.electronjs.org/docs/latest/tutorial/custom-window-interactions)。实现以仓库锁定的 Electron 类型为准。

## 实现与验证记录（2026-10-24）

Main 仅增加原生呈现 owner、严格校验的窗口控制与全局键投影；Desktop renderer adapter 经 IPlatformService 提供受控 document。UI hook 迁移原 Composer，并在跨 document 移动前后沿 Lexical 公共根接口解绑/重绑。草稿、附件、Controller、Host、Runtime 与 CommandInbox 的所有者及两种实时链路保持原合同。

本阶段涉及的 34 个路径相对 HEAD 新增 1821 行、删除 17 行，净增 1804 行；该统计包含相同路径上 P1 尚未提交的改动，不包含其他工作。功能图的节点唯一性、边端点、rank 和本能力源码种子校验通过。

| 实际执行                                                                                                                                              | 结果                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `pnpm typecheck`、`pnpm lint`                                                                                                                         | 通过                                                                                                  |
| `pnpm architecture:check --changed`                                                                                                                   | 通过，baseline 0 / new 0；涉及 desktop、shared、client、ui 与 web 测试夹具                            |
| 变更文件的 `pnpm exec oxfmt --check`                                                                                                                  | 34 个目标文件通过                                                                                     |
| `node --import tsx --test packages/desktop/src/main/quickConversationWindowPolicy.test.ts packages/shared/src/quickConversationWindow.test.ts`        | 4 项通过，包含 owner/token、位置约束、快捷键覆盖/部分冲突/录制/禁用和非法命令                         |
| `node --test packages/desktop/scripts/quick-conversation-window.e2e.test.mjs`                                                                         | Windows 原生通过，使用真实 Main、preload、Desktop adapter 和 Composer；模型与 Controller 使用可控夹具 |
| `node --test packages/desktop/scripts/tool-windows.e2e.test.mjs`                                                                                      | 既有原生工具窗口、React/PTY 与停靠回归通过                                                            |
| `node --import tsx --test --test-concurrency=1 packages/web/test/quick-conversation.test.mjs packages/web/test/remote-directory-attachments.test.mjs` | 13 项通过，含宽窄屏、中英文/主题、发送、远端目录上传/取消及门禁                                       |

原生 E2E 实际验证系统鼠标拖动、系统全局按键唤起、真实置顶状态、重复唤起提到前台、独立 owner 草稿隔离、原生 File 经过 drop 的真实路径、菜单位置与关闭回焦、Composer 快捷键、系统关闭/隐藏保留草稿、目标变化及主文档 reload 回收。同文档导航与 iframe 加载不会误关窗口。测试采用独立 profile；不调用真实模型、不启动另一个 Host/Agent。截图位于本地忽略目录 `packages/desktop/.e2e-artifacts/quick-conversation-native.png`。

macOS/Linux 原生窗口与真实资源管理器目录拖放尚未实测；显示器变化使用策略测试覆盖，不宣称进行了物理拔插显示器验证。原生鼠标/系统键盘测试与其他浏览器交互测试串行运行，避免焦点互相干扰。首次远端附件测试缺少 TS loader 的命令及并行首屏加载曾失败，使用上表实际命令后全部通过。Lint 曾因新增 E2E 超出行数上限失败，抽取重复的拒绝控制断言后通过；没有豁免规则或更新架构 baseline。
