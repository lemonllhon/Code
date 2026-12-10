import { useId, useState } from "react";
import { NumberInput } from "@/components/controls/NumberInput.js";
import { Label } from "@/components/ui/label.js";
import { Switch } from "@/components/ui/switch.js";
import { useWallpaper } from "@/features/app-shell/wallpaper/hooks/useWallpaper.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { isWallpaperInterval } from "@/features/app-shell/wallpaper/store/wallpaperStorage.js";

function IntervalInput({
  value,
  disabled,
  save,
  label,
}: {
  value: number;
  disabled: boolean;
  save: (value: number) => Promise<boolean>;
  label: string;
}) {
  const [draft, setDraft] = useState(String(value));
  const [invalid, setInvalid] = useState(false);
  const { intl } = useLCodeIntl();
  const range = intl.formatMessage({ id: "settings.wallpaper.intervalRange" });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <NumberInput
        min={5}
        max={86400}
        step={1}
        value={draft}
        aria-label={label}
        aria-invalid={invalid}
        title={range}
        disabled={disabled}
        className="w-24"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (!isWallpaperInterval(Number(draft))) {
            setInvalid(true);
            return;
          }
          setInvalid(false);
          void save(Number(draft)).then((ok) => {
            if (!ok) setDraft(String(value));
          });
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") {
            setDraft(String(value));
            setInvalid(false);
          }
        }}
      />
      {invalid ? (
        <span role="alert" className="text-ui-caption text-destructive">
          {range}
        </span>
      ) : null}
    </div>
  );
}

export function WallpaperSlideshowControls() {
  const { record, busy, updateSlideshow } = useWallpaper();
  const { intl } = useLCodeIntl();
  const id = useId();
  const text = (key: string) => intl.formatMessage({ id: `settings.wallpaper.${key}` });
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2" data-testid="wallpaper-slideshow">
      <Label htmlFor={id} className="flex items-center gap-2 font-normal">
        <Switch
          id={id}
          checked={record.slideshow.enabled}
          disabled={busy}
          onCheckedChange={(enabled) => void updateSlideshow({ enabled })}
        />
        {text("slideshow")}
      </Label>
      <div className="flex items-center gap-2 text-ui-caption">
        <span className="text-foreground-subtle">{text("interval")}</span>
        <IntervalInput
          key={record.slideshow.intervalSeconds}
          value={record.slideshow.intervalSeconds}
          disabled={busy}
          label={text("interval")}
          save={(intervalSeconds) => updateSlideshow({ intervalSeconds })}
        />
        <span className="text-foreground-subtle">{text("seconds")}</span>
      </div>
      <span className="text-ui-caption text-foreground-subtle">
        {text(record.images.length < 2 ? "slideshowNeedImages" : "slideshowNote")}
      </span>
    </div>
  );
}
