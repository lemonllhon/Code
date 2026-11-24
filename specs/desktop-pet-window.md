# 独立透明桌面宠物

## 产品规则

- 使用本机宠物库中已经下载并启用的素材，不新增内置宠物。启用素材且原 pane 有可编辑目标时，按 [显示位置偏好](pet-display-preferences.md) 决定是否呈现；CF 远控不显示。单位置桌面模式不因打开快捷对话隐藏，全部模式继续沿原交接。无素材仍可用原全局快捷键唤起快捷对话；主会话不提供宠物或快捷对话操作栏。
- 每个原窗口 owner 最多一个宠物窗口和一个快捷对话窗口。两者复用现有原生窗口管理、平台接口、目标 token、授权、工作区可见范围约束与 owner 生命周期；不是新的应用主窗口或业务 Renderer，不新建 Host、Agent、接受队列或远端连接。
- 宠物窗口为透明、无边框、无阴影，基准 280×320 DIP（允许系统 DPI 换算的 1 DIP 取整差异），为[任务气泡](desktop-pet-task-bubble.md)留出上方空间，默认置顶、隐藏任务栏项。自动展示与恢复使用不抢焦点的 showInactive；点击宠物后才显示/聚焦原快捷对话与 Composer。主题/语言/字号继承原上下文，透明背景不随主题变成实色。初始 zoom 为 1，右键缩放由 Main 同步窗口尺寸与 zoom 并约束到显示器工作区。
- 气泡和身体通过同一 pointer capture 和受控 moveTo 拖动，左右移动切换对应动作；身体点击或 Enter/Space 唤起快捷对话，超过阈值的拖动不触发点击。移除顶部把手、置顶和关闭工具条，相关关闭/管理/缩放操作使用原右键菜单。待输入、完成待查看时播放待机；悬停和键盘聚焦时挥手，拖动动作优先。原下方状态文字由上方任务气泡替代，显隐规则见气泡合同，文件投递仍用原处理器。透明留白沿[输入区域合同](desktop-pet-input-regions.md)原生穿透，不能因为整窗可交互而挡住下方按钮。
- 宠物身体接收文件/目录 drop，沿原 drop controller 形成同一个 Composer 附件草稿并打开快捷面板，显示目标和附件后由用户发送。一次 drop 只进入一次原处理器；不通过 Main 传输 File，不在宠物窗口建立附件草稿或上传控制器。
- 全部模式展开快捷对话时只在快捷对话中呈现宠物，暂时隐藏独立桌宠，关闭后恢复。仅桌面模式始终在桌面显示，其他位置及关闭模式不显示原生桌宠。呈现门禁由显示位置设置和既有 open 投影派生，保留主动隐藏标记、桌宠窗口、草稿与任务。宠物右键关闭 / Escape / 系统关闭设置主窗口生命周期内的 dismissed 标记；主窗口重新挂载或刷新后重新呈现。关闭外观或移除活动素材时回收窗口。
- 原窗口隐藏/最小化时宠物仍显示。切换项目、工作区身份、远程连接、分屏目标或会话时，如果前后均允许桌宠显示，保留同一个透明窗口、精灵 DOM、已加载素材、位置及缩放。切换间隙暂停命中和会话交互，气泡与动画只读取新目标的匹配投影；点击和投递必须等新目标登记确认。快捷对话仍随目标变化回收。
- 主窗口拥有桌宠呈现生命周期。离开可编辑区时收起桌宠；主动隐藏的选择在同一主窗口的项目切换期间继续有效。主窗口关闭、reload/crash 或移除活动素材时回收原生宠物窗口。宠物窗口不计入主窗口关闭策略或主窗口/托盘选择。
- 原生桌宠首次显示及隐藏后恢复，必须等当前精灵完成解码（失败时使用现有占位）且 Main 确认初次命中区域。可见目标换绑不重新 show/hide。空白区域始终透明，切换不会显示整窗占位。
- 位置分别按 chat/pet 记录在 Main 的本运行期内存。宠物首次位于原窗口所在显示器工作区右下角；显示器变化或重新显示后约束到 workArea。首次聊天可在宠物附近打开，已有聊天窗口沿原位置恢复；不持久化 DOM、native handle 或坐标。
- 动画复用 PetSprite 与当前会话的原 Controller 投影，作用域 key 为 `workspaceIdentity?.trim() || workspacePath` 并包含 remoteSessionId、当前 sessionId。状态由 SessionPane 的匹配 live 快照统一投影，不采用工作区任务优先级；具体门禁见 [宠物显示位置](pet-display-preferences.md)。非运行统一待机，悬停挥手，手动拖动方向动作优先；不轮询、重放通知或假造运行事实。CSS steps 驱动帧，遵守系统减少动画。隐藏时卸载宠物 DOM 和媒体 URL。
- Web/mobile 不创建原生宠物窗口，也不提供会话内宠物或快捷对话入口。设置中的市场能力提示继续有效。macOS/Linux 未实测时如实记录，不能将 Windows 验证声明为三平台通过。

