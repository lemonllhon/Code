import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Slider } from "@/components/controls/Slider.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useWallpaper } from "@/features/app-shell/wallpaper/hooks/useWallpaper.js";
import {
  WALLPAPER_FILL_MODES,
  type WallpaperAppearance,
} from "@/features/app-shell/wallpaper/store/wallpaperAppearance.js";

export function WallpaperAppearanceControls({
  showFill = true,
  disabled = false,
}: {
  showFill?: boolean;
  disabled?: boolean;
}) {
  const { appearance, updateAppearance } = useWallpaper();
  const { intl } = useLCodeIntl();
  const text = (key: string) => intl.formatMessage({ id: `settings.wallpaper.${key}` });
  return (
    <div
      data-testid="wallpaper-appearance-controls"
      className="grid min-w-0 gap-x-6 gap-y-3 border-t border-border pt-3 sm:grid-cols-2"
    >
      {showFill ? (
        <div className="flex min-w-0 items-center justify-between gap-3">
          <span className="text-ui-caption text-foreground-subtle">{text("fill")}</span>
          <Select
            value={appearance.fill}
            disabled={disabled}
            onValueChange={(fill: WallpaperAppearance["fill"]) => void updateAppearance({ fill })}
          >
            <SelectTrigger aria-label={text("fill")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {WALLPAPER_FILL_MODES.map((fill) => (
                <SelectItem key={fill} value={fill}>
                  {text(`fill.${fill}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      {(["maskOpacity", "blur", "panelOpacity"] as const).map((key) => (
        <div
          key={key}
          className="flex min-w-0 items-center gap-3"
          title={key === "blur" ? undefined : text(`${key}Hint`)}
        >
          <span className="shrink-0 text-ui-caption text-foreground-subtle">{text(key)}</span>
          <Slider
            style={{ width: "auto", flex: 1, minWidth: "3rem" }}
            min={0}
            max={key === "blur" ? 24 : key === "maskOpacity" ? 99 : 100}
            step={1}
            disabled={disabled}
            aria-label={text(key)}
            value={key === "blur" ? appearance[key] : Math.round(appearance[key] * 100)}
            onChange={(value) =>
              void updateAppearance({ [key]: value / (key === "blur" ? 1 : 100) })
            }
          />
          <output className="w-10 shrink-0 text-right text-ui-caption tabular-nums text-foreground-subtle">
            {key === "blur" ? `${appearance[key]} px` : `${Math.round(appearance[key] * 100)}%`}
          </output>
        </div>
      ))}
    </div>
  );
}
