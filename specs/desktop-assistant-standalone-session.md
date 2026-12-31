# LCode Dive 独立桌面会话与专属模型规范

## 目标

让桌面助手（LCode Dive）像 BUADive / SayHand 一样**脱离主窗口具体项目与代码会话独立运行**，同时 **100% 复用 LCode 唯一配置源与 Local Host 能力底座**（模型/账号、Skills、MCP、Computer Use、Browser Use、语音 ASR、L2 高危审批），不再污染代码会话，也不会因主窗口切项目/切会话/切远端 SSH 而断连或不可用。

## 产品规则

1. **独立工作目录与会话隔离**
   - 桌面助手默认绑定至专属本地目录 `~/.lcode/desktop-assistant`（Main 进程首次使用时自动创建），不将其加入主窗口侧边栏工作区列表。
   - 主窗口切换工作区、切换对话、或打开 SSH/WSL 远端工作区时，**桌面助手保持运行且不重绑、不停麦**；`syncWindowContext` 仅向桌面助手同步 `theme` / `themeTokens` 与 `locale`。
   - 侧边栏入口与「设置 → 桌面助手」启动按钮在远端工作区下同样可用（仅保留「助手已关闭 / 组件缺失」等本地组件门禁，不再拦截远端工作区）。
   - 点小窗「主窗口」按钮唤起 LCode 主窗口；存在待处理审批时聚焦审批卡片。

2. **轻量会话生命周期（启动即净 + 一键新对话）**
   - 每次启动桌面助手进程默认以 `draft-local-session` 起步，首句输入/说话时通过 Local Host 按需创建独立会话。
   - 展开面板右上角提供轻量「`+` 新对话」按钮：点击后发送 `assistant.resetSession`（或重置当前绑定会话为 `draft-local-session`），清空小窗进度摘要与待处理草稿外显，下一句即开启全新独立会话，避免上下文滚雪球导致单步推理变慢。

3. **专属模型供应商与模型选择**
   - `desktopAssistantSettingsSchema` 新增可选字段 `modelSelection: modelSelectionSchema.nullable().optional()`：
     - 未设置或为 `null` 时跟随 LCode 全局默认模型；
     - 已设置时在桌面助手创建独立会话（`createSession.config.modelSelection`）时优先应用该模型。
   - 「设置 → 桌面助手」提供专属模型选择器（复用 LCode 统一的供应商/模型注册表 `ModelConfigSelect`），保存后立即通过 `host.configSummary.modelDisplayName` 刷新小窗显示，且在切换模型后新会话生效。
   - Rust 展开面板底部操作条显示轻量模型芯片（展示当前模型名或「选择模型」），点击发送 `assistant.navigate("settings.assistant")` 直达「设置 → 桌面助手」选模型。

## 状态所有权与事件顺序

- **Main（`desktopAssistantMainController`）**：唯一持有独立助手目录解析、当前独立会话绑定代次（`bindingGeneration`）、`resetSession` 重置逻辑与主题/语言推送。
- **Local Host（`desktopAssistantHostBridge`）**：唯一负责读取 `ISettingService` 中的 `desktopAssistant.modelSelection`、创建独立会话、执行 `sendText` 与回传会话进度/审批。
- **Rust 小窗（`lcode-dive`）**：无业务持久状态，仅展示模型芯片、新对话按钮并发送 `assistant.resetSession` / `assistant.navigate`。

## 验收场景

1. 主窗口处于远端 SSH 工作区或无本地工作区时，点击侧边栏桌面助手或全局快捷键仍可正常唤起并执行指令。
2. 桌面助手运行期间，主窗口切换项目标签页或切换代码会话，桌面助手不重绑、不断麦、不丢任务，仅同步最新主题与语言。
3. 在「设置 → 桌面助手」选择指定供应商与模型后，小窗模型芯片同步显示新模型名；点击小窗模型芯片直达「设置 → 桌面助手」。
4. 点击展开面板「`+` 新对话」后，当前进度清空，下一句自动在全新独立会话中执行。
5. 桌面助手发送的所有轮次（含“继续”）统一附带简洁执行纪律（禁刷 `TodoWrite`、禁写 PowerShell/user32 注入脚本、优先网页直达）。
