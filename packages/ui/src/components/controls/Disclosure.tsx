import * as React from "react";
import { ChevronRightIcon } from "lucide-react";
import { Collapsible as CollapsiblePrimitive } from "radix-ui";
import { cn } from "@/shared/lib/utils.js";

export interface DisclosureProps extends React.ComponentProps<typeof CollapsiblePrimitive.Root> {
  label: React.ReactNode;
  icon?: React.ReactNode;
  triggerClassName?: string;
  triggerProps?: React.ComponentProps<typeof CollapsiblePrimitive.CollapsibleTrigger> & {
    "data-testid"?: string;
  };
  contentClassName?: string;
  keepMounted?: boolean;
}

/**
 * 面向跨包 @lcode/ui/controls 的共享折叠面板原语：基于 radix-ui Collapsible，
 * 保留与 components/ui/disclosure.tsx 一致的语义样式，并兼容 Node/tsx SSR 测试运行。
 */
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
    <CollapsiblePrimitive.Root
      data-slot="collapsible"
      className={cn("min-w-0", className)}
      {...props}
    >
      <CollapsiblePrimitive.CollapsibleTrigger
        data-slot="collapsible-trigger"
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
      </CollapsiblePrimitive.CollapsibleTrigger>
      <CollapsiblePrimitive.CollapsibleContent
        data-slot="collapsible-content"
        forceMount={keepMounted ? true : undefined}
        className={cn(
          "group/collapsible-content overflow-hidden",
          "data-[state=open]:animate-collapsible-down data-[state=closed]:animate-collapsible-up data-[state=closed]:[animation-fill-mode:forwards] transition-none duration-300 ease-in-out",
          contentClassName,
          keepMounted && "data-closed:hidden",
        )}
      >
        <div className="min-h-0">{children}</div>
      </CollapsiblePrimitive.CollapsibleContent>
    </CollapsiblePrimitive.Root>
  );
}
