import { cn } from "@/components/lib/utils.js";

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
  return (
    <label
      className={cn(
        "grid w-full min-w-0 gap-1.5 text-ui-sm font-medium text-foreground",
        compact && "grid-cols-[auto_minmax(0,1fr)] items-center gap-2",
      )}
    >
      <span className={hideLabel ? "sr-only" : undefined}>{label}</span>
      <select
        disabled={disabled}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={cn(
          "w-full min-w-0 rounded-lg border border-input-border bg-input px-2 font-normal text-foreground outline-none hover:border-input-border-hover focus-visible:border-input-border-focused focus-visible:bg-input-focused disabled:opacity-50",
          compact ? "min-h-7 text-ui-sm" : "min-h-9 text-ui-base",
        )}
      >
        {options.map((item) => (
          <option key={item.value} value={item.value} disabled={item.disabled}>
            {item.label}
          </option>
        ))}
      </select>
    </label>
  );
}
