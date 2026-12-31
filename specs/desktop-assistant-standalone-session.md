# LCode Dive 独立桌面会话与专属模型规范

## 目标

让桌面助手（LCode Dive）像 BUADive / SayHand 一样**脱离主窗口具体项目与代码会话独立运行**，同时 **100% 复用 LCode 唯一配置源与 Local Host 能力底座**（模型/账号、Skills、MCP、Computer Use、Browser Use、语音 ASR、L2 高危审批），不再污染代码会话，也不会因主窗口切项目/切会话/切远端 SSH 而断连或不可用。

## 产品规则

1. **独立工作目录与会话隔离**
   - 桌面助手默认绑定至专属本地目录 `~/.lcode/desktop-assistant`（Main 进程首次使用时自动创建），不将其加入主窗口侧边栏工作区列表。
   - 主窗口切换工作区、切换对话、或打开 SSH/WSL 远端工作区时，**桌面助手保持运行且不重绑、不停麦**；`syncWindowContext` 仅向桌面助手同步 `theme` / `themeTokens` 与 `locale`。
   - 侧边栏入口与「设置 → 桌面助手」启动按钮在远端工作区下同样可用（仅保留「助手已关闭 / 组件缺失」等本地组件门禁，不再拦截远端工作区）。
   - 点小窗「主窗口」按钮唤起 LCode 主窗口；存在待处理审批时聚焦审批卡片。

2. **轻量会话生命周期（启动即净 + 一键新对话 + 默认完全访问）**
   - 每次启动桌面助手进程默认以 `draft-local-session` 起步，首句输入/说话时通过 Local Host 按需创建独立会话。
   - 桌面助手的独立会话默认以 `mode: "yolo"`（完全访问）创建并发送轮次：常规工具调用（含 `mcp__node_repl__js`、Browser Use、常规桌面操作与命令）直接流畅执行，不再每步弹出「High risk tools require explicit approval」；仅在 `alwaysAsk`、需要用户交互或关键安全边界时才请求单次确认。
   - 展开面板右上角提供轻量「`+` 新对话」按钮：点击后发送 `assistant.resetSession`（或重置当前绑定会话为 `draft-local-session`），清空小窗进度摘要与待处理草稿外显，下一句即开启全新独立会话，避免上下文滚雪球导致单步推理变慢。
   - 独立会话的 CUA 视觉反馈（点击穿透蓝色虚拟光标、点击涟漪、操作高亮框）优先路由至当前活跃独立小窗绑定；Windows 原生指针瞬借守卫在操作开始前对用户刚抬起的鼠标按键提供短宽容（≤ 320 ms），纯移动抗抖死区 24 物理像素，用户停手后 1.2 秒恢复，兼顾「人手一动立即让权」与「操作结束毫秒级归位并由蓝色虚拟光标指示」。

3. **专属模型供应商与模型选择（设置页 + 悬浮小窗双入口双向同步）**
   - `desktopAssistantSettingsSchema` 新增可选字段 `modelSelection: modelSelectionSchema.nullable().optional()`：
     - 未设置或为 `null` 时跟随 LCode 全局默认模型；
     - 已设置时在桌面助手创建独立会话（`createSession.config.modelSelection`）及后续每轮发送（`sendText.modelSelection`）时优先应用该模型，切换后下一句立即生效。
   - 「设置 → 桌面助手」的专属模型选择器直接读取 Local Host 的 `IModelSelectionService`（不依赖当前是否打开本地工作区，也不受远端 SSH 标签影响），显示完整的带边框下拉触发器（含当前生效模型名/「跟随 LCode 默认模型」），并内置「管理供应商」直达入口。
   - `host.configSummary` 同步轻量只读模型目录摘要（`modelDisplayName`、`defaultModelDisplayName`、`selectedModel`、`modelOptions` 每帧最多 48 条纯展示元数据，完整目录按下文分帧传输，零密钥零网络）；Rust 展开面板底部模型芯片始终可见当前模型名或默认模型名（带 `▾`/`▴` 指示），点击后在悬浮小窗内直接展开内联模型选择列表（含「跟随 LCode 全局默认」、全部已配置模型、滚轮滚动及底部「管理模型供应商 ↗」）。
   - 用户在小窗内点选模型后，Rust 发送 `assistant.selectModel`（`selection: { providerId, modelId } | null`），由 Local Host 校验补全后写入唯一配置源 `ISettingService`（`AppSettings.desktopAssistant.modelSelection`），同时向主窗口广播 `SettingsChanged` 并向小窗回推最新 `host.configSummary`，确保设置页与悬浮小窗始终一致。

