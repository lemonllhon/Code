/** LCode 官方内置插件全部归属唯一官方市场 `lcode-plugins-official`。 */
export const LCODE_CUA_OFFICIAL_PLUGIN_ID = "computer-use@lcode-plugins-official";
export const LCODE_BROWSER_USE_OFFICIAL_PLUGIN_ID = "browser-use@lcode-plugins-official";
export const LCODE_NODE_REPL_HOST_PLUGIN_ID = "node-repl-host@lcode-plugins-official";
export const LCODE_GUIDE_PLUGIN_ID = "lcode-guide@lcode-plugins-official";
export const LCODE_PLUGIN_CREATOR_ID = "plugin-creator@lcode-plugins-official";
export const LCODE_SKILL_CREATOR_ID = "skill-creator@lcode-plugins-official";
export const LCODE_LEMON_WORKFLOW_PLUGIN_ID = "lemon-workflow@lcode-plugins-official";
export const LCODE_LEMON_VIDEO_STUDIO_PLUGIN_ID = "lemon-video-studio@lcode-plugins-official";

const RETIRED_ZCODE_PLUGIN_ID_SUFFIX = "@zcode-plugins-official";

/**
 * 识别已彻底清退的历史 ZCode 官方插件 ID，仅用于读取/清理边界拦截，不再做兼容映射。
 */
export function isRetiredZCodePluginId(pluginId: string): boolean {
  return pluginId.trim().endsWith(RETIRED_ZCODE_PLUGIN_ID_SUFFIX);
}

/**
 * 从配置映射中剔除已退役的 `@zcode-plugins-official` 键，保留当前 LCode 与个人市场条目。
 */
export function stripRetiredZCodePluginConfigRecord<T>(
  record: Record<string, T>,
): Record<string, T> {
  const result: Record<string, T> = {};
  for (const [id, value] of Object.entries(record)) {
    if (isRetiredZCodePluginId(id)) continue;
    result[id] = value;
  }
  return result;
}
