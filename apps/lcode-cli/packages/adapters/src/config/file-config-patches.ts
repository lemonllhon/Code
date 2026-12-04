import type { UiLocale } from "@lcode/contracts";
import {
  isRetiredOfficialPluginMarketplaceId,
  isRetiredOfficialPluginMarketplaceSource,
  isRetiredZCodePluginId,
  stripRetiredZCodePluginConfigRecord,
} from "@lcode/shared";

/**
 * 读取配置时自动清退历史 `zcode-plugins-official` 与退役 ZCode CDN 配置条目，
 * 避免升级后在设置页产生幽灵缺失插件或尝试回连旧源。
 */
export function migratePluginConfigInFile(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value) || !isRecord(value.plugins)) return undefined;
  const plugins = value.plugins;
  const nextPlugins = { ...plugins };
  let changed = false;

  if (isRecord(plugins.enabledPlugins)) {
    if (Object.keys(plugins.enabledPlugins).some((id) => isRetiredZCodePluginId(id))) {
      nextPlugins.enabledPlugins = stripRetiredZCodePluginConfigRecord(plugins.enabledPlugins);
      changed = true;
    }
  }

  if (Array.isArray(plugins.suppressedBuiltins)) {
    const suppressedBuiltins = [
      ...new Set(
        plugins.suppressedBuiltins.filter(
          (id) => typeof id !== "string" || !isRetiredZCodePluginId(id),
        ),
      ),
    ];
    if (JSON.stringify(suppressedBuiltins) !== JSON.stringify(plugins.suppressedBuiltins)) {
      nextPlugins.suppressedBuiltins = suppressedBuiltins;
      changed = true;
    }
  }

  if (isRecord(plugins.options)) {
    if (Object.keys(plugins.options).some((id) => isRetiredZCodePluginId(id))) {
      nextPlugins.options = stripRetiredZCodePluginConfigRecord(plugins.options);
      changed = true;
    }
  }

  if (isRecord(plugins.extraKnownMarketplaces)) {
    const entries = Object.entries(plugins.extraKnownMarketplaces);
    const retained = entries.filter(
      ([id, declaration]) =>
        !isRetiredOfficialPluginMarketplaceId(id) &&
        !(isRecord(declaration) && isRetiredOfficialPluginMarketplaceSource(declaration.source)),
    );
    if (retained.length !== entries.length) {
      nextPlugins.extraKnownMarketplaces = Object.fromEntries(retained);
      changed = true;
    }
  }

  return changed ? { ...value, plugins: nextPlugins } : undefined;
}

export function patchUiLocale(
  parsed: Record<string, unknown>,
  locale: UiLocale,
): Record<string, unknown> {
  const currentUi = isRecord(parsed.ui) ? parsed.ui : {};

  return {
    ...parsed,
    ui: {
      ...currentUi,
      locale,
    },
  };
}

export function patchPluginEnabled(
  parsed: Record<string, unknown>,
  pluginId: string,
  enabled: boolean,
): Record<string, unknown> {
  const plugins = isRecord(parsed.plugins) ? parsed.plugins : {};
  const enabledPlugins = isRecord(plugins.enabledPlugins) ? plugins.enabledPlugins : {};

  return {
    ...parsed,
    plugins: {
      ...plugins,
      enabledPlugins: {
        ...enabledPlugins,
        [pluginId]: enabled,
      },
    },
  };
}

export function patchPluginOptions(
  parsed: Record<string, unknown>,
  pluginId: string,
  options: Record<string, string | number | boolean>,
  clearOptionKeys: string[],
): Record<string, unknown> {
  const plugins = isRecord(parsed.plugins) ? parsed.plugins : {};
  const currentOptions = isRecord(plugins.options) ? plugins.options : {};
  const currentPluginOptions = isRecord(currentOptions[pluginId]) ? currentOptions[pluginId] : {};
  const clearedOptionKeySet = new Set(clearOptionKeys);
  const retainedPluginOptions = Object.fromEntries(
    Object.entries(currentPluginOptions).filter(([key]) => !clearedOptionKeySet.has(key)),
  );

  return {
    ...parsed,
    plugins: {
      ...plugins,
      options: {
        ...currentOptions,
        // 敏感字段按脱敏合同不会回传 UI，二次保存普通字段时请求中自然缺少
        // 已存 secret。这里按 option key 合并，避免整对象替换把同 scope 的密钥静默清空。
        // 显式清除走 clearOptionKeys，先删除指定键，再合并本次输入；不会连带删除启用状态
        // 或同插件的其他配置。
        [pluginId]: {
          ...retainedPluginOptions,
          ...options,
        },
      },
    },
  };
}

export function patchPluginRemoved(
  parsed: Record<string, unknown>,
  pluginId: string,
): { next: Record<string, unknown>; removedEnabled: boolean; removedOptions: boolean } {
  const plugins = isRecord(parsed.plugins) ? parsed.plugins : {};
  const enabledPlugins = isRecord(plugins.enabledPlugins) ? plugins.enabledPlugins : {};
  const options = isRecord(plugins.options) ? plugins.options : {};
  const removedEnabled = Object.prototype.hasOwnProperty.call(enabledPlugins, pluginId);
  const removedOptions = Object.prototype.hasOwnProperty.call(options, pluginId);
  if (!removedEnabled && !removedOptions) {
    return { next: parsed, removedEnabled, removedOptions };
  }

  const nextEnabled = { ...enabledPlugins };
  delete nextEnabled[pluginId];
  const nextOptions = { ...options };
  delete nextOptions[pluginId];

  return {
    next: {
      ...parsed,
      plugins: {
        ...plugins,
        enabledPlugins: nextEnabled,
        options: nextOptions,
      },
    },
    removedEnabled,
    removedOptions,
  };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
