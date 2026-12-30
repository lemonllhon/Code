export const computerUseDiagnosticsEnUS = {
  "chat.cua.takeover.scope": "Computer Use",
  "chat.cua.takeover.ready": "Stop and take over",
  "chat.cua.takeover.stopping": "Stopping…",
  "chat.cua.takeover.released": "Keyboard and mouse released for this session",
  "chat.cua.takeover.unknown": "Keyboard and mouse release unconfirmed",
  "chat.cua.outcome.confirmed": "Action confirmed",
  "chat.cua.outcome.unconfirmed": "Action unconfirmed",
  "chat.cua.outcome.not_executed": "Action not performed",
  "settings.computerUse.windowTest.verifyButton": "Test input in a separate window",
  "settings.computerUse.windowTest.stop": "Stop test",
  "settings.computerUse.windowTest.testing":
    "Confirm in the desktop dialog. Press Esc in the test window to stop.",
  "settings.computerUse.windowTest.cancelled": "Input test cancelled.",
  "settings.computerUse.windowTest.oldHelper":
    "This helper does not support safe input tests. Update LCode and try again.",
  "settings.computerUse.windowTest.verifyFailed":
    "Input could not be verified. Keep the test window active and check desktop permissions.",
  "settings.computerUse.windowTest.successInput": "Verified real input in the test window.",
  "settings.computerUse.windowTest.verified": "Verified",
  "settings.computerUse.windowTest.verifiedNote":
    "Only verified items were observed in the test window. Other items show interface readiness or declared capabilities.",
  "settings.computerUse.windowTest.releaseUnknown":
    "Could not confirm that input was released. Check the keyboard and pointer before continuing.",
  "settings.computerUse.windowTest.label": "Desktop diagnostics",
  "settings.computerUse.windowTest.captureButton": "Test window capture",
  "settings.computerUse.windowTest.privacy":
    "Checks run locally. Only Test window capture takes a single image of an LCode window. No image is saved or uploaded.",
  "settings.computerUse.windowTest.helper": "Helper",
  "settings.computerUse.windowTest.legacy": "Version not reported",
  "settings.computerUse.windowTest.permission":
    "Permission not granted. Check Accessibility and Screen Recording below.",
  "settings.computerUse.windowTest.noDisplay":
    "No display session. Start LCode from an X11 or Wayland desktop.",
  "settings.computerUse.windowTest.x11":
    "X11 is selected but DISPLAY is unavailable. Check your desktop session.",
  "settings.computerUse.windowTest.backend":
    "Invalid input backend. Check XA11Y_LINUX_INPUT_BACKEND.",
  "settings.computerUse.windowTest.uinput":
    "Wayland requires write access to /dev/uinput. Ask your administrator to check your device permissions.",
  "settings.computerUse.windowTest.atspi":
    "Accessibility information is unavailable. Check the AT-SPI service in your desktop session.",
  "settings.computerUse.windowTest.inputFailed":
    "Input initialization failed. Check the display session and input device permissions.",
  "settings.computerUse.windowTest.nativeFailed":
    "The native module could not load. Check the installer architecture and system dependencies.",
  "settings.computerUse.windowTest.screenshot": "Window capture",
  "settings.computerUse.windowTest.keyboard": "Keyboard",
  "settings.computerUse.windowTest.pointer": "Pointer",
  "settings.computerUse.windowTest.text": "Text input",
  "settings.computerUse.windowTest.interrupt": "Action cancellation",
  "settings.computerUse.windowTest.preview": "Operation preview",
  "settings.computerUse.windowTest.richPaste": "Rich text paste",
  "settings.computerUse.windowTest.initialized": "Interface ready",
  "settings.computerUse.windowTest.notReady": "Interface unavailable",
  "settings.computerUse.windowTest.untested": "Not tested",
  "settings.computerUse.windowTest.passed": "Passed",
  "settings.computerUse.windowTest.failed": "Failed",
  "settings.computerUse.windowTest.undeclared": "Not reported",
  "settings.computerUse.windowTest.supported": "Supported",
  "settings.computerUse.windowTest.unsupported": "Unsupported",
  "settings.computerUse.windowTest.note":
    "Input checks initialize interfaces without sending key, pointer or text events. Features reported by the helper still require the relevant permissions.",
  "settings.computerUse.windowTest.button": "Test window access",
  "settings.computerUse.windowTest.initial":
    "Check whether Computer Use can read the LCode window on this desktop.",
  "settings.computerUse.windowTest.checking": "Reading the LCode window…",
  "settings.computerUse.windowTest.success": "Verified access to the LCode window.",
  "settings.computerUse.windowTest.unavailable":
    "The window test is unavailable in this workspace.",
  "settings.computerUse.windowTest.helperFailed": "The Computer Use helper could not start.",
  "settings.computerUse.windowTest.windowMissing":
    "No LCode window was found. Open a window and try again.",
  "settings.computerUse.windowTest.readFailed": "The LCode window was found but could not be read.",
};

