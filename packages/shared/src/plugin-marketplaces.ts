import {
  LCODE_BROWSER_USE_OFFICIAL_PLUGIN_ID,
  LCODE_NODE_REPL_HOST_PLUGIN_ID,
  LCODE_CUA_OFFICIAL_PLUGIN_ID,
  LCODE_GUIDE_PLUGIN_ID,
  LCODE_PLUGIN_CREATOR_ID,
  LCODE_SKILL_CREATOR_ID,
} from "./plugin-identity.js";

export interface DefaultPluginMarketplace {
  id: string;
  source: string;
  name: string;
  description: string;
  pluginCount: number;
  lastUpdated?: string;
}

export const LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID = "zcode-plugins-official";

/** 物理缓存使用当前品牌；历史 marketplace/data key 仅作兼容，不决定缓存目录。 */
export const LCODE_OFFICIAL_PLUGIN_CACHE_MARKETPLACE_ID = "lcode-plugins-official";

export function resolveLCodePluginCacheMarketplaceId(marketplace: string): string {
  return marketplace === LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID
    ? LCODE_OFFICIAL_PLUGIN_CACHE_MARKETPLACE_ID
    : marketplace;
}

/** 仅用于停用历史源，不作为默认联网地址。 */
export function isRetiredOfficialPluginMarketplaceSource(source: unknown): boolean {
  if (
    !source ||
    typeof source !== "object" ||
    !("source" in source) ||
    source.source !== "url" ||
    !("url" in source) ||
    typeof source.url !== "string"
  )
    return false;
  try {
    const url = new URL(source.url);
    return (
      url.hostname.toLowerCase() === "cdn-zcode.z.ai" &&
      /^\/(?:zcode|lcode)\/official-plugin\/marketplace\.json\/*$/u.test(url.pathname)
    );
  } catch {
    return false;
  }
}

/** Settings 三类资源发现共用；Bootstrap 单测与官方 definition 的 defaultEnabled 机械对照。 */
export const DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS: ReadonlySet<string> = new Set([
  LCODE_BROWSER_USE_OFFICIAL_PLUGIN_ID,
  LCODE_CUA_OFFICIAL_PLUGIN_ID,
  "image-search@zcode-plugins-official",
  "documents@zcode-plugins-official",
  "pdf@zcode-plugins-official",
  "presentations@zcode-plugins-official",
  "spreadsheets@zcode-plugins-official",
  // node_repl 宿主：不进市场、不对用户露出，也不贡献任何 skill/command/subagent，但必须
  // 始终可用 —— node_repl 的注册门禁是「Browser Use 或 Computer Use 任一启用」，宿主自己
  // 不参与那个判断。Browser Use 默认开着，宿主若默认关就等于它上来就没有宿主。
  LCODE_NODE_REPL_HOST_PLUGIN_ID,
  LCODE_SKILL_CREATOR_ID,
  LCODE_PLUGIN_CREATOR_ID,
  "lemon-workflow@zcode-plugins-official",
  LCODE_GUIDE_PLUGIN_ID,
  // 该集合必须与 official-plugin-definitions.ts 里标了 defaultEnabled 的插件逐一对应，
  // bootstrap 的「Settings 默认启用集合与 CLI 的官方插件声明一致」单测机械对照两者。
]);

export const DEFAULT_PLUGIN_MARKETPLACES: DefaultPluginMarketplace[] = [
  {
    // 原市场仅保留本地目录归属；自建源尚未配置，不再自动订阅旧官方 CDN。
    id: LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    source: "builtin",
    name: "LCode Built-in Plugins",
    description: "Plugins bundled with LCode. No remote marketplace is configured.",
    pluginCount: 0,
  },
];

// 商店「公开」分段只有一个 LCode 官方市场 id，内置与 CDN 不再拆分身份。
export const PUBLIC_STORE_MARKETPLACE_IDS = [LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID] as const;

export function isPublicStoreMarketplaceId(id: string): boolean {
  return (PUBLIC_STORE_MARKETPLACE_IDS as readonly string[]).includes(id);
}
