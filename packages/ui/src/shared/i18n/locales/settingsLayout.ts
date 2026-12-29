import { voiceInputEnUS, voiceInputZhCN } from "./voiceInput.js";

export const settingsLayoutZhCN: Record<string, string> = {
  ...voiceInputZhCN,
  "settings.general.group.languageAndWorkspace": "语言与工作区",
  "settings.general.group.terminalAndSearch": "终端与搜索",
  "settings.general.group.appAndNotifications": "应用与通知",
  "settings.general.group.conversationDisplay": "对话与消息展示",
  "settings.general.group.taskArchiving": "任务归档",
  "settings.general.group.storageAndOnboarding": "存储与引导",
  "settings.configuration.group.defaults": "会话默认配置",
  "settings.configuration.group.executionAndReview": "执行与审核策略",
  "settings.tokenUsageStatusBar.group.display": "状态栏显示",
  "settings.tokenUsageStatusBar.group.metrics": "展示指标",
  "settings.browser.group.control": "控制与登录态",
  "settings.computerUse.group.general": "基础控制",
  "settings.computerUse.group.permissions": "系统权限",
  "settings.remoteControl.group.connection": "连接配置",
  "settings.proxy.library.emptyTitle": "暂无已保存的代理",
  "settings.proxy.library.emptyDescription":
    "粘贴 HTTP、HTTPS 或 SOCKS5 代理地址后即可批量导入并在模型设置中分配。",
  "settings.proxy.library.searchEmpty": "没有匹配当前搜索条件的代理条目。",
};

export const settingsLayoutEnUS: Record<string, string> = {
  ...voiceInputEnUS,
  "settings.general.group.languageAndWorkspace": "Language & Workspace",
  "settings.general.group.terminalAndSearch": "Terminal & Search",
  "settings.general.group.appAndNotifications": "Application & Notifications",
  "settings.general.group.conversationDisplay": "Conversation & Stream Display",
  "settings.general.group.taskArchiving": "Task Archiving",
  "settings.general.group.storageAndOnboarding": "Storage & Onboarding",
  "settings.configuration.group.defaults": "Session Defaults",
  "settings.configuration.group.executionAndReview": "Execution & Review Policy",
  "settings.tokenUsageStatusBar.group.display": "Status Bar Display",
  "settings.tokenUsageStatusBar.group.metrics": "Visible Metrics",
  "settings.browser.group.control": "Browser Control & Sign-in",
  "settings.computerUse.group.general": "General Controls",
  "settings.computerUse.group.permissions": "System Permissions",
  "settings.remoteControl.group.connection": "Connection",
  "settings.proxy.library.emptyTitle": "No saved proxies yet",
  "settings.proxy.library.emptyDescription":
    "Paste HTTP, HTTPS, or SOCKS5 proxy URLs above to import them and assign them in Model Providers.",
  "settings.proxy.library.searchEmpty": "No proxy profiles match your search.",
};
