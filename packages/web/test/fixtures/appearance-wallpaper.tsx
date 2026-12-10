import { useState } from "react";
import { createRoot } from "react-dom/client";
import { appSettingsSchema, type IPlatformService } from "@lcode/shared";
import type { IServiceAccessor } from "@lcode/services";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { Button } from "@/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { AppearanceSectionContent } from "@/features/settings/appearance/SettingsCodePreview.js";
import { WallpaperSettingsSection } from "@/features/settings/appearance/WallpaperSettingsSection.js";
import { StartupAnimationSettingsSection } from "@/features/settings/appearance/StartupAnimationSettingsSection.js";
import { PetSettingsSection } from "@/features/settings/general/PetSettingsSection.js";
import { WorkspaceShellSurface } from "@/features/app-shell/layout/WorkspaceShellSurface.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@/features/preview/model/codePreviewSettings.js";
import { useWallpaperStore } from "@/features/app-shell/wallpaper/store/wallpaperStore.js";
import { applyTheme, type Theme } from "@/styles/useTheme.js";
import "@lcode/ui/styles.css";

let settings = appSettingsSchema.parse({});
let searches = 0,
  fullLoads = 0;
const services = {
  settingService: {
    get: async () => settings,
    update: async (patch: object) => {
      settings = appSettingsSchema.parse({ ...settings, ...patch });
    },
  },
  broadcastService: { send: async () => {}, on: () => () => {} },
} as unknown as IServiceAccessor;
function picture(color: string) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 24;
  const context = canvas.getContext("2d")!;
  context.fillStyle = color;
  context.fillRect(0, 0, 24, 24);
  return Uint8Array.from(atob(canvas.toDataURL("image/png").split(",")[1]!), (value) =>
    value.charCodeAt(0),
  );
}
const web = new URLSearchParams(location.search).has("web");
const offline = new URLSearchParams(location.search).has("offline");
const platform = {
  getBuiltinWallpaperUrl: web ? undefined : () => undefined,
  getStartupAnimationPresets: () => [],
  searchWallpaperMarket:
    web || offline
      ? undefined
      : async () => {
          document.getElementById("searches")!.textContent = String(++searches);
          return {
            page: 1,
            lastPage: 1,
            items: [
              {
                id: "abc123",
                thumbUrl: "https://th.wallhaven.cc/small/ab/abc123.jpg",
                fullUrl: "https://w.wallhaven.cc/full/ab/wallhaven-abc123.png",
                sourceUrl: "https://wallhaven.cc/w/abc123",
                width: 24,
                height: 24,
                fileSize: 100,
              },
            ],
          };
        },
  loadWallpaperMarketImage:
    web || offline
      ? undefined
      : async (request: { thumbnail?: boolean }) => {
          if (!request.thumbnail)
            document.getElementById("downloads")!.textContent = String(++fullLoads);
          return { mime: "image/png", bytes: picture("#ff0000") };
        },
} as unknown as IPlatformService;
function App() {
  const [project, setProject] = useState(false);
  const [locale, setLocale] = useState<"zh-CN" | "en-US">("zh-CN");
  const [theme, setTheme] = useState<Theme>("zai-light");
  const [font, setFont] = useState(14);
  const [code, setCode] = useState(DEFAULT_CODE_PREVIEW_SETTINGS);
  const current = useWallpaperStore((state) => state.currentImageId);
  const stored = useWallpaperStore((state) => state.record);
  return (
    <ServiceProvider services={services}>
      <PlatformProvider platform={platform}>
        <LCodeIntlProvider initialLocale={locale} key={locale}>
          <main className="mx-auto min-h-dvh min-w-0 max-w-4xl space-y-3 bg-background p-4 text-ui-base text-foreground">
            <div className="flex flex-wrap gap-2">
              <Select value={locale} onValueChange={(value) => setLocale(value as typeof locale)}>
                <SelectTrigger aria-label="Language">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="zh-CN">中文</SelectItem>
                  <SelectItem value="en-US">English</SelectItem>
                </SelectContent>
              </Select>
              <Button variant="outline" onClick={() => setProject(!project)}>
                {project ? "打开外观设置" : "返回项目"}
              </Button>
              <output id="searches">{searches}</output>
              <output id="downloads">{fullLoads}</output>
              <output id="current-image" hidden>
                {current}
              </output>
              <output id="saved-image" hidden>
                {stored.selectedImageId}
              </output>
            </div>
            <div hidden={project}>
              <AppearanceSectionContent
                theme={theme}
                setTheme={(value) => {
                  setTheme(value);
                  applyTheme(value);
                }}
                uiFontSizePx={font}
                setUiFontSizePx={(value) => {
                  setFont(value);
                  document.documentElement.style.setProperty("--ui-font-size", `${value}px`);
                }}
                codePreviewSettings={code}
                setCodePreviewSettings={(patch) => setCode({ ...code, ...patch })}
                desktopSections={
                  <>
                    <WallpaperSettingsSection />
                    <StartupAnimationSettingsSection />
                    <PetSettingsSection />
                  </>
                }
              />
            </div>
            <section hidden={!project} style={{ height: 384 }} data-testid="appearance-project">
              <WorkspaceShellSurface
                isNativeDesktop
                isNarrowWebLayout={false}
                wallpaperVisible={project}
              >
                <div className="h-full flex-1" />
              </WorkspaceShellSurface>
            </section>
          </main>
        </LCodeIntlProvider>
      </PlatformProvider>
    </ServiceProvider>
  );
}
applyTheme("zai-light");
document.documentElement.style.height = "auto";
document.body.style.height = "auto";
document.body.style.overflow = "auto";
document.getElementById("root")!.style.height = "auto";
document.getElementById("root")!.style.overflow = "visible";
createRoot(document.getElementById("root")!).render(<App />);