export const computerUseDiagnosticsZhCN = {
  "chat.cua.takeover.scope": "电脑控制",
  "chat.cua.takeover.ready": "停止并接管",
  "chat.cua.takeover.stopping": "正在停止…",
  "chat.cua.takeover.released": "本会话已释放键鼠",
  "chat.cua.takeover.unknown": "键鼠释放未确认",
  "chat.cua.outcome.confirmed": "操作结果已确认",
  "chat.cua.outcome.unconfirmed": "操作结果未确认",
  "chat.cua.outcome.not_executed": "未执行操作",
  "settings.computerUse.windowTest.verifyButton": "在测试窗口验证输入",
  "settings.computerUse.windowTest.stop": "停止自检",
  "settings.computerUse.windowTest.testing": "请在本机确认。测试窗口内可按 Esc 停止。",
  "settings.computerUse.windowTest.cancelled": "输入自检已取消。",
  "settings.computerUse.windowTest.oldHelper":
    "当前辅助进程不支持安全输入自检。请升级 LCode 后重试。",
  "settings.computerUse.windowTest.verifyFailed":
    "未能验证测试结果。请保持测试窗口在前台，并检查桌面权限。",
  "settings.computerUse.windowTest.successInput": "已验证测试窗口的真实输入。",
  "settings.computerUse.windowTest.verified": "实测通过",
  "settings.computerUse.windowTest.verifiedNote":
    "只有标记为“实测通过”的项目验证了实际效果。其余项目显示接口状态或声明的能力。",
  "settings.computerUse.windowTest.releaseUnknown": "未能确认键鼠已释放。请先检查键盘和鼠标状态。",
  "settings.computerUse.windowTest.label": "桌面能力检测",
  "settings.computerUse.windowTest.captureButton": "检测窗口截图",
  "settings.computerUse.windowTest.privacy":
    "检测只在本机进行。仅“检测窗口截图”会截取一次 LCode 窗口，图像不会保存或上传。",
  "settings.computerUse.windowTest.helper": "辅助进程",
  "settings.computerUse.windowTest.legacy": "未声明版本",
  "settings.computerUse.windowTest.permission":
    "未授权。请先在下方分别检查辅助功能和屏幕录制权限。",
  "settings.computerUse.windowTest.noDisplay":
    "没有可用的图形会话。请从 X11 或 Wayland 桌面启动 LCode。",
  "settings.computerUse.windowTest.x11": "已选择 X11，但 DISPLAY 不可用。请检查当前桌面会话。",
  "settings.computerUse.windowTest.backend": "输入后端设置无效。请检查 XA11Y_LINUX_INPUT_BACKEND。",
  "settings.computerUse.windowTest.uinput":
    "Wayland 输入需要 /dev/uinput 写入权限。请联系管理员检查当前用户的设备权限。",
  "settings.computerUse.windowTest.atspi": "无法读取无障碍信息。请检查桌面会话的 AT-SPI 服务。",
  "settings.computerUse.windowTest.inputFailed":
    "无法初始化输入接口。请检查当前图形会话和输入设备权限。",
  "settings.computerUse.windowTest.nativeFailed": "原生组件加载失败。请检查安装包架构和系统依赖。",
  "settings.computerUse.windowTest.screenshot": "窗口截图",
  "settings.computerUse.windowTest.keyboard": "键盘",
  "settings.computerUse.windowTest.pointer": "鼠标",
  "settings.computerUse.windowTest.text": "文字输入",
  "settings.computerUse.windowTest.interrupt": "中断操作",
  "settings.computerUse.windowTest.preview": "操作预览",
  "settings.computerUse.windowTest.richPaste": "富文本粘贴",
  "settings.computerUse.windowTest.initialized": "接口就绪",
  "settings.computerUse.windowTest.notReady": "接口不可用",
  "settings.computerUse.windowTest.untested": "未检测",
  "settings.computerUse.windowTest.passed": "检测通过",
  "settings.computerUse.windowTest.failed": "检测失败",
  "settings.computerUse.windowTest.undeclared": "未声明",
  "settings.computerUse.windowTest.supported": "支持",
  "settings.computerUse.windowTest.unsupported": "不支持",
  "settings.computerUse.windowTest.note":
    "输入检测只检查接口能否初始化，不会实际发送键鼠事件或输入文字。辅助进程声明支持的功能仍需相应权限。",
  "settings.computerUse.windowTest.button": "测试窗口读取",
  "settings.computerUse.windowTest.initial": "检查电脑控制能否读取本机的 LCode 窗口。",
  "settings.computerUse.windowTest.checking": "正在读取 LCode 窗口…",
  "settings.computerUse.windowTest.success": "已验证可以读取 LCode 窗口。",
  "settings.computerUse.windowTest.unavailable": "当前工作区无法执行窗口读取测试。",
  "settings.computerUse.windowTest.helperFailed": "电脑控制辅助进程启动失败。",
  "settings.computerUse.windowTest.windowMissing": "没有找到 LCode 窗口。请打开窗口后重试。",
  "settings.computerUse.windowTest.readFailed": "已找到 LCode 窗口，但读取失败。",
} satisfies Record<keyof typeof computerUseDiagnosticsEnUS, string>;
