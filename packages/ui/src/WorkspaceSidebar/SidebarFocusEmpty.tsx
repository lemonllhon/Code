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
