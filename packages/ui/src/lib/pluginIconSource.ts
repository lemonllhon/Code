import documentsIconUrl from "@/assets/plugin-icons/documents.png";
import browserUseIconUrl from "@/assets/plugin-icons/browser-use.svg";
import computerUseIconUrl from "@/assets/plugin-icons/computer-use.svg";
import imageSearchIconUrl from "@/assets/plugin-icons/image-search.png";
import pdfIconUrl from "@/assets/plugin-icons/pdf.png";
import pluginCreatorIconUrl from "@/assets/plugin-icons/plugin-creator.png";
import presentationsIconUrl from "@/assets/plugin-icons/presentations.png";
import spreadsheetsIconUrl from "@/assets/plugin-icons/spreadsheets.png";
import skillCreatorIconUrl from "@/assets/plugin-icons/skill-creator.svg";
import lcodeGuideIconUrl from "@/assets/plugin-icons/lcode-guide.svg";
import lemonWorkflowIconUrl from "@/assets/plugin-icons/lemon-workflow.svg";
import lemonVideoStudioIconUrl from "@/assets/plugin-icons/lemon-video-studio.svg";
import { isTrustedImageUrl } from "@/lib/trustedImageUrl.js";
import {
  canonicalizeLCodePluginId,
  LCODE_BROWSER_USE_OFFICIAL_PLUGIN_ID,
  LCODE_CUA_OFFICIAL_PLUGIN_ID,
  LCODE_GUIDE_PLUGIN_ID,
  LCODE_PLUGIN_CREATOR_ID,
  LCODE_SKILL_CREATOR_ID,
  isPluginIconDataUrl,
} from "@lcode/shared";

const OFFICIAL_PLUGIN_ICON_BY_ID: Readonly<Record<string, string>> = {
  // Lemon 内置图标随 UI 打包，不能依赖旧市场 CDN 或按同名插件误匹配第三方来源。
  [LCODE_BROWSER_USE_OFFICIAL_PLUGIN_ID]: browserUseIconUrl,
  [LCODE_CUA_OFFICIAL_PLUGIN_ID]: computerUseIconUrl,
  [LCODE_GUIDE_PLUGIN_ID]: lcodeGuideIconUrl,
  [LCODE_SKILL_CREATOR_ID]: skillCreatorIconUrl,
  "lemon-video-studio@lcode-plugins-official": lemonVideoStudioIconUrl,
  "lemon-workflow@zcode-plugins-official": lemonWorkflowIconUrl,
  "documents@zcode-plugins-official": documentsIconUrl,
  "image-search@zcode-plugins-official": imageSearchIconUrl,
  "pdf@zcode-plugins-official": pdfIconUrl,
  [LCODE_PLUGIN_CREATOR_ID]: pluginCreatorIconUrl,
  "presentations@zcode-plugins-official": presentationsIconUrl,
  "spreadsheets@zcode-plugins-official": spreadsheetsIconUrl,
};

const TRUSTED_BUNDLED_PLUGIN_ICONS = new Set(Object.values(OFFICIAL_PLUGIN_ICON_BY_ID));

/** 按完整身份解析客户端自有图标，避免商店、候选和消息各自维护不同例外。 */
export function resolvePluginIconSource(
  pluginId: string | undefined,
  icon?: string,
): string | undefined {
  if (pluginId) {
    const bundledIcon = OFFICIAL_PLUGIN_ICON_BY_ID[canonicalizeLCodePluginId(pluginId)];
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
