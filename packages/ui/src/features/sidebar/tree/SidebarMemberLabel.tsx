import { Folder, GitBranch, Layers, MessageCircle } from "lucide-react";
import type { SidebarCatalogItem } from "@/features/sidebar/hooks/useSidebarOrganization.js";
import { useSidebarText } from "./sidebarText.js";

const memberTypes = {
  project: { Icon: Folder, label: "projects" },
  worktree: { Icon: GitBranch, label: "worktrees" },
  executionSet: { Icon: Layers, label: "executionSet" },
  task: { Icon: MessageCircle, label: "chats" },
} as const;

export function SidebarMemberLabel({
  item,
  fromSection,
}: {
  item: SidebarCatalogItem;
  fromSection?: string;
}) {
  const text = useSidebarText();
  const { Icon, label } = memberTypes[item.ref.kind];
  return (
    <>
      <Icon className="size-4 shrink-0 text-foreground-subtle" />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{item.label}</span>
        <span className="block truncate text-ui-sm text-foreground-subtle">
          {text(label)} · {item.detail}
          {fromSection ? ` · ${text("fromSection")} ${fromSection}` : ""}
        </span>
      </span>
    </>
  );
}
