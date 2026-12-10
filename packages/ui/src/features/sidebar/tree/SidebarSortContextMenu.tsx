import { Check } from "lucide-react";
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu.js";
import { useSidebarOrganization } from "@/features/sidebar/hooks/useSidebarOrganization.js";
import { useSidebarText } from "./sidebarText.js";
export function SidebarSortContextMenu({
  sortBy,
  setSortBy,
  dates,
  setDates,
}: {
  sortBy: "created" | "updated";
  setSortBy(value: "created" | "updated"): void;
  dates: boolean;
  setDates(value: boolean): void;
}) {
  const text = useSidebarText();
  const { writable } = useSidebarOrganization()!;
  return (
    <>
      <ContextMenuSeparator />
      <ContextMenuSub>
        <ContextMenuSubTrigger>{text("filter")}</ContextMenuSubTrigger>
        <ContextMenuSubContent>
          <div className="px-2 py-1 text-ui-xs text-foreground-subtle">{text("chatSort")}</div>
          {(["updated", "created"] as const).map((value) => (
            <ContextMenuItem key={value} disabled={!writable} onSelect={() => setSortBy(value)}>
              <Check className={`size-3 ${sortBy === value ? "" : "invisible"}`} />
              {text(value)}
            </ContextMenuItem>
          ))}
          <ContextMenuSeparator />
          <div className="px-2 py-1 text-ui-xs text-foreground-subtle">{text("chatLayout")}</div>
          {([false, true] as const).map((value) => (
            <ContextMenuItem key={String(value)} onSelect={() => setDates(value)}>
              <Check className={`size-3 ${dates === value ? "" : "invisible"}`} />
              {text(value ? "dates" : "compact")}
            </ContextMenuItem>
          ))}
        </ContextMenuSubContent>
      </ContextMenuSub>
      <ContextMenuSeparator />
    </>
  );
}
