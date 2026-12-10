import type { ComponentType, ReactNode } from "react";
import { sidebarEntryKey, type SidebarEntryRef } from "@lcode/shared";
import { useSidebarOrganization } from "@/features/sidebar/hooks/useSidebarOrganization.js";
import { getPathLeaf } from "@/shared/lib/path.js";
import { executionSetProjectOwner, type SidebarProjectOwner } from "./sidebarReferences.js";
import { useSidebarText } from "./sidebarText.js";

export function SidebarPlacementItems({
  entry,
  projectOwner,
  Item,
  Separator,
  pinned = false,
}: {
  entry: SidebarEntryRef;
  projectOwner?: SidebarProjectOwner;
  pinned?: boolean;
  Item: ComponentType<{
    children: ReactNode;
    disabled?: boolean;
    onSelect?: () => void;
    title?: string;
  }>;
  Separator: ComponentType;
}) {
  const organization = useSidebarOrganization();
  const text = useSidebarText();
  if (!organization) return null;
  const sectionId = organization.sectionFor(entry);
  const owner =
    projectOwner ??
    (entry.kind === "project"
      ? entry
      : entry.kind === "executionSet"
        ? executionSetProjectOwner(entry)
        : undefined);
  // 缺少会话或工作树记录时，分区里的目录引用无法确定它曾归属哪个组合。
  const ownerKey = owner && sidebarEntryKey({ ...owner, kind: "project" });
  const project =
    owner &&
    organization.catalog.find(
      (item) =>
        item.ref.kind === "project" &&
        sidebarEntryKey(item.ref) === ownerKey &&
        (!owner.localProjectId || item.ref.localProjectId === owner.localProjectId),
    );
  const entries =
    organization.batch &&
    organization.selected.some((item) => sidebarEntryKey(item) === sidebarEntryKey(entry))
      ? organization.selected
      : [entry];
  return (
    <>
      <Separator />
      {entry.kind === "task" ? (
        <Item onSelect={() => organization.inspectScope(entry)}>{text("inspectScope")}</Item>
      ) : null}
      {owner && (project || owner.localProjectId) ? (
        <Item
          onSelect={() =>
            // 目录相同的主项目不能接收过期组合的编辑请求，由编辑器校验原始项目 ID。
            organization.editProject({
              workspacePath: owner.workspacePath,
              workspaceIdentity: owner.workspaceIdentity,
              executionSetId: entry.kind === "executionSet" ? entry.executionSetId : undefined,
              localProjectId:
                owner.localProjectId ??
                (project?.ref.kind === "project" ? project.ref.localProjectId : undefined),
              label: project?.label ?? getPathLeaf(owner.workspacePath),
            })
          }
        >
          {text(entry.kind === "project" ? "editProject" : "editSourceProject")}
        </Item>
      ) : null}
      <Item
        disabled={!organization.writable}
        onSelect={() => organization.showDialog({ type: "move", entries })}
      >
        {text(
          pinned
            ? "movePinned"
            : sectionId
              ? "moveOther"
              : entry.kind === "task"
                ? "moveTask"
                : "move",
        )}
      </Item>
      {sectionId ? (
        <Item
          disabled={!organization.writable}
          onSelect={() => void organization.run([{ type: "move", entries, sectionId: null }])}
        >
          {text("remove")}
        </Item>
      ) : null}
      <Item
        disabled={!organization.writable}
        onSelect={() => organization.showDialog({ type: "create", entries })}
      >
        {text("createMove")}
      </Item>
    </>
  );
}
