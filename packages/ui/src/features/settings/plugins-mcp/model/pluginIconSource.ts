import browserUseIconUrl from "@/shared/assets/plugin-icons/browser-use.svg";
import computerUseIconUrl from "@/shared/assets/plugin-icons/computer-use.svg";
import pluginCreatorIconUrl from "@/shared/assets/plugin-icons/plugin-creator.png";
import skillCreatorIconUrl from "@/shared/assets/plugin-icons/skill-creator.svg";
import lcodeGuideIconUrl from "@/shared/assets/plugin-icons/lcode-guide.svg";
import lemonWorkflowIconUrl from "@/shared/assets/plugin-icons/lemon-workflow.svg";
import lemonVideoStudioIconUrl from "@/shared/assets/plugin-icons/lemon-video-studio.svg";
import { isTrustedImageUrl } from "@/shared/lib/trustedImageUrl.js";
import {
  LCODE_BROWSER_USE_OFFICIAL_PLUGIN_ID,
  LCODE_CUA_OFFICIAL_PLUGIN_ID,
  LCODE_GUIDE_PLUGIN_ID,
  LCODE_LEMON_VIDEO_STUDIO_PLUGIN_ID,
  LCODE_LEMON_WORKFLOW_PLUGIN_ID,
  LCODE_PLUGIN_CREATOR_ID,
  LCODE_SKILL_CREATOR_ID,
  isPluginIconDataUrl,
} from "@lcode/shared";

const OFFICIAL_PLUGIN_ICON_BY_ID: Readonly<Record<string, string>> = {
  // LCode 内置图标随 UI 本地打包，按唯一 `@lcode-plugins-official` 身份匹配，不依赖外部 CDN。
  [LCODE_BROWSER_USE_OFFICIAL_PLUGIN_ID]: browserUseIconUrl,
  [LCODE_CUA_OFFICIAL_PLUGIN_ID]: computerUseIconUrl,
  [LCODE_GUIDE_PLUGIN_ID]: lcodeGuideIconUrl,
  [LCODE_SKILL_CREATOR_ID]: skillCreatorIconUrl,
  [LCODE_PLUGIN_CREATOR_ID]: pluginCreatorIconUrl,
  [LCODE_LEMON_WORKFLOW_PLUGIN_ID]: lemonWorkflowIconUrl,
  [LCODE_LEMON_VIDEO_STUDIO_PLUGIN_ID]: lemonVideoStudioIconUrl,
};

const TRUSTED_BUNDLED_PLUGIN_ICONS = new Set(Object.values(OFFICIAL_PLUGIN_ICON_BY_ID));

/** 按完整身份解析客户端自有图标，避免商店、候选和消息各自维护不同例外。 */
export function resolvePluginIconSource(
  pluginId: string | undefined,
  icon?: string,
): string | undefined {
  if (pluginId) {
    const bundledIcon = OFFICIAL_PLUGIN_ICON_BY_ID[pluginId];
    if (bundledIcon) return bundledIcon;
  }
  return isTrustedImageUrl(icon) || isPluginIconDataUrl(icon) ? icon : undefined;
}

/** Session 投影已完成身份匹配；图标只在图片上下文渲染。 */
export function isTrustedPluginIconSource(icon: string | undefined): icon is string {
  return (
    Boolean(icon && TRUSTED_BUNDLED_PLUGIN_ICONS.has(icon)) ||
    isTrustedImageUrl(icon) ||
    isPluginIconDataUrl(icon)
  );
}
