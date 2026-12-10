import type { ReactNode } from "react";
import { FolderOpen, ListFilter } from "lucide-react";
import { useSidebarOrganization } from "@/features/sidebar/hooks/useSidebarOrganization.js";
import { Button } from "@/components/ui/button.js";
import { useSidebarText } from "./sidebarText.js";

function EmptyRow({
  message,
  icon,
  action,
}: {
  message: string;
  icon: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-8 min-w-0 items-start gap-2 px-2 py-1 text-ui-sm text-foreground-subtle">
      {icon}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
        <span role="status" className="min-w-0 wrap-anywhere py-0.5">
          {message}
        </span>
        {action}
      </div>
    </div>
  );
}

export function SidebarFocusEmpty({ showAll }: { showAll(): void }) {
  const text = useSidebarText();
  return (
    <EmptyRow
      message={text("noItems")}
      icon={<ListFilter aria-hidden className="mt-1 size-3.5 shrink-0" />}
      action={
        <Button variant="ghost" size="sm" className="text-ui-sm" onClick={showAll}>
          {text("showAll")}
        </Button>
      }
    />
  );
}

export function SidebarSectionEmpty({
  id,
  empty,
  filtered,
  showAll,
}: {
  id: string;
  empty: boolean;
  filtered: boolean;
  showAll(): void;
}) {
  const organization = useSidebarOrganization()!;
  const text = useSidebarText();
  return (
    <div className="ps-4">
      <EmptyRow
        message={text(filtered && !empty ? "noMatchingSectionItems" : "noItems")}
        icon={<FolderOpen aria-hidden className="mt-1 size-3.5 shrink-0" />}
        action={
          empty && organization.writable ? (
            <Button
              size="sm"
              variant="ghost"
              className="text-ui-sm"
              onClick={() => organization.showDialog({ type: "add", sectionId: id })}
            >
              {text("add")}
            </Button>
          ) : filtered && !empty ? (
            <Button size="sm" variant="ghost" className="text-ui-sm" onClick={showAll}>
              {text("showAll")}
            </Button>
          ) : null
        }
      />
    </div>
  );
}
