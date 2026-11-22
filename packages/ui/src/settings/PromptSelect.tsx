export function PromptSelect({
  label,
  value,
  options,
  onChange,
  disabled,
  hideLabel,
}: {
  label: string;
  value: string;
  options: Array<{ label: string; value: string; disabled?: boolean }>;
  onChange(value: string): void;
  disabled?: boolean;
  hideLabel?: boolean;
}) {
  return (
    <label className="grid w-full min-w-0 gap-1.5 text-ui-sm font-medium text-foreground">
      <span className={hideLabel ? "sr-only" : undefined}>{label}</span>
      <select
        disabled={disabled}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-9 w-full min-w-0 rounded-lg border border-input-border bg-input px-2 text-ui-base font-normal text-foreground outline-none hover:border-input-border-hover focus-visible:border-input-border-focused focus-visible:bg-input-focused disabled:opacity-50"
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
