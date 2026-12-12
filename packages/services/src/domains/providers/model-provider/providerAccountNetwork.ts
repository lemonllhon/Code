import { resolveProviderNetworkOptions, type AuthDriverNetworkOptions } from "@lcode/provider-node";
import type { ISettingService } from "#src/domains/settings/app-settings/setting.js";
import type { ProviderConfigRuntime } from "./providerConfigRuntime.js";
import { oauthProviderId } from "./providerAccountsSource.js";

/** 内置和本地 OAuth 驱动按同一渠道配置动态解析代理和 CA。 */
export function providerAccountNetwork(
  configService: ProviderConfigRuntime["configService"],
  settingService: ISettingService,
) {
  return (channelId: string): AuthDriverNetworkOptions => ({
    resolveNetwork: async () => {
      const [config, settings] = await Promise.all([configService.read(), settingService.get()]);
      return resolveProviderNetworkOptions(
        config.personalProviders.get(oauthProviderId(channelId))?.network,
        {
          httpProxy: settings.httpProxy,
          noProxy: settings.httpProxyNoProxy,
          caCertPath: settings.httpProxyCaCertPath,
        },
        config.proxyProfiles,
      );
    },
  });
}
