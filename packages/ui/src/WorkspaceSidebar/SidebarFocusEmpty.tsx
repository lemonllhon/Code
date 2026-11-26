import { useSidebarOrganization } from "@/hooks/useSidebarOrganization.js";
import { Button } from "@/components/ui/button.js";
import { useSidebarText } from "./sidebarText.js";

export function SidebarFocusEmpty({ showAll }: { showAll(): void }) {
  const text = useSidebarText();
  return (
    <div
      role="status"
      className="flex flex-col items-center gap-2 px-3 py-6 text-ui-sm text-foreground-subtle"
    >
      <p>{text("noItems")}</p>
      <Button variant="ghost" size="sm" onClick={showAll}>
        {text("showAll")}
      </Button>
    </div>
  );
}

export function SidebarSectionEmpty({
  id,
  empty,
  filtered,
}: {
  id: string;
  empty: boolean;
  filtered: boolean;
}) {
  const organization = useSidebarOrganization()!;
  const text = useSidebarText();
  return (
    <div className="px-6 py-1 text-ui-sm text-foreground-subtle">
      {empty && organization.writable ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => organization.showDialog({ type: "add", sectionId: id })}
        >
          {text("add")}
        </Button>
      ) : (
        <span>{text(filtered && !empty ? "noMatchingSectionItems" : "noItems")}</span>
      )}
    </div>
  );
}
