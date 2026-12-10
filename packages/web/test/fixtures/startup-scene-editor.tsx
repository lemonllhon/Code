import { applyStartupAnimationUpdate } from "@lcode/shared/startup-animation-update";
import { createRoot } from "react-dom/client";
import type { AppSettings, IPlatformService } from "@lcode/shared";
import type { IServiceAccessor } from "@lcode/services";
import {
  startupAnimationSettingsSchema,
  type StartupAnimationUpdate,
  type StartupAnimationUpdateResult,
} from "@lcode/shared/startup-animation";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { StartupSceneEditor } from "@/features/settings/appearance/StartupSceneEditor.js";
import { StartupAnimationSettingsSection } from "@/features/settings/appearance/StartupAnimationSettingsSection.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import "@lcode/ui/styles.css";

const mediaRequests: Array<{ name: string; finish: (success: boolean) => void }> = [];
const saveRequests: Array<{
  request: StartupAnimationUpdate;
  finish: (success: boolean) => void;
}> = [];
const storedMedia: string[] = [];
const imageId = "2cb5d2aa-abe4-4d00-ac81-4117ea543c91";
const integrated = new URLSearchParams(location.search).has("integrated");
const value = startupAnimationSettingsSchema.parse({ preset: "aemeath" });
let directSettings = value;
let settings: AppSettings = { desktopStartupAnimation: { ...value, mode: "cinematic" } };
let finishStorage: (() => void) | undefined;
let lastResult: StartupAnimationUpdateResult | undefined;
let settingsReads = 0;
const listeners = new Set<() => void>();
const services = {
  settingService: {
    get: async () => {
      settingsReads += 1;
      return settings;
    },
    updateStartupAnimation: async (request: StartupAnimationUpdate) => {
      lastResult = applyStartupAnimationUpdate(settings.desktopStartupAnimation, request);
      if (lastResult.status === "applied") {
        settings = { ...settings, desktopStartupAnimation: lastResult.settings };
      }
      return lastResult;
    },
  },
  broadcastService: { send: async () => {} },
} as unknown as IServiceAccessor;
const platform = {
  onSettingsChanged(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  syncAppSettings() {
    for (const listener of listeners) listener();
  },
  validateStartupSceneMedia(file: File) {
    return new Promise<void>((resolve, reject) => {
      mediaRequests.push({
        name: file.name,
        finish: (success) => (success ? resolve() : reject(new Error("Invalid fixture media"))),
      });
    });
  },
  saveStartupSceneImage: async (file: File) => {
    storedMedia.push(file.name);
    if (integrated) await new Promise<void>((resolve) => (finishStorage = resolve));
    return imageId;
  },
} as unknown as IPlatformService;
const fixture = {
  mediaRequests,
  saveRequests,
  storedMedia,
  imageId,
  readSettings: () => settings,
  get settingsReads() {
    return settingsReads;
  },
  get lastResult() {
    return lastResult;
  },
  finishStorage: () => finishStorage?.(),
  async applyExternalChange(request: StartupAnimationUpdate) {
    await services.settingService.updateStartupAnimation(request);
    for (const listener of listeners) listener();
  },
};
Object.assign(globalThis, { startupSceneEditorFixture: fixture });

createRoot(document.getElementById("root")!).render(
  <PlatformProvider platform={platform}>
    <LCodeIntlProvider initialLocale="zh-CN">
      {integrated ? (
        <ServiceProvider services={services}>
          <StartupAnimationSettingsSection />
        </ServiceProvider>
      ) : (
        <StartupSceneEditor
          value={value}
          save={(request) =>
            new Promise<StartupAnimationUpdateResult | undefined>((resolve) =>
              saveRequests.push({
                request,
                finish: (success) => {
                  if (!success) {
                    resolve(undefined);
                    return;
                  }
                  const result = applyStartupAnimationUpdate(directSettings, request);
                  if (result.status === "applied") directSettings = result.settings;
                  resolve(result);
                },
              }),
            )
          }
        />
      )}
    </LCodeIntlProvider>
  </PlatformProvider>,
);
