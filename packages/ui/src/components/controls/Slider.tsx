import {
  useState,
  type ComponentPropsWithoutRef,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import { Slider as SliderPrimitive } from "radix-ui";
import { cn } from "@/shared/lib/utils.js";

/**
 * 基于 radix-ui 的共享滑块原语（位于项目自有的 controls 适配层）。
 *
 * - value 受控 number，唯一所有者是调用方 state；
 * - onChange 在拖动和按键过程中连续触发，不延迟提交；
 * - 全量使用 @lcode/ui 语义 token 与 Tailwind @layer，无第三方未分层 CSS 冲突。
 */
type SliderRestProps = Omit<
  ComponentPropsWithoutRef<"span">,
  | "value"
  | "onChange"
  | "min"
  | "max"
  | "step"
  | "disabled"
  | "defaultValue"
  | "aria-label"
  | "role"
  | "dir"
  | "children"
  | "style"
  | "ref"
>;

export interface SliderProps extends SliderRestProps {
  /** 受控值；状态所有者是调用方。 */
  value: number;
  /** 拖动与按键过程中连续触发。 */
  onChange: (value: number) => void;
  /** 必填：避免调用方漏传时静默落入专用区间。 */
  min: number;
  /** 必填：同 min。 */
  max: number;
  /** 必填：同 min。 */
  step: number;
  disabled?: boolean;
  /** 可访问名：落到 role="slider" 的滑块手柄。 */
  "aria-label"?: string;
  thumbValueText?: string;
  thumbChildren?: ReactNode;
  thumbSize?: number;
  thumbProps?: ComponentPropsWithoutRef<"span">;
  size?: number;
  style?: CSSProperties & Record<`--${string}`, string | number>;
  classNames?: Partial<Record<"root" | "track" | "bar" | "thumb", string>>;
  styles?: Partial<Record<"track" | "bar" | "thumb", CSSProperties>>;
  ref?: Ref<HTMLSpanElement>;
}

export function Slider({
  value,
  onChange,
  min,
  max,
  step,
  disabled,
  "aria-label": ariaLabel,
  thumbValueText,
  thumbChildren,
  thumbSize,
  thumbProps,
  size,
  style,
  className,
  classNames,
  styles,
  ref,
  ...rest
}: SliderProps) {
  const [dragging, setDragging] = useState(false);
  const clampedValue = Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;
  const trackHeight = size !== undefined ? `${size}px` : "0.5rem";
  const resolvedThumbSize = thumbSize !== undefined ? `${thumbSize}px` : "1rem";

  return (
    <SliderPrimitive.Root
      {...rest}
      ref={ref}
      data-slot="slider"
      value={[clampedValue]}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      onValueChange={(values) => {
        const next = values[0];
        if (next !== undefined) onChange(next);
      }}
      onValueCommit={() => setDragging(false)}
      onPointerDown={(event) => {
        if (!disabled) setDragging(true);
        rest.onPointerDown?.(event);
      }}
      onPointerUp={(event) => {
        setDragging(false);
        rest.onPointerUp?.(event);
      }}
      onPointerCancel={(event) => {
        setDragging(false);
        rest.onPointerCancel?.(event);
      }}
      className={cn(
        "relative flex min-h-5 touch-none select-none items-center data-disabled:cursor-not-allowed data-disabled:opacity-60",
        className,
        classNames?.root,
      )}
      style={{
        width: "5rem",
        ...style,
      }}
    >
      <SliderPrimitive.Track
        data-slot="slider-track"
        className={cn(
          "relative w-full grow overflow-hidden rounded-full transition-colors",
          disabled ? "bg-surface" : "bg-secondary",
          classNames?.track,
        )}
        style={{
          height: trackHeight,
          ...styles?.track,
        }}
      >
        <SliderPrimitive.Range
          data-slot="slider-range"
          className={cn(
            "absolute z-[1] h-full rounded-full",
            disabled ? "bg-foreground-subtle" : "bg-primary",
            classNames?.bar,
          )}
          style={styles?.bar}
        />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb
        {...thumbProps}
        data-slot="slider-thumb"
        data-dragging={dragging ? "" : undefined}
        aria-label={ariaLabel}
        aria-valuetext={thumbValueText}
        className={cn(
          "relative z-[3] flex shrink-0 cursor-pointer items-center justify-center rounded-full border-2 border-primary bg-background text-primary shadow-sm outline-none transition-colors hover:ring-2 hover:ring-border-hover focus-visible:ring-2 focus-visible:ring-input-border-focused disabled:pointer-events-none",
          classNames?.thumb,
          thumbProps?.className,
        )}
        style={{
          width: resolvedThumbSize,
          height: resolvedThumbSize,
          ...styles?.thumb,
          ...thumbProps?.style,
        }}
      >
        {thumbChildren}
      </SliderPrimitive.Thumb>
    </SliderPrimitive.Root>
  );
}