## 接口与所有者

| 状态                     | 唯一所有者                            | 接口与约束                                                                                                     |
| ------------------------ | ------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 两种原生窗口、位置、置顶 | 原 Desktop quick-window owner         | 按 `kind: chat/pet` 分槽；chat 随目标 UUID，pet 使用同一 sender 的独立窗口 UUID；缺省角色为 chat 保留旧调用    |
| 可编辑目标               | 原呈现 hook                           | 登记改为有 ACK 的 invoke；返回 ready Promise 和 disposer；自动创建必须等 Main 明确确认，不能用延时猜测登记完成 |
| 呈现 DOM 与清理          | 共用 attached-window hook             | 原 Renderer portal；同一份样式同步/关闭处理；宠物只是同 owner 的第二种呈现                                     |
| 宠物显隐与稳定 portal    | 主 Renderer 的 DesktopPetProvider     | 当前 QuickConversationSurface 发布可编辑目标及投影；Provider 管理原生显示和主动隐藏，不写全局活动素材          |
| 图片与活动选择           | 原本机宠物库与 UI projection          | 保留市场的唯一写入路径，窗口只读取已安装图片                                                                   |
| 草稿/附件/发送/任务      | 原 Composer、Controller、Host/Runtime | 原 stage/adopt/CommandInbox、owner/lease 与 stale run 合同不变                                                 |

IPlatformService 的 `registerQuickConversationTarget` 可同时登记主 Renderer 的 pet 窗口 UUID，并返回 `{ready, dispose}`。Main 只持有 opaque UUID。专用 `lcode-pet-UUID` 名称只有登记了匹配窗口 UUID 的原 owner 可打开，仍只允许 about:blank，禁止 preload/Node/额外导航与弹窗。pet 的显隐和回收使用窗口 UUID，命中、拖动和菜单等交互同时校验窗口 UUID 与当前目标 UUID。旧注销和晚到菜单结果不能影响已换绑的目标。

```mermaid
sequenceDiagram
  actor U as 用户
  participant P as 原 QuickConversationSurface / hooks
  participant V as 主 Renderer 桌宠 owner
  participant M as 既有 Main 原生窗口 owner
  participant T as 透明宠物 portal
  participant C as 原 Composer / Controller
  P->>M: 登记可编辑目标 UUID + pet 窗口 UUID
  M-->>P: 校验并 ACK（ready）
  P->>V: 发布当前投影与交互目标
  V->>M: 首次 window.open(pet, 窗口 UUID)
  V->>T: 安装透明 portal 和素材
  V->>M: 素材已解码，提交命中范围
  M-->>V: 确认命中范围
  V->>M: show(pet)，不抢焦点
  U->>P: 切换项目或会话
  P->>V: 发布新投影，暂停旧目标交互
  P->>M: 登记新目标 UUID，同一 pet 窗口 UUID
  M->>M: 停止旧命中，保留窗口及形状
  M-->>P: 校验并 ACK
  V->>M: 用新目标 UUID 更新命中范围
  U->>T: 拖动身体
  M->>M: 原生移动 / clamp / 保存 pet bounds
  U->>T: 点击身体或文件 drop
  T->>P: 原 scope 的 open / drop 意图
  P->>C: 原 drop controller（只一次）
  P->>V: 全部模式下暂停独立桌宠
  V->>M: hide(pet)
  P->>M: 创建/显示 chat
  P->>C: 移动同一 Composer 并聚焦
  U->>P: 关闭快捷对话
  P->>V: 按原偏好恢复 pet
  V->>M: 恢复透明呈现与原位置、缩放
  C-->>T: 原任务投影 → 动画行
  U->>T: 隐藏
  V->>T: 卸载动画和 URL
  V->>M: hide(pet)
  U->>M: 原 owner reload / 真正关闭
  M->>M: 清理 chat/pet、目标和 native 引用
```

