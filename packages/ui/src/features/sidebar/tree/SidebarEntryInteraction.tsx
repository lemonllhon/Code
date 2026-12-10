import { useState, type ReactNode } from "react";
import { Slot } from "radix-ui";
import { sidebarEntryKey, sidebarEntryRefSchema, type SidebarEntryRef } from "@lcode/shared";
import { useSidebarOrganization } from "@/features/sidebar/hooks/useSidebarOrganization.js";
import { useSidebarText } from "./sidebarText.js";
import { sidebarInsertionIndex } from "@/features/sidebar/model/sidebarOrganization.js";
import { sidebarChildReorder } from "@/features/sidebar/model/sidebarChildOrder.js";
import { visibleSidebarEntries } from "@/features/sidebar/model/sidebarVisibleEntries.js";
import { Checkbox } from "@/components/ui/checkbox.js";

export function SidebarEntryInteraction({
  entry,
  children,
  asChild = false,
  naturalParent,
}: {
  entry: SidebarEntryRef;
  children: ReactNode;
  asChild?: boolean;
  naturalParent?: SidebarEntryRef;
}) {
  const organization = useSidebarOrganization();
  const [over, setOver] = useState<"before" | "after" | null>(null);
  const edgeAt = (event: { clientY: number; currentTarget: HTMLElement; target: EventTarget }) => {
    // 项目容器还包着子会话，插入方向必须按实际标题行，而不是按展开后的容器高度。
    const row = event.currentTarget.querySelector<HTMLElement>("[data-sidebar-drop-row]");
    if (row && !row.contains(event.target as Node)) return null;
    const rect = (row ?? event.currentTarget).getBoundingClientRect();
    return event.clientY > rect.top + rect.height / 2 ? ("after" as const) : ("before" as const);
  };
  const text = useSidebarText();
  const selected = organization?.selected.some(
    (item) => sidebarEntryKey(item) === sidebarEntryKey(entry),
  );
  const Comp = asChild ? Slot.Root : "div";
  return (
    <Comp
      className={`${asChild ? "" : "relative flex min-w-0 items-start rounded-lg"} ${selected ? "bg-selected" : ""} ${over === "before" ? "border-t-2 border-brand" : over === "after" ? "border-b-2 border-brand" : ""}`}
      data-sidebar-entry={asChild ? undefined : sidebarEntryKey(entry)}
      data-sidebar-ref={JSON.stringify(entry)}
      onClickCapture={(event) => {
        if (
          (event.ctrlKey || event.metaKey || event.shiftKey) &&
          !(event.target as HTMLElement).closest("[data-task-item-key]")
        ) {
          event.preventDefault();
          event.stopPropagation();
          organization?.setBatch(true);
          organization?.select(entry, event.shiftKey);
        }
      }}
      onContextMenuCapture={(event) => {
        if (!(event.target as HTMLElement).closest("[data-task-item-key]"))
          organization?.target(entry);
      }}
      draggable={organization?.writable}
      onDragStart={(event) => {
        if ((event.target as HTMLElement).closest("[data-task-item-key]")) return;
        event.dataTransfer.setData(
          "application/x-lcode-sidebar-entry",
          JSON.stringify(selected ? organization?.selected : [entry]),
        );
      }}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("application/x-lcode-sidebar-entry")) {
          const edge = edgeAt(event);
          setOver(edge);
          if (!edge) return;
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onDragLeave={() => setOver(null)}
      onDrop={(event) => {
        setOver(null);
        const raw = event.dataTransfer.getData("application/x-lcode-sidebar-entry");
        if (!raw || !organization?.writable) return;
        const edge = edgeAt(event);
        if (!edge) return;
        event.preventDefault();
        event.stopPropagation();
        try {
          const entries = (JSON.parse(raw) as unknown[]).map((item) =>
            sidebarEntryRefSchema.parse(item),
          );
          if (naturalParent) {
            const mutation = sidebarChildReorder(
              organization.snapshot,
              organization.catalog,
              naturalParent,
              entries,
              entry,
              edge,
            );
            if (mutation) void organization.run([mutation]);
            return;
          }
          const section = organization.snapshot.sections.find(
            (item) => item.id === organization.sectionFor(entry),
          );
          if (section) {
            // index 必须按移除拖动项后的列表计算；沿用旧索引会把“放在目标前”错误插到目标后。
            const index = sidebarInsertionIndex(section.entries, entries, entry, edge);
            if (index === null) return;
            void organization.run([
              {
                type: "move",
                entries,
                sectionId: section.id,
                index,
              },
            ]);
          } else {
            const sameKind = entries.filter((item) => item.kind === entry.kind);
            // 根级行只提供本类型的排序落点。拖回选择中的行也不能按“找不到目标”处理成追加。
            if (!sameKind.length) return;
            const roots = [
              ...new Map(
                [
                  ...organization.snapshot.rootOrders,
                  ...organization.catalog.map((item) => item.ref),
                ]
                  .filter((item) => item.kind === entry.kind && !organization.sectionFor(item))
                  .map((item) => [sidebarEntryKey(item), item]),
              ).values(),
            ];
            const index = sidebarInsertionIndex(roots, entries, entry, edge);
            if (index === null) return;
            const keys = new Set(entries.map(sidebarEntryKey));
            const rest = roots.filter((item) => !keys.has(sidebarEntryKey(item)));
            rest.splice(index, 0, ...sameKind);
            if (!entries.some(organization.sectionFor)) {
              // 暂不可见的已保存引用可能夹在两行之间。只比较可见顺序，保留原位拖放前的快照与撤销。
              const sidebar = event.currentTarget.closest('[data-testid="unified-sidebar-tree"]');
              const visible =
                sidebar && new Set(visibleSidebarEntries(sidebar).map(sidebarEntryKey));
              const order = (refs: SidebarEntryRef[]) =>
                refs.map(sidebarEntryKey).filter((key) => !visible || visible.has(key));
              const before = order(roots);
              const after = order(rest);
              if (before.length === after.length && after.every((key, i) => key === before[i]))
                return;
            }
            void organization.run([
              { type: "move", entries, sectionId: null },
              { type: "reorderRoot", kind: entry.kind, entries: rest },
            ]);
          }
        } catch {
          /* 非侧栏引用不能改变组织结构。 */
        }
      }}
    >
      {/* 会话行已有选择与拖出 owner；这里只补同一 move 命令的插入落点，避免重复复选框。 */}
      {asChild ? (
        children
      ) : (
        <>
          {organization?.batch ? (
            <Checkbox
              aria-label={`${text("selected")} ${organization.catalog.find((item) => sidebarEntryKey(item.ref) === sidebarEntryKey(entry))?.label ?? ""}`}
              checked={Boolean(selected)}
              onCheckedChange={() => organization.select(entry)}
              className="ml-2 mt-2 size-3.5 shrink-0"
            />
          ) : null}
          <div className="min-w-0 flex-1">{children}</div>
        </>
      )}
    </Comp>
  );
}
