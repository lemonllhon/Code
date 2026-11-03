/** Lemon 能力插件使用独立身份；历史市场归属仅用作存储键。 */
export const LCODE_CUA_OFFICIAL_PLUGIN_ID = "computer-use@lcode-plugins-official";
export const LCODE_CUA_LEGACY_PLUGIN_IDS = [
  "computer-use@zcode-plugins-official",
  "zcode-cua@zcode-plugins-official",
] as const;

export const LCODE_BROWSER_USE_OFFICIAL_PLUGIN_ID = "browser-use@lcode-plugins-official";
export const LCODE_BROWSER_USE_LEGACY_PLUGIN_IDS = ["browser-use@zcode-plugins-official"] as const;
export const LCODE_NODE_REPL_HOST_PLUGIN_ID = "node-repl-host@lcode-plugins-official";
export const LCODE_NODE_REPL_HOST_LEGACY_PLUGIN_IDS = [
  "node-repl-host@zcode-plugins-official",
] as const;

export const LCODE_GUIDE_PLUGIN_ID = "lcode-guide@lcode-plugins-official";
export const LCODE_GUIDE_LEGACY_PLUGIN_IDS = [
  "lcode-guide@zcode-plugins-official",
  "zcode-guide@zcode-plugins-official",
] as const;

export const LCODE_PLUGIN_CREATOR_ID = "plugin-creator@lcode-plugins-official";
export const LCODE_SKILL_CREATOR_ID = "skill-creator@lcode-plugins-official";

const pluginIdentityGroups: readonly (readonly string[])[] = [
  [LCODE_CUA_OFFICIAL_PLUGIN_ID, ...LCODE_CUA_LEGACY_PLUGIN_IDS],
  [LCODE_BROWSER_USE_OFFICIAL_PLUGIN_ID, ...LCODE_BROWSER_USE_LEGACY_PLUGIN_IDS],
  [LCODE_NODE_REPL_HOST_PLUGIN_ID, ...LCODE_NODE_REPL_HOST_LEGACY_PLUGIN_IDS],
  [LCODE_GUIDE_PLUGIN_ID, ...LCODE_GUIDE_LEGACY_PLUGIN_IDS],
  [LCODE_PLUGIN_CREATOR_ID, "plugin-creator@zcode-plugins-official"],
  [LCODE_SKILL_CREATOR_ID, "skill-creator@zcode-plugins-official"],
  ["lemon-video-studio@lcode-plugins-official", "lemon-video-studio@zcode-plugins-official"],
];

export function canonicalizeLCodePluginId(pluginId: string): string {
  return pluginIdentityGroups.find((group) => group.includes(pluginId))?.[0] ?? pluginId;
}

/** 从新到旧排列，显式新键（包含 false）优先。第三方同名插件不参与迁移。 */
export function lcodePluginIdAliases(pluginId: string): readonly string[] {
  return pluginIdentityGroups.find((group) => group.includes(pluginId)) ?? [pluginId];
}

/** 复用原安装记录、市场归属和 data 目录；品牌迁移不复制或清空数据。 */
export function resolveLCodePluginStorageId(pluginId: string): string {
  return pluginIdentityGroups.find((group) => group.includes(pluginId))?.[1] ?? pluginId;
}

export function canonicalizeLCodePluginConfigRecord<T>(
  record: Record<string, T>,
): Record<string, T> {
  const result = { ...record };
  for (const aliases of pluginIdentityGroups) {
    for (const id of aliases) delete result[id];
    const key = aliases.find((id) => Object.hasOwn(record, id));
    if (key !== undefined) result[aliases[0]!] = record[key]!;
  }
  return result;
}
