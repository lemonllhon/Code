import type { ProviderAccount, ProviderAccountChannel, ProviderAccountView } from "@lcode/shared";

// 仅注入安全的方法目录；浏览器夹具不会加载Host驱动或读取真实账号。
const fixtureAuthorizationChannels: readonly ProviderAccountChannel[] = (
  window as Window & { __providerAuthorizationChannels?: readonly ProviderAccountChannel[] }
).__providerAuthorizationChannels ?? [
  {
    id: "fixture",
    name: "Fixture OAuth",
    checkinSupported: new URLSearchParams(location.search).has("checkin"),
    methods: [
      { id: "code", label: "Browser code", type: "oauth", kind: "browser" },
      ...(new URLSearchParams(location.search).has("sources")
        ? [
            {
              id: "file",
              label: "Fixture credential files",
              type: "oauth" as const,
              kind: "import" as const,
              description: "Import fixture account exports. Existing credentials are read only.",
            },
            {
              id: "local",
              label: "Fixture CLI sign-in",
              type: "oauth" as const,
              kind: "local" as const,
              description: "Reads the selected Host's fixture CLI sign-in.",
            },
          ]
        : []),
    ],
  },
];

export const oauthPluginFixture = {
  pluginTicket: null as string | null,
  resolvePluginTicket: undefined as ((ticket: string) => void) | undefined,
  pluginImports: [] as string[],
  pluginRemovals: [] as string[],
  pluginInstalled: new URLSearchParams(location.search).has("installed"),
};
const pluginChannel = {
  id: "plugin-fixture",
  name: "Fixture Extension",
  pluginVersion: "1.2.3",
  methods: [{ id: "code", label: "Browser code", type: "oauth", kind: "browser" }],
} as const;

type CatalogFixture = typeof oauthPluginFixture & { accounts: ProviderAccount[] };
export function fixtureChannelView(fixture: CatalogFixture) {
  return {
    canManageOAuthPlugins: new URLSearchParams(location.search).has("plugins"),
    channels: fixture.pluginInstalled
      ? [...fixtureAuthorizationChannels, pluginChannel]
      : fixtureAuthorizationChannels,
    accounts: fixture.accounts,
  };
}
export function createPluginMethods(fixture: CatalogFixture, publish: () => ProviderAccountView) {
  return {
    async importOAuthPlugin(ticket: string) {
      fixture.pluginImports.push(ticket);
      if (ticket !== "approved") throw new Error("fixture-private-details");
      if (fixture.pluginInstalled) throw new Error("OAUTH_PLUGIN_DUPLICATE");
      fixture.pluginInstalled = true;
      return publish();
    },
    async removeOAuthPlugin(channelId: string) {
      fixture.pluginRemovals.push(channelId);
      if (channelId !== pluginChannel.id) throw new Error("Invalid channel");
      fixture.pluginInstalled = false;
      fixture.accounts = fixture.accounts.filter((item) => item.channelId !== channelId);
      return publish();
    },
  };
}
