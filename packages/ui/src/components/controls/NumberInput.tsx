import { ChevronDown, ChevronUp } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/shared/lib/utils.js";
import { Input, type InputProps } from "@/components/ui/input.js";

export interface NumberInputProps extends Omit<InputProps, "type"> {
  /** 可选尾部单位后缀（如 px、s、%）。 */
  unit?: ReactNode;
  /** 是否展示主题化上下步进按钮（替代被隐藏的原生 spin button）。 */
  stepper?: boolean;
  onStepUp?: () => void;
  onStepDown?: () => void;
  canStepUp?: boolean;
  canStepDown?: boolean;
  stepUpLabel?: string;
  stepDownLabel?: string;
  stepUpTestId?: string;
  stepDownTestId?: string;
  wrapperClassName?: string;
  inputProps?: ComponentProps<typeof Input>;
}

/**
 * 共享数值输入控件：统一隐藏系统 spin 按钮，提供可选主题步进按钮、单位后缀与 tabular-nums 排版。
 */
export function NumberInput({
  unit,
  stepper = false,
  onStepUp,
  onStepDown,
  canStepUp = true,
  canStepDown = true,
  stepUpLabel = "+1",
  stepDownLabel = "-1",
  stepUpTestId,
  stepDownTestId,
  wrapperClassName,
  className,
  disabled,
  inputMode = "numeric",
  ...props
}: NumberInputProps) {
  const hasChrome = Boolean(unit) || stepper;

  const inputElement = (
    <Input
      type="number"
      inputMode={inputMode}
      disabled={disabled}
      data-slot="number-input"
      className={cn(
        "tabular-nums",
        unit && !stepper && "pr-8",
        stepper && !unit && "pr-9",
        stepper && unit && "pr-16",
        className,
      )}
      {...props}
    />
  );

  if (!hasChrome) {
    return inputElement;
  }

  return (
    <div className={cn("relative min-w-0", wrapperClassName)}>
      {inputElement}
      {unit ? (
        <span
          className={cn(
            "pointer-events-none absolute inset-y-0 flex items-center text-ui-caption text-foreground-subtle",
            stepper ? "right-9" : "right-2",
          )}
        >
          {unit}
        </span>
      ) : null}
      {stepper ? (
        <div className="absolute inset-y-px right-px flex w-7 flex-col overflow-hidden rounded-r-[calc(var(--radius-md)-1px)] border-l border-input-border bg-input">
          <button
            type="button"
            tabIndex={-1}
            aria-label={stepUpLabel}
            data-testid={stepUpTestId}
            disabled={disabled || !canStepUp}
            onClick={onStepUp}
            className="flex flex-1 items-center justify-center border-b border-input-border text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground focus-visible:z-10 focus-visible:bg-hover focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40"
          >
            <ChevronUp className="size-3" strokeWidth={2} aria-hidden="true" />
          </button>
          <button
            type="button"
            tabIndex={-1}
            aria-label={stepDownLabel}
            data-testid={stepDownTestId}
            disabled={disabled || !canStepDown}
            onClick={onStepDown}
            className="flex flex-1 items-center justify-center text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground focus-visible:z-10 focus-visible:bg-hover focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40"
          >
            <ChevronDown className="size-3" strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
}
