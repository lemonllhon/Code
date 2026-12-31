export const desktopAssistantZhCN = {
  "settings.desktopAssistant.title": "桌面助手",
  "settings.desktopAssistant.subtitle":
    "独立运行的 Rust 悬浮小窗，不绑定主窗口任何项目或会话，完整复用 LCode 的模型、技能、语音与电脑控制能力。",
  "settings.desktopAssistant.model.title": "专属模型（供应商 / 模型）",
  "settings.desktopAssistant.model.description":
    "为独立桌面助手单独指定供应商和模型；不选时默认跟随 LCode 全局模型。",
  "settings.desktopAssistant.model.inherit": "跟随 LCode 默认模型",
  "settings.desktopAssistant.model.manageProviders": "管理供应商",
  "settings.desktopAssistant.group.display.title": "启用与显示",
  "settings.desktopAssistant.group.display.description":
    "仅保存助手特有的展示与窗口行为；长期模型、语音和权限配置继续由原设置页面负责。",
  "settings.desktopAssistant.enabled.title": "开启桌面助手",
  "settings.desktopAssistant.enabled.description":
    "允许从本机桌面窗口唤起独立 Rust 小窗；关闭时不会影响原会话、语音资产与模型配置。",
  "settings.desktopAssistant.showSidebar.title": "显示侧边栏入口",
  "settings.desktopAssistant.showSidebar.description":
    "在左下角远程控制按钮前显示桌面助手入口；隐藏后仍可随时在此重新开启。",
  "settings.desktopAssistant.placement.title": "窗口位置",
  "settings.desktopAssistant.placement.description": "选择小窗默认停靠或自由悬浮方式。",
  "settings.desktopAssistant.placement.top": "顶部停靠",
  "settings.desktopAssistant.placement.bottom": "底部停靠",
  "settings.desktopAssistant.placement.floating": "自由悬浮",
  "settings.desktopAssistant.alwaysOnTop.title": "窗口置顶",
  "settings.desktopAssistant.alwaysOnTop.description":
    "保持悬浮小窗位于其他应用窗口上方，执行电脑操作时随时可点接管。",
  "settings.desktopAssistant.detail.title": "进度详略",
  "settings.desktopAssistant.detail.description": "控制展开态是否同时展示当前模型与语音通道摘要。",
  "settings.desktopAssistant.detail.compact": "紧凑",
  "settings.desktopAssistant.detail.detailed": "详细",
  "settings.desktopAssistant.voiceAutoSubmit.title": "语音自动发送",
  "settings.desktopAssistant.voiceAutoSubmit.description":
    "说完后直接发送，必要操作仍需确认。关闭后只写入小窗草稿。",
  "settings.desktopAssistant.smoothActionMode.title": "顺滑执行模式（分级风控）",
  "settings.desktopAssistant.smoothActionMode.description":
    "只读观察与低危操作自动识别当前窗口/指针目标直出；发送、删除、付款与密码框仍强拦截并在灵动岛原地确认。",
  "settings.desktopAssistant.vadSilenceAutoStop.title": "停顿自动断句（VAD）",
  "settings.desktopAssistant.vadSilenceAutoStop.description":
    "与语音自动发送一起开启时可连续对话，执行中也能插话。说“停止”可打断操作，说“结束对话”可关麦。关闭此项后需手动结束每次录音。",
  "settings.desktopAssistant.overlayEnabled.title": "屏幕点击穿透视觉指引",
  "settings.desktopAssistant.overlayEnabled.description":
    "电脑操作或指哪问哪时在屏幕展示动画虚拟光标、高亮框与指引箭头（截图时自动隐身，不挡点击）。",
  "settings.desktopAssistant.instance.title": "当前助手实例",
  "settings.desktopAssistant.instance.running": "运行中（PID {pid}）",
  "settings.desktopAssistant.instance.stopped": "未运行",
  "settings.desktopAssistant.instance.starting": "正在启动…",
  "settings.desktopAssistant.instance.error": "最近启动失败",
  "settings.desktopAssistant.action.open": "唤起小窗",
  "settings.desktopAssistant.action.focus": "聚焦小窗",
  "settings.desktopAssistant.action.close": "关闭小窗",
  "settings.desktopAssistant.action.manage": "管理",
  "settings.desktopAssistant.group.capabilities.title": "已连接的能力",
  "settings.desktopAssistant.group.capabilities.description":
    "只读展示当前已复用的 LCode 能力；点击「管理」直接跳转到对应原设置页面。",
  "settings.desktopAssistant.cap.model.title": "当前会话模型",
  "settings.desktopAssistant.cap.model.default": "沿用当前会话或全局默认配置",
  "settings.desktopAssistant.cap.voice.title": "语音输入",
  "settings.desktopAssistant.cap.voice.ready": "首选：{primary} · 备用 {fallbacks} 个",
  "settings.desktopAssistant.cap.voice.readyNoFallback": "首选：{primary} · 离线可用",
  "settings.desktopAssistant.cap.voice.disabled": "未开启语音输入（仍可打字提问）",
  "settings.desktopAssistant.cap.voice.unconfigured": "尚未配置通过检测的语音通道",
  "settings.desktopAssistant.cap.cua.title": "电脑控制",
  "settings.desktopAssistant.cap.cua.enabled": "已启用 · 小窗可同步状态并随时接管",
  "settings.desktopAssistant.cap.cua.disabled": "未开启 · 仍可进行纯文本「问一问」",
  "settings.desktopAssistant.cap.browser.title": "浏览器控制",
  "settings.desktopAssistant.cap.browser.summary": "沿用 LCode 现有浏览器控制设置",
  "settings.desktopAssistant.cap.shortcuts.title": "键盘快捷键",
  "settings.desktopAssistant.cap.shortcuts.summary": "由 LCode 快捷键设置统一管理",
  "settings.desktopAssistant.group.diagnostics.title": "组件与诊断",
  "settings.desktopAssistant.group.diagnostics.description":
    "离线自检组件版本与协议兼容性；诊断记录仅包含分类、耗时与版本，不保存对话或转写原文。",
  "settings.desktopAssistant.component.title": "Rust 组件状态",
  "settings.desktopAssistant.component.ready": "就绪 · v{version} · 协议 v{protocol}",
  "settings.desktopAssistant.component.missing": "未找到组件二进制（不影响原会话使用）",
  "settings.desktopAssistant.component.incompatible": "组件协议或安全边界不兼容",
  "settings.desktopAssistant.component.error": "组件离线自检失败",
  "settings.desktopAssistant.component.recheck": "重新检测",
  "settings.desktopAssistant.component.checking": "检测中…",
  "settings.desktopAssistant.component.repair": "修复组件",
  "settings.desktopAssistant.component.rollback": "回退上一版本",
  "settings.desktopAssistant.component.managing": "处理中…",
  "settings.desktopAssistant.component.deferredBusy": "当前任务结束后自动完成组件更新",
  "settings.desktopAssistant.component.sizeKb": "{kb} KB",
  "settings.desktopAssistant.bounds.recover": "重置到主屏可见区",
  "settings.desktopAssistant.bounds.recoveredNotice": "已自动恢复到主屏可见区域",
  "settings.desktopAssistant.platform.title": "跨平台支持与降级说明",
  "settings.desktopAssistant.platform.summary": "{os} ({arch}) · 显示后端：{displayServer}",
  "settings.desktopAssistant.platform.fullReady": "当前平台能力完整，无降级项",
  "settings.desktopAssistant.degradation.native_window_unavailable":
    "当前平台构建仅启用受控桥接模式，原生悬浮窗不可用",
  "settings.desktopAssistant.degradation.wayland_pointer_restricted":
    "Wayland 限制了跨应用指针上下文读取，已降级为受控模式",
  "settings.desktopAssistant.degradation.wayland_positioning_restricted":
    "Wayland 限制了跨应用窗口定位与置顶，已按降级能力运行",
  "settings.desktopAssistant.degradation.screen_recording_denied":
    "缺少屏幕录制权限，「问一问」与语音输入不受影响",
  "settings.desktopAssistant.degradation.accessibility_denied":
    "缺少辅助功能权限，操作目标预览与电脑控制已停用，「问一问」不受影响",
  "settings.desktopAssistant.degradation.helper_legacy_incompatible":
    "旧版电脑控制 Helper 缺少必要能力，仅保留纯文本「问一问」",
  "settings.desktopAssistant.degradation.shortcut_conflict":
    "部分系统全局快捷键已被占用，可在快捷键设置中调整",
  "settings.desktopAssistant.degradation.component_missing":
    "未安装本地 Rust 组件，原会话与普通能力不受影响",
  "settings.desktopAssistant.degradation.component_incompatible":
    "本地 Rust 组件未通过离线安全自检，已阻止启动",
  "settings.desktopAssistant.degradation.push_to_talk_degraded_to_toggle":
    "按语音快捷键开始，再按一次结束。连续对话中会丢弃尚未定稿的语音。",
  "settings.desktopAssistant.metrics.title": "启动与状态计数（仅元数据）",
  "settings.desktopAssistant.metrics.summary":
    "冷启 {cold} · 热启 {warm} · 未知态 {unknown} · 超时 {timeout}",
  "settings.desktopAssistant.metrics.na": "—",
  "settings.desktopAssistant.ownerWindow.title": "所属主窗口与采音租约",
  "settings.desktopAssistant.ownerWindow.bound": "已绑定主窗口 #{windowId}（代次 {generation}）",
  "settings.desktopAssistant.ownerWindow.unbound": "当前未绑定主窗口",
  "settings.desktopAssistant.audioLease.idle": "麦克风空闲",
  "settings.desktopAssistant.audioLease.assistant": "麦克风占用：桌面助手",
  "settings.desktopAssistant.audioLease.mainWindow": "麦克风占用：主窗口",
  "settings.desktopAssistant.diagnostics.title": "最近诊断记录",
  "settings.desktopAssistant.diagnostics.empty": "暂无诊断记录",
  "settings.desktopAssistant.diagnostics.row": "{category} · {code}",
  "settings.desktopAssistant.diagnostics.duration": "{ms} ms",
  "desktopAssistant.sidebar.tooltip.ready": "桌面助手（LCode Dive）",
  "desktopAssistant.sidebar.tooltip.running": "桌面助手 · 运行中",
  "desktopAssistant.sidebar.tooltip.missing": "桌面助手 · 需要检查组件",
  "desktopAssistant.sidebar.tooltip.remoteOnlyLocal": "桌面助手仅支持本机工作区",
  "desktopAssistant.sidebar.popover.title": "桌面助手",
  "desktopAssistant.sidebar.popover.missingDesc":
    "尚未检测到兼容的本地 Rust 助手组件（lcode-dive），请构建或安装后重新检测；原会话不受影响。",
  "desktopAssistant.sidebar.popover.incompatibleDesc":
    "检测到组件版本不兼容或未通过零执行器自检，已阻止启动以保护本机执行安全。",
  "desktopAssistant.sidebar.popover.remoteDesc":
    "当前处于远端工作区（SSH / WSL / Docker）。桌面助手仅支持本机工作区会话。",
  "desktopAssistant.sidebar.popover.disabledDesc": "桌面助手已在设置中关闭，开启后即可一键唤起。",
  "desktopAssistant.sidebar.popover.openSettings": "打开桌面助手设置",
  "desktopAssistant.toast.opened": "已唤起桌面助手",
  "desktopAssistant.toast.rebound": "已将桌面助手切换到当前本地会话",
  "desktopAssistant.toast.localOnly": "桌面助手仅支持本机工作区，无法绑定远端会话",
  "desktopAssistant.toast.launchFailed": "无法启动桌面助手：{error}",
  "desktopAssistant.toast.componentApplied": "桌面助手组件已校验并应用",
  "desktopAssistant.toast.componentDeferred": "助手当前忙碌，组件更新将在空闲后自动生效",
  "desktopAssistant.toast.componentRolledBack": "已回退到上一个可用组件版本",
  "desktopAssistant.toast.componentFailed": "组件管理操作失败：{reason}",
  "desktopAssistant.toast.boundsRecovered": "已将小窗恢复到主屏可见区域",
  "voiceInput.composer.error.busy": "麦克风正被其他窗口或桌面助手占用，请先结束另一处录音",
  "settings.shortcuts.command.summonDesktopAssistant": "唤起桌面助手（系统全局）",
  "settings.shortcuts.command.desktopAssistantVoiceInput": "桌面助手语音输入（系统全局）",
  "settings.shortcuts.command.desktopAssistantTakeOver": "桌面助手快速接管电脑（系统全局）",
};

