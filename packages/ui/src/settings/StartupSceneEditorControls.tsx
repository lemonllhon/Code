import { useId, useRef, useState } from "react";
import { Upload } from "lucide-react";
import { Slider } from "@/components/controls/Slider.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";

const COLOR_CHANNELS = ["R", "G", "B"] as const;

export function StartupSceneColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const fieldId = useId();
  const [editing, setEditing] = useState<string>();
  const channels = COLOR_CHANNELS.map((_, index) =>
    Number.parseInt(value.slice(1 + index * 2, 3 + index * 2), 16),
  );
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={fieldId} className="text-ui-caption">
        {label}
      </label>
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
          onChange={(event) => setEditing(event.currentTarget.value)}
          onBlur={() => {
            // 试填值只有符合现有六位十六进制约束时才进入可保存草稿。
            if (editing && /^#[\da-f]{6}$/i.test(editing)) onChange(editing.toLowerCase());
            setEditing(undefined);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
      </div>
    </div>
  );
}

export function StartupSceneMediaPicker({
  label,
  name,
  disabled,
  onChoose,
}: {
  label: string;
  name: string;
  disabled: boolean;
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
        disabled={disabled}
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
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        <Upload aria-hidden="true" className="size-3.5" />
        {label}
      </Button>
    </div>
  );
}
