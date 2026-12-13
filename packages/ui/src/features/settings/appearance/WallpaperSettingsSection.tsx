import { useState } from "react";
import { Images } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useWallpaper } from "@/features/app-shell/wallpaper/hooks/useWallpaper.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  WALLPAPER_SOURCES,
  type WallpaperSource,
} from "@/features/app-shell/wallpaper/store/wallpaperStorage.js";
import { AppearanceGroup } from "./AppearanceGroup.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";
import { WallpaperMarketDialog } from "./WallpaperMarketDialog.js";
import { WallpaperAppearanceControls } from "./WallpaperAppearanceControls.js";
import { WallpaperSlideshowControls } from "./WallpaperSlideshowControls.js";

export function WallpaperSettingsSection() {
  const { intl } = useLCodeIntl();
  const { record, supported, busy, failed, select, builtinUrl } = useWallpaper();
  const [open, setOpen] = useState(false);
  const text = (key: string) => intl.formatMessage({ id: `settings.wallpaper.${key}` });
  if (!supported) return null;
  return (
    <AppearanceGroup
      icon={<Images />}
      title={text("title")}
      description={text("description")}
      testId="wallpaper-settings"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="text-ui-sm text-foreground-subtle">{text("source")}</span>
        <Select
          value={record.source}
          disabled={busy}
          onValueChange={(value: WallpaperSource) => void select(value)}
        >
          <SelectTrigger size="lg" aria-label={text("source")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {WALLPAPER_SOURCES.map((source) => (
              <SelectItem
                key={source}
                value={source}
                disabled={(source === "baili" || source === "aemeath") && !builtinUrl(source)}
              >
                {text(source)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {record.source === "custom" ? (
          <>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setOpen(true)}>
              <Images className="size-3.5" />
              {text("chooseImage")}
            </Button>
            <span className="text-ui-caption text-foreground-subtle">
              {intl.formatMessage(
                { id: "settings.wallpaper.imageCount" },
                { count: record.images.length },
              )}
            </span>
            {!record.images.length ? (
              <span className="text-ui-caption text-foreground-subtle">{text("emptyCustom")}</span>
            ) : null}
          </>
        ) : null}
      </div>
      {record.source === "custom" ? <WallpaperSlideshowControls /> : null}
      {/* 背景关闭时隐藏外观调节区（IndexedDB 参数继续保留），避免误导用户以为模糊/遮罩仍在生效。 */}
      {record.source !== "none" ? (
        <WallpaperAppearanceControls showFill={record.source !== "aemeath"} disabled={busy} />
      ) : null}
      <WallpaperMarketDialog open={open && record.source === "custom"} onOpenChange={setOpen} />
      {(record.source === "baili" || record.source === "aemeath") && !builtinUrl(record.source) ? (
        <p className="text-ui-caption text-foreground-subtle">{text("unavailable")}</p>
      ) : null}
      {failed ? (
        <SettingsNotice tone="destructive" surface="inset" role="alert">
          {text("failed")}
        </SettingsNotice>
      ) : null}
    </AppearanceGroup>
  );
}
