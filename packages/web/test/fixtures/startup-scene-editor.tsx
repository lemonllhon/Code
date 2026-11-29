import { createRoot } from "react-dom/client";
import type { IPlatformService } from "@lcode/shared";
import {
  startupAnimationSettingsSchema,
  type StartupAnimationSettings,
} from "@lcode/shared/startup-animation";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { LCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { StartupSceneEditor } from "@/settings/StartupSceneEditor.js";
import "@lcode/ui/styles.css";

const mediaRequests: Array<{ name: string; finish: (success: boolean) => void }> = [];
const saveRequests: Array<{
  settings: Partial<StartupAnimationSettings>;
  finish: (success: boolean) => void;
}> = [];
const storedMedia: string[] = [];
const imageId = "2cb5d2aa-abe4-4d00-ac81-4117ea543c91";
const platform = {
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
    return imageId;
  },
} as unknown as IPlatformService;
const value = startupAnimationSettingsSchema.parse({ preset: "aemeath" });
const fixture = {
  mediaRequests,
  saveRequests,
  storedMedia,
  imageId,
};
Object.assign(globalThis, { startupSceneEditorFixture: fixture });

createRoot(document.getElementById("root")!).render(
  <PlatformProvider platform={platform}>
    <LCodeIntlProvider initialLocale="zh-CN">
      <StartupSceneEditor
        value={value}
        save={(settings) =>
          new Promise<boolean>((finish) => saveRequests.push({ settings, finish }))
        }
      />
    </LCodeIntlProvider>
  </PlatformProvider>,
);
