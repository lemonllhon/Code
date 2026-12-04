import { useId } from "react";
import { cn } from "@/components/lib/utils.js";
import { OptionSelect } from "@/components/ui/option-select.js";
import { Label } from "@/components/ui/label.js";

export function PromptSelect({
  label,
  value,
  options,
  onChange,
  disabled,
  hideLabel,
  compact,
}: {
  label: string;
  value: string;
  options: Array<{ label: string; value: string; disabled?: boolean }>;
  onChange(value: string): void;
  disabled?: boolean;
  hideLabel?: boolean;
  compact?: boolean;
}) {
  const id = useId();
  return (
    <div
      className={cn(
        "grid w-full min-w-0 gap-1.5 text-ui-sm font-medium text-foreground",
        compact && "grid-cols-[auto_minmax(0,1fr)] items-center gap-2",
      )}
    >
      <Label htmlFor={id} className={hideLabel ? "sr-only" : undefined}>
        {label}
      </Label>
      <OptionSelect
        id={id}
        label={label}
        disabled={disabled}
        value={value}
        onChange={onChange}
        options={options}
        size="lg"
        className={cn(
          "w-full min-w-0 font-normal",
          compact ? "min-h-7 text-ui-sm" : "min-h-9 text-ui-base",
        )}
      />
    </div>
  );
}
