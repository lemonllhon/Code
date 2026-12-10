import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useSidebarOrganization } from "@/features/sidebar/hooks/useSidebarOrganization.js";
import { useSidebarText } from "./sidebarText.js";

export function SidebarBatchActions() {
  const organization = useSidebarOrganization()!;
  const text = useSidebarText();
  const { selected, showDialog, writable } = organization;
  return (
    <div className="flex shrink-0 items-center justify-between gap-1 border-t border-border bg-sidebar p-2">
      <span className="text-ui-sm">
        {text("selected")} {selected.length}
      </span>
      <Button
        size="sm"
        disabled={!selected.length || !writable}
        onClick={() => showDialog({ type: "move", entries: selected })}
      >
        {text("move")}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        aria-label={text("add")}
        disabled={!writable}
        onClick={() => showDialog({ type: "add" })}
      >
        <Plus className="size-3" />
      </Button>
      <Button size="sm" variant="ghost" onClick={() => organization.setBatch(false)}>
        {text("cancel")}
      </Button>
    </div>
  );
}
