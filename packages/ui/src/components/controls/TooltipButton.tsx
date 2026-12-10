import type { ComponentProps, ReactNode } from "react";
import {
  ControlHintTooltip,
  useHasSharedTooltipProvider,
} from "@/shared/components/ControlHintTooltip.js";
import { cn } from "@/shared/lib/utils.js";
import { Button } from "@/components/ui/button.js";

export interface TooltipButtonProps extends Omit<ComponentProps<typeof Button>, "title"> {
  /** 悬浮与键盘聚焦时展示的主题化提示文案，取代浏览器原生 title 气泡。 */
  hint?: ReactNode;
  hintDescription?: string;
  hintShortcut?: string;
  hintSide?: ComponentProps<typeof ControlHintTooltip>["side"];
  hintAlign?: ComponentProps<typeof ControlHintTooltip>["align"];
  hintSideOffset?: number;
  hintStandalone?: boolean;
}

/**
 * 带主题化 Tooltip 的共享按钮：统一取代 <Button title={...}> 的浏览器原生气泡，
 * 并在禁用态保留悬浮提示与无障碍语义。
 */
export function TooltipButton({
  hint,
  hintDescription,
  hintShortcut,
  hintSide,
  hintAlign,
  hintSideOffset,
  hintStandalone,
  disabled,
  ...buttonProps
}: TooltipButtonProps) {
  const hasSharedProvider = useHasSharedTooltipProvider();
  const button = <Button disabled={disabled} {...buttonProps} />;
  if (hint == null || (typeof hint === "string" && hint.trim().length === 0)) {
    return button;
  }
  return (
    <ControlHintTooltip
      title={hint}
      description={hintDescription}
      shortcut={hintShortcut}
      side={hintSide}
      align={hintAlign}
      sideOffset={hintSideOffset}
      standalone={hintStandalone ?? !hasSharedProvider}
    >
      {disabled ? (
        <span
          className={cn("inline-flex", /\bw-full\b/.test(buttonProps.className ?? "") && "w-full")}
        >
          {button}
        </span>
      ) : (
        button
      )}
    </ControlHintTooltip>
  );
}
