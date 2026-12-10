import { useId, useRef, useState } from "react";
import { Upload } from "lucide-react";
import { Slider } from "@/components/controls/Slider.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Label } from "@/components/ui/label.js";

const COLOR_CHANNELS = ["R", "G", "B"] as const;
const HEX_COLOR = /^#[\da-f]{6}$/i;

export function StartupSceneConflictActions({
  original,
  busy,
  onLoad,
  onReplace,
}: {
  original: boolean;
  busy: boolean;
  onLoad: () => void;
  onReplace: () => void;
}) {
  const { intl } = useLCodeIntl();
  const text = (key: string) => intl.formatMessage({ id: `settings.startupScene.${key}` });
  return (
    <div className="space-y-2">
      <p role="alert" className="text-ui-caption text-foreground">
        {text("conflict")}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={busy} onClick={onLoad}>
          {text("loadSaved")}
        </Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={onReplace}>
          {text(original ? "retryOriginal" : "replaceSaved")}
        </Button>
      </div>
    </div>
  );
}

export function StartupSceneColorField({
  label,
  formatError,
  value,
  onChange,
}: {
  label: string;
  formatError: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const fieldId = useId();
  const [editing, setEditing] = useState<string>();
  const [showError, setShowError] = useState(false);
  const invalid = showError && editing !== undefined && !HEX_COLOR.test(editing);
  const channels = COLOR_CHANNELS.map((_, index) =>
    Number.parseInt(value.slice(1 + index * 2, 3 + index * 2), 16),
  );
  const commit = () => {
    if (editing === undefined) return;
    // Enter 与失焦共用校验。无效输入留在颜色框供修正，场景保留最后的有效值。
    if (!HEX_COLOR.test(editing)) {
      setShowError(true);
      return;
    }
    onChange(editing.toLowerCase());
    setEditing(undefined);
    setShowError(false);
  };
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={fieldId} className="text-ui-caption">
        {label}
      </Label>
      <div className="flex min-w-0 items-center gap-1.5">
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              aria-label={`${label} RGB`}
              className="shrink-0 px-2"
            >
              <span
                aria-hidden="true"
                className="size-4 rounded-sm border border-border"
                style={{ backgroundColor: value }}
              />
            </Button>
          </PopoverTrigger>
          <PopoverContent aria-label={`${label} RGB`} align="start" className="w-52 gap-2 p-3">
            {COLOR_CHANNELS.map((channel, index) => (
              <div key={channel} className="flex min-w-0 items-center gap-2">
                <span aria-hidden="true" className="w-3 text-ui-caption text-foreground-subtle">
                  {channel}
                </span>
                <Slider
                  aria-label={`${label} ${channel}`}
                  min={0}
                  max={255}
                  step={1}
                  value={channels[index]!}
                  style={{ width: "100%", minWidth: 0 }}
                  onChange={(next) => {
                    const hex = channels
                      .map((amount, current) =>
                        (current === index ? next : amount).toString(16).padStart(2, "0"),
                      )
                      .join("");
                    onChange(`#${hex}`);
                    setEditing(undefined);
                    setShowError(false);
                  }}
                />
                <span
                  aria-hidden="true"
                  className="w-7 text-right text-ui-caption tabular-nums text-foreground-subtle"
                >
                  {channels[index]}
                </span>
              </div>
            ))}
          </PopoverContent>
        </Popover>
        <Input
          id={fieldId}
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 font-mono"
          maxLength={7}
          value={editing ?? value}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${fieldId}-error` : undefined}
          onChange={(event) => setEditing(event.currentTarget.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            }
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setEditing(undefined);
              setShowError(false);
            }
          }}
        />
      </div>
      {invalid && (
        <p id={`${fieldId}-error`} role="alert" className="text-ui-caption text-destructive">
          {formatError}
        </p>
      )}
    </div>
  );
}

export function StartupSceneMediaPicker({
  label,
  name,
  onChoose,
}: {
  label: string;
  name: string;
  onChoose: (file: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex min-w-0 basis-full flex-col gap-1 sm:basis-64 sm:flex-1">
      <span className="truncate text-ui-caption text-foreground-subtle" title={name}>
        {name}
      </span>
      <Input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/avif,video/mp4,video/webm"
        aria-label={label}
        className="hidden"
        tabIndex={-1}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) onChoose(file);
        }}
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="justify-start"
        onClick={() => input.current?.click()}
      >
        <Upload aria-hidden="true" className="size-3.5" />
        {label}
      </Button>
    </div>
  );
}