异步 ready/show/置顶只应用到当前 token/角色/handle 代际；旧登记的撤销不能清除新目标。目标 ACK 失败时记录可恢复错误，不用重试计时器掩盖握手问题。Desktop continuous 与手机 replayable 链路不变。

## 验收

- 单测先覆盖：chat/pet schema 默认与非法角色、不同最小窗口尺寸的 workArea 约束、旧 token 撤销、既有快捷键策略。
- 原生 E2E：延迟加载素材时窗口保持隐藏，显示后校验空白像素 alpha。重复切换项目（含 pane 重挂）和会话时保持同一个原生窗口、位置、缩放和精灵 DOM，不触发原生 show/hide，旧目标不能移动窗口或设置命中范围，点击只打开新项目。回归自动显示不抢焦点、原生鼠标拖动、默认置顶、右键缩放、快捷对话交接、主动隐藏、文件投递、任务状态、系统减少动画、删除素材、reload/关闭/多 owner 隔离。
- 回归：原快捷窗口/市场测试、Web 宽窄屏与远端目录附件、类型、Lint、架构与目标格式检查。交互测试使用隔离 profile，原生鼠标测试串行执行；固定代码后再跑，不与格式化/HMR 混跑。
- 真实 Mochi 仅做只读素材/显示冒烟并检查用户素材库不变；模型和任务使用可控夹具，避免访问真实会话。截图保存在忽略的测试产物目录，不能把模型夹具声明为真实任务运行。

## 实现与验证记录（2026-10-24）

实现涉及 shared/client 的类型与登记 ACK、Desktop 的双角色原生窗口管理、UI 的共用呈现 hook 与宠物交互。原窗口持有目标与 portal，Main 只持有窗口；点击和投递仍进入同一个 Composer，任务动画只消费原 Controller 投影，没有增加 Host 或任务状态写入路径。

| 验证                                 | 结果                            |
| ------------------------------------ | ------------------------------- |
| `pnpm typecheck`、`pnpm lint`        | 通过                            |
| `pnpm architecture:check --changed`  | 通过，基线 0、新增 0            |
| 窗口协议与尺寸策略单测               | 4 项通过                        |
| 任务投影与宠物库单测                 | 6 项通过                        |
| 独立宠物、宠物市场、原生快捷窗口 E2E | 3 项通过，隔离 profile 串行执行 |
| Web 快捷对话与远端目录附件回归       | 13 项通过                       |

Windows 原生验证包含实际鼠标拖动、窗口截图像素 alpha、置顶与显隐、原窗口隐藏时状态更新、其他 owner/旧 token 拒绝控制、reload/关闭时回收窗口。拖动断言等待原生 move 事件，避免在系统处理移动前读取旧坐标。

真实已下载 Mochi 的只读冒烟已通过：实际图片解码并呈现在透明窗口中，前后素材库索引校验值一致；截图位于 `packages/desktop/.e2e-artifacts/mochi-desktop-transparent.png`。对话与任务使用夹具，没有调用真实模型。macOS/Linux 原生行为与物理显示器拔插尚未实测；显示器边界由纯策略测试覆盖。

本轮统计以开工时保存的 28 个范围路径行数为基准，净增 792 行（含此记录；不混入之前市场和快捷窗口阶段的改动）。目标文件格式检查与 `git diff --check` 已通过。
