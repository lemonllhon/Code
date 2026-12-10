import type { ComponentProps } from "react";
import { cn } from "@/shared/lib/utils.js";

/**
 * 共享业务数据表格原语：统一滚动容器、粘性表头、细边框、紧凑字号与柔和行悬停。
 */
export function DataTableContainer({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="data-table-container"
      className={cn(
        "min-w-0 overflow-auto rounded-lg border border-border bg-background",
        className,
      )}
      {...props}
    />
  );
}

export function DataTable({ className, ...props }: ComponentProps<"table">) {
  return (
    <table
      data-slot="data-table"
      className={cn("w-full border-collapse text-left text-ui-sm text-foreground", className)}
      {...props}
    />
  );
}

export function DataTableHeader({ className, ...props }: ComponentProps<"thead">) {
  return (
    <thead
      data-slot="data-table-header"
      className={cn("sticky top-0 bg-surface text-foreground-subtle", className)}
      {...props}
    />
  );
}

export function DataTableBody({ className, ...props }: ComponentProps<"tbody">) {
  return (
    <tbody
      data-slot="data-table-body"
      className={cn("divide-y divide-border/70", className)}
      {...props}
    />
  );
}

export function DataTableRow({ className, ...props }: ComponentProps<"tr">) {
  return (
    <tr
      data-slot="data-table-row"
      className={cn(
        "border-b border-border/70 transition-colors last:border-b-0 hover:bg-hover/60",
        className,
      )}
      {...props}
    />
  );
}

export function DataTableHead({ className, ...props }: ComponentProps<"th">) {
  return (
    <th
      data-slot="data-table-head"
      className={cn(
        "px-2.5 py-2 text-left text-ui-xs font-medium text-foreground-subtle whitespace-nowrap",
        className,
      )}
      {...props}
    />
  );
}

export function DataTableCell({ className, ...props }: ComponentProps<"td">) {
  return (
    <td
      data-slot="data-table-cell"
      className={cn("px-2.5 py-2 align-middle text-foreground", className)}
      {...props}
    />
  );
}
