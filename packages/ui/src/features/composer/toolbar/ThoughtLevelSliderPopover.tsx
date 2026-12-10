import type { ReactNode, RefObject } from "react";
import type { LCodeConfigOption, LCodeProvider } from "@lcode/shared";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { useOwnerDocument } from "@/components/ui/owner-document.js";
import type { IntlInstance } from "@/shared/i18n/IntlProvider.js";
import {
  isCoarseTouchDevice,
  shouldRestoreChatInputFocusAfterPickerClose,
} from "@/shared/lib/pickerFocus.js";
import {
  buildThoughtLevelPanelStyle,
  resolveThoughtLevelPresentation,
  ThoughtLevelSliderContent,
} from "./ThoughtLevelSliderContent.js";
import "./thoughtLevelSlider.css";

interface ThoughtLevelSliderPopoverProps {
  children: ReactNode;
  option: LCodeConfigOption;
  provider?: LCodeProvider;
  currentLabel: string;
  tooltipTitle: string;
  shortcutLabel?: string;
  triggerRef: RefObject<HTMLSpanElement | null>;
  intl: IntlInstance;
  disabled?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onValueChange: (value: string) => void;
  restoreFocusSelector: string | null;
}

export function ThoughtLevelSliderPopover({
  children,
  option,
  provider,
  currentLabel,
  tooltipTitle,
  shortcutLabel,
  triggerRef,
  intl,
  disabled,
  open,
  onOpenChange,
  onValueChange,
  restoreFocusSelector,
}: ThoughtLevelSliderPopoverProps) {
  const ownerDocument = useOwnerDocument() ?? document;
  const presentation = resolveThoughtLevelPresentation(option, intl, provider);
  const title = intl.formatMessage({ id: "chat.toolbar.thoughtLevel.tooltip" });

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <ControlHintTooltip
        title={tooltipTitle}
        shortcut={shortcutLabel}
        triggerRef={triggerRef}
        open={open ? false : undefined}
      >
        <PopoverTrigger asChild>{children}</PopoverTrigger>
      </ControlHintTooltip>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={4}
        collisionPadding={8}
        className="thought-level-panel w-80 gap-2 p-3"
        aria-label={title}
        data-testid="chat-thought-level-slider-panel"
        data-energy={presentation.strength > 0 ? "active" : "off"}
        data-peak={presentation.strength === 1 ? "true" : "false"}
        style={buildThoughtLevelPanelStyle(presentation)}
        onCloseAutoFocus={(event) => {
          if (!restoreFocusSelector) return;
          event.preventDefault();
          if (
            shouldRestoreChatInputFocusAfterPickerClose({
              isCoarseTouchDevice: isCoarseTouchDevice(),
            })
          ) {
            // 回焦沿呈现 document，避免悬浮窗关闭选择器后焦点落到 body。
            ownerDocument.querySelector<HTMLElement>(restoreFocusSelector)?.focus();
          }
        }}
      >
        <ThoughtLevelSliderContent
          option={option}
          provider={provider}
          currentLabel={currentLabel}
          intl={intl}
          disabled={disabled}
          onValueChange={onValueChange}
        />
      </PopoverContent>
    </Popover>
  );
}
