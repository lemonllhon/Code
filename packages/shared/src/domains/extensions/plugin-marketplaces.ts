import {
  LCODE_BROWSER_USE_OFFICIAL_PLUGIN_ID,
  LCODE_CUA_OFFICIAL_PLUGIN_ID,
  LCODE_GUIDE_PLUGIN_ID,
  LCODE_LEMON_WORKFLOW_PLUGIN_ID,
  LCODE_NODE_REPL_HOST_PLUGIN_ID,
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

/** LCode 唯一官方内置市场 ID（目录、缓存、数据、协议统一使用该值）。 */
export const LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID = "lcode-plugins-official";

/**
 * 已彻底清退的历史 ZCode 官方市场 ID；仅用于封禁新增与启动时自动清理磁盘遗留。
 */
export const RETIRED_ZCODE_PLUGIN_MARKETPLACE_ID = "zcode-plugins-official";

export function isRetiredOfficialPluginMarketplaceId(id: string): boolean {
  return id === RETIRED_ZCODE_PLUGIN_MARKETPLACE_ID;
}

/** 仅用于永久封禁历史 ZCode CDN 源，防止再次从 ZCode 同步任何目录或插件。 */
export function isRetiredOfficialPluginMarketplaceSource(source: unknown): boolean {
  if (
    !source ||
    typeof source !== "object" ||
    !("source" in source) ||
    source.source !== "url" ||
    !("url" in source) ||
    typeof source.url !== "string"
  ) {
    return false;
  }
  try {
    const url = new URL(source.url);
    return url.hostname.toLowerCase() === "cdn-zcode.z.ai";
  } catch {
    return false;
  }
}

/** Settings 三类资源发现共用；与 CLI bootstrap 的官方 definition defaultEnabled 机械对照。 */
export const DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS: ReadonlySet<string> = new Set([
  LCODE_BROWSER_USE_OFFICIAL_PLUGIN_ID,
  LCODE_CUA_OFFICIAL_PLUGIN_ID,
  // node_repl 宿主：不进市场、不对用户露出，也不贡献任何 skill/command/subagent，但必须
  // 始终可用 —— node_repl 的注册门禁是「Browser Use 或 Computer Use 任一启用」，宿主自己
  // 不参与那个判断。
  LCODE_NODE_REPL_HOST_PLUGIN_ID,
  LCODE_SKILL_CREATOR_ID,
  LCODE_PLUGIN_CREATOR_ID,
  // 内置工作流（lemon-workflow@lcode-plugins-official）与使用指南默认启用。
  LCODE_LEMON_WORKFLOW_PLUGIN_ID,
  LCODE_GUIDE_PLUGIN_ID,
]);

export const DEFAULT_PLUGIN_MARKETPLACES: DefaultPluginMarketplace[] = [
  {
    id: LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    source: "builtin",
    name: "LCode Built-in Plugins",
    description: "Plugins bundled with LCode. No remote marketplace is configured.",
    pluginCount: 0,
  },
];

// 商店「公开」分段只有一个 LCode 官方市场 id。
export const PUBLIC_STORE_MARKETPLACE_IDS = [LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID] as const;

export function isPublicStoreMarketplaceId(id: string): boolean {
  return (PUBLIC_STORE_MARKETPLACE_IDS as readonly string[]).includes(id);
}
