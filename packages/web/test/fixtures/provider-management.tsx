import "@/styles/index.css";
import { createRoot } from "react-dom/client";
import { useState, type ReactNode } from "react";
import {
  appSettingsSchema,
  providerUsageSnapshotSchema,
  type IPlatformService,
} from "@lcode/shared";
import type { IServiceAccessor } from "@lcode/services";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { ModelProviderSection } from "@/features/settings/providers/ModelProviderSection.js";
import { SettingsPage } from "@/features/settings/shell/SettingsPage.js";
import { setPendingSettingsSection } from "@/features/settings/shell/model/settingsNavigation.js";
import { StoreProvider } from "@/shared/store/StoreProvider.js";
import { TabStoreProvider } from "@/features/app-shell/store/TabStoreProvider.js";
import { ConfirmDialogHost } from "@/shared/components/ConfirmDialog.js";
import { applyTheme } from "@/styles/useTheme.js";
import { fixture, PROVIDER_ID } from "./model-provider-settings-service.js";
import { privacyObservationRequests } from "./provider-privacy-observations.js";
import { platform as layoutPlatform, services as layoutServices } from "./mobile-layout-data.js";

const params = new URLSearchParams(location.search);
const settingsShell = params.get("settingsShell");
const key = "lcode-test-provider-global-policy";
let settings = appSettingsSchema.parse(JSON.parse(sessionStorage.getItem(key) ?? "{}"));
let reads = 0;
let observationRevision = 0;
const usageProviderQueries: string[] = [];
const liveProviders = new URLSearchParams(location.search).has("liveProviders");
let nextUsageGate: Promise<void> | undefined;
let releaseUsage: (() => void) | undefined;
const observations = new URLSearchParams(location.search).has("observations");
const metric = {
  requestCount: 2,
  successCount: 2,
  errorCount: 0,
  cancelledCount: 0,
  retryCount: 0,
  knownUsageRequests: 2,
  totalTokens: 2000,
  inputTokens: 1600,
  outputTokens: 400,
  reasoningTokens: 0,
  cacheReadTokens: 800,
  cacheWriteTokens: 0,
  cacheHitRate: 0.5,
  avgTimeToFirstTokenMs: 100,
  avgDurationMs: 2000,
};
const apiQuotaMode = params.get("apiQuota");
let apiQuotaReads = 0;
const providerSettingsService = apiQuotaMode
  ? {
      ...fixture.service,
      async getApiKeyQuotas(providerId: string) {
        apiQuotaReads++;
        if (apiQuotaMode === "unsupported") {
          return {
            providerId,
            supported: false,
            status: "unsupported" as const,
            totalEnabledKeys: 1,
            truncated: false,
            items: [],
          };
        }
        return {
          providerId,
          adapterId: "deepseek" as const,
          supported: true,
          status: "ready" as const,
          totalEnabledKeys: 2,
          truncated: false,
          checkedAt: "2026-12-04T12:00:00.000Z",
          items: [
            {
              keyId: "key-1",
              keyLabel: "Primary Key",
              status: "ready" as const,
              currency: "CNY",
              balance: 42.5 + apiQuotaReads,
              grantedBalance: 10,
              toppedUpBalance: 32.5 + apiQuotaReads,
              stale: false,
              checkedAt: "2026-12-04T12:00:00.000Z",
            },
          ],
        };
      },
    }
  : fixture.service;
