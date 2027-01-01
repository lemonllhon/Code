import { TriangleAlertIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.js";

export function ConversationHistoryWarning({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  // 感叹号单独接收交互，点按详情与折叠工作记录互不影响。
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip open={open ? false : undefined}>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={label}
              className="relative z-10"
            >
              <TriangleAlertIcon aria-hidden className="size-3.5 text-warning" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent
          side="bottom"
          align="start"
          sideOffset={4}
          className="flex-col items-start gap-0.5"
        >
          {children}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        aria-label={label}
        side="bottom"
        align="start"
        onOpenAutoFocus={(event) => event.preventDefault()}
        className="w-fit max-w-[min(20rem,var(--radix-popover-content-available-width))] gap-0.5 text-ui-sm [overflow-wrap:anywhere]"
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
