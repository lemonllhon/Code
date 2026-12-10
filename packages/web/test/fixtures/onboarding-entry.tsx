import { createRoot } from "react-dom/client";
import type { IServiceAccessor } from "@lcode/services";
import { appSettingsSchema, type AppSettings } from "@lcode/shared";
import { SettingsPage } from "@/features/settings/shell/SettingsPage.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { StoreProvider } from "@/shared/store/StoreProvider.js";
import { TabStoreProvider } from "@/features/app-shell/store/TabStoreProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { OccupationOnboarding } from "@/features/onboarding/OccupationOnboarding.js";
import { OnboardingDialog } from "@/features/onboarding/OnboardingDialog.js";
import { services as layoutServices, platform } from "./mobile-layout-data.js";
import "@/styles/index.css";

const query = new URLSearchParams(location.search);
const first = query.has("first");
let promptHandled = !first;
const pendingDetections: Array<() => void> = [];
const facts = {
  settingsWrites: 0,
  records: 0,
  scans: 0,
  imports: 0,
  detectCalls: 0,
  detectCompleted: 0,
  telemetry: [] as string[],
  releaseDetections: () => {
    for (const resolve of pendingDetections.splice(0)) resolve();
  },
};
Object.assign(window, { __onboardingEntry: facts });
let settings = appSettingsSchema.parse({ onboardingOccupation: first ? undefined : "developer" });
localStorage.setItem("lcode-theme", query.has("english") ? "zai-dark" : "zai-light");
const services = {
  ...layoutServices,
  settingService: {
    ...layoutServices.settingService,
    get: async () => settings,
    update: async (patch: Partial<AppSettings>) => {
      facts.settingsWrites++;
      settings = { ...settings, ...patch };
    },
  },
  onboardingRecordService: {
    claimAnonymousRecord: async () => {},
    shouldOnboard: async () => first && facts.records === 0,
    getLatestEntry: async () => null,
    appendRecord: async () => {
      facts.records++;
    },
  },
  settingsSyncService: {
    getFirstRunPromptState: async () => ({ handled: promptHandled }),
    markFirstRunPromptHandled: async () => {
      promptHandled = true;
    },
    detect: async () => {
      facts.detectCalls++;
      if (query.has("hold")) await new Promise<void>((resolve) => pendingDetections.push(resolve));
      facts.detectCompleted++;
      return { agents: [] };
    },
  },
  lcodeTaskService: {
    ...layoutServices.lcodeTaskService,
    scanImportableSessions: async () => {
      facts.scans++;
      return [];
    },
    importSessions: async () => {
      facts.imports++;
      throw new Error("Unexpected import");
    },
  },
} as unknown as IServiceAccessor;

createRoot(document.getElementById("root")!).render(
  <PlatformProvider
    platform={{
      ...platform,
      reportTelemetryEvent: async (event) => {
        facts.telemetry.push(event.elementName);
      },
    }}
  >
    <ServiceProvider services={services}>
      <StoreProvider broadcastService={services.broadcastService}>
        <TabStoreProvider>
          <LCodeIntlProvider initialLocale={query.has("english") ? "en-US" : "zh-CN"}>
            <TooltipProvider>
              <OccupationOnboarding>
                <SettingsPage isDesktop={!query.has("web")} isMacDesktop={!query.has("web")} />
                <OnboardingDialog
                  workspacePath={query.has("empty") ? undefined : "/fixture/onboarding"}
                  isDesktop={!query.has("web")}
                />
              </OccupationOnboarding>
            </TooltipProvider>
          </LCodeIntlProvider>
        </TabStoreProvider>
      </StoreProvider>
    </ServiceProvider>
  </PlatformProvider>,
);
