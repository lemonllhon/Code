import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select.js";

export function OptionSelect({
  label,
  value,
  onChange,
  options,
  disabled,
  className,
  placeholder,
  testId,
  size,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly { value: string; label: string; disabled?: boolean }[];
  disabled?: boolean;
  className?: string;
  placeholder?: string;
  testId?: string;
  size?: "xs" | "sm" | "default" | "lg";
}) {
  // Radix 把空字符串留给占位符，实际可选的空值须与占位状态区分。
  const selected = options.some((option) => option.value === value) ? `option:${value}` : "";
  return (
    <Select
      value={selected}
      disabled={disabled}
      onValueChange={(next) => onChange(next.slice("option:".length))}
    >
      <SelectTrigger
        aria-label={label}
        size={size}
        className={className}
        data-testid={testId}
        data-value={value}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent position="popper" align="start">
        {options.map((option) => (
          <SelectItem
            key={option.value}
            value={`option:${option.value}`}
            disabled={option.disabled}
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
