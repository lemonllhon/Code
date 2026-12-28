import type { IServiceAccessor, ModelSelectionView } from "@lcode/services";
import type { ProviderAccountQuota, ProviderApiQuotaSnapshot } from "@lcode/shared";

export function createTokenUsageQuotaFixture(
  enabled: boolean,
  baseServices: IServiceAccessor,
  baseModelView: ModelSelectionView,
  baseSelection: {
    providerId: string;
    modelId: string;
    options: Record<string, string | undefined>;
  },
  noop: () => void,
) {
  const reads = { oauth: {} as Record<string, number>, api: {} as Record<string, number> };
  Object.assign(globalThis, { __quotaReads: reads });
  if (!enabled) {
    return {
      services: baseServices,
      modelView: baseModelView,
      selection: baseSelection,
    };
  }
  let codexRemaining = 97;
  const baseModel = baseModelView.providers[0]!.models[0]!;
  const ts = "2026-12-04T12:00:00.000Z";
  const modelView: ModelSelectionView = {
    revision: 1,
    providers: [
      {
        providerId: "codex",
        providerName: "Codex",
        config: {
          api: { type: "openai-responses", baseUrl: "https://codex.invalid" },
          access: { type: "oauth-account", channelId: "codex" },
        },
        models: [
          { ...baseModel, modelId: "codex-5" },
          { ...baseModel, modelId: "codex-mini" },
        ],
      },
      {
        providerId: "deepseek",
        providerName: "DeepSeek",
        config: {
          api: { type: "openai-chat-completions", baseUrl: "https://api.deepseek.com/v1" },
          access: { type: "api-key" },
        },
        models: [{ ...baseModel, modelId: "deepseek-chat" }],
      },
      {
        providerId: "openai",
        providerName: "OpenAI",
        config: {
          api: { type: "openai-chat-completions", baseUrl: "https://api.openai.com/v1" },
          access: { type: "api-key" },
        },
        models: [{ ...baseModel, modelId: "gpt-4o" }],
      },
    ],
  };
  const services: IServiceAccessor = {
    ...baseServices,
    providerAccountService: {
      onDidChange: () => ({ dispose: noop }),
      getView: async () => ({
        revision: 1,
        channels: [],
        accounts: [
          {
            connectionId: "codex-acc-1",
            channelId: "codex",
            displayName: "Primary Codex",
            enabled: true,
            status: "active",
            createdAt: ts,
            updatedAt: ts,
          },
          {
            connectionId: "codex-acc-2",
            channelId: "codex",
            displayName: "Backup Codex",
            enabled: true,
            status: "active",
            createdAt: ts,
            updatedAt: ts,
          },
        ],
      }),
      getQuota: async (connectionId: string, force?: boolean): Promise<ProviderAccountQuota> => {
        reads.oauth[connectionId] = (reads.oauth[connectionId] ?? 0) + 1;
        if (connectionId === "codex-acc-1" && force) codexRemaining = 95;
        const primaryReset = new Date(Date.now() + 3 * 3600_000).toISOString();
        const windows =
          connectionId === "codex-acc-1"
            ? [
                {
                  id: "primary",
                  name: "5 hours",
                  pool: "Standard",
                  remainingPercent: codexRemaining,
                  kind: "rate" as const,
                  resetAt: primaryReset,
                },
                { id: "secondary", name: "7 days", remainingPercent: 72, kind: "rate" as const },
                {
                  id: "mini",
                  name: "Mini pool",
                  pool: "Mini pool",
                  includedModelIds: ["codex-mini"],
                  remainingPercent: 12,
                  kind: "rate" as const,
                },
              ]
            : [
                {
                  id: "primary",
                  name: "5 hours",
                  pool: "ExtendedModelFamilyWithALongUnbrokenIdentifier",
                  remainingPercent: 0,
                  kind: "informational" as const,
                  resetAt: primaryReset,
                },
              ];
        return {
          connectionId,
          channelId: "codex",
          source: "upstream",
          status: "ready",
          plan: "Pro",
          stale: false,
          checkedAt: ts,
          windows,
        };
      },
    } as unknown as IServiceAccessor["providerAccountService"],
    providerSettingsService: {
      ...baseServices.providerSettingsService,
      getApiKeyQuotas: async (providerId: string): Promise<ProviderApiQuotaSnapshot> => {
        reads.api[providerId] = (reads.api[providerId] ?? 0) + 1;
        if (providerId === "deepseek") {
          return {
            providerId,
            adapterId: "deepseek",
            supported: true,
            status: "ready",
            totalEnabledKeys: 1,
            truncated: false,
            checkedAt: ts,
            items: [
              {
                keyId: "ds-1",
                keyLabel: "Main DS",
                status: "ready",
                currency: "CNY",
                balance: 43.5,
                toppedUpBalance: 33.5,
                grantedBalance: 10,
                stale: false,
              },
            ],
          };
        }
        return {
          providerId,
          supported: false,
          status: "unsupported",
          totalEnabledKeys: 1,
          truncated: false,
          items: [],
        };
      },
    },
  };
  return {
    services,
    modelView,
    selection: { providerId: "codex", modelId: "codex-5", options: baseSelection.options },
  };
}
