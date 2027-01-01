import { artifactWorkbenchEnUS, artifactWorkbenchZhCN } from "./artifactWorkbench.js";
import { backupProxyEnUS, backupProxyZhCN } from "./backupProxy.js";
import { chatCatalogPolishEnUS, chatCatalogPolishZhCN } from "./chatCatalogPolish.js";
import { compactErrorBannerEnUS, compactErrorBannerZhCN } from "./compactErrorBanner.js";
import { usageAnalyticsX01EnUS, usageAnalyticsX01ZhCN } from "./usageAnalyticsX01.js";
import { extensionHardeningEnUS, extensionHardeningZhCN } from "./extensionHardening.js";
import { extensionRoiHealthEnUS, extensionRoiHealthZhCN } from "./extensionRoiHealth.js";
import { memoryBreakdownEnUS, memoryBreakdownZhCN } from "./memoryBreakdown.js";
import { memoryGovernanceEnUS, memoryGovernanceZhCN } from "./memoryGovernance.js";
import {
  statusPanelContextReadoutEnUS,
  statusPanelContextReadoutZhCN,
} from "./statusPanelContextReadout.js";
import { webSearchFallbackEnUS, webSearchFallbackZhCN } from "./webSearchFallback.js";

export const feedbackEnhancementsZhCN: Record<string, string> = {
  ...usageAnalyticsX01ZhCN,
  ...compactErrorBannerZhCN,
  ...chatCatalogPolishZhCN,
  ...backupProxyZhCN,
  ...extensionHardeningZhCN,
  ...webSearchFallbackZhCN,
  ...artifactWorkbenchZhCN,
  ...memoryBreakdownZhCN,
  ...extensionRoiHealthZhCN,
  ...memoryGovernanceZhCN,
  ...statusPanelContextReadoutZhCN,
  "chat.error.blankStopResponse":
    "自动续写一次后，模型仍未返回有效内容。当前进度已保留，可继续任务。",
  "chat.error.continueTask": "继续",
  "feedback.submit.openGitHubIssues": "去 GitHub Issues",
  "feedback.suggestion.title": "优化建议",
  "feedback.suggestion.submit": "提交建议",
  "feedback.suggestion.contact": "联系方式（选填）",
  "feedback.suggestion.privacy":
    "建议正文、版本、平台和匿名设备标识将在 GitHub 公开。请勿在正文中填写隐私信息。提交建议不会上传诊断日志。",
  "feedback.suggestion.submitted": "建议已提交，感谢你的反馈。",
  "feedback.tickets.column.actions": "操作",
  "feedback.tickets.openExternal": "在 GitHub 查看",
  "feedback.tickets.deleteLocal": "删除本地记录",
  "feedback.tickets.deleteLocalSuccess": "已移除本地反馈记录",
  "feedback.tickets.deleteLocalFailed": "删除本地记录失败",
  "workspaceHeader.help.menuWithUnread": "帮助（有 {count} 条反馈新动态）",
  "feedback.menu.unreadReply": "{count} 条新回复",
  "feedback.menu.unreadStatus": "{count} 条新进展",
  "feedback.menu.unreadGeneric": "{count} 条新消息",
  "feedback.tickets.unreadBadge": "新动态",
  "feedback.tickets.officialReply": "官方回复",
  "feedback.tickets.communityReply": "新评论",
  "feedback.tickets.replyCount": "共 {count} 条回复",
};

export const feedbackEnhancementsEnUS: Record<string, string> = {
  ...usageAnalyticsX01EnUS,
  ...compactErrorBannerEnUS,
  ...chatCatalogPolishEnUS,
  ...backupProxyEnUS,
  ...extensionHardeningEnUS,
  ...webSearchFallbackEnUS,
  ...artifactWorkbenchEnUS,
  ...memoryBreakdownEnUS,
  ...extensionRoiHealthEnUS,
  ...memoryGovernanceEnUS,
  ...statusPanelContextReadoutEnUS,
  "chat.error.blankStopResponse":
    "The model returned no usable content after one automatic continuation. Your progress is saved. You can continue the task.",
  "chat.error.continueTask": "Continue",
  "feedback.submit.openGitHubIssues": "GitHub Issues",
  "feedback.suggestion.title": "Suggest an improvement",
  "feedback.suggestion.submit": "Submit suggestion",
  "feedback.suggestion.contact": "Contact (optional)",
  "feedback.suggestion.privacy":
    "GitHub will show your suggestion, app version, platform and anonymous device ID publicly. Leave out private details. No diagnostic logs are uploaded.",
  "feedback.suggestion.submitted": "Thanks for your suggestion. It has been submitted.",
  "feedback.tickets.column.actions": "Actions",
  "feedback.tickets.openExternal": "Open on GitHub",
  "feedback.tickets.deleteLocal": "Delete local record",
  "feedback.tickets.deleteLocalSuccess": "Removed local feedback record",
  "feedback.tickets.deleteLocalFailed": "Failed to remove local record",
  "workspaceHeader.help.menuWithUnread": "Help ({count} feedback updates)",
  "feedback.menu.unreadReply": "{count} new reply",
  "feedback.menu.unreadStatus": "{count} update",
  "feedback.menu.unreadGeneric": "{count} new",
  "feedback.tickets.unreadBadge": "New",
  "feedback.tickets.officialReply": "Official reply",
  "feedback.tickets.communityReply": "Reply",
  "feedback.tickets.replyCount": "{count} replies",
};
