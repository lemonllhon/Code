import "@/styles/index.css";
import { createRoot } from "react-dom/client";
import type { IServiceAccessor, ProviderSettingsView } from "@lcode/services";
import {
  providerUsageSnapshotSchema,
  type IPlatformService,
  type ProviderAccountView,
  type ProviderApiQuotaSnapshot,
  type ProviderRoutingStatusSummary,
} from "@lcode/shared";
// Web 未声明 @lcode/rpc 依赖且夹具不修改 manifest；显式导入 @lcode/rpc 公开入口以覆盖真实 RPC Proxy 链路。
import {
  ChannelClient,
  ChannelServer,
  createQueuePair,
  Emitter,
  ProxyChannel,
} from "../../../rpc/src/index.js";
import { SharedTooltipProvider } from "@/shared/components/ControlHintTooltip.js";
import { ScopedErrorBoundary } from "@/shared/components/ErrorBoundary.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { setPendingSettingsSection } from "@/features/settings/shell/model/settingsNavigation.js";
import { SettingsPage } from "@/features/settings/shell/SettingsPage.js";
import { StoreProvider } from "@/shared/store/StoreProvider.js";
import { TabStoreProvider } from "@/features/app-shell/store/TabStoreProvider.js";
import { applyTheme } from "@/styles/useTheme.js";
import { platform as layoutPlatform, services as layoutServices } from "./mobile-layout-data.js";

const params = new URLSearchParams(location.search);
const mode = params.get("mode") === "hostileProxy" ? "hostileProxy" : "rpcProxy";

let apiQuotaCalls = 0;
let routingDiagnosticsCalls = 0;

function wrapViaRealRpcProxy<T extends object>(channelName: string, impl: T): T {
  const [clientProtocol, serverProtocol] = createQueuePair();
  const server = new ChannelServer(serverProtocol, "fixture");
  server.registerChannel(channelName, ProxyChannel.fromService(impl));
  const client = new ChannelClient(clientProtocol);
  return ProxyChannel.toService<T>(client.getChannel(channelName));
}

function wrapViaHostileUncachedProxy<T extends object>(impl: T): T {
  // 对抗性未缓存 Proxy：每次属性读取都返回全新函数引用，独立验证 Hook 不依赖方法引用稳定性。
  return new Proxy(impl, {
    get(target, prop) {
      const value = Reflect.get(target, prop);
      if (typeof value === "function") {
        return (...args: unknown[]) => value.apply(target, args);
      }
      return value;
    },
  });
}

function wrapService<T extends object>(channelName: string, impl: T): T {
  return mode === "hostileProxy"
    ? wrapViaHostileUncachedProxy(impl)
    : wrapViaRealRpcProxy(channelName, impl);
}

const modelDefaults = {
  enabled: true,
  properties: {
    contextWindow: 128_000,
    interactionProtocol: "native-tool-calls" as const,
    inputFormat: {
      supportsText: true,
      supportsImage: false,
      supportsVideo: false,
      supportsAudio: false,
      supportsPdf: false,
    },
    outputFormat: { supportsText: true },
    supportsToolCall: true,
    supportsJsonSchemaOutput: false,
    supportsNativeWebSearch: false,
    supportsMidConversationSystem: false,
  },
  optionSpecs: {
    maxOutputTokens: { max: 8192, map: "{}" },
    reasoningLevel: { values: ["low", "high"], map: "{}" },
  },
};

const apiProviderConfig = {
  group: "standard-personal" as const,
  access: { type: "api-key" as const, apiKey: "fixture-key" },
  api: { type: "openai-chat-completions" as const, baseUrl: "https://example.invalid/v1" },
};

const oauthProviderConfig = {
  group: "standard-personal" as const,
  access: { type: "oauth-account" as const, channelId: "codex" },
  api: { type: "openai-responses" as const, baseUrl: "https://example.invalid/v1" },
  routing: { strategy: "headroom-balance" as const },
};

const providerSettingsView: ProviderSettingsView = {
  revision: 1,
  providerTemplates: [],
  providerOrder: ["deepseek-api", "moonshot-api", "oauth-codex"],
  providers: [
    {
      providerId: "deepseek-api",
      providerName: "Fixture DeepSeek API",
      enabled: true,
      executable: true,
      issues: [],
      personalConfig: apiProviderConfig,
      effectiveConfig: apiProviderConfig,
      models: [
        {
          kind: "candidate",
          modelId: "deepseek-chat",
          builtin: false,
          personalExactConfig: modelDefaults,
          effectiveConfig: modelDefaults,
          enabled: true,
          executable: true,
          selectable: true,
          issues: [],
        },
      ],
    },
    {
      providerId: "moonshot-api",
      providerName: "Fixture Moonshot API",
      enabled: true,
      executable: true,
      issues: [],
      personalConfig: apiProviderConfig,
      effectiveConfig: apiProviderConfig,
      models: [],
    },
    {
      providerId: "oauth-codex",
      providerName: "Fixture Codex OAuth",
      enabled: true,
      executable: true,
      issues: [],
      personalConfig: oauthProviderConfig,
      effectiveConfig: oauthProviderConfig,
      models: [],
    },
  ],
};

