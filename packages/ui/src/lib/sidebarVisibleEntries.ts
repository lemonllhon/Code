import { sidebarEntryRefSchema } from "@lcode/shared";

export function visibleSidebarEntries(root: ParentNode) {
  return [...root.querySelectorAll<HTMLElement>("[data-sidebar-ref]")]
    .filter(
      (node) =>
        !node.closest('[hidden], [data-slot="collapsible-content"][data-state="closed"]') &&
        node.getClientRects().length,
    )
    .flatMap((node) => {
      try {
        return [sidebarEntryRefSchema.parse(JSON.parse(node.dataset.sidebarRef!))];
      } catch {
        return [];
      }
    });
}
