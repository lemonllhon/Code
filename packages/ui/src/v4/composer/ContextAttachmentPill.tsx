import type { ComponentProps, ReactNode } from "react";
import { XIcon } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";

export type ContextAttachmentPillAlign = ComponentProps<typeof PopoverContent>["align"];

interface ContextAttachmentPillProps {
  children: ReactNode;
  contentAlign?: ContextAttachmentPillAlign;
  icon: ReactNode;
  label: string;
  onRemoveAll?: () => void;
  restoreEditorFocus?: () => void;
  removeLabel: string;
  triggerProps?: Omit<ComponentProps<"button">, "children"> &
    Partial<Record<`data-${string}`, string | number>>;
}

/**
 * 详情与移除使用同一外壳内的独立按钮，点按或键盘打开详情时不会触发移除。
 */
export function ContextAttachmentPill({
  children,
  contentAlign = "start",
  icon,
  label,
  onRemoveAll,
  restoreEditorFocus,
  removeLabel,
  triggerProps,
}: ContextAttachmentPillProps) {
  return (
    <Popover>
      <div className="inline-flex max-w-full min-w-0 items-center rounded-full border border-border bg-surface">
        <PopoverTrigger asChild>
          <Button
            {...triggerProps}
            type="button"
            variant="ghost"
            size="default"
            aria-label={label}
            className={cn(
              "min-w-0 shrink justify-start gap-1.5 rounded-full px-2.5 text-ui-sm font-medium",
              onRemoveAll && "pe-1.5",
              triggerProps?.className,
            )}
          >
            {icon}
            <span className="truncate">{label}</span>
          </Button>
        </PopoverTrigger>
        {onRemoveAll ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="me-0.5 shrink-0 rounded-full text-foreground-subtle"
            aria-label={removeLabel}
            onClick={(event) => {
              event.stopPropagation();
              // 删除全部会卸载当前按钮，键盘焦点先回到这份草稿的编辑器。
              if (event.detail === 0) restoreEditorFocus?.();
              onRemoveAll();
            }}
          >
            <XIcon aria-hidden className="size-3.5" />
          </Button>
        ) : null}
      </div>
      <PopoverContent
        align={contentAlign}
        side="top"
        collisionPadding={8}
        aria-label={label}
        className="w-80 overscroll-contain p-1"
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
