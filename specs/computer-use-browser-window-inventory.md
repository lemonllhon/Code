# 关闭其他标签页时的后台浏览器选窗

Windows 本机桌面助手收到明确指定后台浏览器的请求时，可以只查询浏览器元数据。该查询只提供候选窗口，不能授权点击。普通前台查询、手动预览、远程会话和手机回放不变。

```text
桌面助手 → ICuaPermissionService.listTargetWindows(workspacePath, workspaceIdentity,
              { foregroundOnly: false, backgroundBrowserOnly: true })
         → 本地 Host 核验权限和平台 → Helper 列应用 → 按浏览器 PID 列窗口
         → Host 核对完整性并标记 backgroundTabCandidate → 释放只读会话
         → 桌面助手根据指令唯一选窗 → SDK 和 Helper 再核验原生标签与权限
```

## 契约

- Local Host 只在上述显式查询返回 `backgroundTabCandidate: true`。查询只读取本机活动标志、应用名、PID、窗口 ID、标题和几何等窗口元数据，不截图、不读取控件、不激活窗口，不缓存或重放结果。窗口几何不传给桌面助手。
- 排除自身、非浏览器、活动应用和已隐藏、最小化、无几何的窗口。实际 Chrome 同一 PID 下可能同时存在有几何的页面窗口和报告 `onscreen: true` 但 `bounds: null` 的辅助窗口，后者不可作为目标。仅返回明确在屏幕上、未聚焦、确有正宽高和有效原生窗口 ID、标题非空且未截断的窗口。
- 应用和窗口列表需要完整。先筛选浏览器再应用数量限制。任何相关列表读取失败、候选身份冲突、缺失关键证据均拒绝整次查询。超出候选上限返回歧义，不以截断的列表推断唯一。非 Windows 或查询选项冲突时不提供后台候选。
- 仅当桌面助手确认唯一匹配窗口后，SDK 才可向支持受管后台标签操作的 Helper 请求动作。SDK 和 Helper 独立复核窗口、选中页和按钮，旧 Helper 不回退到全局键鼠。

## 验收

覆盖超过 16 个无关应用、同进程有边界和空边界窗口、多个有效目标、隐藏或最小化窗口、列表错误、伪造或重复身份、缺失焦点与标题、非 Windows 和通用查询协议兼容。测试只允许 `list_apps`、`list_windows` 以及会话清理。
