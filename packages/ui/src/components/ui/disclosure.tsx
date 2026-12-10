import type { ComponentProps, ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "@/shared/lib/utils.js";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./collapsible.js";

interface DisclosureProps extends ComponentProps<typeof Collapsible> {
  label: ReactNode;
  icon?: ReactNode;
  triggerClassName?: string;
  triggerProps?: ComponentProps<typeof CollapsibleTrigger> & { "data-testid"?: string };
  contentClassName?: string;
  keepMounted?: boolean;
}

export function Disclosure({
  label,
  icon,
  children,
  className,
  triggerClassName,
  triggerProps,
  contentClassName,
  keepMounted,
  ...props
}: DisclosureProps) {
  return (
    <Collapsible className={cn("min-w-0", className)} {...props}>
      <CollapsibleTrigger
        {...triggerProps}
        className={cn(
          "group/disclosure flex min-h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-start text-ui-sm font-medium text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused data-[state=open]:text-foreground",
          triggerClassName,
          triggerProps?.className,
        )}
      >
        {icon && <span className="shrink-0 [&_svg]:size-4">{icon}</span>}
        <span className="min-w-0 flex-1 wrap-anywhere">{label}</span>
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 text-foreground-subtle transition-transform group-data-[state=open]/disclosure:rotate-90 rtl:-scale-x-100 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      <CollapsibleContent
        forceMount={keepMounted ? true : undefined}
        className={cn(contentClassName, keepMounted && "data-closed:hidden")}
      >
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}
