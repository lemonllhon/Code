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
  "feedback.submit.openGitHubIssues": "去 GitHub Issues",
  "feedback.tickets.column.actions": "操作",
  "feedback.tickets.openExternal": "在 GitHub 查看",
  "feedback.tickets.deleteLocal": "删除本地记录",
  "feedback.tickets.deleteLocalSuccess": "已移除本地反馈记录",
  "feedback.tickets.deleteLocalFailed": "删除本地记录失败",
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
  "feedback.submit.openGitHubIssues": "GitHub Issues",
  "feedback.tickets.column.actions": "Actions",
  "feedback.tickets.openExternal": "Open on GitHub",
  "feedback.tickets.deleteLocal": "Delete local record",
  "feedback.tickets.deleteLocalSuccess": "Removed local feedback record",
  "feedback.tickets.deleteLocalFailed": "Failed to remove local record",
};