const providerAccountView: ProviderAccountView = {
  revision: 1,
  channels: [
    {
      id: "codex",
      name: "OpenAI Codex",
      methods: [{ id: "auto", label: "Browser Login", type: "oauth" }],
    },
  ],
  accounts: [
    {
      connectionId: "codex-acc-1",
      channelId: "codex",
      displayName: "Codex Account 1",
      enabled: true,
      status: "ready",
      models: [{ id: "gpt-5", name: "GPT-5", protocol: "openai-responses" }],
    },
  ],
};

const settingsEmitter = new Emitter<ProviderSettingsView>();
const accountEmitter = new Emitter<ProviderAccountView>();

const rawProviderSettingsService = {
  onDidChange: settingsEmitter.event,
  async getView() {
    return providerSettingsView;
  },
  async refresh() {
    return providerSettingsView;
  },
  async getApiKeyQuotas(providerId: string): Promise<ProviderApiQuotaSnapshot> {
    apiQuotaCalls += 1;
    return {
      providerId,
      adapterId: "deepseek",
      supported: true,
      status: "ready",
      totalEnabledKeys: 1,
      truncated: false,
      checkedAt: "2026-12-06T03:00:00.000Z",
      items: [
        {
          keyId: "key-1",
          keyLabel: "Primary Key",
          status: "ready",
          currency: "CNY",
          balance: 42.5,
          grantedBalance: 10,
          toppedUpBalance: 32.5,
          stale: false,
          checkedAt: "2026-12-06T03:00:00.000Z",
        },
      ],
    };
  },
  async reorderPersonalProviders() {
    return providerSettingsView;
  },
};

const rawProviderAccountService = {
  onDidChange: accountEmitter.event,
  async getView() {
    return providerAccountView;
  },
  async getQuota(connectionId: string) {
    return {
      connectionId,
      source: "upstream" as const,
      status: "ready" as const,
      stale: false,
      windows: [{ id: "5h", name: "5h", remainingPercent: 85 }],
    };
  },
  async getRoutingDiagnostics(): Promise<ProviderRoutingStatusSummary> {
    routingDiagnosticsCalls += 1;
    return {
      requestedStrategy: "headroom-balance",
      effectiveStrategy: "headroom-balance",
      activeReservations: 0,
      coolingCount: 0,
      blockedCount: 0,
      lastOutcome: "success",
      lastPhase: "ended",
      asOf: 1_765_000_000_000,
    };
  },
};

const providerSettingsService = wrapService("provider-settings", rawProviderSettingsService);
const providerAccountService = wrapService("provider-accounts", rawProviderAccountService);

const services = {
  ...layoutServices,
  providerSettingsService,
  providerAccountService,
  usageStatsService: {
    async getProviderUsageSnapshot(request: { range: "24h" | "7d" | "30d" }) {
      const now = Date.now();
      return providerUsageSnapshotSchema.parse({
        source: "agent-db",
        range: request.range,
        generatedAt: now,
        since: now - 86_400_000,
        until: now,
        timeZone: "Asia/Shanghai",
        retentionDays: 30,
        summary: {
          requestCount: 1,
          successCount: 1,
          errorCount: 0,
          cancelledCount: 0,
          retryCount: 0,
          knownUsageRequests: 1,
          totalTokens: 1000,
          inputTokens: 800,
          outputTokens: 200,
          reasoningTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          cacheHitRate: 0,
          avgTimeToFirstTokenMs: 100,
          avgDurationMs: 500,
        },
        daily: [],
        providers: [],
        accounts: [],
        models: [],
        offset: 0,
        limit: 100,
        totalRequests: 0,
        requests: [],
      });
    },
  },
} as unknown as IServiceAccessor;

Object.assign(globalThis, {
  __quotaProxyFixture: {
    apiQuotaCalls: () => apiQuotaCalls,
    routingDiagnosticsCalls: () => routingDiagnosticsCalls,
    providerSettingsIdentityStable: () =>
      providerSettingsService.getApiKeyQuotas === providerSettingsService.getApiKeyQuotas &&
      providerSettingsService.onDidChange === providerSettingsService.onDidChange,
    providerAccountIdentityStable: () =>
      providerAccountService.getRoutingDiagnostics ===
        providerAccountService.getRoutingDiagnostics &&
      providerAccountService.onDidChange === providerAccountService.onDidChange,
  },
});

applyTheme("kraft-parchment");
localStorage.setItem("lcode-theme", "kraft-parchment");
setPendingSettingsSection("modelProvider");

createRoot(document.getElementById("root")!).render(
  <PlatformProvider
    platform={
      {
        ...layoutPlatform,
        openExternal: async () => {},
        syncAppSettings: () => {},
      } as IPlatformService
    }
  >
    <ServiceProvider services={services}>
      <LCodeIntlProvider initialLocale="zh-CN">
        <SharedTooltipProvider>
          <StoreProvider broadcastService={services.broadcastService}>
            <TabStoreProvider>
              <ScopedErrorBoundary scope="workspace-settings-layer" variant="panel">
                <SettingsPage isDesktop isWindowsDesktop />
              </ScopedErrorBoundary>
            </TabStoreProvider>
          </StoreProvider>
        </SharedTooltipProvider>
      </LCodeIntlProvider>
    </ServiceProvider>
  </PlatformProvider>,
);
