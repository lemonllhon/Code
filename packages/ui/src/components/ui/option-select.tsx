import { useState } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select.js";

export function OptionSelect({
  label,
  id,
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
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly { value: string; label: string; disabled?: boolean }[];
  disabled?: boolean;
  className?: string;
  placeholder?: string;
  testId?: string;
  size?: "xs" | "sm" | "default" | "lg";
}) {
  const [open, setOpen] = useState(false);
  // 禁用结束当前展开，恢复可用时不得重新打开旧列表。
  if (disabled && open) setOpen(false);

  // Radix 把空字符串留给占位符，实际可选的空值须与占位状态区分。
  const selected = options.some((option) => option.value === value) ? `option:${value}` : "";
  return (
    <Select
      value={selected}
      disabled={disabled}
      open={open && !disabled}
      onOpenChange={(next) => setOpen(next && !disabled)}
      onValueChange={(next) => {
        if (!disabled) onChange(next.slice("option:".length));
      }}
    >
      <SelectTrigger
        id={id}
        aria-label={label}
        size={size}
        className={className}
        data-testid={testId}
        data-value={value}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent
        position="popper"
        align="start"
        // Radix 的行内样式会让退出动画里的旧选项继续响应点击，收起时停用整个浮层。
        inert={!open || disabled}
      >
        {options.map((option) => (
          <SelectItem
            key={option.value}
            value={`option:${option.value}`}
            disabled={disabled || option.disabled}
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
