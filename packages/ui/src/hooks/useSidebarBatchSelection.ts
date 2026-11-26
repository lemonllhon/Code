import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { sidebarEntryKey, sidebarEntryRefSchema, type SidebarEntryRef } from "@lcode/shared";

function visibleSidebarEntries(root: ParentNode) {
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

export function useSidebarBatchSelection() {
  const [batch, setBatch] = useState(false);
  const [selected, setSelected] = useState<SidebarEntryRef[]>([]);
  const anchor = useRef<SidebarEntryRef | null>(null);
  const retainVisibleSelection = useCallback((root: HTMLElement) => {
    const visibleKeys = new Set(visibleSidebarEntries(root).map(sidebarEntryKey));
    if (anchor.current && !visibleKeys.has(sidebarEntryKey(anchor.current))) anchor.current = null;
    setSelected((current) => {
      const visible = current.filter((entry) => visibleKeys.has(sidebarEntryKey(entry)));
      return visible.length === current.length ? current : visible;
    });
  }, []);
  return {
    batch,
    setBatch: (next: boolean) => {
      setBatch(next);
      if (!next) {
        setSelected([]);
        anchor.current = null;
      }
    },
    selected,
    retainVisibleSelection,
    select: (entry: SidebarEntryRef, extend?: boolean) => {
      const key = sidebarEntryKey(entry);
      const root =
        extend && anchor.current && document.querySelector('[data-testid="unified-sidebar-tree"]');
      if (root && anchor.current) {
        const visible = visibleSidebarEntries(root);
        const anchorKey = sidebarEntryKey(anchor.current);
        const from = visible.findIndex((item) => sidebarEntryKey(item) === anchorKey);
        const to = visible.findIndex((item) => sidebarEntryKey(item) === key);
        if (from >= 0 && to >= 0) {
          setSelected((items) => [
            ...new Map(
              [...items, ...visible.slice(Math.min(from, to), Math.max(from, to) + 1)].map(
                (item) => [sidebarEntryKey(item), item] as const,
              ),
            ).values(),
          ]);
          return;
        }
      }
      anchor.current = entry;
      setSelected((items) =>
        items.some((item) => sidebarEntryKey(item) === key)
          ? items.filter((item) => sidebarEntryKey(item) !== key)
          : [...items, entry],
      );
    },
    target: (entry: SidebarEntryRef) => {
      if (batch)
        setSelected((items) =>
          items.some((item) => sidebarEntryKey(item) === sidebarEntryKey(entry)) ? items : [entry],
        );
    },
  };
}

export function useSidebarSelectionVisibility(
  root: RefObject<HTMLElement | null>,
  {
    batch,
    selected,
    retainVisibleSelection,
  }: Pick<
    ReturnType<typeof useSidebarBatchSelection>,
    "batch" | "selected" | "retainVisibleSelection"
  >,
) {
  const hasSelection = selected.length > 0;
  useLayoutEffect(() => {
    const sidebar = root.current;
    if (!batch || !hasSelection || !sidebar) return;
    const retain = () => retainVisibleSelection(sidebar);
    // 子行也会因独立列表刷新或折叠消失。只在有批量选择时观察真实活动树。
    const observer = new MutationObserver(retain);
    observer.observe(sidebar, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "data-state", "data-sidebar-ref"],
    });
    retain();
    return () => observer.disconnect();
  }, [batch, hasSelection, retainVisibleSelection, root]);
}