4. **小窗内完整多行回复展示与滚动查看**
   - `host.progress` 保留 `replySummary`（≤ 512 字符单行摘要，向后兼容），新增可选字段 `replyFull`（最大 8,192 UTF-16 码元）：保留自然换行 `\n`，剥离 `<think>` 等推理标签，仅对真实凭据/密钥（`Bearer`、`sk-`、`password=`、`-----BEGIN` 等）做局部 `[已脱敏]` 替换，不再因普通 URL、文件路径或 Markdown 代码块而清空整段回复。
   - Rust 展开面板（`lcode-dive`）将「回复」以自适应多行自动换行块渲染：
     - 1~8 行短中回复自动完整展开显示，无需额外点击；
     - 超过 8 行的长回复支持鼠标滚轮直接上下滚动、点击 `▲ / ▼` 翻页及右侧滚动条指示，并提供「展开全部 / 收起」按钮在小窗内平滑扩展至最多 18 行可视区。

## 状态所有权与事件顺序

- **Main（`desktopAssistantMainController`）**：唯一持有独立助手目录解析、当前独立会话绑定代次（`bindingGeneration`）、`resetSession` 重置逻辑、主题/语言推送及向主窗口广播 `SettingsChanged`。
- **Local Host（`desktopAssistantHostBridge`）**：唯一负责读取 `IModelSelectionService` 目录与 `ISettingService` 中的 `desktopAssistant.modelSelection`、校验并持久化 `assistant.selectModel`、创建独立会话、执行 `sendText`（透传最新 `modelSelection`）与回传会话进度/审批。
- **Rust 小窗（`lcode-dive`）**：无业务持久状态、零凭据/零网络，仅渲染主机下发的 `modelOptions` 与当前模型芯片，发送 `assistant.selectModel` / `assistant.resetSession` / `assistant.navigate`。

## 验收场景

1. 主窗口处于远端 SSH 工作区或无本地工作区时，点击侧边栏桌面助手或全局快捷键仍可正常唤起并执行指令。
2. 桌面助手运行期间，主窗口切换项目标签页或切换代码会话，桌面助手不重绑、不断麦、不丢任务，仅同步最新主题与语言。
3. 打开「设置 → 桌面助手」（无论当前是否有本地工作区或是否处于远端标签），专属模型行清晰显示带边框下拉选择框、当前模型名或「跟随 LCode 默认模型」、完整供应商/模型菜单及「管理供应商」入口。
4. 点击 Rust 悬浮小窗展开面板底部的模型芯片，在小窗内直接展开模型选择列表（不与原生输入框重叠），可直接点选「跟随 LCode 全局默认」或任意已配置模型，选中后立即生效并同步回设置页；点击底部「管理模型供应商 ↗」可唤起主窗口直达模型供应商设置。
5. 点击展开面板「`+` 新对话」后，当前进度清空，下一句自动在全新独立会话中执行。
6. 桌面助手发送的所有轮次（含“继续”）统一附带简洁执行纪律（禁刷 `TodoWrite`、禁写 PowerShell/user32 注入脚本、优先网页直达）。

## 小窗完整模型目录和视觉筛选

小窗以当前 Local Host 的模型选择视图为唯一来源，按主会话候选规则列出所有可选供应商与模型。供应商管理中的空配置、禁用项、无可选模型的连接不作为可执行选项。按 providerId 与 modelId 组合识别，保留不同供应商下的同名模型。原生视觉标记复用主会话的展示规则，不把服务端图片桥接视为原生视觉。设置侧变更沿用原有变更订阅刷新，选择时再核实可用性，目录不可用或条目已删除时不保存未知选择。小窗可以立即预览所选名称，当前选择被拒绝时恢复最近确认的模型并提示，迟到回执不能覆盖新选择或新配置。管理入口与跟随默认仍保持可用，不传凭据和内部配置。

```text
Host getView → Main 按绑定与配置修订号复核 → configSummary → 同修订号目录分片
  → Rust 按 bindingId、bindingGeneration、configRevision、offset 收齐 → 一次替换目录
  → 全部 / 切换供应商 / 仅视觉 → 原始索引 → selectModel → Host 校验及写回 → 配置刷新
```

- 新版 Rust 组件 0.4.0 在原 v1 桥上接收可选 supportsVisionInput: true 与 host.modelCatalogPage。控制帧仍为 64 KiB。目录适合单帧时沿用内联 modelOptions；超过 48 项或超出字节预算则先发不带目录的配置，再发送各不超过 48 项的分片。分片带绑定、configRevision、offset、last、modelOptions，不重发语音和权限。每次最多接收 65536 条，超出时拒绝整次目录，不能静默发布截断版本。老组件只接收不含新字段、满足原有条数和字节限制的兼容摘要。
- 新修订号废弃旧的未完成目录，旧绑定、迟到、乱序和重复分片不能拼接或覆盖已完成目录。新绑定清空旧目录。单次刷新期间保留同绑定上次完整目录。选择、滚轮、翻页和行高按筛选后的结果计算，点击始终使用原始条目身份。默认显示全部，可切换供应商并只看视觉；视觉选项有明确标记，空筛选可直接恢复。保留中英文、原主题和窗口内操作。
- 验收覆盖首家超过 48 项、末家同名视觉模型、长中文名、跨帧、旧端兼容、晚到刷新、空结果、切换供应商、清除筛选和选择校验。无持久化目录、无新增模型执行器，不更改主会话或手机的选择行为。
