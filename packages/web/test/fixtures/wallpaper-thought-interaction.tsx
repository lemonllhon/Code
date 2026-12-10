import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { IPlatformService, LCodeConfigOption } from "@lcode/shared";
import { ThoughtLevelCycleControl } from "@/features/composer/toolbar/ThoughtLevelCycleControl.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { LCodeIntlProvider, useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { WorkspaceShellSurface } from "@/features/app-shell/layout/WorkspaceShellSurface.js";
import { useWallpaperStore } from "@/features/app-shell/wallpaper/store/wallpaperStore.js";
import { applyTheme } from "@/styles/useTheme.js";
import "@lcode/ui/styles.css";

const query = new URLSearchParams(location.search);
const platform = { getBuiltinWallpaperUrl: () => undefined } as unknown as IPlatformService;
applyTheme(query.has("dark") ? "zai-dark" : "zai-light");
const canvas = document.createElement("canvas");
canvas.width = canvas.height = 32;
canvas.getContext("2d")!.fillStyle = "#284e8f";
canvas.getContext("2d")!.fillRect(0, 0, 32, 32);
const initialized = new Promise<void>((resolve) =>
  canvas.toBlob((blob) => {
    void useWallpaperStore
      .getState()
      .importImage(blob!)
      .then(() =>
        useWallpaperStore.getState().updateAppearance({ maskOpacity: 0, panelOpacity: 0, blur: 4 }),
      )
      .then(() => resolve());
  }),
);
function Fixture() {
  const { intl } = useLCodeIntl();
  const ref = useRef<HTMLSpanElement | null>(null);
  const [value, setValue] = useState("high");
  const [active, setActive] = useState(true);
  const option: LCodeConfigOption = {
    id: "reasoningLevel",
    name: "reasoningLevel",
    type: "select",
    category: "thought_level",
    currentValue: value,
    options: ["disabled", "low", "medium", "high", "max"].map((value) => ({ name: value, value })),
  };
  Object.assign(window, {
    __wallpaperThought: {
      visible: setActive,
      importAvif: async (bytes: number[]) => {
        await initialized;
        return useWallpaperStore
          .getState()
          .importImage(new Blob([new Uint8Array(bytes)], { type: "image/avif" }));
      },
    },
  });
  return (
    <WorkspaceShellSurface isNativeDesktop isNarrowWebLayout={false} wallpaperVisible={active}>
      <main className="flex min-h-0 w-full flex-1 flex-col justify-end bg-background p-4 text-ui-base text-foreground">
        <div className="@container/composer flex items-center gap-3">
          <ThoughtLevelCycleControl
            interactionMode="slider"
            option={option}
            intl={intl}
            triggerRef={ref}
            restoreFocusSelector={null}
            labelVisibilityClassName="inline-flex"
            onValueChange={setValue}
          />
          <output data-testid="selected-thought">{value}</output>
        </div>
      </main>
    </WorkspaceShellSurface>
  );
}
createRoot(document.getElementById("root")!).render(
  <PlatformProvider platform={platform}>
    <LCodeIntlProvider>
      <TooltipProvider>
        <Fixture />
      </TooltipProvider>
    </LCodeIntlProvider>
  </PlatformProvider>,
);