const services = {
  ...(settingsShell ? layoutServices : {}),
  providerSettingsService,
  settingService: {
    async get() {
      return settings;
    },
    async update(patch: unknown) {
      const next = patch as typeof settings;
      const patchedProviders = next.providerExecutionPolicy?.providers ?? {};
      const providers = {
        ...settings.providerExecutionPolicy?.providers,
        ...patchedProviders,
      };
      for (const [providerId, override] of Object.entries(patchedProviders)) {
        if (!override.context && !override.privacy) delete providers[providerId];
      }
      settings = appSettingsSchema.parse({
        ...settings,
        ...next,
        ...(next.providerExecutionPolicy
          ? {
              providerExecutionPolicy: {
                context: {
                  ...settings.providerExecutionPolicy?.context,
                  ...next.providerExecutionPolicy.context,
                },
                privacy: {
                  ...settings.providerExecutionPolicy?.privacy,
                  ...next.providerExecutionPolicy.privacy,
                },
                ...(Object.keys(providers).length ? { providers } : {}),
              },
            }
          : {}),
      });
      sessionStorage.setItem(key, JSON.stringify(settings));
    },
  },
  broadcastService: { ...layoutServices.broadcastService, send: async () => {} },
  lcodeAgentService: { syncAppRuntimePreferences: async () => {} },
  usageStatsService: {
    async getProviderUsageSnapshot(request: { range: "24h" | "7d" | "30d"; providerId?: string }) {
      reads++;
      usageProviderQueries.push(request.providerId ?? "@all");
      const gate = nextUsageGate;
      nextUsageGate = undefined;
      if (gate) await gate;
      if (new URLSearchParams(location.search).has("usageUnavailable"))
        throw new Error("fixture usage unavailable");
      const now = Date.now();
      const snapshot = providerUsageSnapshotSchema.parse({
        source: "agent-db",
        range: request.range,
        generatedAt: now,
        since: now - 86400000,
        until: now,
        timeZone: "Asia/Shanghai",
        retentionDays: 30,
        summary: metric,
        daily: [],
        providers: [],
        accounts: [],
        models: [],
        offset: 0,
        limit: 100,
        totalRequests: observations ? 6 : 2,
        requests: observations
          ? privacyObservationRequests(
              request.providerId ?? PROVIDER_ID,
              now,
              observationRevision,
              new URLSearchParams(location.search).has("unknownContext"),
            )
          : [0, 1].map((index) => ({
              id: `fixture-request-${index}`,
              sessionId: "fixture-context-session",
              providerId:
                (liveProviders ? undefined : request.providerId) ??
                (index === 0 ? PROVIDER_ID : "oauth:fixture"),
              modelId: "builtin-a",
              authChannelId: null,
              accountConnectionId: null,
              querySource: "main_turn",
              status: "completed",
              startedAt: now - 2000 + index * 1000,
              durationMs: 2000,
              timeToFirstTokenMs: 100,
              totalTokens: 1000,
              inputTokens: 800,
              outputTokens: 200,
              retryCount: 0,
              errorCode: null,
              contextUsedTokens: 32000 + index * 8000,
              contextWindowTokens: new URLSearchParams(location.search).has("contextClamped")
                ? 200000
                : index === 0
                  ? null
                  : 128000,
              contextPolicy: new URLSearchParams(location.search).has("contextClamped")
                ? { thresholdTokens: 166000, workingTargetTokens: 272000 }
                : { thresholdTokens: 96000, workingTargetTokens: 96000 },
              privacy: {
                revision: "a".repeat(64),
                maskedValues: 1,
                maskedPlaces: 2,
                maskingMs: 3,
                inputBytes: 1200,
                sentBytes: 1100,
              },
            })),
      });
      if (!liveProviders) return snapshot;
      const requests = snapshot.requests.filter(
        (row) => !request.providerId || row.providerId === request.providerId,
      );
      return { ...snapshot, requests, totalRequests: requests.length };
    },
  },
} as unknown as IServiceAccessor;
Object.assign(window, {
  __providerManagement: {
    settings: () => settings,
    view: () => fixture.service.getView(),
    reads: () => reads,
    advanceObservation: () => observationRevision++,
    usageProviderQueries: () => [...usageProviderQueries],
    createProvider: (providerName: string) =>
      fixture.service.createPersonalProvider({ providerName }),
    renameProvider: async (id: string, providerName: string) => {
      const view = await fixture.service.getView();
      const provider = view.providers.find((v) => v.providerId === id);
      if (!provider) throw new Error("Fixture provider missing");
      return fixture.service.savePersonalProviderOverlay(id, provider.personalConfig ?? {}, {
        providerName,
      });
    },
    deleteProvider: (id: string) => fixture.service.deletePersonalProvider(id),
    deferNextUsage: () => {
      nextUsageGate = new Promise<void>((done) => {
        releaseUsage = done;
      });
    },
    releaseUsage: () => releaseUsage?.(),
  },
});
const alternateServices = {
  ...services,
  settingService: {
    async get() {
      return appSettingsSchema.parse({
        providerExecutionPolicy: { context: { mode: "custom", targetTokens: 64000 } },
      });
    },
    async update() {
      throw new Error("Alternate fixture owner must remain unchanged");
    },
  },
} as IServiceAccessor;
function HostServices({ children }: { children: ReactNode }) {
  const [alternate, setAlternate] = useState(false);
  Object.assign(window.__providerManagement, { switchSettingsHost: () => setAlternate((v) => !v) });
  return (
    <ServiceProvider services={alternate ? alternateServices : services}>
      {children}
    </ServiceProvider>
  );
}
applyTheme((params.get("theme") ?? "zai-dark") as Parameters<typeof applyTheme>[0]);
if (settingsShell) {
  localStorage.setItem("lcode-theme", params.get("theme") ?? "zai-dark");
  setPendingSettingsSection("modelProvider");
}
if (params.get("font"))
  document.documentElement.style.setProperty("--ui-font-size", params.get("font")! + "px");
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
    <HostServices>
      <LCodeIntlProvider initialLocale={params.get("locale") === "en-US" ? "en-US" : "zh-CN"}>
        <TooltipProvider>
          {settingsShell ? (
            <StoreProvider broadcastService={services.broadcastService}>
              <TabStoreProvider>
                <SettingsPage
                  isDesktop={settingsShell === "desktop"}
                  isWindowsDesktop={settingsShell === "desktop"}
                />
              </TabStoreProvider>
            </StoreProvider>
          ) : (
            <main className="h-dvh min-w-0 overflow-auto bg-background p-3 text-foreground">
              <ModelProviderSection workspacePath="/fixture/provider-management" />
            </main>
          )}
          <ConfirmDialogHost />
        </TooltipProvider>
      </LCodeIntlProvider>
    </HostServices>
  </PlatformProvider>,
);