export const desktopAssistantEnUS: Record<keyof typeof desktopAssistantZhCN, string> = {
  "settings.desktopAssistant.title": "Desktop assistant",
  "settings.desktopAssistant.subtitle":
    "Standalone Rust floating companion decoupled from workspace sessions while reusing LCode models, skills, voice input, and Computer Use.",
  "settings.desktopAssistant.model.title": "Assistant model (provider / model)",
  "settings.desktopAssistant.model.description":
    "Choose a dedicated provider and model for the desktop assistant, or follow LCode's default model.",
  "settings.desktopAssistant.model.inherit": "Follow LCode default model",
  "settings.desktopAssistant.model.manageProviders": "Providers",
  "settings.desktopAssistant.group.display.title": "Enable & display",
  "settings.desktopAssistant.group.display.description":
    "Stores assistant-specific window preferences only. Models, voice, and permissions remain owned by LCode settings.",
  "settings.desktopAssistant.enabled.title": "Enable desktop assistant",
  "settings.desktopAssistant.enabled.description":
    "Allow launching the local Rust floating window from desktop windows. Disabling keeps sessions, voice assets, and model settings intact.",
  "settings.desktopAssistant.showSidebar.title": "Show sidebar entry",
  "settings.desktopAssistant.showSidebar.description":
    "Display the desktop assistant icon before Remote Control in the sidebar footer. You can always re-enable it here.",
  "settings.desktopAssistant.placement.title": "Window placement",
  "settings.desktopAssistant.placement.description":
    "Choose whether the floating window docks to the top, bottom, or floats freely.",
  "settings.desktopAssistant.placement.top": "Top dock",
  "settings.desktopAssistant.placement.bottom": "Bottom dock",
  "settings.desktopAssistant.placement.floating": "Floating",
  "settings.desktopAssistant.alwaysOnTop.title": "Always on top",
  "settings.desktopAssistant.alwaysOnTop.description":
    "Keep the floating window above other apps so Computer Use takeover stays reachable.",
  "settings.desktopAssistant.detail.title": "Progress detail",
  "settings.desktopAssistant.detail.description":
    "Choose whether the expanded window also shows current model and voice channel summaries.",
  "settings.desktopAssistant.detail.compact": "Compact",
  "settings.desktopAssistant.detail.detailed": "Detailed",
  "settings.desktopAssistant.voiceAutoSubmit.title": "Auto-submit after dictation",
  "settings.desktopAssistant.voiceAutoSubmit.description":
    "Send finalized speech directly to the assistant; disable to keep text in the draft box first.",
  "settings.desktopAssistant.smoothActionMode.title": "Smooth action mode (tiered safety)",
  "settings.desktopAssistant.smoothActionMode.description":
    "Auto-resolve foreground/pointer targets for read-only and low-risk actions; passwords and high-risk approvals stay strictly gated inline.",
  "settings.desktopAssistant.vadSilenceAutoStop.title": "Split speech at pauses (local VAD)",
  "settings.desktopAssistant.vadSilenceAutoStop.description":
    "Enable with auto-submit for continuous conversation. Say “stop” to interrupt a task or “stop listening” to turn off the mic. When off, end each recording manually.",
  "settings.desktopAssistant.overlayEnabled.title": "Click-through screen visual cues",
  "settings.desktopAssistant.overlayEnabled.description":
    "Show an animated virtual cursor, highlight boxes, and guide arrows during Computer Use (hidden from captures, never steals clicks).",
  "settings.desktopAssistant.instance.title": "Assistant instance",
  "settings.desktopAssistant.instance.running": "Running (PID {pid})",
  "settings.desktopAssistant.instance.stopped": "Stopped",
  "settings.desktopAssistant.instance.starting": "Starting...",
  "settings.desktopAssistant.instance.error": "Last launch failed",
  "settings.desktopAssistant.action.open": "Open assistant",
  "settings.desktopAssistant.action.focus": "Focus assistant",
  "settings.desktopAssistant.action.close": "Close assistant",
  "settings.desktopAssistant.action.manage": "Manage",
  "settings.desktopAssistant.group.capabilities.title": "Connected capabilities",
  "settings.desktopAssistant.group.capabilities.description":
    "Read-only summary of reused LCode capabilities. Click Manage to open the authoritative settings page.",
  "settings.desktopAssistant.cap.model.title": "Session model",
  "settings.desktopAssistant.cap.model.default": "Follows active session or global default",
  "settings.desktopAssistant.cap.voice.title": "Voice input",
  "settings.desktopAssistant.cap.voice.ready": "Primary: {primary} · {fallbacks} fallback(s)",
  "settings.desktopAssistant.cap.voice.readyNoFallback": "Primary: {primary} · Ready",
  "settings.desktopAssistant.cap.voice.disabled": "Voice input disabled (typing still works)",
  "settings.desktopAssistant.cap.voice.unconfigured": "No tested voice channel configured",
  "settings.desktopAssistant.cap.cua.title": "Computer use",
  "settings.desktopAssistant.cap.cua.enabled": "Enabled · Assistant syncs status & takeover",
  "settings.desktopAssistant.cap.cua.disabled": "Disabled · Text Ask mode remains available",
  "settings.desktopAssistant.cap.browser.title": "Browser control",
  "settings.desktopAssistant.cap.browser.summary": "Reuses existing LCode browser control settings",
  "settings.desktopAssistant.cap.shortcuts.title": "Keyboard shortcuts",
  "settings.desktopAssistant.cap.shortcuts.summary": "Managed in LCode keyboard shortcuts",
  "settings.desktopAssistant.group.diagnostics.title": "Component & diagnostics",
  "settings.desktopAssistant.group.diagnostics.description":
    "Offline binary and protocol check. Diagnostics record categories, durations, and versions only — never transcripts or prompts.",
  "settings.desktopAssistant.component.title": "Rust component status",
  "settings.desktopAssistant.component.ready": "Ready · v{version} · protocol v{protocol}",
  "settings.desktopAssistant.component.missing": "Component binary not found (sessions unaffected)",
  "settings.desktopAssistant.component.incompatible": "Incompatible protocol or boundary violation",
  "settings.desktopAssistant.component.error": "Offline self-check failed",
  "settings.desktopAssistant.component.recheck": "Re-check",
  "settings.desktopAssistant.component.checking": "Checking...",
  "settings.desktopAssistant.component.repair": "Repair",
  "settings.desktopAssistant.component.rollback": "Roll back",
  "settings.desktopAssistant.component.managing": "Working...",
  "settings.desktopAssistant.component.deferredBusy": "Component update deferred until idle",
  "settings.desktopAssistant.component.sizeKb": "{kb} KB",
  "settings.desktopAssistant.bounds.recover": "Reset to visible screen",
  "settings.desktopAssistant.bounds.recoveredNotice": "Recovered onto primary visible display",
  "settings.desktopAssistant.platform.title": "Platform support & degradations",
  "settings.desktopAssistant.platform.summary": "{os} ({arch}) · Display: {displayServer}",
  "settings.desktopAssistant.platform.fullReady": "All capabilities ready on this platform",
  "settings.desktopAssistant.degradation.native_window_unavailable":
    "Native floating window unavailable on this platform build; bridge mode active",
  "settings.desktopAssistant.degradation.wayland_pointer_restricted":
    "Wayland restricts cross-app pointer inspection; running in degraded mode",
  "settings.desktopAssistant.degradation.wayland_positioning_restricted":
    "Wayland restricts cross-app window positioning and always-on-top",
  "settings.desktopAssistant.degradation.screen_recording_denied":
    "Screen Recording permission missing; Ask and voice input remain available",
  "settings.desktopAssistant.degradation.accessibility_denied":
    "Accessibility permission missing; target preview and Act disabled while Ask remains available",
  "settings.desktopAssistant.degradation.helper_legacy_incompatible":
    "Legacy Computer Use Helper lacks required capabilities; text Ask mode remains available",
  "settings.desktopAssistant.degradation.shortcut_conflict":
    "One or more global shortcuts conflicted; customize them in Keyboard Shortcuts",
  "settings.desktopAssistant.degradation.component_missing":
    "Local Rust component is missing; normal sessions remain unaffected",
  "settings.desktopAssistant.degradation.component_incompatible":
    "Local Rust component failed offline self-check and was blocked",
  "settings.desktopAssistant.degradation.push_to_talk_degraded_to_toggle":
    "Use the voice shortcut to start or stop. Ending continuous listening discards unfinished speech.",
  "settings.desktopAssistant.metrics.title": "Launch & outcome metrics (metadata only)",
  "settings.desktopAssistant.metrics.summary":
    "Cold {cold} · Warm {warm} · Unknown {unknown} · Timeout {timeout}",
  "settings.desktopAssistant.metrics.na": "—",
  "settings.desktopAssistant.ownerWindow.title": "Owner window & mic lease",
  "settings.desktopAssistant.ownerWindow.bound": "Bound to window #{windowId} (gen {generation})",
  "settings.desktopAssistant.ownerWindow.unbound": "No window currently bound",
  "settings.desktopAssistant.audioLease.idle": "Microphone idle",
  "settings.desktopAssistant.audioLease.assistant": "Mic held by: Desktop assistant",
  "settings.desktopAssistant.audioLease.mainWindow": "Mic held by: Main window",
  "settings.desktopAssistant.diagnostics.title": "Recent diagnostics",
  "settings.desktopAssistant.diagnostics.empty": "No diagnostics recorded yet",
  "settings.desktopAssistant.diagnostics.row": "{category} · {code}",
  "settings.desktopAssistant.diagnostics.duration": "{ms} ms",
  "desktopAssistant.sidebar.tooltip.ready": "Desktop assistant (LCode Dive)",
  "desktopAssistant.sidebar.tooltip.running": "Desktop assistant · Running",
  "desktopAssistant.sidebar.tooltip.missing": "Desktop assistant · Component check required",
  "desktopAssistant.sidebar.tooltip.remoteOnlyLocal":
    "Desktop assistant is available for local workspaces only",
  "desktopAssistant.sidebar.popover.title": "Desktop assistant",
  "desktopAssistant.sidebar.popover.missingDesc":
    "No compatible local Rust assistant component (lcode-dive) was found. Build or install it, then re-check. Normal sessions are unaffected.",
  "desktopAssistant.sidebar.popover.incompatibleDesc":
    "The component failed protocol version or zero-executor self-check and was blocked for safety.",
  "desktopAssistant.sidebar.popover.remoteDesc":
    "You are currently in a remote workspace (SSH / WSL / Docker). Desktop assistant binds only to local workspaces.",
  "desktopAssistant.sidebar.popover.disabledDesc":
    "Desktop assistant is turned off in Settings. Enable it to summon the floating window.",
  "desktopAssistant.sidebar.popover.openSettings": "Open desktop assistant settings",
  "desktopAssistant.toast.opened": "Desktop assistant opened",
  "desktopAssistant.toast.rebound": "Desktop assistant switched to current local session",
  "desktopAssistant.toast.localOnly": "Desktop assistant only supports local workspaces",
  "desktopAssistant.toast.launchFailed": "Unable to start desktop assistant: {error}",
  "desktopAssistant.toast.componentApplied": "Desktop assistant component verified and applied",
  "desktopAssistant.toast.componentDeferred":
    "Assistant is busy; component update will apply once idle",
  "desktopAssistant.toast.componentRolledBack": "Rolled back to previous healthy component version",
  "desktopAssistant.toast.componentFailed": "Component operation failed: {reason}",
  "desktopAssistant.toast.boundsRecovered": "Floating window reset to the visible primary screen",
  "voiceInput.composer.error.busy": "Microphone is busy in another window or the desktop assistant",
  "settings.shortcuts.command.summonDesktopAssistant": "Summon desktop assistant (system-wide)",
  "settings.shortcuts.command.desktopAssistantVoiceInput":
    "Desktop assistant voice dictation (system-wide)",
  "settings.shortcuts.command.desktopAssistantTakeOver":
    "Desktop assistant quick takeover (system-wide)",
};
